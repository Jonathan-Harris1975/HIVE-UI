import { fixturePrivateIngress } from './hive-private-fixture.test-helper'
import { afterEach, expect, test, vi } from 'vitest'
import gateway from './index'
import { createSessionToken, sessionCookie } from './security'
import { redactedSchema } from '../../shared/redacted-analysis'

const origin = 'https://hive.example'
const base = '/api/v1/system/redacted-analysis'
const backend = 'https://hive.sage.internal'
const bearer = 'fixture-only-hive-edge-bearer'
const signing = 'test-only-session-signing-fixture'
const ready = { schema: redactedSchema, enabled: true, mode: 'redacted_only', reason: 'ready' }
const reviewed = { schema: redactedSchema, acknowledged: true, text: 'The redacted note reports three test checks.' }
const say = (schema: Record<string, unknown>, status = 200, headers?: HeadersInit) => Response.json(schema, { status, headers })

async function signed(path: string, init: RequestInit = {}, options: { origin?: boolean } = {}) {
  const { token } = await createSessionToken(signing, 600, 300, false, false)
  const headers = new Headers(init.headers)
  headers.set('cookie', sessionCookie(token, 600))
  if (options.origin !== false && !headers.has('origin')) headers.set('origin', origin)
  if (init.body) headers.set('content-type', 'application/json')
  return new Request(origin + path, { ...init, headers })
}

function setup() {
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected HIVE request'))
  fetch.mockImplementationOnce(async () => say(ready))
  const env = {
    HIVE_UI_SESSION_SECRET: signing,
    HIVE_REDACTED_ANALYSIS_ENABLED: 'true',
    ...fixturePrivateIngress,
    HIVE_API_FALLBACK_URLS: 'https://must-not-reach-fallback.stub.invalid',
    HIVE_ADMIN_TOKEN: bearer,
  } as unknown as Parameters<typeof gateway.fetch>[1]
  return { fetch, env }
}

function submitRequest(value: unknown = reviewed) {
  return signed(base + '/analyse', { method: 'POST', body: JSON.stringify(value) })
}

afterEach(() => { vi.restoreAllMocks() })

test('default off or invalid primary HIVE configuration makes both operations inert without fallback', async () => {
  const { fetch, env } = setup()
  for (const settings of [
    { ...env, HIVE_REDACTED_ANALYSIS_ENABLED: undefined },
    { ...env, HIVE_REDACTED_ANALYSIS_ENABLED: 'TRUE' },
    { ...env, HIVE_SAGE_INGRESS_ENABLED: undefined },
    { ...env, HIVE_SAGE_INGRESS_ENABLED: 'false' },
    { ...env, HIVE_SAGE_INGRESS_TOKEN: 'bad' },
    { ...env, HIVE_SAGE_INGRESS: undefined },
    { ...env, HIVE_ADMIN_TOKEN: ' ' },
  ]) {
    const response = await gateway.fetch(await signed(base + '/readiness'), settings)
    expect(await response.json()).toEqual({ schema: redactedSchema, enabled: false, mode: 'off', reason: 'disabled' })
    expect((await gateway.fetch(await submitRequest(), settings)).status).toBe(503)
  }
  expect(fetch).not.toHaveBeenCalled()
})

test('existing signed same-origin access, exact route, and exact methods are required', async () => {
  const { fetch, env } = setup()
  expect((await gateway.fetch(new Request(origin + base + '/readiness'), env)).status).toBe(401)
  expect((await gateway.fetch(await signed(base + '/readiness?enabled=true'), env)).status).toBe(404)
  expect((await gateway.fetch(await signed(base + '/public-proxy'), env)).status).toBe(404)
  expect((await gateway.fetch(await signed(base.replace('redacted', '%72edacted') + '/readiness'), env)).status).toBe(404)
  expect((await gateway.fetch(await signed(base + '/READINESS'), env)).status).toBe(404)
  expect((await gateway.fetch(await signed(base + '/analyse/'), env)).status).toBe(404)
  expect((await gateway.fetch(await signed(base + '/analyse'), env)).status).toBe(405)
  expect((await gateway.fetch(await signed(base + '/readiness', { method: 'POST' }), env)).status).toBe(405)
  const post = { method: 'POST', body: JSON.stringify(reviewed) }
  expect((await gateway.fetch(await signed(base + '/analyse', post, { origin: false }), env)).status).toBe(403)
  expect((await gateway.fetch(await signed(base + '/analyse', { ...post, headers: { origin: 'https://other.test' } }), env)).status).toBe(403)
  expect(fetch).not.toHaveBeenCalled()
})

