# HIVE private browser: production release requirements

This is a private, operator-controlled browser for user-approved sites. It is
not a chat model tool, an unattended automation system, or a production
publishing dependency. Public Tavily search and the existing simulation stay
separate. A successful provider smoke test or a green local test is not a release.

## Target deployment

Use the existing Workers Paid account as the control plane, and a **separate**
ephemeral browser container with public internet disabled and explicit approved
outbound connections. Keep private-file processing on separate infrastructure.
Do not embed a provider control URL, expose CDP, run a shared desktop, or use
sign-in state copied from a normal browser. Discard the browser profile when
the operator closes the browser or the lease expires. Credentials and page
content are never sent to a model or chat history.

The HIVE gateway authenticates the original HIVE session and owns one
expiring lease. The user sees an owner-only control surface for the remote
browser. Do not serve a destination's HTML or scripts on HIVE's origin.
The browser process must not receive HIVE or platform credentials. Keep
provider diagnostics and application observability content-free, including
login form bodies, cookies, rendered frames and keystrokes. Where HTTPS
egress is intercepted, the intercepting runtime can see request data; do not
claim that the connection is opaque to this infrastructure.

## Evidence required before enabling a live browser

- Capacity and spend: supported private container, tested cold start,
  a durable usage ceiling independent of UI reloads, watchdog for failed
  close, and verified headroom against the existing plan. A provider's
  included allowance is not an overage cap.
- Custody: a different signed-in session, an unauthenticated request, or a
  copied session reference cannot view or control the browser. Close,
  sign-out, expiry, crash, and deployment restart revoke access and
  terminate the remote browser; demonstrate provider-side termination.
- Egress: deny by default before the browser starts. Verify the exact deployed
  network path for navigation, subresources, redirects, WebSockets, service
  workers, and private-network destinations against controlled fixtures.
  Never expose an open or arbitrary URL proxy. A newly approved site adds
  an explicit destination configuration, not a browser-wide exception.
- Data boundary: no password manager sync, persistent cookies, recording,
  credential-bearing logs, downloads/uploads or shared sessions at launch.
  Verify retention and access to the display and input with canary data.
- User acceptance: start a fresh browser from HIVE, follow the destination's
  legitimate sign-in challenge yourself, use an approved site, close the
  browser, and verify that the next launch is signed out. Do not bypass a
  destination's controls or use the user's passwords in tests.

The HTTPS forwarder in this change is only one part of that boundary.
Its unit tests do not attest container networking, storage, ownership, or live
sign-in. There is deliberately no worker route or deployment configuration
for the new service in this change.
