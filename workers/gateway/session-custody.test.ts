import { fixturePrivateIngress } from './hive-private-fixture.test-helper'
import { afterEach, expect, test, vi } from 'vitest'
import { HiveSessionCustody, recordSessionCustody, type SessionCustodyEnv } from './session-custody'
import { createSessionToken } from './security'
import gateway, { LoginRateLimiter } from './index'

const sessionToken = 's'.repeat(43)
const drainToken = 'd'.repeat(43)
const signing = 'test-only-signing-material-for-session-custody'
const freezeToken = 'a'.repeat(32)
const host = 'https://hive-session-custody.internal'
const sessionEnv: SessionCustodyEnv = {
  HIVE_SESSION_CUSTODY_ENABLED: 'true',
  HIVE_SESSION_CUSTODY_TOKEN: sessionToken,
  HIVE_SESSION_DRAIN_TOKEN: drainToken,
  HIVE_UI_SESSION_SECRET: signing,
}

function durableState() {
  const data = new Map<string, unknown>()
  let queue = Promise.resolve()
  const durable = {
    storage: {
      transaction<T>(fn: (txn: { get<U>(key: string): Promise<U | undefined>; put(key: string, value: unknown): Promise<void> }) => Promise<T>) {
        const next = queue.then(() => fn({
          async get<U>(key: string) { return structuredClone(data.get(key)) as U | undefined },
          async put(key: string, value: unknown) { data.set(key, structuredClone(value)) },
        }))
        queue = next.then(() => undefined, () => undefined)
        return next
      },
    },
  } as unknown as DurableObjectState
  return { durable, data }
}
function fixture() {
  const state = durableState()
  const object = new HiveSessionCustody(state.durable, sessionEnv)
  const binding = {
    idFromName: (name: string) => name,
    get: () => ({ fetch: (url: string, init: RequestInit) => object.fetch(new Request(url, init)) }),
  } as unknown as DurableObjectNamespace
  const power = (action: string, body: Record<string, unknown> = {}, auth = drainToken) => object.fetch(new Request(host + '/' + action, {
    method: 'POST', headers: { authorization: 'Bearer ' + auth, 'content-type': 'application/json' }, body: JSON.stringify(body),
  }))
  return { state, object, env: { ...sessionEnv, HIVE_SESSION_CUSTODY: binding }, power }
}

afterEach(() => vi.restoreAllMocks())

test('authoritative session ID must be enrolled before check, refreshed within absolute expiry and revoked globally', async () => {
  const { env, power, state } = fixture()
  const { payload } = await createSessionToken(signing, 3600, 300)
  expect(await recordSessionCustody(env, 'check', payload)).toBe(false)
  expect(await recordSessionCustody(env, 'admit', payload)).toBe(true)
  expect(await recordSessionCustody(env, 'check', payload)).toBe(true)
  expect(JSON.stringify([...state.data.values()])).not.toContain(payload.sid)
  const refreshed = { ...payload, idle_exp: payload.idle_exp + 60 }
  expect(await recordSessionCustody(env, 'check', refreshed)).toBe(false)
  expect(await recordSessionCustody(env, 'refresh', refreshed)).toBe(true)
  expect(await recordSessionCustody(env, 'check', refreshed)).toBe(true)
  expect(await recordSessionCustody(env, 'refresh', { ...refreshed, exp: refreshed.exp + 1 })).toBe(false)
  expect(await recordSessionCustody(env, 'revoke', payload)).toBe(true)
  expect(await recordSessionCustody(env, 'check', refreshed)).toBe(false)
  expect(await (await power('status')).json()).toMatchObject({ active_sessions: 0, provider_pause_safe: false, initialized: true })
})

test('multiple browser sessions and request race cannot be hidden by a single logout or stale freeze', async () => {
  const { env, power } = fixture()
  const first = (await createSessionToken(signing, 3600, 300)).payload
  const second = (await createSessionToken(signing, 3600, 300)).payload
  expect(await recordSessionCustody(env, 'admit', first)).toBe(true)
  expect(await recordSessionCustody(env, 'admit', second)).toBe(true)
  expect(await recordSessionCustody(env, 'revoke', first)).toBe(true)
  const status = await (await power('status')).json() as { revision: number; active_sessions: number }
  expect(status.active_sessions).toBe(1)
  expect((await power('freeze-session-admission', { expectedRevision: status.revision, token: freezeToken })).status).toBe(409)
  expect(await recordSessionCustody(env, 'revoke', second)).toBe(true)
  const empty = await (await power('status')).json() as { revision: number }
  expect((await power('freeze-session-admission', { expectedRevision: status.revision, token: freezeToken })).status).toBe(409)
  const [frozen, admitted] = await Promise.all([
    power('freeze-session-admission', { expectedRevision: empty.revision, token: freezeToken }),
    recordSessionCustody(env, 'admit', (await createSessionToken(signing, 3600, 300)).payload),
  ])
  // Either admission wins and freeze fails, or freeze wins and admission fails.
  expect((frozen.status === 200) !== admitted).toBe(true)
  if (frozen.status === 200) {
    const state = await frozen.json() as { revision: number; provider_pause_safe: boolean }
    expect(state.provider_pause_safe).toBe(false)
    expect(await recordSessionCustody(env, 'admit', first)).toBe(false)
    expect((await power('release-before-provider-pause', { expectedRevision: state.revision, token: freezeToken,
      providerMutationKnownNotSent: false })).status).toBe(409)
    expect((await power('release-before-provider-pause', { expectedRevision: state.revision, token: freezeToken,
      providerMutationKnownNotSent: true })).status).toBe(200)
  }
})