test('rejects unacknowledged, wrong schema, file, URL, oversized, malformed, and credential inputs before any HIVE request', async () => {
  const { fetch, env } = setup()
  const fixtureCredential = 'Bearer ' + 'a'.repeat(20)
  for (const body of [
    { ...reviewed, acknowledged: false },
    { ...reviewed, schema: 'redacted-analysis/v2' },
    { ...reviewed, files: [] },
    { ...reviewed, text: 'Read https://outside.test/report' },
    { ...reviewed, text: 'é'.repeat(2049) },
    { ...reviewed, text: 't'.repeat(9000) },
    { ...reviewed, text: fixtureCredential },
    { ...reviewed, text: 'AUTH_TOKEN=' + '184afakefixture' },
  ]) {
    const response = await gateway.fetch(await submitRequest(body), env)
    expect(response.status).toBe(400)
    expect(await response.text()).not.toContain(fixtureCredential)
  }
  expect((await gateway.fetch(await signed(base + '/analyse', { method: 'POST', body: '{"schema":' }), env)).status).toBe(400)
  expect(fetch).not.toHaveBeenCalled()
})

test('only the primary HIVE operator bridge receives a fixed payload and server-side bearer', async () => {
  const { fetch, env } = setup()
  fetch.mockImplementationOnce(async () => say({ schema: redactedSchema, ok: true, result: 'Three checks.' }, 200, {
    'set-cookie': 'discard=this', 'x-internal': 'discard',
  }))
  const result = await gateway.fetch(await signed(base + '/analyse', {
    method: 'POST', body: JSON.stringify(reviewed),
    headers: { authorization: 'Bearer ignored-browser-input', 'x-browser-proof': 'do-not-forward' },
  }), env)
  expect(result.status).toBe(200)
  expect(await result.json()).toEqual({ schema: redactedSchema, ok: true, result: 'Three checks.' })
  expect(result.headers.get('set-cookie')).toBeNull()
  expect(result.headers.get('x-internal')).toBeNull()
  expect(result.headers.get('cache-control')).toContain('no-store')
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(fetch.mock.calls[0]![0]).toBe(backend + '/v1/system/redacted-analysis/readiness')
  expect(fetch.mock.calls[1]![0]).toBe(backend + '/v1/system/redacted-analysis/analyse')
  const [probe, analysis] = fetch.mock.calls.map(call => call[1]) as RequestInit[]
  expect(probe!.redirect).toBe('manual')
  expect(probe!.body).toBeUndefined()
  expect(probe!.signal?.aborted).toBe(false)
  expect(probe!.cache).toBe('no-store')
  expect(Object.fromEntries(new Headers(probe!.headers))).toEqual({ accept: 'application/json', authorization: 'Bearer ' + bearer, 'x-sage-hive-ingress-token': 'z'.repeat(43) })
  expect(analysis!.redirect).toBe('manual')
  expect(analysis!.signal?.aborted).toBe(false)
  expect(analysis!.cache).toBe('no-store')
  expect(Object.fromEntries(new Headers(analysis!.headers))).toEqual({
    accept: 'application/json', authorization: 'Bearer ' + bearer, 'content-type': 'application/json', 'x-sage-hive-ingress-token': 'z'.repeat(43),
  })
  expect(JSON.parse(String(analysis!.body))).toEqual(reviewed)
})

test('only exact current readiness can permit submission', async () => {
  for (const body of [{ ...ready, extra: 'unexpected' }, { ...ready, schema: 'redacted-analysis/v2' }, { ...ready, enabled: false }]) {
    const { fetch, env } = setup()
    fetch.mockReset().mockImplementationOnce(async () => say(body))
    const response = await gateway.fetch(await submitRequest(), env)
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ schema: redactedSchema, ok: false, reason: 'unverified' })
    expect(fetch).toHaveBeenCalledTimes(1)
    vi.restoreAllMocks()
  }
})

test('sanitizes quotas, malformed output and redirects with no retry', async () => {
  for (const [upstream, status, reason] of [
    [() => say({ schema: redactedSchema, ok: false, reason: 'quota_exhausted' }, 429), 429, 'quota_exhausted'],
    [() => say({ schema: redactedSchema, ok: true, result: 'Bearer ' + 'a'.repeat(20) }), 503, 'processor_unavailable'],
    [() => say({ schema: redactedSchema, ok: true, result: 'end', detail: 'must not reflect' }), 503, 'processor_unavailable'],
    [() => say({ schema: redactedSchema, ok: true, result: 'wrong status' }, 201), 503, 'processor_unavailable'],
    [() => say({ schema: redactedSchema, ok: true, result: 'encoded output' }, 200, { 'content-encoding': 'gzip' }), 503, 'processor_unavailable'],
    [() => say({ schema: redactedSchema, ok: false, reason: 'secret_detected' }, 429), 503, 'processor_unavailable'],
    [() => Response.redirect('https://must-not-follow.invalid', 302), 503, 'processor_unavailable'],
  ] as const) {
    const { fetch, env } = setup()
    fetch.mockImplementationOnce(async () => upstream())
    const response = await gateway.fetch(await submitRequest(), env)
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({ schema: redactedSchema, ok: false, reason })
    expect(response.headers.get('location')).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(2)
    vi.restoreAllMocks()
  }
})

