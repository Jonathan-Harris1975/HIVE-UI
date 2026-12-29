import { afterEach, expect, test, vi } from 'vitest'
import { hiveIngress } from './hive-sage-ingress'

afterEach(() => vi.restoreAllMocks())
const token = 'z'.repeat(43)
const env = {
  HIVE_API_BASE_URL: 'https://public.example',
  HIVE_API_FALLBACK_URLS: 'https://fallback.example',
  HIVE_SAGE_INGRESS_ENABLED: 'true',
  HIVE_SAGE_INGRESS_TOKEN: token,
}
test('selected mode cannot fall back when binding or token is missing or malformed', async () => {
  const publicFetch = vi.spyOn(globalThis, 'fetch')
  for (const value of [env, { ...env, HIVE_SAGE_INGRESS_ENABLED: 'TRUE' }, { ...env, HIVE_SAGE_INGRESS_TOKEN: 'short' }]) {
    const ingress = hiveIngress(value)
    expect(ingress.selected).toBe(true)
    expect(ingress.base).toBeUndefined()
    expect(ingress.fallbacks).toBeUndefined()
    await expect(ingress.fetcher('https://public.example')).rejects.toThrow()
  }
  expect(publicFetch).not.toHaveBeenCalled()
})
test('disabled, missing or malformed selection cannot reach legacy public origins even when binding is present', async () => {
  const publicFetch = vi.spyOn(globalThis, 'fetch')
  const binding = { fetch: vi.fn(async () => Response.json({ ok: true })) }
  for (const enabled of [undefined, '', 'false', 'TRUE', 'true ']) {
    const ingress = hiveIngress({ ...env, HIVE_SAGE_INGRESS_ENABLED: enabled, HIVE_SAGE_INGRESS: binding as unknown as Fetcher })
    expect(ingress.selected).toBe(true)
    expect(ingress.base).toBeUndefined()
    expect(ingress.fallbacks).toBeUndefined()
    await expect(ingress.fetcher('https://public.example/v1/chat')).rejects.toThrow('unavailable')
    await expect(ingress.fetcher('https://hive.sage.internal/readyz')).rejects.toThrow('unavailable')
  }
  expect(binding.fetch).not.toHaveBeenCalled()
  expect(publicFetch).not.toHaveBeenCalled()
})
test('private binding preserves stream, binary upload, query and application auth, strips caller metadata', async () => {
  const publicFetch = vi.spyOn(globalThis, 'fetch')
  const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: result\n\n')); c.close() } })
  const binding = { fetch: vi.fn(async (request: Request) => {
    expect(request.url).toBe('https://hive.sage.internal/v1/chat/with-file?x=1')
    expect(request.redirect).toBe('manual')
    expect(request.headers.get('authorization')).toBe('Bearer backend')
    expect(request.headers.get('x-sage-hive-ingress-token')).toBe(token)
    expect(request.headers.get('content-type')).toBe('application/octet-stream')
    expect(request.headers.has('cookie')).toBe(false)
    expect(request.headers.has('x-hive-github-owner-token')).toBe(false)
    expect(Array.from(new Uint8Array(await request.arrayBuffer()))).toEqual([0, 255, 8])
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
  }) }
  const ingress = hiveIngress({ ...env, HIVE_SAGE_INGRESS: binding as unknown as Fetcher })
  const response = await ingress.fetcher(ingress.base + '/v1/chat/with-file?x=1', {
    method: 'POST',
    headers: {
      authorization: 'Bearer backend',
      'content-type': 'application/octet-stream',
      cookie: 'private',
      'x-hive-github-owner-token': 'untrusted',
      'x-sage-hive-ingress-token': 'wrong',
    },
    body: new Uint8Array([0, 255, 8]),
  })
  expect(response.body).toBe(stream)
  expect(await response.text()).toBe('data: result\n\n')
  expect(publicFetch).not.toHaveBeenCalled()
  expect(binding.fetch).toHaveBeenCalledTimes(1)
})
test('denies redirects and off-contract routes without public fallback', async () => {
  const binding = { fetch: vi.fn(async () => Response.redirect('https://public.example')) }
  const ingress = hiveIngress({ ...env, HIVE_SAGE_INGRESS: binding as unknown as Fetcher })
  for (const path of ['https://public.example/v1/chat', 'https://hive.sage.internal/_sage/wake', 'https://hive.sage.internal/v1/%2fsecret', 'https://hive.sage.internal/private']) {
    await expect(ingress.fetcher(path)).rejects.toThrow()
  }
  expect(binding.fetch).not.toHaveBeenCalled()
  await expect(ingress.fetcher('https://hive.sage.internal/readyz')).rejects.toThrow('redirect denied')
  expect(binding.fetch).toHaveBeenCalledTimes(1)
})

test('wake binding forwards a dedicated credential only on its exact route and not the HIVE admin bearer', async () => {
  const wake = 'w'.repeat(43)
  const admin = 'a'.repeat(256)
  const binding = { fetch: vi.fn(async (request: Request) => {
    if (new URL(request.url).pathname === '/_sage/wake') {
      expect(request.headers.get('authorization')).toBe('Bearer ' + wake)
      expect(request.headers.get('x-sage-hive-ingress-token')).toBe(token)
      expect(request.headers.has('x-hive-github-owner-token')).toBe(false)
      expect(request.headers.has('cookie')).toBe(false)
    } else {
      expect(request.headers.get('authorization')).toBe('Bearer ' + admin)
    }
    return Response.json({ ok: true, state: 'starting' })
  }) }
  const ingress = hiveIngress({ ...env, HIVE_ADMIN_TOKEN: admin, HIVE_SAGE_WAKE_TOKEN: wake, HIVE_SAGE_INGRESS: binding as unknown as Fetcher })
  await ingress.fetcher('https://hive.sage.internal/_sage/wake', {
    method: 'POST', headers: { authorization: 'Bearer ' + admin, 'x-hive-github-owner-token': 'owner', cookie: 'secret' },
  })
  await ingress.fetcher('https://hive.sage.internal/readyz', { headers: { authorization: 'Bearer ' + admin } })
  expect(binding.fetch).toHaveBeenCalledTimes(2)
})

test('missing, malformed, reused ingress or backend credential cannot be used to wake HIVE', async () => {
  const admin = 'a'.repeat(43)
  const binding = { fetch: vi.fn(async () => Response.json({ ok: true })) }
  const publicFetch = vi.spyOn(globalThis, 'fetch')
  for (const wake of [undefined, 'short', 'w'.repeat(129), ' '.repeat(43), token, admin]) {
    const ingress = hiveIngress({ ...env, HIVE_ADMIN_TOKEN: admin, HIVE_SAGE_WAKE_TOKEN: wake, HIVE_SAGE_INGRESS: binding as unknown as Fetcher })
    expect(ingress.base).toBe('https://hive.sage.internal') // normal signed-in reads retain their independent route
    await expect(ingress.fetcher('https://hive.sage.internal/_sage/wake', {
      method: 'POST', headers: { authorization: 'Bearer ' + admin },
    })).rejects.toThrow('wake unavailable')
  }
  expect(binding.fetch).not.toHaveBeenCalled()
  expect(publicFetch).not.toHaveBeenCalled()
})
