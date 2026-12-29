# HIVE private SAGE ingress

This release is private-only, and must not deploy until SAGE's route-less
service binding and private HIVE transport have passed authenticated live
acceptance. The checked-in wrangler.toml persists HIVE_SAGE_INGRESS to
sage-edge on deployment; the operator-controlled selection remains outside
committed vars. Inject a
distinct server-only HIVE_SAGE_INGRESS_TOKEN and HIVE_SAGE_WAKE_TOKEN
(43–128 URL-safe characters each). The wake token must be distinct from
both the ingress token and HIVE_ADMIN_TOKEN; SAGE must verify the wake-only
secret independently. The admin bearer is still used for application readiness.
Only then set HIVE_SAGE_INGRESS_ENABLED=true using governed configuration. The dedicated HIVE_SAGE_WAKE_ENABLED scope remains operator-controlled; activate only after SAGE upstream admission and MAST receipt reconciliation pass.
Unset, false, malformed or unconfigured ingress fails closed, even with stale legacy origin variables. The adapter never performs public DNS lookup or fallback. After verified live acceptance, remove HIVE_API_BASE_URL and HIVE_API_FALLBACK_URLS from deployed variables (keep_vars preserves them); they are ignored by this release. Governed rollback requires the previous verified release and its reviewed configuration, not an automatic public fallback.

The binding accepts the synthetic host https://hive.sage.internal and the
unchanged HIVE path/query; HIVE admin bearer plus SAGE caller identity are
separate. Existing session, same-origin, owner approval and path guards
remain authoritative. Private browser broker/WebSockets, TextBee-to-AIMS
callback, AIMS growth and local UI services are unchanged. AIMS is not routed
through HIVE.

Authenticated login, when wake is enabled, invokes POST /_sage/wake with no request body and only
the dedicated wake bearer, never the HIVE admin bearer, after
the access-key/rate-limiter gate. A separate fixed object in the existing SQLite Durable Object class claims each exact UUID before dispatch, coalesces simultaneous starts for 150 seconds and retains exact attempt identities for ten minutes. The browser makes only one start request, then readiness-only polls with the same UUID after a verified pending or uncertain network result; no repeat wake mutation. SAGE must durably fence duplicate resume
operations, distinguish standby/starting/healthy, and reconcile uncertain
provider outcomes before another mutation. An admitted 200/202 receipt
{ok:true,state:"starting"|"healthy"} does not establish readiness; UI
separately probes /readyz and does not create a session before success.
Keep explicit wake/restart/pause tests separate from ordinary work. AIMS is always-on and independent; new and historical sessions have no authority to pause or resume it. Vault wake is a separate explicit owner operation, not part of ordinary login.

Acceptance: prove signed-out denial, forbidden path rejection, exact owner
approval enforcement, cold-start then warm sign-in, binary upload/download
and SSE streaming, direct public origin untouched by private mode failures,
and independent private MAST/AIMS callers. SAGE must preserve stream and
multipart boundaries, authorization, request ID and approved idempotency
headers; no cookie or redirect. Keep public origin/DAST during dual-path
acceptance. Cutover only after private application/API security coverage and
rollback evidence; disable obsolete public-origin DAST only with equivalent
coverage. Public HIVE-UI DAST remains.
