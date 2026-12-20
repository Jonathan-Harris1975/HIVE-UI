import { describe, expect, test } from 'vitest'
import { createPrivateBrowserFixture } from './browser-control-custody'
import { createSessionToken, sessionCookie } from './security'

const host = 'https://hive.jonathan-harris.online'
const root = host + '/api/private-browser-fixture'
const secret = 'test-only-operator-session-credential'
const initial = 2_000_000_000

async function opened(response: Response) {
  expect(response.status).toBe(200)
  return await response.json() as { lease: string; expires: number; view: unknown }
}

async function fixture() {
  let now = initial
  const gateway = createPrivateBrowserFixture(secret, () => now)
  const issue = async (owner = true, idle = 120) => (
    await createSessionToken(secret, 300, idle, false, true, initial, owner)
  ).token
  const own = await issue()
  function request(path: string, raw = '{}', token: string | null = own, origin = host, method = 'POST', extra = {}) {
    return gateway(new Request(root + path, {
      method, headers: { origin, 'content-type': 'application/json', ...(token ? { cookie: sessionCookie(token, 300) } : {}), ...extra },
      ...(method === 'POST' ? { body: raw } : {}),
    }))
  }
  const open = async (token = own) => request('/open', '{}', token)
  return { request, open, issue, now: (newNow: number) => { now = newNow }, own }
}

describe('synthetic HIVE-owned browser control', () => {
  test('one session explicitly opens, moves through the fixture, and closes without a provider link', async () => {
    const f = await fixture()
    const r = await f.open()
    expect(r.status).toBe(200)
    expect(r.headers.get('Cache-Control')).toBe('no-store')
    expect(r.headers.get('Referrer-Policy')).toBe('no-referrer')
    const data = await opened(r)
    expect(Object.keys(data).sort()).toEqual(['expires', 'lease', 'view'])
    expect(data.expires).toBe(initial + 60)
    expect(data.view).toMatchObject({ page: 'start', action: 'open_details', seq: 0 })
    const action = (name: string, seq: number) => f.request('/action', JSON.stringify({ lease: data.lease, seq, action: name }))
    const moved = await action('open_details', 0)
    expect(await moved.json()).toEqual({ view: { title: 'Fixture details', page: 'details', action: 'go_back', seq: 1 } })
    expect((await action('open_details', 0)).status).toBe(409)
    expect(await (await action('close', 1)).json()).toEqual({ closed: true })
    expect((await action('go_back', 1)).status).toBe(404)
  })

  test('requires a real signed HIVE owner session on open and every action', async () => {
    const f = await fixture()
    expect((await f.request('/open', '{}', null)).status).toBe(401)
    expect((await f.open('forged')).status).toBe(401)
    expect((await f.open(await f.issue(false))).status).toBe(403)
    const { lease } = await opened(await f.open())
    const advance = JSON.stringify({ lease, seq: 0, action: 'open_details' })
    expect((await f.request('/action', advance, null)).status).toBe(401)
    expect((await f.request('/action', advance, await f.issue())).status).toBe(404)
    expect((await f.request('/action', advance, await f.issue(false))).status).toBe(403)
    expect((await f.request('/action', advance)).status).toBe(200)
  })

  test('rejects cross-origin and noncanonical routes and methods', async () => {
    const f = await fixture()
    expect((await f.request('/open', '{}', f.own, 'https://other.example')).status).toBe(403)
    expect((await f.request('/open', '{}', f.own, host, 'POST', { 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403)
    expect((await f.request('/open?url=example')).status).toBe(404)
    expect((await f.request('/open/', '{}')).status).toBe(404)
    expect((await f.request('/open', '{}', f.own, host, 'GET')).status).toBe(405)
  })

  test('refuses injected destinations, credentials, extra fields and overly large or ambiguous requests', async () => {
    const f = await fixture()
    for (const raw of ['{"url":"https://example.com"}', ' {"open":true}', ' {"open":true,"open":true}', '"x"', '[]',
      ' '.repeat(193), '{"credential":"fixture-only"}']) expect((await f.request('/open', raw)).status).toBe(400)
    const { lease } = await opened(await f.open())
    for (const op of [{ lease, seq: 0, action: 'type', text: 'sample' },
      { lease, seq: 0, action: 'open_details', providerLink: 'example' }, { lease, seq: -1, action: 'open_details' }])
      expect((await f.request('/action', JSON.stringify(op))).status).toBe(400)
    expect((await f.request('/action', '{"lease":"'+lease+'","seq":0,"seq":0,"action":"open_details"}')).status).toBe(400)
  })

  test('admits at most one concurrent lease and rejects an expired tab', async () => {
    const f = await fixture()
    const results = await Promise.all([f.open(), f.open(), f.open()])
    expect(results.map(r => r.status).sort()).toEqual([200, 409, 409])
    const success = results.find(r => r.status === 200)!
    const { lease } = await opened(success)
    f.now(initial + 60)
    expect((await f.request('/action', JSON.stringify({ lease, seq: 0, action: 'open_details' }))).status).toBe(404)
    expect((await f.open()).status).toBe(200)
  })

  test('lease ends at HIVE session idle expiry even if its own hard limit is longer', async () => {
    const f = await fixture()
    const short = await f.issue(true, 10)
    expect((await opened(await f.open(short))).expires).toBe(initial + 10)
    f.now(initial + 10)
    expect((await f.open(short)).status).toBe(401)
    expect((await f.open()).status).toBe(200)
  })

  test('weak or absent fixture credentials cannot open a route', async () => {
    const request = new Request(root + '/open', { method: 'POST', headers: { origin: host }, body: '{}' })
    const fake = createPrivateBrowserFixture('')
    expect((await fake(request)).status).toBe(503)
  })
})
