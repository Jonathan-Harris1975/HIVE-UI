"""Drive two non-networked fixtures from a throwaway loopback viewer."""
import json
from pathlib import Path
import signal
import socket
import subprocess
from urllib.parse import urlsplit

import run


def main():
    first = None

    def view(origin, password):
        nonlocal first
        port = urlsplit(origin).port
        if first is not None and run.status(port, first[1]) != 401:
            raise RuntimeError("The replacement fixture accepted the previous dummy credential")
        subprocess.run(
            ["node", str(Path(__file__).with_name("viewer-e2e.mjs"))],
            input=json.dumps({"origin": origin, "password": password, "fresh": first is not None}),
            text=True, timeout=90, check=True,
        )
        first = (port, password)

    run.run(smoke=True, viewer_test=view)
    with socket.socket() as probe:
        probe.settimeout(2)
        if probe.connect_ex(("127.0.0.1", first[0])) == 0:
            raise RuntimeError("Closed fixture viewer still accepts a connection")
    run.run(smoke=True, viewer_test=view)
    print("PASS: replacement renders empty and collapsed; previous dummy credential rejected", flush=True)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: signal.raise_signal(signal.SIGINT))
    main()
