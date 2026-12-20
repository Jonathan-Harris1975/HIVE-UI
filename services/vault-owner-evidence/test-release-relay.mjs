import { test } from 'node:test'
import assert from 'node:assert/strict'
import { timingSafeEqual } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { generateKeyPair, SignJWT } from 'jose'
import { verifyAccessJwt } from './access-jwt.mjs'
import { verifyAccessJwt as legacyVerifier } from './delivery-access.mjs'
import { canonical, control, durableDispatch, evidenceUrl, internal, ownerFetch, ownerUrl, RelayState, runtimeFetch, upload } from './release-relay.mjs'

const at = 1_800_000_000
const instance = 'a'.repeat(32), delivery = 'b'.repeat(32), audience = '0'.repeat(64)
const origin = 'https://hive.jonathan-harris.online'
const bytes = new TextEncoder().encode('synthetic ciphertext fixture')
const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  (v) => v.toString(16).padStart(2, '0')).join('')
const good = { delivery_id: delivery, sha256: hash, size_bytes: bytes.length, expires_at: at + 50 }
const service = '1'.repeat(32) + '.access'
const issuer = 'https://fixture.cloudflareaccess.com'
const bearer = 'z'.repeat(43)
const jwt = { iss: issuer, aud: [audience], type: 'app', common_name: service, sub: '', iat: at - 1, exp: at + 90 }
const runtimeHeaders = { authorization: 'Bearer ' + bearer, 'cf-access-jwt-assertion': 'fake.fixture.assertion' }
const json = (v) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: canonical(v) })
const storage = () => {
  const db = new DatabaseSync(':memory:')
  return { transactionSync(fn) {
    db.exec('BEGIN IMMEDIATE')
    try { const result = fn(); db.exec('COMMIT'); return result } catch (e) { db.exec('ROLLBACK'); throw e }
  }, sql: { exec(text, ...args) {
    const statement = db.prepare(text)
    if (text.startsWith('SELECT')) return { one: () => statement.get(...args) }
    if (text.includes('RETURNING')) return statement.all(...args)
    return { rowsWritten: Number(statement.run(...args).changes) }
  } } }
}
const socket = () => ({
  attachment: { epoch: '3'.repeat(32), expiry: at + 90, spent: false }, readyState: 1, sent: [],
  send(text) { this.sent.push(text) }, close() { this.readyState = 3 },
  deserializeAttachment() { return this.attachment }, serializeAttachment(value) { this.attachment = value },
})
const fixture = (store = storage()) => {
  const s = socket()
  const relay = new RelayState({
    sockets: () => [s], open: () => new Response(null, { status: 204 }), instance, clock: () => at,
    admit: (id, expiry, now) => durableDispatch(store, id, expiry, now),
  })
  const captured = []
  const env = {
    VAULT_RELEASE_RELAY_ENABLED: 'true', VAULT_RELEASE_RELAY_ACCESS_ISSUER: issuer,
    VAULT_RELEASE_RELAY_ACCESS_AUDIENCE: audience, VAULT_RELEASE_RELAY_ACCESS_CLIENT_ID: service,
    VAULT_RELEASE_RELAY_RUNTIME_BEARER: bearer, VAULT_RELEASE_RELAY_INSTANCE: instance, VAULT_RELEASE_RELAY_UI_ORIGIN: origin,
    VAULT_RELEASE_RELAY_STATE: { getByName(id) {
      assert.equal(id, instance)
      return { fetch(request) { captured.push(request); return relay.fetch(request) } }
    } },
    VAULT_RELEASE_RELAY_EVIDENCE: { async fetch(req) {
      assert.equal(req.url, evidenceUrl)
      assert.deepEqual(await req.json(), { delivery_id: delivery, origin, session_id: 'w'.repeat(24) })
      return Response.json({ ...good, status: 'verified', object_id: 'd'.repeat(32), manifest_sha256: 'e'.repeat(64) },
        { headers: { 'cache-control': 'no-store' } })
    } },
  }
  const owner = (signal) => ownerFetch(new Request(ownerUrl, { ...json({ delivery_id: delivery, origin, session_id: 'w'.repeat(24) }), signal }),
    env, () => at)
  const call = (request, claims = jwt) => runtimeFetch(request, env, async () => claims, () => at, timingSafeEqual)
  const send = (frame, headers = {}, body = bytes) => call(new Request(upload, {
    method: 'POST', body, headers: {
      ...runtimeHeaders, 'content-type': 'application/octet-stream', 'content-length': String(bytes.length),
      'x-vault-ticket': frame.ticket, 'x-vault-epoch': frame.epoch, 'x-vault-sha256': hash,
      'x-vault-release-state': 'claim-consumed', ...headers,
    },
  }))
  const frame = async () => {
    for (let i = 0; i < 30 && !s.sent.length; i++) await new Promise((r) => setTimeout(r, 1))
    assert.equal(s.sent.length, 1)
    const parsed = JSON.parse(s.sent[0])
    assert.equal(canonical(parsed), s.sent[0])
    assert.deepEqual(Object.keys(parsed), ['delivery_id', 'epoch', 'expires_at', 'instance', 'ticket'])
    assert.equal(parsed.expires_at, at + 25)
    return parsed
  }
  return { s, relay, env, owner, call, send, frame, captured }
}

