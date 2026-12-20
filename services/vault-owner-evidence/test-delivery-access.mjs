import assert from 'node:assert/strict'
import { timingSafeEqual } from 'node:crypto'
import test from 'node:test'
import { generateKeyPair, SignJWT } from 'jose'
import { handleDeliveryEvidence, verifyAccessJwt } from './delivery-access.mjs'

Object.defineProperty(crypto.subtle, 'timingSafeEqual', { value: timingSafeEqual })
const actor = '123456'
const origin = 'https://hive.example.invalid'
const issuer = 'https://vault-test.cloudflareaccess.com'
const access = 'b'.repeat(32) + '.access'
const audience = 'c'.repeat(64)
const instance = 'd'.repeat(32)
const delivery_id = 'e'.repeat(32)
const bearer = 'Z'.repeat(43)
const host = 'hive-vault-delivery-evidence.example.invalid'
const path = '/v1/owner-delivery-evidence/consume'
const now = Math.floor(Date.now() / 1000)
const k = await generateKeyPair('RS256')
const fake = await generateKeyPair('RS256')
const claims = { iss: issuer, aud: [audience], sub: '', common_name: access, type: 'app', iat: now - 1, exp: now + 60 }
const raw = Buffer.from('{}').toString('base64url')
const expected = {
  delivery_id, manifest_b64: raw, approval_proof: 'a.b.' + 'Z'.repeat(86),
  context: { actor, origin, nonce: Buffer.alloc(32, 1).toString('base64url'), verified_at: now },
  custody: { instance, object_id: 'f'.repeat(32), sha256: '9'.repeat(64), size_bytes: 9 * 1024 * 1024 },
}
const sign = (changes = {}, key = k.privateKey) => new SignJWT({ ...claims, ...changes })
  .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
  .sign(key)
const verify = (value, policy) => verifyAccessJwt(value, policy, k.publicKey)

async function req(assertion, auth = bearer, data = { delivery_id, instance }, headers = {}) {
  return new Request('https://' + host + path, {
    method: 'POST', body: JSON.stringify(data),
    headers: { 'authorization': 'Bearer ' + auth, 'content-type': 'application/json',
      'cf-access-jwt-assertion': assertion ?? await sign(), ...headers },
  })
}

function fixture(change = {}, returned = expected) {
  const calls = []
  const env = {
    VAULT_DELIVERY_ACCESS_ENABLED: 'true', VAULT_DELIVERY_ACCESS_HOST: host, VAULT_DELIVERY_ACCESS_ISSUER: issuer,
    VAULT_DELIVERY_ACCESS_AUDIENCE: audience, VAULT_DELIVERY_ACCESS_CLIENT_ID: access,
    VAULT_DELIVERY_INSTANCE: instance, VAULT_DELIVERY_RUNTIME_CALLER_TOKEN: bearer,
    VAULT_DELIVERY_OWNER_ID: actor, VAULT_DELIVERY_OWNER_ORIGIN: origin,
    VAULT_DELIVERY_EVIDENCE_RELEASE: { async fetch(request) {
      calls.push('consume')
      assert.equal(request.url, 'https://vault-approval-evidence.internal' + path)
      assert.equal(request.headers.has('authorization'), false)
      assert.equal(request.headers.has('cf-access-jwt-assertion'), false)
      assert.deepEqual(await request.json(), { delivery_id, instance })
      return Response.json(returned, { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
    } },
    ...change,
  }
  return { calls, env }
}

test('real signed Access service token and distinct caller bearer yield only exact canonical metadata', async () => {
  const { env, calls } = fixture()
  const r = await handleDeliveryEvidence(await req(), env, verify, () => now)
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'application/json')
  assert.equal(r.headers.get('cache-control'), 'no-store')
  const body = await r.text()
  assert.equal(Number(r.headers.get('content-length')), Buffer.byteLength(body))
  assert.deepEqual(JSON.parse(body), expected)
  assert.ok(body.indexOf('"nonce"') < body.indexOf('"origin"'), 'nested keys must be recursively stable for Python')
  assert.equal(r.headers.has('content-disposition'), false)
  assert.deepEqual(calls, ['consume'])
})

test('wrong JWT key, issuer, audience, multiple audiences, role, identity or expiry refuses before lease', async () => {
  const { env, calls } = fixture()
  const assertions = [await sign({}, fake.privateKey)]
  for (const patch of [{ iss: 'https://else.cloudflareaccess.com' }, { aud: ['c'.repeat(64), 'f'.repeat(64)] },
    { aud: ['f'.repeat(64)] }, { common_name: '0'.repeat(32) + '.access' }, { sub: 'owner-human' },
    { type: 'org' }, { iat: now + 1 }, { exp: now - 1 }, { nbf: now + 1 }]) assertions.push(await sign(patch))
  for (const t of assertions) assert.equal((await handleDeliveryEvidence(await req(t), env, verify, () => now)).status, 403)
  assert.deepEqual(calls, [])
})

test('bad app bearer, wrong instance, browser cookie/origin and inactive configuration never consume', async () => {
  const { env, calls } = fixture()
  const t = await sign()
  const cases = [
    [await req(t, 'Y'.repeat(43)), env],
    [await req(t, bearer, { delivery_id, instance: '1'.repeat(32) }), env],
    [await req(t, bearer, { delivery_id, instance }, { origin }), env],
    [await req(t, bearer, { delivery_id, instance }, { cookie: 'proof=not-approved' }), env],
    [await req(t), { ...env, VAULT_DELIVERY_ACCESS_ENABLED: 'false' }],
  ]
  for (const [request, config] of cases) assert.equal((await handleDeliveryEvidence(request, config, verify, () => now)).status, 403)
  assert.deepEqual(calls, [])
})

test('matching service never releases mismatched owner/receipt, file content or data outside byte cap', async () => {
  for (const bad of [
    { ...expected, context: { ...expected.context, actor: '0' } },
    { ...expected, custody: { ...expected.custody, size_bytes: 9 * 1024 * 1024 + 1 } },
    { ...expected, bytes_b64: 'not-returned' },
  ]) {
    const { env, calls } = fixture({}, bad)
    const r = await handleDeliveryEvidence(await req(), env, verify, () => now)
    assert.equal(r.status, 403)
    assert.deepEqual(await r.json(), { status: 'denied' })
    assert.deepEqual(calls, ['consume'])
  }
})
