/**
 * Reference transition contract for a future private, durable HIVE admission gate.
 * No deployed endpoint, binding or automatic provider pause uses this module.
 * A real caller must atomically compare-and-persist each transition in one shared
 * durable transaction. The caller must independently authenticate all identities,
 * deployment/boot evidence, UI cookie validity and terminal work receipts.
 */
const HEX = /^[a-f0-9]{32}$/
const SID = /^[A-Za-z0-9_-]{16,64}$/
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const SESSION_MAX_MS = 86_400_000
const IDLE_MAX_MS = 7_200_000
const MAX_LEASES = 1024

type WorkKind = 'request' | 'stream' | 'repository-refresh' | 'repository-improvement'
  | 'service-wake' | 'monthly-review' | 'ops-reconciliation' | 'other'
type SessionLease = { sid: string; idleUntil: number; expiresAt: number }
type WorkLease = { id: string; bootId: string; kind: WorkKind }
type Phase = 'observing' | 'open' | 'draining'
export interface HivePowerGate {
  version: 1
  revision: number
  phase: Phase
  bootId: string
  deploymentId: string
  drainToken: string | null
  sessions: SessionLease[]
  work: WorkLease[]
}
type ActivateProof = {
  priorCookiesRevoked: true
  uiAdmissionInstalled: true
  backendAdmissionInstalled: true
  detachedWorkCustodyVerified: true
  durableWorkInventoryCompleteAndEmpty: true
  paidAuthorityInactive: true
  soleHealthyInstance: true
}
type GateEvent =
  | { type: 'activate'; proof: ActivateProof }
  | { type: 'admit-session'; session: SessionLease }
  | { type: 'refresh-session'; session: SessionLease }
  | { type: 'revoke-session'; sid: string }
  | { type: 'begin-work'; work: WorkLease }
  | { type: 'finish-work'; id: string; bootId: string; terminalReceiptVerified: true }
  | { type: 'freeze'; token: string; bootId: string }
  | { type: 'cancel-before-send'; token: string; bootId: string; providerMutationKnownNotSent: true }
  | { type: 'release-after-boot'; token: string; previousBootId: string; newBootId: string;
      deploymentId: string; soleHealthyInstance: true; authenticatedReadinessVerified: true }

function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message)
}
function time(value: number) {
  return Number.isSafeInteger(value) && value > 0
}
const workKinds: readonly WorkKind[] = [
  'request', 'stream', 'repository-refresh', 'repository-improvement', 'service-wake',
  'monthly-review', 'ops-reconciliation', 'other',
]

export function newObservation(bootId: string, deploymentId: string): HivePowerGate {
  ensure(HEX.test(bootId) && UUID.test(deploymentId), 'unverified boot or deployment')
  return { version: 1, revision: 0, phase: 'observing', bootId, deploymentId, drainToken: null, sessions: [], work: [] }
}

function validSession(session: SessionLease, now: number) {
  return SID.test(session.sid) && time(session.idleUntil) && time(session.expiresAt)
    && session.idleUntil > now && session.expiresAt > now && session.idleUntil <= session.expiresAt
    && session.expiresAt - now <= SESSION_MAX_MS && session.idleUntil - now <= IDLE_MAX_MS
}
function validWork(work: WorkLease, bootId: string) {
  return HEX.test(work.id) && work.bootId === bootId && workKinds.includes(work.kind)
}

function validateState(state: HivePowerGate) {
  ensure(state.version === 1 && Number.isSafeInteger(state.revision) && state.revision >= 0
    && ['observing', 'open', 'draining'].includes(state.phase)
    && HEX.test(state.bootId) && UUID.test(state.deploymentId)
    && Array.isArray(state.sessions) && Array.isArray(state.work), 'invalid durable gate state')
  ensure(state.sessions.length <= MAX_LEASES && state.work.length <= MAX_LEASES
    && new Set(state.sessions.map(session => session.sid)).size === state.sessions.length
    && new Set(state.work.map(work => work.id)).size === state.work.length
    && state.sessions.every(session => SID.test(session.sid) && time(session.idleUntil)
      && time(session.expiresAt) && session.idleUntil <= session.expiresAt)
    && state.work.every(work => validWork(work, state.bootId)), 'malformed durable lease inventory')
  ensure(state.phase === 'draining'
    ? typeof state.drainToken === 'string' && HEX.test(state.drainToken) && state.sessions.length === 0 && state.work.length === 0
    : state.drainToken === null, 'invalid drain token or inventory')
  if (state.phase === 'observing') ensure(state.sessions.length === 0 && state.work.length === 0, 'observation not initialized')
}
function activationVerified(proof: ActivateProof): boolean {
  return !!proof && proof.priorCookiesRevoked === true && proof.uiAdmissionInstalled === true
    && proof.backendAdmissionInstalled === true && proof.detachedWorkCustodyVerified === true
    && proof.durableWorkInventoryCompleteAndEmpty === true && proof.paidAuthorityInactive === true
    && proof.soleHealthyInstance === true
}

