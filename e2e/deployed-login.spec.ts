import { expect, test, type APIRequestContext, type APIResponse } from '@playwright/test'
import { deployedLogin } from './deployed-login'

type PostOptions = NonNullable<Parameters<APIRequestContext['post']>[1]>
function fixture(replies: (number | 'lost' | 'malformed')[]) {
  const calls: PostOptions[] = []
  let time = 0
  const post = async (url: string, options?: PostOptions) => {
    expect(url).toBe('/api/auth/login')
    calls.push(options!)
    const next = replies.shift() ?? 202
    if (next === 'lost') throw new Error('lost receipt')
    const status = next === 'malformed' ? 200 : next
    return {
      status: () => status,
      json: async () => next === 'malformed' ? {} : status === 200 ? { ok: true, authenticated: true } : { code: 'hive_waking' },
      dispose: async () => undefined,
    } as unknown as APIResponse
  }
  return {
    request: { post }, calls, wait: async (ms: number) => { time += ms }, now: () => time,
  }
}
const origin = 'https://fixture.invalid'

test('warm deployed login has one keyed start', async () => {
  const f = fixture([200])
  await deployedLogin(f.request, origin, 'fixture', f.wait, f.now)
  expect(f.calls.map(c => c.headers?.['x-hive-login-wake'])).toEqual(['start'])
  expect(f.calls[0].maxRetries).toBe(0)
})

test('cold and ambiguous start only poll a single stable attempt', async () => {
  const f = fixture(['lost', 202, 202, 200])
  await deployedLogin(f.request, origin, 'fixture', f.wait, f.now)
  expect(f.calls.map(c => c.headers?.['x-hive-login-wake'])).toEqual(['start', 'poll', 'poll', 'poll'])
  expect(new Set(f.calls.map(c => c.headers?.['x-hive-login-attempt'])).size).toBe(1)
  expect(f.calls[0].headers?.['x-hive-login-attempt']).toMatch(/^[0-9a-f-]{36}$/)
  expect(f.calls.every(c => c.timeout === 12_000 && c.maxRedirects === 0 && c.maxRetries === 0)).toBe(true)
})

test('terminal or malformed login receipt stops without retry', async () => {
  for (const status of [403, 503, 'malformed'] as const) {
    const f = fixture([status])
    await expect(deployedLogin(f.request, origin, 'fixture', f.wait, f.now)).rejects.toThrow(/without verified readiness/)
    expect(f.calls).toHaveLength(1)
  }
})

test('pending login is bounded to 150 seconds and never repeats start', async () => {
  const f = fixture([])
  await expect(deployedLogin(f.request, origin, 'fixture', f.wait, f.now)).rejects.toThrow(/150-second wake window/)
  expect(f.now()).toBe(150_000)
  expect(f.calls).toHaveLength(75)
  expect(f.calls.filter(c => c.headers?.['x-hive-login-wake'] === 'start')).toHaveLength(1)
})
