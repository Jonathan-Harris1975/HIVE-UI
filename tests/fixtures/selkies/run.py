#!/usr/bin/env python3
"""Local, synthetic-only Chromium/Selkies fixture. Never use real accounts."""
import argparse
import base64
import http.client
import json
import os
from pathlib import Path
import secrets
import select
import shutil
import signal
import socketserver
import ssl
import subprocess
import threading
import time
from urllib.parse import quote

IMAGE = "docker.io/linuxserver/chromium@sha256:9a0ba085234aa7e61d614f4dbe3e2b1be23e3a05160bff7b8eb0b1013436200b"
DOCKER = ("docker", "--host=unix:///var/run/docker.sock")
LOOPBACK = "127.0.0.1"
AUTH_USER = "fixture"
MAX_AGE_SECONDS = 600

# Passed to bash inside the existing container; no proxy to arbitrary targets,
# network grants, or executable content provided by the viewer.
RELAY = r"""
set -e
exec 9<>/dev/tcp/127.0.0.1/3001
cat <&9 &
down=$!
trap 'kill "$down" "${up:-}" 2>/dev/null || true' EXIT
cat >&9 <&0 &
up=$!
wait -n "$down" "$up"
"""

SETTINGS = {
    "CUSTOM_USER": AUTH_USER,
    "DISABLE_IPV6": "true",
    "START_DOCKER": "false",
    "AUTO_GPU": "false",
    "HARDEN_DESKTOP": "true",
    "HARDEN_OPENBOX": "true",
    "PELORUS": "false",
    "SELKIES_COMMAND_ENABLED": "false|locked",
    "SELKIES_MODE": "websockets",
    "SELKIES_ENABLE_DUAL_MODE": "false",
    "SELKIES_ENABLE_SHARING": "false",
    "SELKIES_ENABLE_SHARED": "false",
    "SELKIES_ENABLE_CLIPBOARD": "false|locked",
    "SELKIES_FILE_TRANSFERS": "none",
    "SELKIES_PRINTING_ENABLED": "false",
    "NO_WEBCAM": "true",
    "NO_GAMEPAD": "true",
    "SELKIES_APP_LOGS": "false",
    "SELKIES_FRAME_ANCESTORS": "'none'",
}


def container_args(name, origin):
    html = Path(__file__).with_name("fixture.html").read_text(encoding="utf-8")
    env = {**SETTINGS, "SELKIES_ALLOWED_ORIGINS": origin, "CHROME_CLI": "--kiosk data:text/html," + quote(html, safe="")}
    argv = [
        *DOCKER, "create", "--pull=never", "--name", name, "--network=none",
        "--security-opt=no-new-privileges", "--cap-drop=NET_RAW",
        "--tmpfs=/config:rw,nosuid,nodev,size=256m", "--shm-size=1g",
        "--memory=2g", "--cpus=2", "--pids-limit=512", "--log-driver=none",
        "--env", "PASSWORD",
    ]
    for key, val in env.items():
        argv += ["--env", f"{key}={val}"]
    return [*argv, IMAGE]


def docker(*args, timeout=20):
    return subprocess.check_output([*DOCKER, *args], text=True, timeout=timeout)


def verify_isolation(container):
    config = container["HostConfig"]
    networks = container["NetworkSettings"]["Networks"]
    if (config["NetworkMode"] != "none" or set(networks) != {"none"}
            or config.get("PortBindings") or config.get("PublishAllPorts")
            or config.get("Privileged") or config.get("Binds")
            or config.get("Devices") or config.get("DeviceRequests")
            or config.get("CapAdd")
            or set(config.get("Tmpfs", {})) != {"/config"}
            or any(m["Type"] != "tmpfs" or m["Destination"] != "/config" for m in container["Mounts"])):
        raise RuntimeError("Docker did not provide the expected isolated fixture boundary")


class RelayServer(socketserver.ThreadingTCPServer):
    daemon_threads = True
    permits = threading.BoundedSemaphore(16)


class RelayRequest(socketserver.BaseRequestHandler):
    def handle(self):
        if not self.server.permits.acquire(blocking=False):
            return
        proc = None
        try:
            proc = subprocess.Popen(
                [*DOCKER, "exec", "-i", self.server.container, "bash", "-c", RELAY],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            )
            with proc.stdin, proc.stdout:
                self.request.settimeout(4)
                while True:
                    ready, _, _ = select.select([self.request, proc.stdout], [], [], 30)
                    if not ready:
                        break
                    if self.request in ready:
                        data = self.request.recv(16384)
                        if not data:
                            break
                        # write() may be partial on a pipe. Use a bounded write.
                        os.set_blocking(proc.stdin.fileno(), False)
                        while data:
                            _, writable, _ = select.select([], [proc.stdin], [], 4)
                            if not writable:
                                raise TimeoutError
                            try:
                                data = data[os.write(proc.stdin.fileno(), data):]
                            except BlockingIOError:
                                continue
                    if proc.stdout in ready:
                        data = os.read(proc.stdout.fileno(), 16384)
                        if not data:
                            break
                        self.request.sendall(data)
        except (OSError, subprocess.SubprocessError):
            pass
        finally:
            try:
                if proc is not None:
                    proc.kill()
                    proc.wait(timeout=5)
            finally:
                self.server.permits.release()


