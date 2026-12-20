import { expect, test, vi, afterEach } from 'vitest'
import gateway from './index'
import { PrivateBrowserTest } from './browser-control-live-fixture'
import { createSessionToken, sessionCookie } from './security'

const secret = 'test-private-browser-gateway-secret'
const origin = 'https://hive.jonathan-harris.online'
const root = '/api/private-browser-fixture'
const envType = { HIVE_UI_SESSION_SECRET: secret, HIVE_API_BASE_URL: 'https://hive-backend.example' }

afterEach(() => vi.restoreAllMocks())

async function setup(enabled = true) {
  const object = new PrivateBrowserTest({} as DurableObjectState, envType)
  const stub = vi.fn((url: RequestInfo | URL, opts?: RequestInit) => object.fetch(new Request(url, opts)))
  const env = {
    ...envType,
    HIVE_PRIVATE_BROWSER_TEST_ENABLED: enabled ? 'true' : 'false',
    PRIVATE_BROWSER_TEST: { idFromName: vi.fn(), get: () => ({ fetch: stub }) },
  } as unknown as Parameters<typeof gateway.fetch>[1]
  const owner = (await createSessionToken(secret, 3600, 1800, true, false)).token
  const anotherOwner = (await createSessionToken(secret, 3600, 1800, true, false)).token
  const notOwner = (await createSessionToken(secret, 3600, 1800, false, false)).token
  const req = (path: string, token: string | null = owner, body?: string, source = origin) =>
    gateway.fetch(new Request(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      body,
      headers: { origin: source, ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { cookie: sessionCookie(token, 3600) } : {}) },
    }), env)
  return { req, stub, owner, anotherOwner, notOwner }
}

test('enabled operator fixture exercises the deployed gateway contract, including explicit logout', async () => {
  const { req, stub, owner, anotherOwner } = await setup()
  const foreign = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no external IO for fixture'))
  expect(await (await req(root + '/status')).json()).toEqual({ available: true })
  const opened = await req(root + '/open', owner, '{}')
  expect(opened.status).toBe(200)
  const { lease } = await opened.json() as { lease: string }
  const op = (seq: number, action: string) => JSON.stringify({ lease, seq, action })
  expect((await req(root + '/action', anotherOwner, op(0, 'open_details'))).status).toBe(404)
  expect((await req(root + '/action', owner, op(0, 'open_details'))).status).toBe(200)
  expect((await req(root + '/action', owner, op(0, 'open_details'))).status).toBe(409)
  expect(await (await req('/api/auth/logout', owner, '{}')).json()).toMatchObject({ browser_test_release: 'closed' })
  expect((await req(root + '/action', owner, op(1, 'go_back'))).status).toBe(401)
  expect((await req(root + '/open', owner, '{}')).status).toBe(401)
  expect((await req(root + '/open', anotherOwner, '{}')).status).toBe(200)
  expect(stub).toHaveBeenCalled()
  expect(foreign).not.toHaveBeenCalled()
})

test('default off, authentication and route boundaries remain closed', async () => {
  const f = await setup(false)
  expect(await (await f.req(root + '/status')).json()).toEqual({ available: false })
  expect((await f.req(root + '/open', f.owner, '{}')).status).toBe(503)
  expect(f.stub).not.toHaveBeenCalled()
  const t = await setup()
  expect((await t.req(root + '/open', null, '{}')).status).toBe(401)
  expect(await (await t.req(root + '/status', t.notOwner)).json()).toEqual({ available: false })
  expect((await t.req(root + '/open', t.owner, '{}', 'https://untrusted.example')).status).toBe(403)
  expect((await t.req(root + '/internal-revoke', t.owner, '{}')).status).toBe(404)
  expect((await t.req(root + '/open?extra=1', t.owner, '{}')).status).toBe(404)
  expect((await t.req('/api/%70rivate-browser-fixture/open', t.owner, '{}')).status).toBe(404)
  expect(t.stub).not.toHaveBeenCalled()
})
