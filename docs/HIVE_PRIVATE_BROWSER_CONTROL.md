# Private browser control in HIVE

## Current evidence (2026-12-20)

The production HIVE backend authenticated using the existing Koyeb secret and
created a blank Free-plan Browserbase session with a 60-second limit, no proxies,
no keep-alive, and logs and recording disabled in the create request. Browserbase
confirmed it closed. The dashboard reported recording disabled and no files.
The API response to Get Session did not attest both privacy flags. This is not
a signed-in browser acceptance result. Tavily Search is a separate feature.

## Live server transport proof (2026-12-20)

A one-off diagnostic from the production HIVE runtime used the existing Koyeb
secret to obtain a Browserbase session with a 60-second limit, no proxies or
keep-alive, and recording, logging, and CAPTCHA solving disabled in the create
request. The session returned the regional control endpoint from the provider's
TLS-authenticated API. The diagnostic pinned that exact WSS origin and connected
server-to-server without opening Live View or disclosing the endpoint URL.

The fresh `about:blank` page blocked HTTP, HTTPS, WebSocket and file requests at
the test page. The diagnostic loaded a fixed offline form, entered only a fake
password, clicked the fixture's button, verified the synthetic success and field
clearing, and checked that a PNG frame was available without storing or returning
it. Browserbase reported release HTTP 200, terminal `COMPLETED`, and zero proxy
bytes. This proves the synthetic transport, not containment of real sites or
access through the HIVE Chat interface. The browser route is still disabled.

## Security contract

The original fixture exercised the real HIVE session verifier. The optional live acceptance panel described below now uses the same fixture through the authenticated Worker.
Each operation requires the original HIVE owner session, exact same origin,
canonical request, and an unexpired, sequence-checked lease. A copied fixture
lease does not grant access from a different HIVE session. The fixture only moves
between two hard-coded public states, under a 60-second absolute deadline. It has
no provider IO; the live acceptance panel is off by default.

The browser provider's Live View URLs are not a HIVE login. Do not embed or
redirect to them. The production design keeps provider credentials, browser
control URLs and extensions server-side; never passes them to the UI, model,
analytics, redirects or logs; and presents only a separate signed-in browser
surface with explicit manual controls. HIVE does not expose a raw CDP relay,
arbitrary URL fetches, automated decisions, shell commands, external account
actions, or credentials in chat. This is separate from production workflows.

## Release checklist

- Bind browser sessions to the authenticated HIVE owner session across the edge
  and backend; enforce origin checks, one owner lease, expiry, logout revocation
  and close. Require non-replayable signed actions and durable lifecycle state;
  the fixture's local map is deliberately not a production authority.
- Use the documented provider server connection only with a short fixed timeout.
  Reconcile uncertain starts by an opaque synthetic reservation before any retry.
  Enforce a durable monthly free-plan and per-session limit across restarts.
- Restrict navigation and all network traffic (including embedded resources and
  sockets), not just the main frame. Use an approved exact destination, no
  downloads, uploads, saved cookies, persistent contexts, or shared links.
- Verify the complete path with a synthetic login fixture first: record and log
  controls, no credentials in chat/model/observability, cancellation, cleanup,
  expired session, and inability of a second session to view or issue keystrokes.
- Only after the above, separately authorise the first real sign-in destination
  and verify the approved data boundary and account/session controls. Do not turn
  on real-account use if any privacy or retention evidence is missing.

Provider references: [Live View](https://docs.browserbase.com/platform/browser/observability/session-live-view),
[navigation policies](https://docs.browserbase.com/platform/browser/security/navigation-policies),
and [per-session recording and logs](https://docs.browserbase.com/account/enterprise/zero-data-retention).

## First supported destination: GitHub

John selected GitHub for the first signed-in release on 2026-12-20 UTC. The
candidate policy starts at https://github.com/login, keeps login manual, and
limits the first post-login version to reading HIVE and HIVE-UI repository and
PR overview pages. It allows only a dedicated first-party asset origin as a
classified subresource. Nothing authorises repository edits, approvals, merges,
downloads, recovery, OAuth grants, model control, or onward navigation.

The precise challenge routes are candidates, not an assertion that GitHub
authentication was proven. GitHub's login and 2FA are provider-controlled;
unsupported challenges or unrecognised requests stop the session. The draft
policy has no production caller yet. Before admitting a real password or 2FA,
the broker must prove enforcement of every browser request and its typed input
path, including separate network enforcement for subresources. Direct GitHub
access is unchanged.

References: [GitHub sign-in](https://github.com/login),
[GitHub 2FA](https://docs.github.com/en/authentication/securing-your-account-with-two-factor-authentication-2fa/accessing-github-using-two-factor-authentication),
and [GitHub's network allowlist reference](https://docs.github.com/en/copilot/reference/copilot-allowlist-reference).

## Live acceptance panel (synthetic only)

Once the approved Worker is deployed and `HIVE_PRIVATE_BROWSER_TEST_ENABLED` is
set to the literal `true` for production, an authenticated HIVE owner on the
ordinary Chat page can select **Start private browser test**. The control is
absent when disabled, with attachments, during streaming, and in file and
redacted analysis. The test shows only two fixed states and accepts no text or
credentials. It does not connect to Browserbase, GitHub, or the model.

One named Durable Object coordinates the first test. An owner can select
**Open test details**, verify a separate HIVE browser session cannot reuse the
test lease, then manually close it or sign out of HIVE to revoke the active
lease. The hard lifetime is at most 60 seconds. Object restart drops the test
state; it is not a production browser-session authority. Do not enable real
credentials or reuse this fixture to simulate production readiness.

Separate read-only provider smoke test: the genuine GitHub sign-in page
rendered with scripts disabled and only GET requests to approved origins and
asset classes, four requests were blocked, and Browserbase confirmed cleanup.
That was not a sign-in and is not exercised by this panel.

The synthetic panel entitlement is explicit and is set only on successful
HIVE UI access-key login. The existing lifecycle flag is unrelated: it is
false in normal logins by design. The deploy does not grant any extra backend,
GitHub or AIMS access. Previously issued sessions need to sign in again to
acquire the synthetic-test entitlement. Normal Chat and credential custody
are unchanged.
