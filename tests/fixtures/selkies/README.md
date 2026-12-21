# Selkies / Chromium: offline acceptance fixture

**This is not a hosted HIVE browser or an authenticated-site test.** It does not change HIVE's public web search, add a UI route, log into any site, or use a provider key. Do not paste credentials or connect the fixture to any network. Chromium images can launch with their own browser sandbox disabled; the offline disposable container is the isolation boundary for this test only.

## Requirements

A local Linux Docker Engine reachable at `/var/run/docker.sock`, Python 3.10+, and a local Chromium-family viewer. No host volumes, Docker socket, devices, capability additions or published ports enter the container. The launcher uses `--network=none`, checks for only the container loopback interface, and forwards only the fixture's TLS port to a randomly chosen **host IPv4 loopback** port via Docker stdio. It turns off Selkies sharing, clipboard, file transfer, and the computer-use interface. The generated password is a throwaway local viewer credential only, not a HIVE or website credential. Container log capture is disabled, `/config` is a tmpfs, and the launcher removes the test container on exit or interruption. Do not use a shared terminal or Docker daemon for the test.

The pinned [LinuxServer Chromium OCI index](https://hub.docker.com/layers/linuxserver/chromium/latest) was published on Docker Hub. Preload it explicitly on a local, non-production runner; the launcher never pulls a different image if the pin is missing.

```sh
docker pull docker.io/linuxserver/chromium@sha256:9a0ba085234aa7e61d614f4dbe3e2b1be23e3a05160bff7b8eb0b1013436200b
python3 tests/fixtures/selkies/run.py --smoke
python3 tests/fixtures/selkies/run.py
```

1. The smoke command must report that the network contains only loopback, anonymous viewer access returned 401, authorised fixture access returned 200, and the container was removed. This is not a render or keyboard test.
2. In manual mode, open only the printed HTTPS address in your local browser. The container creates a fresh, self-signed certificate; accept it only for this exact localhost session, not by weakening global browser TLS settings. Enter the displayed username and dummy password at that origin's prompt. Do not save the password.
3. Check that **HIVE Synthetic Browser Fixture** is streamed. Enter `SYNTHETIC-721` into the dummy input, click **Reveal fixture result**, and check for `SELKIES-FIXTURE-721`. No credential prompt should appear inside the remote browser. Sharing and file transfer should not be available.
4. Press Ctrl+C; the viewer should disconnect and the terminal should confirm container removal. Start again and verify the input is empty, the result is initially collapsed, and the previous viewer credential no longer works. Test only the loopback viewer; do not add external URLs.
5. Without Docker, run `python3 -B -m unittest discover -s tests/fixtures/selkies -p 'test_*.py' -v`. These are safety-contract tests, **not** a substitute for steps 1–4.

The PR workflow also runs an interactive acceptance check: two fresh containers, fixed dummy input through the Selkies viewer, a streamed click result, and no old state or credential accepted by the second session. The browser checks in-memory pixel markers from the offline document and does not retain screenshots or traces. This is not a real-site sign-in test.

Do not add a proxy, public route, HIVE session binding, or allowlisted external sites to this fixture. A separate release needs independently verified browser/host isolation, no public or shareable control path, fail-closed network policy including background traffic, HIVE identity binding and revocation, plus a predictable cost. See [Selkies hardening](https://docs.linuxserver.io/selkies/user-guide/security/) for the upstream controls used here.
