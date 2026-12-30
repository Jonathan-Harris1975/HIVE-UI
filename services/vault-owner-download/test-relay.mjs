import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { noPublicRoute, relay } from './relay.mjs'

const origin = 'https://hive.example.invalid'
const input = { delivery_id: 'a'.repeat(32), origin, session_id: 'OwnerSignedSession' }
const creds = 'A'.repeat(43)
const inputUrl = 'https://vault-owner-download.internal/v1/approved-owner-ciphertext'
const canonical = (v) => JSON.stringify(Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])))
const req = (data = input) => new Request(inputUrl, { method: 'POST',
  headers: { 'content-type': 'application/json' }, body: canonical(data) })

function testEnv({ expected = new Uint8Array([0x85, 1, 2, 3]), received = expected,
  metadata = {}, network = {}, config = {} } = {}) {
  const calls = []
  const sha = createHash('sha256').update(expected).digest('hex')
  return { calls, env: {
    VAULT_OWNER_RELAY_ENABLED: 'true', VAULT_RELAY_UI_ORIGIN: origin, VAULT_CRYPTO_RELEASE_CALLER_TOKEN: creds,
    VAULT_BROWSER_DELIVERY_EVIDENCE: { async fetch(r) {
      calls.push('owner')
      assert.equal(r.url, 'https://vault-approval-evidence.internal/v1/owner-delivery-evidence/inspect')
      assert.equal(r.redirect, 'error')
      assert.deepEqual(await r.json(), input)
      const data = canonical({ status: 'verified', delivery_id: input.delivery_id, object_id: 'b'.repeat(32),
        sha256: sha, size_bytes: expected.length, manifest_sha256: 'c'.repeat(64), expires_at: 1040, ...metadata })
      return new Response(data, { status: 200, headers: { 'content-type': 'application/json',
        'content-length': String(data.length), 'cache-control': 'no-store' } })
    } },
    VAULT_CRYPTO_RELEASE_VPC: { async fetch(r) {
      calls.push('runtime')
      assert.equal(r.url, 'http://hive-vault-crypto.hive-vault.internal:8000/v1/owner-ciphertext-release')
      assert.equal(r.redirect, 'error')
      assert.equal(r.headers.get('authorization'), 'Bearer ' + creds)
      assert.deepEqual(await r.json(), { delivery_id: input.delivery_id })
      return new Response(received, { status: network.status ?? 200, headers: {
        'content-type': 'application/octet-stream', 'content-length': String(expected.length),
        'x-vault-sha256': sha, 'x-vault-release-state': 'claim-consumed', 'cache-control': 'no-store, no-transform', ...network.headers,
      } })
    } },
    ...config,
  } }
}

test('sole scoped VPC request preserves only verified ciphertext and strips internal release state', async () => {
  const fixture = testEnv()
  const r = await relay(req(), fixture.env, () => 1000)
  assert.equal(r.status, 200)
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()), new Uint8Array([0x85, 1, 2, 3]))
  assert.equal(r.headers.get('content-length'), '4')
  assert.equal(r.headers.get('cache-control'), 'no-store')
  assert.equal(r.headers.has('x-vault-release-state'), false)
  assert.equal(r.headers.has('content-disposition'), false)
  assert.deepEqual(fixture.calls, ['owner', 'runtime'])
})

test('9 MiB authentic ciphertext including overhead is held and returned fixed-size', async () => {
  const file = new Uint8Array(9 * 1024 * 1024)
  file.set([0x85, 1, 2])
  const fixture = testEnv({ expected: file })
  const r = await relay(req(), fixture.env, () => 1000)
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-length'), String(file.length))
  assert.equal((await r.arrayBuffer()).byteLength, file.length)
})

test('oversized, expired, different receipt and missing configured binding do not contact runtime', async () => {
  for (const options of [
    { metadata: { size_bytes: 9 * 1024 * 1024 + 1 } },
    { metadata: { expires_at: 999 } },
    { metadata: { delivery_id: '0'.repeat(32) } },
    { config: { VAULT_CRYPTO_RELEASE_VPC: undefined } },
    { config: { VAULT_OWNER_RELAY_ENABLED: 'false' } },
  ]) {
    const fixture = testEnv(options)
    assert.equal((await relay(req(), fixture.env, () => 1000)).status, 403)
    assert.equal(fixture.calls.includes('runtime'), false)
  }
  const fixture = testEnv()
  assert.equal((await relay(req({ ...input, origin: 'https://other.example.invalid' }), fixture.env, () => 1000)).status, 403)
  assert.deepEqual(fixture.calls, [])
  assert.equal(noPublicRoute().status, 403)
})

test('network redirect, mislabeled state, wrong checksums and truncated data fail closed without retry', async () => {
  for (const options of [
    { network: { status: 302 } },
    { network: { headers: { 'x-vault-release-state': 'downloaded' } } },
    { network: { headers: { 'content-encoding': 'gzip' } } },
    { received: new Uint8Array([0x85, 1, 2, 4]) },
    { received: new Uint8Array([0x85, 1, 2]) },
    { received: new Uint8Array([0x85, 1, 2, 3, 4]) },
  ]) {
    const fixture = testEnv(options)
    const r = await relay(req(), fixture.env, () => 1000)
    assert.equal(r.status, 403)
    assert.deepEqual(await r.json(), { status: 'denied' })
    assert.deepEqual(fixture.calls, ['owner', 'runtime'])
  }
})

test('selected direct owner inbound requires exact work identity and independent handoff before bytes', async () => {
  const work={version:1,service:'vault-crypto',lane:'owner-inbound',deliveryId:input.delivery_id,
    bootId:'1'.repeat(32),epochId:'2'.repeat(32),workId:'3'.repeat(32)}
  for(const failed of [null,'bind','missing']) {
    const f=testEnv({config:{VAULT_OWNER_CUSTODY_ENABLED:'true',VAULT_OWNER_CUSTODY_BIND_TOKEN:'T'.repeat(43)},
      network:{headers:{'x-vault-boot-id':work.bootId,'x-vault-work-epoch-id':work.epochId,
        'x-vault-work-id':failed==='missing'?'invalid':work.workId}}})
    const calls=[]
    const r=await relay(req(),f.env,()=>1000,async(_,action,body)=>{
      assert.deepEqual(body,work);calls.push(action);return failed!==action
    })
    if(failed===null) {
      assert.equal(r.status,200)
      assert.equal(r.headers.get('x-vault-owner-protocol'),'receipt-v1')
      assert.equal(r.headers.has('x-vault-work-id'),false)
      assert.deepEqual(calls,['verify','bind','handoff'])
    } else {
      assert.equal(r.status,403)
      assert.deepEqual(calls,failed==='missing'?[]:['verify','bind'])
    }
  }
})
