> **Document status:** Production reference  
> **Last reviewed:** 20 September 2026  
> **Operational authority:** Current repository README, SECURITY policy and operations guide.

# HIVE-UI Cloudflare Worker production checklist

## 1. Project configuration

Use the `HIVE-UI` GitHub repository.

```text
Framework preset: Vite
Build command: npm run build
Build output directory: dist
Root directory: /
Node.js: 24.22.1
npm: Workers Builds default; GitHub CI pins 10.9.9
```

The repository pins Node 24.22.1 in `.node-version`, `package.json` and the lockfile root. This is preinstalled in the [Cloudflare Workers build image](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/). The production build of HIVE-UI `2e9dd53` failed selecting Node 26.14.0 before dependency installation; do not raise the Node major cap until a staging Workers build succeeds on the proposed exact version. Workers uses its default npm selection (documented as 10.9.2 at the fix); GitHub CI explicitly pins npm 10.9.9. Both install from the same locked dependency tree, which rejects non-public registry URLs. Do not override the repository Node pin in Cloudflare. Confirm the live Worker deployment separately; a GitHub CI release attestation does not establish that Cloudflare deployed the commit.

## 2. Cloudflare Worker variables and secrets

Add these under **Settings → Variables and Secrets** for the Production environment:

```text
HIVE_SAGE_INGRESS_ENABLED     variable: true only after private route acceptance
HIVE_SAGE_INGRESS_TOKEN       secret: dedicated SAGE ingress credential
HIVE_SAGE_WAKE_TOKEN          secret: distinct wake-only credential
AIMS_API_BASE_URL             variable: legacy AIMS origin during staging only
AIMS_SAGE_INGRESS_ENABLED     variable: unset/false until private ingress acceptance, then true
AIMS_SAGE                     service binding: aims-sage
AIMS_HIVE_UI_SAGE_BINDING_TOKEN secret: distinct server-only HIVE-UI AIMS ingress authority
HIVE_UI_SESSION_TTL_SECONDS   variable: 43200
HIVE_UI_IDLE_TIMEOUT_SECONDS  variable: 1800
HIVE_SAGE_WAKE_ENABLED        variable: true only after scoped wake acceptance
HIVE_SAGE_INGRESS_TOKEN       secret: SAGE route-less caller credential
HIVE_SAGE_WAKE_TOKEN          secret: separate wake-only bearer
HIVE_COMMS_ACTOR              variable: hive-owner
HIVE_COMMS_ROLE               variable: admin
HIVE_COMMS_URL                variable: https://chat.jonathan-harris.online/console/
HIVE_ADMIN_TOKEN              secret: matches HIVE ADMIN_BEARER_TOKEN
HIVE_UI_ACCESS_KEY            secret: separate high-entropy UI access key
HIVE_UI_SESSION_SECRET        required secret: independent session-signing key
HIVE_GITHUB_RISK_APPROVALS_ENABLED variable: keep false until owner acceptance below
HIVE_GITHUB_OWNER_LOGIN        variable: exact owner login allowed to review governed PRs
HIVE_GITHUB_OAUTH_CLIENT_ID    variable: OAuth App client ID (public-repository scope only)
HIVE_GITHUB_OAUTH_CLIENT_SECRET secret: OAuth App client secret
HIVE_COMMS_HANDOFF_SECRET     required secret: independent HIVE handoff-signing key
TEXTBEE_WEBHOOK_SECRET        secret: TextBee webhook signing secret (20+ characters)
AIMS_ADMIN_TOKEN              secret: matches AIMS `AIMS_API_KEY`
```

Recommended absolute session TTL and inactivity timeout:

```text
HIVE_UI_SESSION_TTL_SECONDS=43200
HIVE_UI_IDLE_TIMEOUT_SECONDS=1800
```

The absolute session TTL supports 900 to 86400 seconds. Idle timeout supports 300 to 7200 seconds. Rotating `HIVE_UI_ACCESS_KEY` does not invalidate existing sessions because session and handoff signing use independent mandatory secrets. Missing dedicated signing secrets fail closed rather than falling back to the access key.