const paid = { ...reviewed, mode: 'paid_zdr' }
const paidPath = base + '/paid/analyse'
function paidRequest(value: unknown, options: { origin?: boolean } = {}) {
  return signed(paidPath, { method: 'POST', body: JSON.stringify(value) }, options)
}

test('paid analysis is separately off by default, and only signed same-origin explicit paid input can leave the gateway', async () => {
  const { fetch, env } = setup()
  const paidEnv = { ...env, HIVE_REDACTED_ANALYSIS_PAID_ENABLED: 'true' }
  const availability = await gateway.fetch(await signed(base + '/paid/availability'), env)
  expect(await availability.json()).toEqual({ schema: redactedSchema, available: false, mode: 'paid_zdr' })
  expect((await gateway.fetch(await paidRequest(paid), env)).status).toBe(503)
  expect((await gateway.fetch(new Request(origin + base + '/paid/availability'), paidEnv)).status).toBe(401)
  expect((await gateway.fetch(await paidRequest(paid, { origin: false }), paidEnv)).status).toBe(403)
  expect((await gateway.fetch(await signed(base + '/paid/availability?enabled=true'), paidEnv)).status).toBe(404)
  expect((await gateway.fetch(await signed(paidPath), paidEnv)).status).toBe(405)
  for (const body of [reviewed, { ...paid, mode: 'free' }, { ...paid, text: 'Bearer ' + 'a'.repeat(20) }, { ...paid, files: [] }]) {
    expect((await gateway.fetch(await paidRequest(body), paidEnv)).status).toBe(400)
  }
  const ambiguous = '{"mode":"free",' + JSON.stringify(paid).slice(1)
  expect((await gateway.fetch(await signed(paidPath, { method: 'POST', body: ambiguous }), paidEnv)).status).toBe(400)
  expect((await gateway.fetch(await submitRequest(paid), paidEnv)).status).toBe(400)
  expect(fetch).not.toHaveBeenCalled()
})

test('one explicitly selected paid POST uses only the paid HIVE path, even if free is off, with no retry on failure', async () => {
  const { fetch, env } = setup()
  const paidEnv = { ...env, HIVE_REDACTED_ANALYSIS_ENABLED: 'false', HIVE_REDACTED_ANALYSIS_PAID_ENABLED: 'true' }
  const availability = await gateway.fetch(await signed(base + '/paid/availability'), paidEnv)
  expect(await availability.json()).toEqual({ schema: redactedSchema, available: true, mode: 'paid_zdr' })
  fetch.mockReset().mockResolvedValueOnce(say({ schema: redactedSchema, ok: false, reason: 'unverified' }, 503))
  const unavailable = await gateway.fetch(await paidRequest(paid), paidEnv)
  expect(unavailable.status).toBe(503)
  expect(await unavailable.json()).toEqual({ schema: redactedSchema, ok: false, reason: 'unverified' })
  expect(fetch).toHaveBeenCalledTimes(1)
  const call = fetch.mock.calls[0]!
  expect(call[0]).toBe(backend + '/v1/system/redacted-analysis/paid/analyse')
  expect(call[1]?.redirect).toBe('manual')
  expect(JSON.parse(String(call[1]?.body))).toEqual(paid)
  fetch.mockReset().mockResolvedValueOnce(say({ schema: redactedSchema, ok: true, result: 'Three checks.' }))
  const result = await gateway.fetch(await paidRequest(paid), paidEnv)
  expect(await result.json()).toEqual({ schema: redactedSchema, ok: true, result: 'Three checks.' })
  expect(result.headers.get('cache-control')).toContain('no-store')
  expect(fetch).toHaveBeenCalledTimes(1)
})

test('isolated Cloudflare credential is blocked before any backend request', async () => {
  const { fetch, env } = setup()
  const payload = { ...reviewed, text: 'cfut_' + 'fixture-'.repeat(6) }
  const response = await gateway.fetch(await signed(base + '/analyse', { method: 'POST', body: JSON.stringify(payload) }), env)
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({ schema: redactedSchema, ok: false, reason: 'secret_detected' })
  expect(fetch).not.toHaveBeenCalled()
})
