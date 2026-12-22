# HIVE private browser workspace gateway

This code defines the authenticated HIVE ingress. It cannot start a browser
on its own. Do not enable the flag or add a production binding until the
broker, network policy, UI and end-to-end release checks are in place.

- Only the existing HIVE owner session issued after UI access-key verification
  is accepted. Mutations require the exact HIVE `Origin`. The authentication
  cookie, bearer token, URL and public request headers are never copied to the
  browser service. There are no shared viewer URLs.
- The Worker-to-Worker binding receives a domain-separated HMAC of the
  authenticated session ID and its expiry. This is a private identifier,
  not an independent viewer credential. Keep the broker unrouted. Configure
  a named Worker entrypoint; the broker's default HTTP handler must deny.
- The browser API accepts only the enumerated mouse, scroll, key and text
  input. It does not accept a URL, a script, file transfer or a raw Chromium
  command. The broker is responsible for serialising input, preventing replay
  after interrupted actions, rate and duration limits, and refusing direct
  control APIs. The gateway relays a strictly bounded, non-cacheable PNG only.
- Ordinary close is distinct from logout. Logout requests a `/revoke` for the
  existing session and reports closure only after the broker confirms it.
  The broker must retire the old handle until its absolute expiry and deny
  subsequent access, even if the old HIVE cookie is replayed. It must use a
  durable deadline and independently destroy expired sessions. No recording,
  password or cookie storage survives the browser process.

## Private binding protocol

The gateway passes a fresh, fixed URL at `https://browser-workspace.internal`
with `x-hive-workspace-owner` and `x-hive-workspace-expires`. The broker must
validate both and the operation, and authorise every call against its lease.

- GET `/status`: 204 available.
- POST `/open`, POST `/input`, POST `/close`, POST `/revoke`: 204 acknowledged.
- GET `/frame`: 200 `image/png` within the gateway byte limit.
- 404 closed or revoked; 409 busy. Other responses fail closed.
- All input and frame contents are unlogged, ephemeral and inaccessible to chat.

## Release checks

1. Confirm named binding access only and no vendor viewer link.
2. Use Chromium with the sandbox enabled and a fresh disposable profile.
3. Validate destination restrictions for navigation and all background traffic,
   including WebSockets. Denied requests, redirects and IP targets must never be
   allowed by default. Preserve browser TLS to the approved site.
4. Verify signed-out and cross-origin rejection, two different owner sessions,
   exact playback of a dummy login on Android and affirmative lease destruction
   at logout or timeout. Verify the prior handle can no longer reconnect.
5. Verify limits and rollback before enabling genuine credentials. No account
   can be released merely because the gateway's tests pass.

A private Cloudflare Worker reached GitHub on TCP port 443 without credentials
or sending application data. This proves fixed-destination reachability only;
it is not a completed TLS relay or a validated site allowlist.