The GitHub high-risk review queue is independently disabled in the HIVE backend (`GITHUB_RISK_APPROVALS_ENABLED=false`) and in the Worker (`HIVE_GITHUB_RISK_APPROVALS_ENABLED=false`). Do not enable either flag until the non-production end-to-end acceptance in `OPS_ACTION_BOUNDARY.md` passes. Register the OAuth App callback as `https://<HIVE-UI-host>/api/auth/github/callback`; the app requests only `public_repo`. The OAuth client secret belongs only in Cloudflare Worker secrets. The OAuth token is held in an AES-GCM-encrypted, host-only, HTTP-only cookie in the browser that connected it, is never exposed to JavaScript or logs, and is not stored by HIVE. A valid same-origin HIVE login remains required to use it.

Keep HIVE availability and sleep controlled by the governed MAST lifecycle process, not by the UI. Stage and prove the SAGE wake-only route separately from the private application ingress. Leave current runtime and origin unchanged until acceptance; no pause from this deployment checklist. The browser sends one durable wake intent after validating the access key and then polls application readiness. AIMS remains independently live.

Configure Preview values separately only when preview deployments need working backend access. Do not expose production credentials to untrusted branch previews.

Never configure any runtime secret with a `VITE_` prefix.

### TextBee KDP OTP callback

Configure a TextBee webhook with the public HTTPS delivery URL
`https://hive.jonathan-harris.online/webhooks/textbee/kdp-otp`, event
`MESSAGE_RECEIVED`, and a signing secret of at least 20 characters. Store that
same signing secret in the production Worker as `TEXTBEE_WEBHOOK_SECRET`.
`AIMS_ADMIN_TOKEN` must match the AIMS `AIMS_API_KEY`. With
`AIMS_SAGE_INGRESS_ENABLED=true`, the Worker uses the route-less `AIMS_SAGE`
service binding and its distinct `AIMS_HIVE_UI_SAGE_BINDING_TOKEN`; no direct
origin fallback is permitted. Unset/false is the legacy HTTPS staging mode. The Worker
verifies `X-Signature` against the unmodified body before forwarding the event
to AIMS. A `MESSAGE_RECEIVED` delivery is acknowledged only if AIMS confirms it
was accepted. For a 503, check the response `code` in the TextBee delivery log
or the `kdp_otp_forward_failure` event in Worker observability. A
`sender_not_allowed` result means the configured `KDP_OTP_ALLOWED_SENDERS`
does not match the SMS sender. A `no_active_challenge` or `challenge_expired`
result points to delivery timing or the AIMS instance handling the callback.
An `aims_kdp_forward_unauthorized` result points to the gateway's AIMS
authentication. These diagnostics never contain SMS content, codes or secrets.

### Required Durable Object binding and live SQLite export

`LOGIN_RATE_LIMITER` is not an environment variable. It is a required Durable Object namespace and must remain configured in `wrangler.toml` as:

```toml
[[durable_objects.bindings]]
name = "LOGIN_RATE_LIMITER"
class_name = "LoginRateLimiter"

[exports.LoginRateLimiter]
type = "durable-object"
storage = "sqlite"
```

The limiter stores per-client failed-login state (`failures` and `resetAt`) in Durable Object storage. Five failed attempts within the fixed 10-minute window block login until the original window expires. If the binding or Durable Object path is unavailable, the Worker deliberately fails login closed with HTTP 503 (`login_rate_limiter_unavailable`). Do not deploy a fallback that bypasses this control.

After changing Worker bindings or exports, deploy through Wrangler/CI and confirm the exact existing namespaces are retained before testing authentication.

## 3. HIVE backend alignment

Confirm Koyeb uses the matching backend token:

```text
ADMIN_BEARER_TOKEN={{ secret.Hive_API_KEY }}
```

`HIVE_ADMIN_TOKEN` in Cloudflare must contain the resolved token value, not Koyeb's `{{ secret... }}` template.

The Cloudflare Worker gateway calls Koyeb server-to-server. The browser does not need direct Koyeb access during normal production use.

## 4. Production gates before deployment