/** Invalid or conflicting transitions throw. No auto-timeout exists for workload leases. */
export function transitionGate(state: HivePowerGate, expectedRevision: number, event: GateEvent, now: number): HivePowerGate {
  validateState(state)
  ensure(time(now) && state.revision === expectedRevision && expectedRevision < Number.MAX_SAFE_INTEGER, 'stale or invalid gate revision')
  let next: HivePowerGate = {
    ...state,
    revision: state.revision + 1,
    sessions: state.sessions.filter(session => session.idleUntil > now && session.expiresAt > now).map(session => ({ ...session })),
    work: state.work.map(work => ({ ...work })),
  }
  if (event.type === 'activate') {
    ensure(next.phase === 'observing' && activationVerified(event.proof), 'complete initial custody not proved')
    next.phase = 'open'
  } else if (event.type === 'admit-session') {
    ensure(next.phase === 'open' && validSession(event.session, now), 'session admission denied')
    ensure(next.sessions.length < MAX_LEASES && !next.sessions.some(session => session.sid === event.session.sid), 'session admission conflict')
    next.sessions.push({ ...event.session })
  } else if (event.type === 'refresh-session') {
    ensure(next.phase === 'open' && validSession(event.session, now), 'session refresh denied')
    const lease = next.sessions.find(session => session.sid === event.session.sid)
    ensure(lease && lease.expiresAt === event.session.expiresAt, 'session missing, expired or altered')
    lease.idleUntil = Math.max(lease.idleUntil, event.session.idleUntil)
  } else if (event.type === 'revoke-session') {
    ensure(SID.test(event.sid), 'invalid session identity')
    next.sessions = next.sessions.filter(session => session.sid !== event.sid)
  } else if (event.type === 'begin-work') {
    ensure(next.phase === 'open' && validWork(event.work, next.bootId), 'work admission denied')
    ensure(next.work.length < MAX_LEASES && !next.work.some(work => work.id === event.work.id), 'work admission conflict')
    next.work.push({ ...event.work })
  } else if (event.type === 'finish-work') {
    ensure(next.phase === 'open' && event.terminalReceiptVerified === true && event.bootId === next.bootId, 'unverified terminal work')
    ensure(next.work.some(work => work.id === event.id && work.bootId === event.bootId), 'work identity not admitted')
    next.work = next.work.filter(work => work.id !== event.id)
  } else if (event.type === 'freeze') {
    ensure(next.phase === 'open' && event.bootId === next.bootId && HEX.test(event.token), 'freeze identity invalid')
    ensure(next.sessions.length === 0 && next.work.length === 0, 'active session or work holds pause')
    next = { ...next, phase: 'draining', drainToken: event.token }
  } else if (event.type === 'cancel-before-send') {
    ensure(next.phase === 'draining' && next.drainToken === event.token && next.bootId === event.bootId
      && event.providerMutationKnownNotSent === true, 'cannot abandon an uncertain pause')
    next = { ...next, phase: 'open', drainToken: null }
  } else if (event.type === 'release-after-boot') {
    ensure(next.phase === 'draining' && next.drainToken === event.token && next.bootId === event.previousBootId
      && HEX.test(event.newBootId) && event.newBootId !== next.bootId && UUID.test(event.deploymentId)
      && event.soleHealthyInstance === true && event.authenticatedReadinessVerified === true, 'new authenticated boot not proved')
    next = { ...next, phase: 'open', drainToken: null, bootId: event.newBootId, deploymentId: event.deploymentId }
  } else {
    throw new Error('unknown gate operation')
  }
  validateState(next)
  return next
}

/** Aggregate, inert evidence. Empty or observing is never a provider power grant. */
export function gateSummary(state: HivePowerGate, now: number) {
  validateState(state)
  ensure(time(now), 'invalid evidence time')
  return {
    phase: state.phase, revision: state.revision,
    activeSessions: state.sessions.filter(session => session.idleUntil > now && session.expiresAt > now).length,
    pendingWork: state.work.length,
    frozen: state.phase === 'draining',
  }
}
