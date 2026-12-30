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

const jointRoot = 'https://hive-power.sage.internal/_sage/hive-power/session/'
const jointReceipt = () => Response.json({ ok: true, scope: 'ui-session-only', provider_pause_safe: false },
  { headers: { 'cache-control': 'no-store' } })
type JointLease = { sidHash: string; expiresAt: number; idleUntil: number }

// Simulates only the binding contract. SAGE itself owns transactional state,
// concurrency and the durable provider fence; this UI fixture cannot certify it.
function integratedFixture() {
  const { state, object: legacy, env: original } = fixture()
  const leases = new Map<string, JointLease>()
  let gateOpen = true
  let failResponse: Response | null = null
  const joint = vi.fn(async (request: Request) => {
    expect(request.method).toBe('POST')
    expect(request.redirect).toBe('manual')
    expect(request.headers.get('authorization')).toBe('Bearer ' + sessionToken)
    expect(request.headers.get('cookie')).toBeNull()
    expect(request.headers.get('x-sage-hive-ingress-token')).toBeNull()
    expect(new URL(request.url).search).toBe('')
    expect(request.url.startsWith(jointRoot)).toBe(true)
    const action = request.url.slice(jointRoot.length)
    expect(['admit', 'check', 'refresh', 'revoke']).toContain(action)
    const lease = await request.json() as JointLease
    expect(Object.keys(lease).sort()).toEqual(['expiresAt', 'idleUntil', 'sidHash'])
    expect(lease.sidHash).toMatch(/^[a-f0-9]{64}$/)
    if (failResponse) return failResponse
    const found = leases.get(lease.sidHash)
    if (action === 'revoke') {
      leases.delete(lease.sidHash)
      return jointReceipt()
    }
    if (!gateOpen) return new Response(null, { status: 409 })
    if (action === 'admit' && !found) {
      leases.set(lease.sidHash, lease)
      return jointReceipt()
    }
    if (!found || found.expiresAt !== lease.expiresAt) return new Response(null, { status: 401 })
    if (action === 'refresh') {
      leases.set(lease.sidHash, { ...found, idleUntil: Math.max(found.idleUntil, lease.idleUntil) })
      return jointReceipt()
    }
    if (action === 'check' && lease.idleUntil <= found.idleUntil) return jointReceipt()
    return new Response(null, { status: 409 })
  })
  const env: SessionCustodyEnv = {
    ...original, HIVE_POWER_CUSTODY_ENABLED: 'true', HIVE_SAGE_INGRESS: { fetch: joint } as unknown as Fetcher,
  }
  const object = new HiveSessionCustody(state.durable, env)
  const binding = {
    idFromName: (name: string) => name,
    get: () => ({ fetch: (url: string, init: RequestInit) => object.fetch(new Request(url, init)) }),
  } as unknown as DurableObjectNamespace
  env.HIVE_SESSION_CUSTODY = binding
  const internal = (action: string, body: Record<string, unknown>, auth = drainToken) =>
    object.fetch(new Request(host + '/' + action, {
      method: 'POST', headers: { authorization: 'Bearer ' + auth, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }))
  return { object, legacy, original, state, env, leases, joint, internal,
    freeze: () => { gateOpen = false }, open: () => { gateOpen = true },
    setFailure: (response: Response) => { failResponse = response } }
}

test('integrated adaptor refuses old local leases and never uses the legacy local state or power authority', async () => {
  const f = integratedFixture()
  const old = (await createSessionToken(signing, 3600, 300)).payload
  expect(await recordSessionCustody(f.original, 'admit', old)).toBe(true)
  const prior = structuredClone([...f.state.data.entries()])
  expect(await recordSessionCustody(f.env, 'check', old)).toBe(false)
  const fresh = (await createSessionToken(signing, 3600, 300)).payload
  expect(await recordSessionCustody(f.env, 'admit', fresh)).toBe(true)
  expect(await recordSessionCustody(f.env, 'check', fresh)).toBe(true)
  const refresh = { ...fresh, idle_exp: fresh.idle_exp + 30 }
  expect(await recordSessionCustody(f.env, 'refresh', refresh)).toBe(true)
  expect(await recordSessionCustody(f.env, 'check', refresh)).toBe(true)
  expect(await recordSessionCustody(f.env, 'refresh', { ...refresh, exp: fresh.exp + 1 })).toBe(false)
  expect(await recordSessionCustody(f.env, 'revoke', fresh)).toBe(true)
  expect(await recordSessionCustody(f.env, 'check', fresh)).toBe(false)
  expect([...f.state.data.entries()]).toEqual(prior)
  expect(JSON.stringify([...f.leases.entries()])).not.toContain(fresh.sid)
  const called = f.joint.mock.calls.length
  expect((await f.internal('status', {})).status).toBe(404)
  expect((await f.internal('freeze-session-admission', { expectedRevision: 1, token: freezeToken })).status).toBe(404)
  expect((await f.internal('release-before-provider-pause', {
    expectedRevision: 1, token: freezeToken, providerMutationKnownNotSent: true,
  })).status).toBe(404)
  expect(f.joint).toHaveBeenCalledTimes(called)
})

test('integrated mode cannot downgrade to local admission on absent binding, wrong mode, wrong role or malformed receipt', async () => {
  const f = integratedFixture()
  const session = (await createSessionToken(signing, 3600, 300)).payload
  expect(await recordSessionCustody({ ...f.env, HIVE_SESSION_CUSTODY_ENABLED: 'false' }, 'admit', session)).toBe(false)
  expect(await recordSessionCustody({ ...f.env, HIVE_POWER_CUSTODY_ENABLED: 'TRUE' }, 'admit', session)).toBe(false)
  expect(await recordSessionCustody({ ...f.env, HIVE_SAGE_INGRESS: undefined }, 'admit', session)).toBe(false)
  expect(await recordSessionCustody({ ...f.env, HIVE_SESSION_CUSTODY_TOKEN: drainToken }, 'admit', session)).toBe(false)
  expect((await f.internal('admit', { sidHash: 'a'.repeat(64), expiresAt: session.exp, idleUntil: session.idle_exp })).status).toBe(401)
  expect((await f.internal('admit', { sidHash: 'a'.repeat(64), expiresAt: session.exp, idleUntil: session.idle_exp, rawId: 'forbidden' }, sessionToken)).status).toBe(400)
  expect(f.joint).not.toHaveBeenCalled()
  for (const response of [
    Response.json({ ok: true, scope: 'ui-session-only', provider_pause_safe: true }, { headers: { 'cache-control': 'no-store' } }),
    Response.json({ ok: true, scope: 'ui-session-only', provider_pause_safe: false, extra: true }, { headers: { 'cache-control': 'no-store' } }),
    Response.json({ ok: true, scope: 'ui-session-only', provider_pause_safe: false }),
    Response.redirect('https://example.invalid/', 302),
  ]) {
    f.setFailure(response)
    expect(await recordSessionCustody(f.env, 'admit', session)).toBe(false)
  }
  expect(f.joint).toHaveBeenCalledTimes(4)
  expect(f.state.data.size).toBe(0)
})

test('gateway login remains one wake claim while unified admission is closed; fresh cookie only after joint readiness', async () => {
  const f = integratedFixture()
  const attempt = '10000000-0000-4000-8000-000000000001'
  const wakeCalls = vi.fn(async () => Response.json({ ok: true }, { status: 202 }))
  const binding = vi.fn(async (request: Request) => {
    if (request.url === 'https://hive.sage.internal/_sage/wake') {
      expect(request.method).toBe('POST')
      expect(request.headers.get('authorization')).toBe('Bearer ' + 'w'.repeat(43))
      expect(request.headers.get('x-sage-hive-ingress-token')).toBe('z'.repeat(43))
      return wakeCalls()
    }
    if (request.url === 'https://hive.sage.internal/readyz') return readiness(request)
    return f.joint(request)
  })
  f.env.HIVE_SAGE_INGRESS = { fetch: binding } as unknown as Fetcher
  let claim = false
  let ready = false
  const readiness = vi.fn(async (request: Request) => {
    expect(request.method).toBe('GET')
    expect(request.headers.get('authorization')).toBe('Bearer test-admin-token')
    expect(request.headers.get('x-sage-hive-ingress-token')).toBe('z'.repeat(43))
    return Response.json({ ready }, { status: ready ? 200 : 503 })
  })
  const upstream = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('unexpected public traffic'))
  const gatewayEnv = {
    ...f.env, HIVE_UI_ACCESS_KEY: 'test-ui-access-key', HIVE_ADMIN_TOKEN: 'test-admin-token',
    HIVE_SAGE_WAKE_ENABLED: 'true', HIVE_SAGE_INGRESS_ENABLED: 'true',
    HIVE_SAGE_INGRESS_TOKEN: 'z'.repeat(43), HIVE_SAGE_WAKE_TOKEN: 'w'.repeat(43),
    LOGIN_RATE_LIMITER: { idFromName: () => 'fixture', get: () => ({ fetch: (url: string) => {
      if (url.endsWith('/claim')) { const was = claim; claim = true; return Response.json({ claimed: !was }) }
      return Response.json({ blocked: false, retryAfter: 0 })
    } }) },
  } as unknown as Parameters<typeof gateway.fetch>[1]
  Object.assign(f.env, { HIVE_SAGE_INGRESS_TOKEN: 'z'.repeat(43), HIVE_SAGE_WAKE_TOKEN: 'w'.repeat(43) })
  const route = (path: string, cookie?: string, request?: RequestInit) => gateway.fetch(new Request('https://hive.example' + path, {
    ...request, headers: { origin: 'https://hive.example', ...(cookie ? { cookie } : {}), ...request?.headers },
  }), gatewayEnv)
  const login = (mode: string) => route('/api/auth/login', undefined, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hive-login-wake': mode, 'x-hive-login-attempt': attempt },
    body: JSON.stringify({ access_key: 'test-ui-access-key' }),
  })
  f.freeze()
  const old = (await createSessionToken(signing, 3600, 300)).token
  expect((await route('/api/auth/session', '__Host-hive_session=' + old)).status).toBe(401)
  expect((await login('start')).status).toBe(202)
  expect(wakeCalls).toHaveBeenCalledTimes(1)
  expect((await login('poll')).status).toBe(202)
  ready = true
  const frozen = await login('poll')
  expect(frozen.status).toBe(202)
  expect(frozen.headers.get('set-cookie')).toBeNull()
  f.open()
  const admitted = await login('poll')
  expect(admitted.status).toBe(200)
  const cookie = admitted.headers.get('set-cookie')!.split(';')[0]
  expect((await route('/api/auth/session', cookie)).status).toBe(200)
  expect((await route('/api/auth/activity', cookie, { method: 'POST' })).status).toBe(200)
  expect((await route('/api/auth/logout', cookie, { method: 'POST' })).status).toBe(200)
  expect((await route('/api/auth/session', cookie)).status).toBe(401)
  expect(wakeCalls).toHaveBeenCalledTimes(1)
  expect(readiness).toHaveBeenCalledTimes(3)
  expect(upstream).not.toHaveBeenCalled()
})