Privileged Ops actions remain server-denied until the HIVE backend has individual operator identity, exact-revision expiring approvals, durable idempotency and correlated repair results. Follow [`OPS_ACTION_BOUNDARY.md`](OPS_ACTION_BOUNDARY.md) for the backend contract, Cloudflare checks and non-production verification steps. Do not grant the shared UI access key approval authority.

Run:

```bash
npm ci --no-audit --no-fund
npm run check
npm run check:bundle-budget
npm audit --audit-level=high
```

Expected results:

- lockfile registry verification passes;
- browser source secret scan passes;
- signed-session and communications-handoff security tests pass;
- browser and Worker gateway TypeScript checks pass;
- ESLint passes;
- Vite production build passes;
- no source maps are published;
- current JavaScript/CSS gzip measurements are written to `dist/bundle-metrics.json` and remain within the configured production budgets;
- no high or critical dependency vulnerabilities are reported.

## 5. Deployment verification

1. Push to `main` and confirm **HIVE-UI CI** succeeds.
2. Confirm Cloudflare Worker builds `dist` successfully.
3. Open the production URL in a private browser tab.
4. Enter `HIVE_UI_ACCESS_KEY` and confirm the console opens.
5. In browser storage tools, confirm an `__Host-hive_session` cookie exists and is marked `HttpOnly`, `Secure` and `SameSite=Strict`.
6. Confirm the access key is absent from Local Storage and Session Storage.
7. Refresh the page and confirm the session restores without re-entering the key.
8. Open `/chat`, send a short Auto route message and confirm streaming persists.
9. Open `/files`, upload a small text file and use the shared file-chat flow.
10. In a controlled canary/staging check, confirm failed logins are recorded by `LOGIN_RATE_LIMITER`, the fifth failure returns HTTP 429 with `Retry-After`, and an unavailable limiter produces fail-closed HTTP 503 rather than allowing login.
11. Sign out and confirm the session cookie is cleared.
12. In a separately approved cold-start test, prove one scoped SAGE wake receipt, readiness-only polling, and an automatic sign-in when HIVE is healthy. No AIMS power operation.
13. Log out and confirm session/browser custody clears without any power operation. Verify the separately governed HIVE sleep policy only after safe drain acceptance.
14. Confirm genuine clicks/typing/scrolling keep the session active while background polling alone does not.
15. Confirm 30 minutes of no user interaction signs the UI out; no runtime pause is issued by HIVE-UI.
16. Confirm `/api/v1/...` requests without the cookie return `401` with `x-hive-auth-state: session-invalid`.
17. Confirm unknown proxy paths return `404` and do not reach Koyeb.
18. Check one mobile-width and one desktop-width layout.
19. In Cloudflare Workers Observability, confirm the canary request ID appears in logs and that at least one trace is captured.

## 6. Response security checks

The production site and API responses should include:

```text
Content-Security-Policy
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Resource-Policy: same-origin
Strict-Transport-Security
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
X-Robots-Tag: noindex, nofollow, noarchive, nosnippet
```

API responses also include:

```text
X-HIVE-UI-Version: 0.12.0
X-Request-ID: <request correlation id>
Cache-Control: no-store, max-age=0
```

## 7. Rollback

Cloudflare Worker retains previous deployments. Roll back to the last known-good deployment if the function or browser build fails post-deployment, then inspect the request ID in the API response and Cloudflare Worker logs.

For the GitHub approval feature, verify that GitHub can return without the Strict HIVE session cookie. The callback stages only an encrypted, short-lived continuation; select **Finish GitHub connection** on `/github-approvals` to complete a same-origin, same-session POST. Verify the page shows success, denial, or failure without exposing the code or token. Verify that logout or idle expiry blocks all use of the GitHub grant until a fresh HIVE login, then that logging in again from the same browser restores the connection. Verify explicit Disconnect clears it and revoking the GitHub grant also stops subsequent use. A GitHub timeout or rate limit should show an unavailable status without clearing the connection. Confirm retries of an uncertain review reuse the same idempotency key, and refresh the queue after a head change to ensure old review notes are not carried forward.


- Verify the remembered GitHub grant is bounded to 30 days (cookie and encrypted expiry) and invalidated by rotating the HIVE access key or session secret, changing the OAuth client configuration, or changing the configured owner.
