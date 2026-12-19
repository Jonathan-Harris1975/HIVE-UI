import { afterEach, expect, test, vi } from 'vitest'
import gateway from './index'
import { createSessionToken, sessionCookie } from './security'
import { redactedSchema } from '../../shared/redacted-analysis'

const origin = 'https://hive.example'
const base = '/api/v1/system/redacted-analysis'
const backend = 'https://hive-primary.stub.invalid'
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
    HIVE_API_BASE_URL: backend,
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
    { ...env, HIVE_API_BASE_URL: '' },
    { ...env, HIVE_API_BASE_URL: 'http://hive-primary.stub.invalid' },
    { ...env, HIVE_API_BASE_URL: backend + '/unapproved' },
    { ...env, HIVE_API_BASE_URL: origin },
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
  expect(Object.fromEntries(new Headers(probe!.headers))).toEqual({ accept: 'application/json', authorization: 'Bearer ' + bearer })
  expect(analysis!.redirect).toBe('manual')
  expect(analysis!.signal?.aborted).toBe(false)
  expect(analysis!.cache).toBe('no-store')
  expect(Object.fromEntries(new Headers(analysis!.headers))).toEqual({
    accept: 'application/json', authorization: 'Bearer ' + bearer, 'content-type': 'application/json',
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
