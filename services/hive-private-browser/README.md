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
