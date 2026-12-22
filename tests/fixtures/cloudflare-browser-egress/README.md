# Private Chromium GitHub egress preflight

This is the Cloudflare-only preflight used to verify an approved destination
without granting the browser a direct route to the internet. The only
site peer is `github.com:443`. The untrusted browser sees a local CONNECT
proxy; the private Cloudflare transport copies opaque TLS bytes to the
fixed origin. The browser supplies and validates the origin certificate.
The relay does not terminate site TLS or inspect the login page.

The container starts with `enableInternet: false`. Only the fixed, synthetic
carrier hostname is intercepted. The default Worker handler is 404 and
the fixture has no public route. All relay slots have a byte, time and
connection limit. Host names are not accepted from requests to the cloud
relay. The fixture does not accept passwords or submit the GitHub form.

The private Cloudflare workflow returned
`github-sign-in-page-rendered-and-denied-site-blocked`. Native sandboxed
Chromium loaded the actual GitHub login form, rendered a frame, refused
the deliberately unapproved destination and could not connect directly
to GitHub. The preflight container was destroyed, and the dedicated
Worker returned to disabled. No sign-in was attempted.

The Python source is a text module (use a Wrangler Text rule if deploying
the fixture from source). The control-plane run used these exact Python bytes
inlined in the Worker. This is a single-use acceptance fixture, not the
runtime HIVE binding. Production needs the same policy attached to the
owner-authenticated broker with per-session cleanup and bounded spending.
