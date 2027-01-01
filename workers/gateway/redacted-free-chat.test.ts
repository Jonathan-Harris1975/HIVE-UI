import { fixturePrivateIngress } from './hive-private-fixture.test-helper'
import { afterEach, expect, test, vi } from 'vitest'
import gateway from './index'
import { createSessionToken, sessionCookie } from './security'
import { redactedFreeChatModel } from '../../shared/redacted-analysis'

const origin = 'https://hive.example'
const path = '/api/v1/chat/redacted-free'
const signing = 'test-only-session-signing-fixture'
const bearer = 'fixture-only-hive-edge-bearer'
const payload = { text: 'A fictional question.', acknowledged: true }

async function signed(route: string, init: RequestInit = {}, withOrigin = true) {
  const { token } = await createSessionToken(signing, 600, 300, false, false)
  const headers = new Headers(init.headers)
  headers.set('cookie', sessionCookie(token, 600))
  if (withOrigin) headers.set('origin', origin)
  if (init.body) headers.set('content-type', 'application/json')
  return new Request(origin + route, { ...init, headers })
}

function setup() {
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected request'))
  const env = {
    HIVE_UI_SESSION_SECRET: signing,
    HIVE_SECURE_CF_CHAT_ENABLED: 'true',
    ...fixturePrivateIngress,
    HIVE_ADMIN_TOKEN: bearer,
    HIVE_API_FALLBACK_URLS: 'https://must-not-use.example.invalid',
  } as unknown as Parameters<typeof gateway.fetch>[1]
  return { fetch, env }
}
afterEach(() => vi.restoreAllMocks())

test('signed same-origin exact method and independent default-off flag', async () => {
  const { fetch, env } = setup()
  expect((await gateway.fetch(new Request(origin + path + '/status'), env)).status).toBe(401)
  expect((await gateway.fetch(await signed(path + '/status?x=1'), env)).status).toBe(404)
  expect((await gateway.fetch(await signed(path + '/other'), env)).status).toBe(404)
  expect((await gateway.fetch(await signed(path), env)).status).toBe(405)
  expect((await gateway.fetch(await signed(path, { method: 'POST', body: JSON.stringify(payload) }, false), env)).status).toBe(403)
  const off = { ...env, HIVE_SECURE_CF_CHAT_ENABLED: undefined }
  expect(await (await gateway.fetch(await signed(path + '/status'), off)).json()).toEqual({ enabled: false })
  expect((await gateway.fetch(await signed(path, { method: 'POST', body: JSON.stringify(payload) }), off)).status).toBe(503)
  expect(fetch).not.toHaveBeenCalled()
})

test('history, files, secret, link, duplicate and missing acknowledgement blocked before transport', async () => {
  const { fetch, env } = setup()
  for (const value of [
    { ...payload, history: [] }, { ...payload, files: [] }, { ...payload, acknowledged: false },
    { ...payload, text: 'password=' + 'SyntheticCredentialNotSent' },
    { ...payload, text: 'https://example.com' }, { ...payload, text: 'x'.repeat(4097) },
  ]) {
    expect((await gateway.fetch(await signed(path, { method: 'POST', body: JSON.stringify(value) }), env)).status).toBe(400)
  }
  expect((await gateway.fetch(await signed(path, { method: 'POST', body: '{"text":"A","text":"B","acknowledged":true}' }), env)).status).toBe(400)
  expect(fetch).not.toHaveBeenCalled()
})

test('one fixed request, projected reply, no analysis or provider fallback', async () => {
  const { fetch, env } = setup()
  fetch.mockResolvedValueOnce(Response.json({ ok: true, reply: 'A fictional answer.', model: redactedFreeChatModel }))
  const response = await gateway.fetch(await signed(path, { method: 'POST', body: JSON.stringify(payload) }), env)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ ok: true, reply: 'A fictional answer.', model: redactedFreeChatModel })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch.mock.calls[0]![0]).toBe('https://hive.sage.internal/v1/chat/redacted-free')
  const init = fetch.mock.calls[0]![1]!
  expect(init.body).toBe(JSON.stringify(payload))
  expect(new Headers(init.headers).get('authorization')).toBe('Bearer ' + bearer)
  expect(init.redirect).toBe('manual')
})

test('429 is not retried and unexpected output held', async () => {
  const { fetch, env } = setup()
  fetch.mockResolvedValueOnce(Response.json({ ok: false, reason: 'quota_exhausted' }, { status: 429 }))
  expect((await gateway.fetch(await signed(path, { method: 'POST', body: JSON.stringify(payload) }), env)).status).toBe(429)
  expect(fetch).toHaveBeenCalledTimes(1)
  fetch.mockResolvedValueOnce(Response.json({ ok: true, reply: 'https://example.com', model: redactedFreeChatModel }))
  expect((await gateway.fetch(await signed(path, { method: 'POST', body: JSON.stringify(payload) }), env)).status).toBe(503)
  expect(fetch).toHaveBeenCalledTimes(2)
})
