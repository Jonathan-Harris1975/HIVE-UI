import { fixturePrivateIngress } from './hive-private-fixture.test-helper'
import { afterEach, expect, test, vi } from 'vitest'
import gateway from './index'
import { createSessionToken, sessionCookie } from './security'

const secret = 'test-only-growth-session-signing-key'
const env = {
  HIVE_UI_SESSION_SECRET: secret,
  HIVE_COMMS_ROLE: 'admin',
  ...fixturePrivateIngress,
  AIMS_API_BASE_URL: 'https://aims.example',
  AIMS_ADMIN_TOKEN: 'test-only-aims-admin-token',
} as Parameters<typeof gateway.fetch>[1]
const url = 'https://hive.example/api/v1/system/growth-intelligence'

async function authenticated(init: RequestInit = {}): Promise<RequestInit> {
  const { token } = await createSessionToken(secret, 3600, 3600)
  const headers = new Headers(init.headers)
  headers.set('cookie', sessionCookie(token, 3600).split(';')[0])
  return { ...init, headers }
}

afterEach(() => vi.restoreAllMocks())

test('both reports require the signed HIVE session, same origin, admin, exact GET and one valid month', async () => {
  const upstream = vi.spyOn(globalThis, 'fetch')
  expect((await gateway.fetch(new Request(`${url}/brand?month=2026-11`), env)).status).toBe(401)
  expect((await gateway.fetch(new Request(`${url}/brand?month=2026-11`, await authenticated({ headers: { origin: 'https://outside.example' } })), env)).status).toBe(403)
  expect((await gateway.fetch(new Request(`${url}/commercial?month=2026-11`, await authenticated()), { ...env, HIVE_COMMS_ROLE: 'read_only' })).status).toBe(403)
  expect((await gateway.fetch(new Request(`${url}/commercial?month=2026-11`, await authenticated({ method: 'POST' })), env)).status).toBe(405)
  for (const query of ['month=2026-13', 'month=2026-11&month=2026-12', 'month=2026-11&target=foo', 'month=2026-1']) {
    expect((await gateway.fetch(new Request(`${url}/commercial?${query}`, await authenticated()), env)).status).toBe(400)
  }
  expect((await gateway.fetch(new Request(`${url}/%62rand?month=2026-11`, await authenticated()), env)).status).toBe(404)
  expect(upstream).not.toHaveBeenCalled()
})

