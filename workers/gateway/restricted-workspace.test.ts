import { fixturePrivateIngress } from './hive-private-fixture.test-helper'
import { afterEach, expect, test, vi } from 'vitest'
import gateway from './index'
import { createSessionToken, sessionCookie } from './security'

const secret = 'test-only-session-signing-secret'
const path = '/api/v1/system/restricted-workspace/capability'
const base = 'https://hive.example'
const env = {
  HIVE_UI_SESSION_SECRET: secret,
  HIVE_ADMIN_TOKEN: 'test-only-hive-token',
  ...fixturePrivateIngress,
  HIVE_API_FALLBACK_URLS: 'https://must-not-be-used.example',
} as Parameters<typeof gateway.fetch>[1]
const off = { schema: 'restricted-workspace/v1', enabled: false, mode: 'off', reason: 'processor_unverified' }
const unavailable = { ...off, reason: 'policy_unavailable' }

async function authenticated(route = path, init: RequestInit = {}) {
  const { token } = await createSessionToken(secret, 3600, 1800, true, true)
  const headers = new Headers(init.headers)
  headers.set('cookie', sessionCookie(token, 3600))
  return new Request(base + route, { ...init, headers })
}

afterEach(() => vi.restoreAllMocks())

test('only signed same-origin GET may see the fixed, sanitized readiness shape', async () => {
  const forward = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ ...off, privateExtra: 'test-only-extra' }, {
    headers: { 'x-private': 'test-only-header', 'set-cookie': 'discarded=test' },
  }))
  expect((await gateway.fetch(new Request(base + path), env)).status).toBe(401)
  expect((await gateway.fetch(await authenticated(path, { headers: { origin: 'https://outside.example' } }), env)).status).toBe(403)
  expect((await gateway.fetch(await authenticated(path, { method: 'POST', body: 'synthetic dangerous body' }), env)).status).toBe(405)
  expect((await gateway.fetch(await authenticated(path + '?enabled=true'), env)).status).toBe(404)
  expect((await gateway.fetch(await authenticated(path + '/job'), env)).status).toBe(404)
  expect((await gateway.fetch(await authenticated(path.replace('restricted', '%72estricted')), env)).status).toBe(404)
  expect(forward).not.toHaveBeenCalled()

  const response = await gateway.fetch(await authenticated(path, {
    headers: { authorization: 'Bearer test-browser-value', 'x-extra': 'test-browser-value' },
  }), env)
  expect(response.headers.get('cache-control')).toContain('no-store')
  expect(response.headers.get('x-private')).toBeNull()
  expect(response.headers.get('set-cookie')).toBeNull()
  expect(response.headers.get('x-hive-backend-origin')).toBeNull()
  expect(await response.json()).toEqual(off)
  expect(forward).toHaveBeenCalledTimes(1)
  const [destination, init] = forward.mock.calls[0]!
  expect(String(destination)).toBe('https://hive.sage.internal/v1/system/restricted-workspace/capability')
  expect(init?.redirect).toBe('manual')
  expect(Object.fromEntries(new Headers(init?.headers))).toEqual({
    accept: 'application/json', authorization: 'Bearer test-only-hive-token', 'x-sage-hive-ingress-token': 'z'.repeat(43),
  })
  expect(init?.body).toBeUndefined()
})

test.each([
  ['missing status', () => new Response(null, { status: 404 })],
  ['redirect', () => Response.redirect('https://must-not-follow.example/elsewhere', 302)],
  ['enabled value', () => Response.json({ ...off, enabled: true, mode: 'online' })],
  ['unknown schema', () => Response.json({ ...off, schema: 'restricted-workspace/v2' })],
  ['missing proof', () => Response.json({ ...off, reason: 'other_fixture' })],
  ['wrong body', () => new Response('{"broken"', { headers: { 'content-type': 'application/json' } })],
  ['oversize body', () => Response.json({ ...off, extra: 'x'.repeat(2200) })],
  ['timeout', () => { throw new DOMException('test-only timeout detail', 'TimeoutError') }],
] as const)('unavailable, always off for %s', async (_label, response) => {
  const forward = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => response())
  const result = await gateway.fetch(await authenticated(), env)
  expect(await result.json()).toEqual(unavailable)
  expect(result.headers.get('location')).toBeNull()
  expect(forward).toHaveBeenCalledTimes(1)
})

test('missing backend configuration has no forward or simulated success', async () => {
  const forward = vi.spyOn(globalThis, 'fetch')
  const response = await gateway.fetch(await authenticated(), { ...env, HIVE_ADMIN_TOKEN: '' })
  expect(await response.json()).toEqual(unavailable)
  expect(forward).not.toHaveBeenCalled()
})
