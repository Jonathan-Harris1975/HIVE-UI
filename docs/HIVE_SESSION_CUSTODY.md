# Always-online HIVE-UI session custody (staged off)

This implements the **UI session custody layer** of the HIVE power-drain
contract in draft #435. It does not authorize Koyeb pause. HIVE stays an
operator workstation; AIMS/MAST/SAGE production and alerts must remain
independent of HIVE. MAST #338's HIVE pause refusal is unchanged.

## Operation and configuration

The route-less `HIVE_SESSION_CUSTODY` SQLite Durable Object binding is declared in
wrangler.toml and uses a separate fixed named object in the already migrated
LoginRateLimiter class. The dispatcher enforces exact object ID and internal
host for each protocol; rate-limiter state and custody state cannot be accessed
through each other. Reusing the existing migrated class avoids a new Durable
Object migration, which Cloudflare preview uploads cannot apply. The custody
object is one authoritative identity for all HIVE-UI sessions.
Selection is operator-controlled `HIVE_SESSION_CUSTODY_ENABLED=true`; absent
or explicitly false preserves existing authentication. Invalid selected
configuration fails closed. The dedicated `HIVE_SESSION_CUSTODY_TOKEN` must be
43–128 URL-safe characters and distinct from all existing HIVE/SAGE
credentials and UI signing/access secrets; never put it in variables,
client code or transcripts. Deploying this dormant integration does not
activate any object traffic, flag, extra service, Koyeb power action or
public route.

Selected gateway authentication verifies the existing signed cookie and
then confirms its hashed session ID/absolute and idle expiry against the
authoritative inventory. Login enrolls the new lease before issuing the
cookie; refresh verifies the identical absolute expiry and monotonically
extends the idle lease; logout globally revokes it. Missing/unknown custody
cannot create, refresh or authorize a session. Old stateless cookies
without a lease deliberately require a fresh login when enabled. An unknown
revocation clears the device cookie but retains the durable lease until
signed idle expiry, conservatively preventing unsafe pause. No cookie,
session signing material or raw UI session identifier is persisted.

A dedicated optional distinct `HIVE_SESSION_DRAIN_TOKEN` authorizes only
aggregate session status, conditional session-admission freeze and
known-unsent cancellation. The power caller must use the same private
durable object, exact internal host and separate credential. It cannot
authorize ordinary session requests with its freeze token. Nothing in the
public gateway exposes these actions. Freeze checks the exact durable
revision and absence of all unexpired sessions in one transaction. New
sessions cannot enter while frozen. Release requires the same token and
revision and confirmed provider mutation never sent. Every control response
explicitly says `scope:ui-session-only`, `provider_pause_safe:false`.
No provider mutation can be executed from this object, even on an empty
inventory.

Before enabling this layer verify the exact deployed gateway revision and
all authenticated routes, two separately signed-in browsers, activity
refresh, logout and replay rejection, missing binding/credential failures,
freeze/admission concurrency and persistence across Worker restart. Existing
private browser sessions may have independent container/WebSocket lease
lifetimes: their own runtime is not HIVE, but any in-flight HIVE work they
initiate must still be covered by the backend gate described below.

## Required backend integration (not done by this PR)

The draft #435 reference describes the shared session/work fence. The HIVE
ASGI ProductionMiddleware currently only handles body limits, response
headers and request logging. It needs durable **work admission before
execution** and exact terminal completion after the final ASGI frame and
background work, including streaming and downloads. Repository refresh
and both repository improvement implementations spawn detached tasks;
service wake also starts a detached ticket. Monthly governance takes a D1
claim and uses BackgroundTasks; interrupted claims must be reconciled, not
discarded. The periodic ops reconciliation loop uses asyncio.to_thread;
cancelled coroutine does not prove stopped underlying work. Optional
private paid-authority process must be confirmed inactive or separately
admitted. Add durable work leases that never expire merely due inactivity,
and a boot-bound shared fence covering **every** request/private caller,
detached task and background operation. A lease or unresolved durable
receipt holds pause across restart. Then MAST must atomically freeze both
inventories before its distinct provider pause claim; session-only freeze
alone is not sufficient. Release after any provider mutation needs
authenticated new-boot evidence, not the known-unsent cancellation route.
Native Koyeb Sleeping wake via private mesh remains unproved; use the
guarded explicit-PAUSED mailbox protocol after complete drain acceptance.