test('brand projection keeps measured zero and strips raw data; upstream credentials never come from the browser', async () => {
  const upstream = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
    schemaVersion: 1,
    month: '2026-11',
    status: 'partial',
    brands: [{
      id: 'test-brand',
      label: 'Example Brand',
      sources: [
        { id: 'social', label: 'Social', status: 'complete', metric: 'mentions', unit: 'count', value: 0, previousValue: 3, delta: -3, raw: 'unsafe marker' },
        { id: 'search', label: 'Search', status: 'unavailable', value: 900, previousValue: 100, delta: 800 },
      ],
    }],
    opportunities: { status: 'complete', qualifiedForReview: 0, corroborated: 0, outcomes: { reply_received: 0, published: 3 }, recipient: 'unsafe marker' },
    collection: { status: 'partial', observedAt: '2026-12-01T09:00:00.000Z', objectKey: 'unsafe marker' },
    handoff: { status: 'complete', observedAt: '2026-12-01T09:00:00Z', pendingReview: 0, alreadyQueued: 2, held: null, items: ['unsafe marker'] },
    facebookGroups: { status: 'partial', posted: 0, engaged: null, moderationActions: 1 },
    sources: [{ id: 'search', label: 'Search', status: 'unavailable' }],
    raw: 'unsafe marker',
  }))
  const response = await gateway.fetch(new Request(`${url}/brand?month=2026-11`, await authenticated({ headers: { authorization: 'browser marker' } })), env)
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toContain('no-store')
  const body = await response.text()
  expect(body).not.toContain('unsafe marker')
  expect(body).not.toContain(env.AIMS_ADMIN_TOKEN)
  expect(JSON.parse(body)).toMatchObject({ kind: 'brand', report: {
    brands: [{ sources: [{ value: 0, previousValue: 3, delta: -3 }, { value: null, previousValue: null, delta: null }] }],
    opportunities: { outcomes: { replied: 0, published: 3, accepted: null } },
    collection: { status: 'partial', observedAt: '2026-12-01T09:00:00.000Z' },
    handoff: { status: 'complete', observedAt: '2026-12-01T09:00:00.000Z', pendingReview: 0, alreadyQueued: 2, held: null },
    facebookGroups: { posted: 0, engaged: null, moderationActions: 1 },
  } })
  expect(upstream).toHaveBeenCalledTimes(1)
  const [target, init] = upstream.mock.calls[0] as [URL, RequestInit]
  expect(target.toString()).toBe('https://aims.example/audits/brand-social-council/intelligence?month=2026-11')
  expect(init).toMatchObject({ method: 'GET', redirect: 'error' })
  expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${env.AIMS_ADMIN_TOKEN}`)
  expect(new Headers(init.headers).has('cookie')).toBe(false)
})

test('commercial report with partial evidence cannot produce a break-even verdict or invent unavailable commission', async () => {
  const upstream = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
    ok: true,
    report: {
      month: '2026-11', currency: 'GBP', status: 'partial',
      coverage: { kdp: 'complete', affiliate: 'unavailable', costs: 'complete', discovery: 'complete' },
      earnings: { kdpRoyaltyMinor: 0, affiliateLockedMinor: 9000, totalMinor: 9000 },
      cash: { kdpPaidMinor: 1000 },
      costs: { totalMinor: 100 },
      economics: { surplusMinor: 8900, breakEvenRevenueMinor: 100, costRecoveryBps: 900_000 },
      discovery: { outboundRetailerClicks: 2, audienceMetricRows: [{ metric: 'engaged', definition: 'test fixture', scope: 'show', value: 1 }] },
    },
  }))
  const response = await gateway.fetch(new Request(`${url}/commercial?month=2026-11`, await authenticated()), env)
  expect(await response.json()).toMatchObject({ kind: 'commercial', report: {
    earnings: { kdpRoyaltyMinor: 0, affiliateLockedMinor: null, totalMinor: null },
    cash: { kdpPaidMinor: 1000 },
    economics: { surplusMinor: null, breakEvenRevenueMinor: null, costRecoveryBps: null },
    discovery: { outboundRetailerClicks: 2, referralSessions: null, audienceMetricRows: 1 },
  } })
  expect(String(upstream.mock.calls[0][0])).toBe('https://aims.example/ops/commercial-intelligence/monthly?month=2026-11')
})

test('mismatched months, upstream raw errors and oversized reports all fail closed', async () => {
  const upstream = vi.spyOn(globalThis, 'fetch')
  for (const payload of [
    Response.json({ schemaVersion: 1, month: '2026-12', status: 'available' }),
    new Response('private source failure', { status: 503 }),
    Response.json({ schemaVersion: 1, month: '2026-11', status: 'available', raw: 'x'.repeat(140_000) }),
  ]) {
    upstream.mockResolvedValueOnce(payload)
    const response = await gateway.fetch(new Request(`${url}/brand?month=2026-11`, await authenticated()), env)
    expect(response.status).toBe(503)
    expect(await response.text()).not.toContain('private source failure')
  }
})

test('monthly earned economics stays visible when only independent cash or discovery evidence is missing', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
    ok: true,
    report: {
      month: '2026-11', currency: 'GBP', status: 'partial',
      coverage: { kdp: 'partial', affiliate: 'partial', costs: 'complete', discovery: 'unavailable' },
      components: { kdpEarned: 'complete', kdpPaid: 'unavailable', affiliateActions: 'complete', affiliatePaid: 'unavailable' },
      earnings: { kdpRoyaltyMinor: 500, affiliateLockedMinor: 500, totalMinor: 1000 },
      costs: { totalMinor: 500 },
      economics: { surplusMinor: 500, breakEvenRevenueMinor: 500, costRecoveryBps: 20_000 },
    },
  }))
  const response = await gateway.fetch(new Request(`${url}/commercial?month=2026-11`, await authenticated()), env)
  expect(await response.json()).toMatchObject({ kind: 'commercial', report: {
    earnings: { kdpRoyaltyMinor: 500, affiliateLockedMinor: 500, totalMinor: 1000 },
    cash: { kdpPaidMinor: null, affiliatePaidMinor: null },
    economics: { surplusMinor: 500, breakEvenRevenueMinor: 500, costRecoveryBps: 20_000 },
  } })
})

test('selected AIMS SAGE role serves both exact growth paths without HIVE or public AIMS egress', async () => {
  const token = 'q'.repeat(43)
  const direct = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Direct transport prohibited'))
  const bound = vi.fn(async (request: Request) => {
    const u = new URL(request.url)
    expect(request.method).toBe('GET')
    expect(request.redirect).toBe('manual')
    expect(request.headers.get('authorization')).toBe(`Bearer ${env.AIMS_ADMIN_TOKEN}`)
    expect(request.headers.get('x-sage-aims-hive-ui-binding-token')).toBe(token)
    expect(request.headers.has('cookie')).toBe(false)
    expect(request.headers.has('x-sage-aims-ui-binding-token')).toBe(false)
    return u.pathname.includes('commercial-intelligence')
      ? Response.json({ ok: true, report: { month: '2026-11', currency: 'GBP', status: 'partial', coverage: {} } })
      : Response.json({ schemaVersion: 1, month: '2026-11', status: 'partial', brands: [], raw: 'private-canary' })
  })
  const selected = { ...env, AIMS_SAGE_INGRESS_ENABLED: 'true', AIMS_SAGE: { fetch: bound } as unknown as Fetcher,
    AIMS_HIVE_UI_SAGE_BINDING_TOKEN: token, AIMS_API_BASE_URL: 'https://legacy.example' }
  for (const kind of ['brand', 'commercial']) {
    const request = new Request(`${url}/${kind}?month=2026-11`, await authenticated({ headers: {
      authorization: 'browser-canary', 'x-sage-aims-hive-ui-binding-token': 'browser-canary',
    } }))
    const response = await gateway.fetch(request, selected)
    expect(response.status).toBe(200)
    const body = await response.text()
    expect(body).not.toContain(token)
    expect(body).not.toContain('private-canary')
  }
  expect(bound.mock.calls.map(([request]) => request.url)).toEqual([
    'https://aims.sage.binding.internal/ingress/aims/hive-ui/audits/brand-social-council/intelligence?month=2026-11',
    'https://aims.sage.binding.internal/ingress/aims/hive-ui/ops/commercial-intelligence/monthly?month=2026-11',
  ])
  expect(direct).not.toHaveBeenCalled()
})

test('selected AIMS SAGE fails closed on configuration, auth, redirect or invalid caller without direct fallback', async () => {
  const direct = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Direct transport prohibited'))
  const bound = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://legacy.example' } }))
  const selected = { ...env, AIMS_SAGE_INGRESS_ENABLED: 'true', AIMS_SAGE: { fetch: bound } as unknown as Fetcher,
    AIMS_HIVE_UI_SAGE_BINDING_TOKEN: 'q'.repeat(43) }
  expect((await gateway.fetch(new Request(`${url}/brand?month=2026-11`), selected)).status).toBe(401)
  expect((await gateway.fetch(new Request(`${url}/brand?month=2026-11`, await authenticated()), { ...selected, HIVE_COMMS_ROLE: 'read_only' })).status).toBe(403)
  expect(bound).not.toHaveBeenCalled()
  for (const changed of [
    { ...selected, AIMS_SAGE: undefined },
    { ...selected, AIMS_HIVE_UI_SAGE_BINDING_TOKEN: 'invalid' },
    { ...selected, AIMS_ADMIN_TOKEN: selected.AIMS_HIVE_UI_SAGE_BINDING_TOKEN },
    { ...selected, AIMS_SAGE_INGRESS_ENABLED: 'TRUE' },
  ]) {
    expect((await gateway.fetch(new Request(`${url}/brand?month=2026-11`, await authenticated()), changed)).status).toBe(503)
  }
  expect(bound).not.toHaveBeenCalled()
  expect((await gateway.fetch(new Request(`${url}/brand?month=2026-11`, await authenticated()), selected)).status).toBe(503)
  expect(bound).toHaveBeenCalledTimes(1)
  expect(direct).not.toHaveBeenCalled()
})
