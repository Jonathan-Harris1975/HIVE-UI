import contextlib
import io
import json
import os
import unittest
import urllib.error
from unittest.mock import MagicMock, patch

import ops_notify


class OpsNotifyHTTPErrorTests(unittest.TestCase):
    def test_http_error_logs_status_without_echoing_response_or_token(self):
        test_url = "https://example.com/events"
        test_token = "fake-unit-token"
        environment = dict(
            zip(
                ("OPS_ALERT_WEBHOOK_URL", "OPS_ALERT_WEBHOOK_TOKEN"),
                (test_url, test_token),
            )
        )

        for status in (400, 403, 404, 500, 503):
            with self.subTest(status=status):
                error = urllib.error.HTTPError(
                    test_url,
                    status,
                    "private response detail",
                    {},
                    None,
                )
                authorization_headers = []

                def fail_with_http_error(request, *args, **kwargs):
                    authorization_headers.append(
                        request.get_header("Authorization")
                    )
                    raise error

                with (
                    patch.dict(os.environ, environment),
                    patch(
                        "ops_notify.urllib.request.urlopen",
                        side_effect=fail_with_http_error,
                    ),
                    contextlib.redirect_stderr(io.StringIO()) as stderr,
                ):
                    self.assertFalse(
                        ops_notify.send_event({"event_id": "test-event"})
                    )

                self.assertEqual(authorization_headers, [f"Bearer {test_token}"])
                self.assertEqual(
                    stderr.getvalue().strip(),
                    f"Operational event delivery failed: HTTP {status}",
                )
                self.assertNotIn("private response detail", stderr.getvalue())
                self.assertNotIn(test_token, stderr.getvalue())



class OpsNotifyCliExitTests(unittest.TestCase):
    def _run_main(self, *, delivered=None, error=None, missing=False):
        argv = ["ops_notify", "--service", "test", "--event-type", "test",
                "--title", "test", "--summary", "test"]
        clean = ["", ""] if missing else ["https://ops.example/events", "test-token"]
        with patch.object(ops_notify.sys, "argv", argv), \
                patch("ops_notify._clean", side_effect=clean), \
                patch("ops_notify.urllib.request.urlopen", return_value=delivered, side_effect=error):
            return ops_notify.main()

    def test_cli_successful_delivery_exits_zero(self):
        class Response:
            status = 202
            def __enter__(self):
                return self
            def __exit__(self, *_args):
                pass
        self.assertEqual(self._run_main(delivered=Response()), 0)

    def test_cli_http_failure_exits_nonzero(self):
        error = urllib.error.HTTPError(
            "https://ops.example/events", 503, "private response detail", {}, None
        )
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(self._run_main(error=error), 1)

    def test_cli_missing_configuration_exits_nonzero(self):
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(self._run_main(missing=True), 1)



class SageRepositoryPublisherTests(unittest.TestCase):
    SERVICE = "HIVE-UI"
    def event(self, **changes):
        return {
            "event_id": f"github:Jonathan-Harris1975/{self.SERVICE}:11:1",
            "source": "github_actions", "service": self.SERVICE,
            "event_type": "ci_failed", "severity": "critical",
            "title": "private provider text", "summary": "private details",
            "release_id": "a" * 40, "url": "https://example.com/private?token=secret",
            "details": {"raw": "private", "serviceReference": "do-not-send"}, **changes,
        }

    def send(self, event, *, status=202, receipt=None, raw=None, extra_env=None, error=None):
        opener = MagicMock()
        response = opener.open.return_value.__enter__.return_value
        response.status = status
        response.read.return_value = raw if raw is not None else json.dumps(receipt if receipt is not None else {
            "ok": True, "accepted": True, "persisted": True,
            "event": {"event_id": event["event_id"]},
        }).encode()
        if error is not None:
            opener.open.side_effect = error
        env = {"OPS_EVENT_GITHUB_SAGE_ENABLED": "true", "OPS_EVENT_GITHUB_TOKEN": "g" * 43,
               "OPS_ALERT_WEBHOOK_URL": "https://legacy.example/events", "OPS_ALERT_WEBHOOK_TOKEN": "legacy-token",
               "GITHUB_RUN_ID": "11", "GITHUB_RUN_ATTEMPT": "1"}
        env.update(extra_env or {})
        with patch.dict(os.environ, env, clear=True), patch("ops_notify.urllib.request.build_opener", return_value=opener) as build, patch("ops_notify.urllib.request.urlopen") as legacy:
            result = ops_notify.send_event(event)
            legacy.assert_not_called()
        return result, opener, build

    def test_sage_fixed_endpoint_exact_identity_and_bounded_projection(self):
        result, opener, build = self.send(self.event())
        self.assertTrue(result)
        self.assertIsInstance(build.call_args.args[0], ops_notify._NoRedirect)
        request = opener.open.call_args.args[0]
        self.assertEqual(request.full_url, "https://sage.jonathan-harris.online/v1/ops/events")
        self.assertEqual(request.get_header("Authorization"), "Bearer " + "g" * 43)
        payload = json.loads(request.data)
        self.assertEqual(payload["event_id"], self.event()["event_id"])
        self.assertEqual(payload["service"], self.SERVICE)
        self.assertEqual(payload["url"], f"https://github.com/Jonathan-Harris1975/{self.SERVICE}/actions/runs/11")
        self.assertEqual(payload["status"], "failed")
        self.assertNotIn("private", request.data.decode())
        self.assertNotIn("legacy-token", request.data.decode())
        self.assertNotIn("do-not-send", request.data.decode())
        opener.open.assert_called_once()

    def test_only_exact_durable_202_is_success(self):
        good = {"ok": True, "accepted": True, "persisted": True, "event": {"event_id": self.event()["event_id"]}}
        for status, receipt, raw in [
            (200, good, None), (202, {**good, "persisted": False}, None),
            (202, {**good, "accepted": 1}, None), (202, {**good, "event": {"event_id": "other"}}, None),
            (202, good, b"not JSON"), (202, good, b"x" * 8193),
        ]:
            with self.subTest(status=status, receipt=receipt):
                result, opener, _ = self.send(self.event(), status=status, receipt=receipt, raw=raw)
                self.assertFalse(result)
                opener.open.assert_called_once()

    def test_foreign_scope_or_missing_key_is_held_without_transport(self):
        for event, env in [(self.event(service="AIMS"), {}), (self.event(source="aims_runtime"), {}),
                           (self.event(event_id="github:Jonathan-Harris1975/MAST:11:1"), {}),
                           (self.event(event_type="arbitrary_repair"), {}),
                           (self.event(), {"OPS_EVENT_GITHUB_TOKEN": ""})]:
            with self.subTest(event=event, env=env):
                result, opener, build = self.send(event, extra_env=env)
                self.assertFalse(result)
                build.assert_not_called()
                opener.open.assert_not_called()

    def test_redirects_and_ambiguous_transport_never_retried(self):
        self.assertIsNone(ops_notify._NoRedirect().redirect_request(None, None, 302, None, {}, "https://other.example"))
        result, opener, _ = self.send(self.event(), error=urllib.error.URLError("private-error"))
        self.assertFalse(result)
        opener.open.assert_called_once()


if __name__ == "__main__":
    unittest.main()
