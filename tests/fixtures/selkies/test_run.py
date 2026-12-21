import copy
from contextlib import closing
from pathlib import Path
import select
import shutil
import socket
import subprocess
import threading
import unittest
from unittest.mock import patch
from urllib.parse import unquote

import run

SAFE_CONTAINER = {
    "HostConfig": {"NetworkMode": "none", "Tmpfs": {"/config": "rw,nosuid,nodev"}, "PortBindings": {}},
    "NetworkSettings": {"Networks": {"none": {}}},
    "Mounts": [{"Type": "tmpfs", "Destination": "/config"}],
}


class FixtureTest(unittest.TestCase):
    def test_cli_uses_preloaded_digest_no_network_no_real_data(self):
        args = run.container_args("dummy", "https://127.0.0.1:65432")
        self.assertIn("--network=none", args)
        self.assertIn("--pull=never", args)
        self.assertIn("--log-driver=none", args)
        self.assertIn("--tmpfs=/config:rw,nosuid,nodev,size=256m", args)
        self.assertRegex(args[-1], r"^docker\.io/linuxserver/chromium@sha256:[0-9a-f]{64}$")
        self.assertFalse({"-p", "--publish", "--privileged", "--mount", "-v", "--volume"} & set(args))
        for value in ("PELORUS=false", "START_DOCKER=false", "SELKIES_ENABLE_SHARED=false",
                      "SELKIES_ENABLE_SHARING=false", "SELKIES_FILE_TRANSFERS=none",
                      "SELKIES_ENABLE_CLIPBOARD=false|locked", "SELKIES_MODE=websockets",
                      "SELKIES_ALLOWED_ORIGINS=https://127.0.0.1:65432"):
            self.assertIn(value, args)
        page = next(a.split("data:text/html,", 1)[1] for a in args if a.startswith("CHROME_CLI="))
        self.assertEqual(unquote(page), Path(__file__).with_name("fixture.html").read_text(encoding="utf-8"))
        self.assertNotIn("://", unquote(page))
        self.assertIn("default-src 'none'", unquote(page))
        self.assertIn("SELKIES-FIXTURE-721", unquote(page))

    def test_container_network_and_storage_must_be_isolated(self):
        run.verify_isolation(SAFE_CONTAINER)
        for key, unsafe in {
            "NetworkMode": "bridge", "PublishAllPorts": True,
            "PortBindings": {"3001/tcp": [{"HostIp": "0.0.0.0"}]},
            "Binds": ["/:/host"], "Privileged": True, "CapAdd": ["NET_ADMIN"],
            "Devices": [{"PathOnHost": "/dev/dri"}], "DeviceRequests": [{}],
            "Tmpfs": {"/tmp": "rw"},
        }.items():
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                unsafe_config = copy.deepcopy(SAFE_CONTAINER)
                unsafe_config["HostConfig"][key] = unsafe
                run.verify_isolation(unsafe_config)
        with self.assertRaises(RuntimeError):
            run.verify_isolation({**SAFE_CONTAINER, "NetworkSettings": {"Networks": {"bridge": {}}}})
        with self.assertRaises(RuntimeError):
            run.verify_isolation({**SAFE_CONTAINER, "Mounts": [{"Type": "bind", "Destination": "/tmp"}]})

    def test_viewer_authentication_is_a_required_health_gate(self):
        with patch.object(run, "status", side_effect=[401, 200]) as status:
            run.wait_for_auth(65432, "fixture-only")
            self.assertEqual(status.call_args_list, [unittest.mock.call(65432), unittest.mock.call(65432, "fixture-only")])
        for statuses in ([200], [401, 403], [302]):
            with self.subTest(statuses=statuses), patch.object(run, "status", side_effect=statuses), self.assertRaises(RuntimeError):
                run.wait_for_auth(65432, "fixture-only")

    @unittest.skipUnless(shutil.which("bash"), "Bash required for the fixture relay")
    def test_relay_moves_only_synthetic_bytes_on_loopback(self):
        with closing(socket.socket()) as endpoint:
            endpoint.bind(("127.0.0.1", 0))
            endpoint.listen(1)
            endpoint.settimeout(4)
            received = []

            def loopback_peer():
                client, _ = endpoint.accept()
                with client:
                    client.settimeout(4)
                    received.append(client.recv(64))
                    client.sendall(b"fixture-pong")

            worker = threading.Thread(target=loopback_peer, daemon=True)
            worker.start()
            port = endpoint.getsockname()[1]
            relay_script = run.RELAY.replace("/3001", f"/{port}")
            relay = subprocess.Popen(["bash", "-c", relay_script], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            with relay.stdin, relay.stdout:
                try:
                    relay.stdin.write(b"fixture-ping")
                    relay.stdin.flush()
                    self.assertTrue(select.select([relay.stdout], [], [], 4)[0])
                    self.assertEqual(relay.stdout.read(len(b"fixture-pong")), b"fixture-pong")
                    relay.stdin.close()
                    self.assertEqual(relay.wait(timeout=4), 0)
                finally:
                    if relay.poll() is None:
                        relay.kill()
                        relay.wait(timeout=4)
            worker.join(timeout=4)
            self.assertEqual(received, [b"fixture-ping"])

    def test_no_silent_docker_or_registry_fallback(self):
        with patch.object(run.shutil, "which", return_value=None), patch.object(run, "docker") as docker:
            with self.assertRaisesRegex(RuntimeError, "Local Linux Docker is required"):
                run.run(smoke=True)
            docker.assert_not_called()


if __name__ == "__main__":
    unittest.main()
