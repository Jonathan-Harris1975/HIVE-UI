#!/usr/bin/env python3
"""Offline 64 MiB evidence only; requires the exact preloaded rootless fixture image."""
import re
import base64
import http.client
import json
import os
from pathlib import Path
import secrets
import signal
import socket
import subprocess
import sys
import threading
import time

FIXTURES = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(FIXTURES / "selkies"))
import run as fixture  # noqa: E402

assert fixture.RELAY.count("127.0.0.1/3001") == 1
fixture.RELAY = fixture.RELAY.replace("127.0.0.1/3001", "127.0.0.1/3000")
MAX_STARTED_SECONDS = 100  # native rootless image has an independent 110s stop


def response_status(port, password=None):
    conn = http.client.HTTPConnection(fixture.LOOPBACK, port, timeout=2)
    headers = {"Connection": "close"}
    if password is not None:
        token = base64.b64encode(f"fixture:{password}".encode()).decode()
        headers["Authorization"] = f"Basic {token}"
    try:
        conn.request("GET", "/", headers=headers)
        return conn.getresponse().status
    finally:
        conn.close()


def viewer_source():
    src = (FIXTURES / "selkies/viewer-e2e.mjs").read_text()
    changes = {
        r"^https:\/\/127": r"^http:\/\/127",
        'origin.replace(/^https:/, "wss:")': 'origin.replace(/^http:/, "ws:")',
        r"^[A-Za-z0-9_-]{32}$": r"^[a-f0-9]{48}$",
        "const screenshot = async () => {": (
            'assert.equal(await page.evaluate(() => window.isSecureContext), true, "loopback must be a secure context");\n'
            "  const screenshot = async () => {"
        ),
    }
    for old, new in changes.items():
        if src.count(old) != 1:
            raise RuntimeError("The reviewed viewer test changed; stop and update the fixed adapter")
        src = src.replace(old, new)
    return src


def isolated(ident):
    state = json.loads(fixture.docker("inspect", ident))[0]
    cfg = state["HostConfig"]
    if (cfg["NetworkMode"] != "none" or set(state["NetworkSettings"]["Networks"]) != {"none"}
        or cfg["Privileged"] or cfg["PortBindings"] or cfg["PublishAllPorts"]
        or cfg["Binds"] or cfg["Devices"] or cfg["DeviceRequests"] or cfg["CapAdd"]
        or cfg["CapDrop"] != ["ALL"] or not any(
            v in {"no-new-privileges", "no-new-privileges:true"}
            for v in cfg["SecurityOpt"] or ()
        ) or cfg["ShmSize"] != 64 * 1024**2 or set(cfg["Tmpfs"]) != {"/tmp", "/config"}
        or any(m["Type"] != "tmpfs" or m["Destination"] not in {"/tmp", "/config"} for m in state["Mounts"])):
        raise RuntimeError("Unexpected Docker isolation settings")
    if fixture.docker("exec", ident, "ls", "-1", "/sys/class/net").split() != ["lo"]:
        raise RuntimeError("Container has a non-loopback network interface")
    # Check the kernel mount, not merely the requested Docker setting or available bytes.
    data = fixture.docker("exec", ident, "sh", "-ec",
        "id -u; id -g; df -kP /dev/shm | awk 'NR==2{print $2}'").split()
    if data != ["1000", "1000", "65536"]:
        raise RuntimeError("Expected actual UID/GID 1000 and /dev/shm capacity of 65536 KiB")


def verify_reviewed_image(image):
    cfg = json.loads(fixture.docker("image", "inspect", image))[0]["Config"]
    if cfg["User"] != "1000:1000" or cfg["Entrypoint"] != ["/opt/hive-synthetic/start.sh"]:
        raise RuntimeError("Expected exact native rootless synthetic image")


def session(image, previous=None):
    ident = "hive-cf-selkies-64m-" + secrets.token_hex(6)
    password = secrets.token_hex(24)
    with fixture.RelayServer((fixture.LOOPBACK, 0), fixture.RelayRequest) as relay:
        port = relay.server_address[1]
        origin = f"http://{fixture.LOOPBACK}:{port}"
        relay.container = ident
        worker = None
        try:
            subprocess.run([*fixture.DOCKER,
                "create", "--name", ident, "--pull=never", "--network=none",
                "--cap-drop=ALL", "--security-opt=no-new-privileges",
                "--shm-size=64m", "--tmpfs=/tmp:rw,exec,nosuid,nodev,size=512m",
                "--tmpfs=/config:rw,nosuid,nodev,noexec,size=32m",
                "--memory=2g", "--cpus=2", "--pids-limit=512", "--log-driver=none",
                "--env", "PASSWORD", "--env", f"SELKIES_ALLOWED_ORIGINS={origin}", image],
                env={**os.environ, "PASSWORD": password}, check=True,
                stdout=subprocess.DEVNULL, timeout=20)
            fixture.docker("start", ident, timeout=20)
            deadline = time.monotonic() + MAX_STARTED_SECONDS
            isolated(ident)
            worker = threading.Thread(target=relay.serve_forever, daemon=True)
            worker.start()
            auth_deadline = min(time.monotonic() + 30, deadline)
            while time.monotonic() < auth_deadline:
                try:
                    anonymous = response_status(port)
                except (OSError, http.client.HTTPException):
                    time.sleep(0.5)
                    continue
                if anonymous != 401 or response_status(port, password) != 200:
                    raise RuntimeError("Expected anonymous 401 and approved dummy credential 200")
                if previous is not None and response_status(port, previous) != 401:
                    raise RuntimeError("New session accepted previous dummy credential")
                break
            else:
                raise RuntimeError("Native 64 MiB viewer did not start")
            subprocess.run(
                ["node", "--input-type=module", "--eval", viewer_source()],
                cwd=FIXTURES.parents[1],  # repository root resolves the installed Playwright
                input=json.dumps({"origin": origin, "password": password, "fresh": previous is not None}),
                text=True, timeout=max(1, deadline - time.monotonic()), check=True)
        finally:
            if worker is not None:
                relay.shutdown()
                worker.join(timeout=5)
            # This can operate on only the fixture's unguessable local container name.
            removal = subprocess.run([*fixture.DOCKER, "rm", "-fv", ident],
                text=True, capture_output=True, timeout=20)
            if removal.returncode and "No such container" not in removal.stderr:
                raise RuntimeError(f"Cleanup could not remove exactly {ident}")
            readback = subprocess.run([*fixture.DOCKER, "inspect", "--type=container", ident],
                text=True, capture_output=True, timeout=10)
            if readback.returncode == 0 or "No such" not in readback.stderr:
                raise RuntimeError(f"Could not verify removal of exactly {ident}")
    with socket.socket() as probe:
        probe.settimeout(2)
        if probe.connect_ex((fixture.LOOPBACK, port)) == 0:
            raise RuntimeError("Closed viewer still accepts a connection")
    return password


def main():
    if len(sys.argv) != 2:
        raise SystemExit("Usage: viewer-64m.py <path-to-local-file-containing-exact-image-id>")
    image = Path(sys.argv[1]).read_text().strip()
    if not re.fullmatch(r"sha256:[a-f0-9]{64}", image):
        raise SystemExit("Expected a pinned local Docker image ID; never pulls")
    verify_reviewed_image(image)
    previous = session(image)
    session(image, previous)
    print("PASS: two exact 64 MiB rootless sessions; streamed typing/click; fresh viewer, revoked auth, teardown")


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: signal.raise_signal(signal.SIGINT))
    main()