test('default off and exact service auth for WSS; no public owner route or forwarded credentials', async () => {
  const f = fixture()
  const handshake = (extra = {}, url = control) => new Request(url, { headers: { ...runtimeHeaders, upgrade: 'websocket', ...extra } })
  f.env.VAULT_RELEASE_RELAY_ENABLED = 'false'
  assert.equal((await f.call(handshake())).status, 403)
  f.env.VAULT_RELEASE_RELAY_ENABLED = 'true'
  for (const claims of [{ ...jwt, aud: [audience, audience] }, { ...jwt, common_name: 'wrong' },
    { ...jwt, type: 'user' }, { ...jwt, sub: 'wrong' }, { ...jwt, exp: at }]) assert.equal((await f.call(handshake(), claims)).status, 403)
  for (const headers of [{ origin }, { cookie: 'fixture=value' }, { authorization: 'Bearer ' + 'm'.repeat(43) },
    { 'sec-websocket-protocol': 'unapproved' }, { range: 'bytes=0-1' }]) assert.equal((await f.call(handshake(headers))).status, 403)
  assert.equal((await f.call(handshake({}, control + '?extra=1'))).status, 403)
  assert.equal((await f.call(handshake({}, ownerUrl))).status, 403)
  assert.equal(f.captured.length, 0)
  assert.equal((await f.call(handshake())).status, 403, 'one socket only')
  assert.equal(f.captured.length, 1)
  assert.deepEqual([...f.captured[0].headers.keys()], ['upgrade', 'x-relay-auth-exp'])
})

test('private evidence → once-only control ticket → independently authenticated exact upload → no-store owner ciphertext', async () => {
  const f = fixture()
  const owner = f.owner()
  const frame = await f.frame()
  assert.equal(frame.instance, instance)
  assert.equal((await f.send({ ...frame, ticket: '6'.repeat(64) })).status, 403)
  const ack = await f.send(frame)
  assert.equal(ack.status, 200)
  assert.equal(ack.headers.get('cache-control'), 'no-store')
  assert.equal(ack.headers.get('content-type'), 'application/json')
  assert.equal(ack.headers.get('content-length'), '43')
  assert.equal(ack.headers.has('transfer-encoding'), false)
  assert.equal(ack.headers.has('content-encoding'), false)
  assert.deepEqual(new Uint8Array(await ack.arrayBuffer()), new TextEncoder().encode('{"status":"verified-ciphertext-handed-off"}'))
  const response = await owner
  assert.equal(response.headers.get('content-length'), String(bytes.length))
  assert.equal(response.headers.get('x-vault-sha256'), hash)
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes)
  assert.equal((await f.send(frame)).status, 403)
  assert.equal((await f.owner()).status, 403)
  assert.equal(f.s.sent.length, 1)
})

test('metadata, content tamper, truncation, overrun, disconnect and restart cannot replay admitted delivery', async () => {
  for (const scenario of ['metadata', 'tamper', 'short', 'long', 'disconnect']) {
    const db = storage()
    const f = fixture(db)
    const pending = f.owner()
    const frame = await f.frame()
    if (scenario === 'disconnect') {
      f.s.close()
      f.relay.clear(f.s)
    } else {
      let body = bytes, headers = {}
      if (scenario === 'metadata') headers = { 'x-vault-release-state': 'not-claimed' }
      if (scenario === 'tamper') body = new Uint8Array(bytes.length)
      if (scenario === 'short') body = bytes.subarray(0, bytes.length - 1)
      if (scenario === 'long') body = new Uint8Array(bytes.length + 1)
      assert.equal((await f.send(frame, headers, body)).status, 403)
    }
    assert.equal((await pending).status, 403)
    assert.equal((await f.send(frame)).status, 403)
    const restarted = fixture(db)
    assert.equal((await restarted.owner()).status, 403)
    assert.equal(restarted.s.sent.length, 0)
  }
})

test('owner abort after dispatch retires admission, never reports saved, brokers do not queue', async () => {
  const f = fixture(), controller = new AbortController()
  const pending = f.owner(controller.signal)
  await f.frame()
  assert.equal((await f.owner()).status, 403)
  controller.abort()
  assert.equal((await pending).status, 403)
  assert.equal(f.s.readyState, 3)
  assert.equal(f.s.sent.length, 1)
})

test('opaque SQLite admission is atomic, hard bounded and retires only expired permits', () => {
  const db = storage()
  assert.equal(durableDispatch(db, delivery, at + 5, at), true)
  assert.equal(durableDispatch(db, delivery, at + 5, at), false)
  for (let i = 0; i < 255; i++) assert.equal(durableDispatch(db, i.toString(16).padStart(32, '0'), at + 40, at), true)
  assert.equal(durableDispatch(db, 'f'.repeat(32), at + 40, at), false)
  assert.equal(durableDispatch(db, 'f'.repeat(32), at + 40, at + 5), true)
})


test('the production pinned JWT verifier rejects modifying the signature under the same claimed service', async () => {
  assert.equal(legacyVerifier, verifyAccessJwt)
  const { privateKey, publicKey } = await generateKeyPair('RS256')
  const token = await new SignJWT({ type: 'app', common_name: service, sub: '' })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuedAt().setIssuer(issuer).setAudience([audience]).setExpirationTime('2m').sign(privateKey)
  assert.equal((await verifyAccessJwt(token, { issuer, audience }, publicKey)).common_name, service)
  const parts = token.split('.')
  parts[2] = (parts[2][0] === 'a' ? 'b' : 'a') + parts[2].slice(1)
  await assert.rejects(verifyAccessJwt(parts.join('.'), { issuer, audience }, publicKey))
  await assert.rejects(verifyAccessJwt(token, { issuer, audience: '8'.repeat(64) }, publicKey))
})
