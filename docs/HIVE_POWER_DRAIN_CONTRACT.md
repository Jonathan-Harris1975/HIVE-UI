# HIVE automated pause: admission and drain contract (reference, NOT deployed)

HIVE remains the operator workstation; all production continues independently
of HIVE. MAST/AIMS/SAGE remain continuously available. The HIVE service may be
cost-optimised only after the following custody contract is actually adopted
and tested. Native Koyeb **Sleeping** wake over private mesh is unproven;
MAST #338 only resumes an explicitly PAUSED service under a provider
pause-epoch claim. It correctly refuses HIVE pause while session/work drain
cannot be proved. Do not remove that refusal on the strength of this model.

## Current evidence and gaps

- HIVE-UI signs stateless session cookies (default 12-hour absolute / 30-minute
  idle validity). Login creates a cookie after readiness, activity rotates
  it, and logout clears cookies on that device. There is no authoritative
  server-side inventory of all valid sessions or global revocation. A second
  browser can still be active after one logout.
- HIVE's pure ASGI ProductionMiddleware records request duration/body limits,
  but no drain gate. SSE and binary responses have lifetimes beyond first
  headers; no recent requests, idle CPU or a health probe cannot prove idle.
- `repository_refresh.start_refresh_job`,
  `services/repository_improvements`, `core/repository_improvements` and
  `api/service_actions` spawn detached tasks. Monthly governance accepts
  a D1 claim then uses Starlette BackgroundTasks; a crash can leave it
  claimed. The periodic ops reconciliation loop runs `asyncio.to_thread`;
  cancelling the coroutine does not prove its thread stopped. Optional paid
  authority runs a separate process (must remain inactive for this design).
  A request ending or local task map being empty is therefore insufficient.
- Existing HIVE scheduled governance and repository refresh remain every
  scheduled window. MAST must never infer readiness from stale local online
  projection. Its guarded wake mailbox already validates provider identity
  and separates provider evidence from authenticated application readiness.
- Public HIVE-UI and SAGE must still allow a validated owner to request a wake
  during a drain, while denying session/work admission until MAST reconciles
  provider transition and the authenticated new boot.

## Staged implementation model

`workers/gateway/hive-power-gate.ts` is a pure reference transition model,
not an application endpoint. It requires an explicit initial custody proof;
an absent/new/empty durable object is observing, not eligible. The real gate
must run these transitions inside a single authoritative durable transaction
(e.g. one route-less Cloudflare Durable Object with storage transaction and
revision compare; or independently tested R2 CAS). Do not create separate
uncoordinated objects per browser, process or service. Do not expose an API to
the public or give HIVE callers provider power credentials.

1. **Bootstrap/adopt:** independently verify sole deployed HIVE process and
   replica, enforce the new session inventory at every route, revoke previous
   stateless cookies (force a deliberate fresh login), confirm all existing
   durable D1 work claims/receipts and in-flight background jobs are settled,
   confirm paid authority is inactive. Until then phase is observing and no
   freeze is authorized. Never infer initialization from an empty database.
2. **Session custody:** enroll the verified signed session ID before exposing
   the cookie; maintain absolute and idle expiries, monotonic refresh, and
   explicit revoke. All signed-in access to HIVE, including OAuth, private
   browser and vault owner routes, must additionally check the authoritative
   gate. Lost logout is conservative: permit lease expiry, not a guessed
   active-session absence. A valid login during drain may only enqueue the
   independent limited MAST wake request, not establish a session.
3. **Work custody:** all authenticated application work must establish a
   non-expiring durable work lease before admission. A pure ASGI middleware
   can own synchronous request/response/stream lifetime, but every detached
   task or background operation must take its own durable lease **before**
   returning 202 or relinquishing the request lease. Background polling and
   threads must hold until actual completion, including persistence; never
   free a lease simply because a timeout, client cancellation or process
   restart occurred. Every direct private caller is subject to the same gate.
   Any unknown outcome retains the lease until exact receipt reconciliation.
4. **Freeze:** MAST verifies no active sessions or durable work and
   atomically freezes both future admission types with the exact authenticated
   boot and a random drain token, in the same shared transaction. A stale
   empty observation has no authority. MAST then persists its independent
   provider action claim, rechecks exclusive ownership, same boot/epoch,
   same drain token, no new accepted wake request, and provider state. At
   most one provider pause is issued. Unknown pause response keeps gate
   frozen; cancellation is permitted only when durable evidence proves the
   provider mutation was never sent.
5. **Wake:** owner login or an already due HIVE governance task uses the
   dedicated wake mailbox. Reconcile exact provider state via MAST; only
   resume explicitly paused per #338. After a new boot on the verified
   sole healthy instance and authenticated readiness, MAST releases the
   original drain token; stale or foreign tokens and same boots cannot
   reopen. No native public-origin fallback. Existing required schedules
   must complete before any provider pause.

## Required live acceptance before enabling pause

- Atomic competing session/admission vs freeze from different Worker
  isolates, provider replacement/restart and storage CAS uncertainty.
- Independent browser sessions, activity refresh, revoke/expiry, signed-out
  denial, owner login during freeze and ordinary cold/warm wake.
- Request/stream cancellation and midstream freeze, detached repository
  refresh/improvements, monthly governance D1 claim, service wake ticket,
  periodic reconciliation thread, process restart with unknown receipts.
- Exact HIVE deployment/boot and one healthy provider instance, confirmed
  paused compute state, idle cost proof, no additional spending, authenticated
  readiness on new boot, no public fallback or security-regression coverage.
- Verify untouched AIMS/MAST production schedule and that public HIVE-UI
  remains accessible. Keep direct-origin DAST until equivalent private
  application security coverage and old-origin denial are separately proven.

No production flag, route, DO migration, provider mutation, or timer-based
pause has been added by this PR. Actual auto-pause remains blocked until
the integration above is implemented and accepted; leaving HIVE reachable
is safer than an unsafe cost optimisation.