## Always-online alert custody (not a prerequisite to enabling UI session checks, mandatory before pause)

HIVE API `POST /v1/ops/events` currently requires a dedicated
OPS_EVENT_INGEST_TOKEN and normalizes/redacts/bounds the event before
D1 upsert `ops-event:<event_id>` in lane `ops_events`; optional recovery
correlation is observation-only. MAST `src/alerts.js` sends to configured
OPS_ALERT_WEBHOOK_URL and reports failed delivery, but has no durable
fallback in that function. GitHub CI/weekend-workflow default alert URL in
HIVE source is `https://hive.jonathan-harris.online/v1/ops/events`;
the current UI gateway handles /api and two root report routes, not that
root POST. A generic asset response must not count as durable delivery.
Actual producer runtime overrides must be verified independently.

Move the producer-specific signed alert path to an always-online SAGE
ingress receipt, preserve exact canonical event identity and normalized
bounded/redacted payload, and acknowledge 202 only after authoritative
D1 upsert/readback or a durable inbox with conditional create and a
reconciliation receipt. Do not route production through HIVE or silently
lose events while paused. Preserve existing incident correlation by
draining only admitted events on normal HIVE wake, idempotent on event ID;
never grant execution based on an external event. Test exact AIMS/MAST/
GitHub producers, duplicate and uncertain sends, D1 outage, no false asset
success, status visibility in HIVE-UI (which already reads D1 for alerts),
and backlog reconciliation after HIVE wake. Do not remove existing
authenticated paths until this custody is proved.

No automatic HIVE pause, compute change, traffic replay, new public
endpoint, or production flag activation is performed by this change.

## Joint SAGE session/work gate adapter (staged off)

`HIVE_POWER_CUSTODY_ENABLED` is absent/false by default. When selected it must
be exactly `true`, alongside existing `HIVE_SESSION_CUSTODY_ENABLED=true`,
the existing dedicated session token and fixed service binding
`HIVE_SAGE_INGRESS`. The route-less session Durable Object forwards only
`POST https://hive-power.sage.internal/_sage/hive-power/session/{admit|check|refresh|revoke}`
with the existing distinct `HIVE_SESSION_CUSTODY_TOKEN` bearer, and exact
JSON `{sidHash,expiresAt,idleUntil}` (epoch seconds). It requires HTTP 200,
`application/json` and `Cache-Control: no-store`, and exact receipt
`{ok:true,scope:"ui-session-only",provider_pause_safe:false}`.

No browser cookies, raw session IDs, access keys, signing keys, user content or
original untrusted request headers are forwarded. No public URL or fallback
transport is used. Any missing or invalid selected configuration, nonmatching
receipt or network uncertainty fails closed. There is no retry in the adapter.
The existing DO neither reads nor writes its former session inventory in
joint mode, and its legacy status/freeze/release actions deny. The authoritative
joint store rejects old cookies without a corresponding enrolled lease. A
separately governed migration must settle all prior local sessions and work
before arming power; switching modes is not a drain proof or permission to
pause. Do not disable the selected mode or bypass it to recover an uncertain
provider transition.

The existing independent one-use login wake claim remains unchanged; a valid
login while the joint gate is closed may queue wake and poll readiness, but
cannot issue a signed cookie until the corresponding authoritative admit is
acknowledged. The existing cookie check gates OAuth, API, private browser,
Vault and other authenticated actions; old-cookie replay remains denied.
Metadata-only session receipt never authorizes provider pause or file release.
No new bindings, DO class/migration, public routes, credentials or runtime
activation are included here.

### Independent repository GitHub alert route (staged, default off)

Enable repository variable `OPS_EVENT_GITHUB_SAGE_ENABLED=true` only after the exact repository-specific SAGE GitHub producer scope and durable receipt are verified. Bind this repository's dedicated credential as `OPS_EVENT_GITHUB_TOKEN` in the existing protected workflow environment; do not reuse runtime, operator, other repository, or legacy tokens. Only selected mode sends to the fixed SAGE /v1/ops/events URL and requires exact HTTP 202, boolean accepted/persisted/ok and matching event identity. An unverified outcome is held; no redirect, automatic retry, direct-origin fallback or historical replay. Existing workflow failure remains authoritative. Observation-only events keep original open status, and no new repair authority is granted.