test('uninitialized inventory, wrong role and absent/reused configuration cannot authorize session or power', async () => {
  const { env, power } = fixture()
  const { payload } = await createSessionToken(signing, 3600, 300)
  expect((await power('freeze-session-admission', { expectedRevision: 0, token: freezeToken })).status).toBe(409)
  expect((await power('status', {}, sessionToken)).status).toBe(401)
  expect(await recordSessionCustody({ ...env, HIVE_SESSION_CUSTODY_TOKEN: drainToken }, 'admit', payload)).toBe(false)
  expect(await recordSessionCustody({ ...env, HIVE_SESSION_CUSTODY: undefined }, 'check', payload)).toBe(false)
  expect(await recordSessionCustody({ ...env, HIVE_SESSION_CUSTODY_ENABLED: 'TRUE' }, 'check', payload)).toBe(false)
  expect(await recordSessionCustody({ ...env, HIVE_SESSION_CUSTODY_ENABLED: 'false' }, 'check', payload)).toBe(true)
})

test('expired custody cannot be refreshed; restart preserves frozen session admission', async () => {
  const { env, power, state } = fixture()
  vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
  const { payload } = await createSessionToken(signing, 3600, 300)
  expect(await recordSessionCustody(env, 'admit', payload)).toBe(true)
  vi.spyOn(Date, 'now').mockReturnValue(1_800_000_301_000)
  expect(await recordSessionCustody(env, 'refresh', { ...payload, idle_exp: payload.idle_exp + 600 })).toBe(false)
  const status = await (await power('status')).json() as { revision: number; active_sessions: number }
  expect(status.active_sessions).toBe(0)
  expect((await power('freeze-session-admission', { expectedRevision: status.revision, token: freezeToken })).status).toBe(200)
  const replacement = new HiveSessionCustody(state.durable, sessionEnv)
  const response = await replacement.fetch(new Request(host + '/status', {
    method: 'POST', headers: { authorization: 'Bearer ' + drainToken }, body: '{}',
  }))
  expect(await response.json()).toMatchObject({ frozen: true, provider_pause_safe: false })
})

test('gateway login enrolls before issuing cookie, old stateless cookie and revoked replay are refused', async () => {
  const { env, power } = fixture()
  const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    return url.includes('/readyz') ? Response.json({ ready: true }) : Response.json({ status: 'healthy' })
  })
  const gatewayEnv = {
    ...env, HIVE_UI_ACCESS_KEY: 'test-ui-access-key', HIVE_ADMIN_TOKEN: 'test-admin-token',
    ...fixturePrivateIngress, KOYEB_TOKEN: 'test-operations-token', KOYEB_SERVICE_ID_AIMS: 'test-aims',
    LOGIN_RATE_LIMITER: { idFromName: () => 'limit', get: () => ({ fetch: (url: string) => Response.json(url.endsWith('/claim') ? { claimed: true } : { blocked: false, retryAfter: 0 }) }) },
  } as unknown as Parameters<typeof gateway.fetch>[1]
  const origin = 'https://hive.example'
  const route = (path: string, cookie?: string, request?: RequestInit) => gateway.fetch(new Request(origin + path, {
    ...request, headers: { origin, ...(cookie ? { cookie } : {}), ...request?.headers },
  }), gatewayEnv)
  const old = (await createSessionToken(signing, 3600, 300)).token
  expect((await route('/api/auth/session', '__Host-hive_session=' + old)).status).toBe(401)
  expect(upstream).not.toHaveBeenCalled()
  const loginRequest = (mode: 'start' | 'poll') => route('/api/auth/login', undefined, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-hive-login-wake': mode,
      'x-hive-login-attempt': '10000000-0000-4000-8000-000000000014' },
    body: JSON.stringify({ access_key: 'test-ui-access-key' }),
  })
  const pending = await loginRequest('start')
  expect(pending.status).toBe(202)
  expect(pending.headers.get('set-cookie')).toBeNull()
  const login = await loginRequest('poll')
  expect(login.status).toBe(200)
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  expect((await route('/api/auth/session', cookie)).status).toBe(200)
  expect((await route('/api/auth/activity', cookie, { method: 'POST' })).status).toBe(200)
  expect(await (await power('status')).json()).toMatchObject({ active_sessions: 1 })
  const logout = await route('/api/auth/logout', cookie, { method: 'POST' })
  expect(await logout.json()).toMatchObject({ authenticated: false, session_custody: 'revoked' })
  expect((await route('/api/auth/session', cookie)).status).toBe(401)
})


test('the migrated DO class dispatches custody only on its exact object ID and never admits rate-limit protocol into custody', async () => {
  const { env, state } = fixture()
  const binding = { idFromName: () => ({ toString: () => 'custody-object' }) } as unknown as DurableObjectNamespace
  const dispatcherEnv = { ...env, HIVE_SESSION_CUSTODY: binding } as unknown as Parameters<typeof gateway.fetch>[1]
  const selectedState = { ...state.durable, id: { toString: () => 'custody-object' } } as unknown as DurableObjectState
  const limiterState = { ...state.durable, id: { toString: () => 'client-object' } } as unknown as DurableObjectState
  const selectedObject = new LoginRateLimiter(selectedState, dispatcherEnv)
  const limiterObject = new LoginRateLimiter(limiterState, dispatcherEnv)
  const status = () => new Request(host + '/status', {
    method: 'POST', headers: { authorization: 'Bearer ' + drainToken }, body: '{}',
  })
  expect((await limiterObject.fetch(status())).status).toBe(404)
  expect((await selectedObject.fetch(new Request('https://login-rate-limiter/attempt'))).status).toBe(404)
  expect(await (await selectedObject.fetch(status())).json()).toMatchObject({ scope: 'ui-session-only', provider_pause_safe: false })
})