def status(port, password=None):
    # Only a fresh local fixture has this temporary self-signed certificate.
    conn = http.client.HTTPSConnection(LOOPBACK, port, context=ssl._create_unverified_context(), timeout=3)
    headers = {"Connection": "close"}
    if password is not None:
        headers["Authorization"] = "Basic " + base64.b64encode(f"{AUTH_USER}:{password}".encode()).decode()
    try:
        conn.request("GET", "/", headers=headers)
        return conn.getresponse().status
    finally:
        conn.close()


def wait_for_auth(port, password):
    end = time.monotonic() + 60
    while time.monotonic() < end:
        try:
            anonymous = status(port)
        except (OSError, http.client.HTTPException):
            time.sleep(1)
            continue
        if anonymous != 401:
            raise RuntimeError(f"Expected unauthenticated 401, received {anonymous}")
        authenticated = status(port, password)
        if authenticated != 200:
            raise RuntimeError(f"Expected authenticated 200, received {authenticated}")
        return
    raise RuntimeError("The isolated Selkies viewer did not start within 60 seconds")


def run(smoke=False, viewer_test=None):
    if not shutil.which(DOCKER[0]):
        raise RuntimeError("Local Linux Docker is required; no container was started")
    # No automatic registry calls. The operator preloads the pinned image.
    docker("image", "inspect", IMAGE)
    ident = "hive-selkies-fixture-" + secrets.token_hex(6)
    password = secrets.token_urlsafe(24)
    with RelayServer((LOOPBACK, 0), RelayRequest) as relay:
        port = relay.server_address[1]
        origin = f"https://{LOOPBACK}:{port}"
        relay.container = ident
        started = False
        worker = None
        try:
            subprocess.run(container_args(ident, origin), check=True, stdout=subprocess.DEVNULL,
                           timeout=30, env={**os.environ, "PASSWORD": password})
            docker("start", ident)
            verify_isolation(json.loads(docker("inspect", ident))[0])
            if docker("exec", ident, "ls", "-1", "/sys/class/net").split() != ["lo"]:
                raise RuntimeError("The fixture has a non-loopback network interface")
            worker = threading.Thread(target=relay.serve_forever, daemon=True)
            worker.start()
            started = True
            wait_for_auth(port, password)
            print("PASS: no container network except loopback; viewer denies anonymous and permits fixture-only auth", flush=True)
            if viewer_test is not None:
                viewer_test(origin, password)
            elif not smoke:
                print(f"{origin}/\nUser: {AUTH_USER}\nOne-time dummy password: {password}\n"
                      f"Use only the built-in fixture. Press Ctrl+C to close, or it closes after {MAX_AGE_SECONDS // 60} minutes.", flush=True)
                threading.Event().wait(MAX_AGE_SECONDS)
        finally:
            if started:
                relay.shutdown()
                worker.join(timeout=5)
            # Remove only this process's randomly named container and its ephemeral state.
            cleanup = subprocess.run([*DOCKER, "rm", "-fv", ident], text=True, capture_output=True, timeout=30)
            if cleanup.returncode and "No such container" not in cleanup.stderr:
                raise RuntimeError(f"Cleanup could not remove {ident}; remove this exact fixture container before continuing")
            gone = subprocess.run([*DOCKER, "container", "inspect", ident], text=True, capture_output=True, timeout=20)
            if gone.returncode == 0 or "No such container" not in gone.stderr:
                raise RuntimeError(f"Could not verify removal of {ident}")
    print("PASS: fixture container removed; viewer closed", flush=True)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--smoke", action="store_true", help="check boundary and auth, then close without printing credentials")
    args = cli.parse_args()
    if not args.smoke and not os.isatty(1):
        cli.error("manual mode requires a terminal; use --smoke for automated receipt")
    signal.signal(signal.SIGTERM, lambda *_: signal.raise_signal(signal.SIGINT))
    try:
        run(smoke=args.smoke)
    except KeyboardInterrupt:
        print("Fixture closed")
    except (OSError, RuntimeError, subprocess.SubprocessError, ValueError) as ex:
        cli.exit(1, f"Fixture failed: {ex}\n")


if __name__ == "__main__":
    main()
