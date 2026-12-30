# Historical private browser fixture tests in HIVE

This page records the earlier synthetic fixture only, not current production availability. The live private browser has a separate authenticated workspace and agent controls; its availability depends on the current deployed gateway and broker. Public web search remains a separate feature. See [workspace gateway](HIVE_PRIVATE_BROWSER_WORKSPACE.md) for the boundary and current source for route contracts. Do not infer live readiness from fixture results.

## HIVE Chat simulation

The optional Chat panel exercises HIVE's owner session and the Worker. It moves
between two fixed fixture states only. It opens no site, sends nothing to the chat
model, and accepts no external addresses, text or credentials.

The panel is off by default. When the approved Worker is deployed and
`HIVE_PRIVATE_BROWSER_TEST_ENABLED` is explicitly set to `true`, an entitled HIVE
owner can select **Start private browser test** in ordinary Chat. The control is
absent when disabled, with attachments, during streaming, and in file and
redacted analysis. The entitlement is issued only on successful HIVE UI access-key
login; previously issued sessions may need to sign in again. This grants no
additional backend or external account access.

A named Durable Object coordinates the simulation. Each action requires the
original HIVE owner session, exact origin and a valid, sequence-checked lease.
Confirm a different HIVE session cannot reuse the lease, then close the fixture
or sign out to revoke it. The maximum lifetime is 60 seconds. An object restart
drops its state. This is not a production browser-session authority.

## Local Chromium/Selkies fixture

The [offline Selkies runbook](../tests/fixtures/selkies/README.md) exercises
rendering and manual input separately from HIVE Chat. It uses a throwaway
loopback viewer and a fixed synthetic page with no external network. Running
it does not enable a live browser in HIVE.

## Before real sign-in can be considered

- Verify the isolated browser and its network restrictions with a local synthetic
  page only. Use no real credentials, external pages or production traffic.
- Require the current HIVE owner session for page access and stream control.
  Do not expose share links, a raw control port, debugging access or a direct
  origin that bypasses HIVE. Verify logout, expiry and teardown separately.
- Enforce a deny-by-default network boundary independently of browser navigation
  settings, including background requests and WebSockets. No browser data,
  recordings, shared clipboard or file transfers should survive the session.
- Use a fresh profile and short absolute lifetime. Keep input and output out of
  Chat, model calls, production workflows and logs. Verify Android controls and
  unauthorised access denial before proposing any real login.
- Separately approve the first real destination and verify the hosting, cost and
  data boundary before activation. A successful synthetic test does not enable
  or validate sign-in to a real account.
