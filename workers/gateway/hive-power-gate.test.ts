import { expect, test } from 'vitest'
import { gateSummary, newObservation, transitionGate } from './hive-power-gate'
const now = 1_800_000_000_000
const boot = 'a'.repeat(32)
const nextBoot = 'b'.repeat(32)
const deployment = 'cccccccc-cccc-cccc-cccc-cccccccccccc'
const token = 'd'.repeat(32)
const workId = 'e'.repeat(32)
const sid = 'session_id_12345678'
const lease = { sid, idleUntil: now + 300_000, expiresAt: now + 3_600_000 }
const proof = {
  priorCookiesRevoked: true, uiAdmissionInstalled: true, backendAdmissionInstalled: true,
  detachedWorkCustodyVerified: true, durableWorkInventoryCompleteAndEmpty: true,
  paidAuthorityInactive: true, soleHealthyInstance: true,
} as const
const open = () => transitionGate(newObservation(boot, deployment), 0, { type: 'activate', proof }, now)
const freeze = (state: ReturnType<typeof open>, at = now) => transitionGate(state, state.revision, { type: 'freeze', token, bootId: boot }, at)

test('empty observation does not authorize pause until all custody conditions are independently proved', () => {
  const observing = newObservation(boot, deployment)
  expect(gateSummary(observing, now)).toMatchObject({ phase: 'observing', activeSessions: 0, pendingWork: 0, frozen: false })
  expect(() => freeze(observing)).toThrow('freeze identity invalid')
  expect(() => transitionGate(observing, 0, { type: 'activate', proof: { ...proof, priorCookiesRevoked: false as true } }, now)).toThrow('custody not proved')
  expect(open().phase).toBe('open')
})
test('fresh sessions atomically prevent freeze and activity cannot extend signed absolute expiry', () => {
  const state = transitionGate(open(), 1, { type: 'admit-session', session: lease }, now)
  expect(() => freeze(state)).toThrow('active session')
  expect(() => transitionGate(state, state.revision, { type: 'refresh-session', session: { ...lease, expiresAt: lease.expiresAt + 1000 } }, now)).toThrow('altered')
  const refreshed = transitionGate(state, state.revision, { type: 'refresh-session', session: { ...lease, idleUntil: now + 600_000 } }, now)
  expect(() => freeze(refreshed, now + 400_000)).toThrow('active session')
  expect(state.sessions[0].idleUntil).toBe(lease.idleUntil)
})
test('expired or revoked sessions cannot hide ongoing stream or detached operation', () => {
  const active = transitionGate(open(), 1, { type: 'admit-session', session: lease }, now)
  const work = transitionGate(active, active.revision, { type: 'begin-work', work: { id: workId, bootId: boot, kind: 'stream' } }, now)
  expect(gateSummary(work, now + 10_000_000)).toMatchObject({ activeSessions: 0, pendingWork: 1 })
  expect(() => freeze(work, now + 10_000_000)).toThrow('active session or work')
  const revoked = transitionGate(work, work.revision, { type: 'revoke-session', sid }, now)
  expect(() => freeze(revoked)).toThrow('active session or work')
  expect(() => transitionGate(revoked, revoked.revision, { type: 'finish-work', id: workId, bootId: nextBoot, terminalReceiptVerified: true }, now)).toThrow('terminal work')
  const completed = transitionGate(revoked, revoked.revision, { type: 'finish-work', id: workId, bootId: boot, terminalReceiptVerified: true }, now)
  expect(freeze(completed).phase).toBe('draining')
})
test('competing drain and admission require fresh durable revision and freeze denies all new sessions/work', () => {
  const state = open()
  const held = freeze(state)
  expect(() => transitionGate(held, state.revision, { type: 'admit-session', session: lease }, now)).toThrow('stale')
  expect(() => transitionGate(held, held.revision, { type: 'admit-session', session: lease }, now)).toThrow('session admission denied')
  expect(() => transitionGate(held, held.revision, { type: 'begin-work', work: { id: workId, bootId: boot, kind: 'repository-refresh' } }, now)).toThrow('work admission denied')
})
test('lost work result never expires or allows a second admission with same identity', () => {
  const admitted = transitionGate(open(), 1, { type: 'begin-work', work: { id: workId, bootId: boot, kind: 'monthly-review' } }, now)
  const persisted = JSON.parse(JSON.stringify(admitted)) as typeof admitted
  expect(gateSummary(persisted, now + 31 * 86_400_000).pendingWork).toBe(1)
  expect(() => freeze(persisted, now + 31 * 86_400_000)).toThrow('active session or work')
  expect(() => transitionGate(persisted, persisted.revision, { type: 'begin-work', work: { id: workId, bootId: boot, kind: 'monthly-review' } }, now)).toThrow('conflict')
})
test('a drain survives restart and can be released only by exact proven new boot or known-unsent cancellation', () => {
  const held = JSON.parse(JSON.stringify(freeze(open()))) as ReturnType<typeof open>
  const release = { type: 'release-after-boot', token, previousBootId: boot, newBootId: nextBoot, deploymentId: deployment,
    soleHealthyInstance: true, authenticatedReadinessVerified: true } as const
  expect(() => transitionGate(held, held.revision, { ...release, token: 'f'.repeat(32) }, now)).toThrow('boot not proved')
  expect(() => transitionGate(held, held.revision, { ...release, newBootId: boot }, now)).toThrow('boot not proved')
  expect(() => transitionGate(held, held.revision, { type: 'cancel-before-send', token, bootId: boot, providerMutationKnownNotSent: false as true }, now)).toThrow('uncertain pause')
  const released = transitionGate(held, held.revision, release, now)
  expect(released).toMatchObject({ phase: 'open', bootId: nextBoot, drainToken: null })
  expect(() => transitionGate(released, released.revision, release, now)).toThrow('boot not proved')
})
