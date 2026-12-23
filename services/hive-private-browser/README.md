# HIVE private GitHub browser

This service admits one owner browser at a time, for up to five minutes
and eight starts per UTC day. Its default Worker entrypoint denies all
requests. HIVE binds to `PrivateBrowserBinding`; never give this service
a custom domain, public Worker route, previews, SSH or payload logging.

Only the exact GitHub login origin and the two explicit asset hosts
are routed. The container has no direct internet. The browser talks to
a loopback CONNECT proxy; the private Cloudflare transport carries opaque
TLS bytes to GitHub without decrypting or recording them. Chromium is
unprivileged, verifies its renderer sandbox before going online, uses
a disposable browser context, and denies downloads and the file chooser.

The main HIVE deployment uses its existing single-owner access key.
The feature's flag grants access only to a signed session that actually
passed that key check. It does not change general HIVE roles, GitHub
review privileges or the meaning of the existing owner bit. Do not use
the single-owner flag on an installation with a shared access key.

## Acceptance and release

A private Cloudflare run verified opening the real GitHub login page,
getting a raster frame, denying a different handle, confirming container
destruction and rejecting reuse after revocation. The separate egress
preflight also denied a destination outside GitHub and direct networking.
Neither run entered or sent credentials.

The checked-in runtime is off. The isolated Cloudflare deployment was
tested using the same Python source inlined in its Worker module with
both live and test gates opened only for the private Workflow, then
returned to off. Before production cutover, inspect the exact HIVE
deployment and the named runtime binding; confirm the runtime stays
unrouted and observability is disabled. Enable only the runtime gate,
never the smoke gate. Verify signed-out rejection and a signed-in owner
launch, then close and confirm teardown. For rollback turn the runtime
flag off and close any outstanding session before reporting availability.

This covers a GitHub-only browser. Other websites and third-party sign-in
providers are unavailable unless reviewed and explicitly added. A real
GitHub login, passkey or MFA flow requires the owner to complete it; the
service does not store or input the owner's credentials for them.


### Address bar and bookmarks

Private navigation accepts a canonical HTTPS URL on `github.com` only.
The gateway and Chromium runner both verify that origin before navigation;
other sites are still denied by the private transport. A public HTTPS URL
can be opened in the device's normal browser instead, with no remote-session
cookies or credentials transferred. The device link uses no referrer or
opener access. Saved addresses stay on that device, without query strings
or fragments. The viewer doesn't save passwords or cookies.


## Public HTTPS mode

Public HTTPS uses a second, private, short-lived Container for network access.
The Chromium container still starts with `enableInternet:false`; its
only outbound application path is the authenticated relay. The egress
container does not run Chromium or receive decrypted site traffic. It
accepts only a validated public domain on port 443, rejects IP literals
and internal names, rejects mixed DNS results with any non-public IPv4
address, and connects to a validated address without resolving it again.
Chromium checks the site's certificate end to end. Local and private IPs,
plain HTTP, non-default ports and IPv6-only sites are intentionally
unsupported.

Both instances are subject to the owner lease, use time and byte limits,
have logging disabled and no public Worker routes, and must be destroyed
before the session can be marked closed. Only the existing HIVE owner
binding can open or control the browser. The website-facing relay is a
registered internal carrier and requires a lease secret, kept out of the
Chromium child process and viewer. Bookmarks are still device-local.

Both the runtime's `BROWSER_PUBLIC_HTTPS` flag and HIVE's
`HIVE_PRIVATE_BROWSER_PUBLIC_HTTPS` flag are required. The UI also
requires a successful live runtime capability response. The previous
GitHub-only path remains available when broad access is off.

The public HTTPS runtime uses the separate `hive-public-browser-runtime` Worker. The preceding GitHub-only Worker remains available for rollback. The new Worker is pre-staged without routes; the protected HIVE binding change is the only cutover. A private Cloudflare run exercised the actual runtime from an authenticated owner lease: two independent public origins loaded, local navigation and a second owner were denied, the frame was returned, and revocation prevented reunlock. Both Containers shut down. No credentials were entered.

### Lifecycle recovery

Public HTTPS leases retain only a cryptographic digest of the temporary
relay token plus the original deadline. A restarted Durable Object restores
its inactivity timeout for a valid current lease, rejects an old or
mismatched token, and tears down an expired runtime. The process timeout is
calculated from the remaining original lease; neither relaunch nor
inactivity recovery extends the five-minute absolute limit or the daily
start allowance. A content-free failure class is returned only through the
owner gateway (no destination, body, cookies or credentials in diagnostics).
The ordinary close and logout path still destroys both containers.

Run `npm run test:browser-runtime` for the offline lifecycle and public-DNS
regressions. Production acceptance additionally requires a real owner
session to navigate more than one public HTTPS origin after cold start,
remain usable while reading, and revoke the session with both containers
gone. Do not claim success based solely on offline tests.

### Autonomous public website tasks

A fresh owner-only browser can now be linked to HIVE Chat for a bounded
multi-step public research task. Start with **Start an autonomous browser
task**, select **Link Chat**, then enter a public HTTPS start URL and task.
The owner explicitly consents to the normal HIVE Chat model receiving
public page text. The model provider can retain that public text; this is
not the restricted ZDR analysis route.

The task can observe bounded visible text and labelled links, follow
validated same-origin public document links, use eligible same-origin GET
search forms, and expand native disclosure sections automatically. Other
eligible buttons require a separate, exact owner approval in the browser;
the model does not receive the approval ticket. The runtime binds every
action to the observed document and a single-use, short-lived handle.
Uncertain operations stop instead of replaying; owner cancellation stops
the loop and relinquishes control. No model-selected script, coordinates,
credential entry, arbitrary URLs, non-GET form submission, file transfer
or sensitive account operation is admitted.

Manual interaction, login screens, CAPTCHA/verification, protected
destinations, a private scope, invalid or sensitive observations, exhausted
budget and changed targets stop autonomous processing. Sign-in is completed
by the owner in the private viewer. Signed-in/private context is never automatically forwarded to the ordinary
model. After manual sign-in, select **Continue with reviewed page context**
in linked Chat. The same lease and cumulative six-step budget remain in
force. Each bounded page observation stays in the viewer until the owner
edits and approves the exact redacted text and retained labels. Ordinary
eligible links can then run within that scope. Non-sensitive field
insertions, like ordinary button clicks, require distinct owner approval
and are never submitted automatically. On expiry, stale approvals and
the old task cannot resume or replay. An authenticated agent operating
on unredacted private data is not enabled.

The five-minute owner lease and eight-start UTC-day budget are unchanged;
each task has at most six observed steps and a four-minute client deadline.
There is no new paid provider, storage, browser route or production
publishing integration. Both `BROWSER_AGENT_ENABLED=on` in the private
runtime and `HIVE_PRIVATE_BROWSER_AGENT=true` in the owner gateway are
required; the runtime's checked-in default is off. Disable the runtime
flag to roll back the autonomous task feature while preserving manual
browsing. The ordinary browser remains usable independent of agent status.
