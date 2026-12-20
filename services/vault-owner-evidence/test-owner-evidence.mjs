import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import test from 'node:test'
import { isoCBOR } from '@simplewebauthn/server/helpers'
import { OwnerEvidence, canonical, ownerPolicy } from './owner-evidence.mjs'

const origin = 'https://approval.example.invalid'
const rpID = 'approval.example.invalid'
const owner = '123456'
const instance = 'a'.repeat(32)
const session_id = 'VaultSignedSessionFixture'
const identity_ref = 'c'.repeat(32)
const b64 = (v) => Buffer.from(v).toString('base64url')
const hex = (v) => createHash('sha256').update(v).digest('hex')
const bufferHash = (v) => createHash('sha256').update(v).digest()
const manifest = { version: 1, action: 'export-ciphertext', instance, grant: 'd'.repeat(32),
  object_id: 'e'.repeat(32), sha256: 'f'.repeat(64), size_bytes: 345, issued_at: 990, expires_at: 1100 }
const rawManifest = canonical(manifest)
const hash = hex(rawManifest)
const policyFields = { VAULT_OWNER_EVIDENCE_ENABLED: 'true', VAULT_EVIDENCE_ORIGIN: origin, VAULT_WEBAUTHN_RPID: rpID,
  VAULT_EVIDENCE_INSTANCE: instance, VAULT_EVIDENCE_OWNER_ID: owner }

function fixture() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk = publicKey.export({ format: 'jwk' })
  const cose = isoCBOR.encode(new Map([[1, 2], [3, -7], [-1, 1],
    [-2, new Uint8Array(Buffer.from(jwk.x, 'base64url'))], [-3, new Uint8Array(Buffer.from(jwk.y, 'base64url'))]]))
  const id = b64(Buffer.alloc(16, 14))
  const userHandle = b64(Buffer.alloc(32, 13))
  const env = { ...policyFields, VAULT_WEBAUTHN_OWNER_CREDENTIAL: JSON.stringify({
    id, user_handle: userHandle, initial_counter: 0, public_key: b64(cose),
  }) }
  const policy = ownerPolicy(env)
  assert.ok(policy)
  let now = 1000
  let data, last = Promise.resolve()
  const db = { atomic(change) {
    const next = last.then(async () => {
      const updated = await change(structuredClone(data))
      data = structuredClone(updated.after)
      return updated.result
    })
    last = next.catch(() => {})
    return next
  } }
  const calls = []
  function newCore() {
    return new OwnerEvidence({ policy, db, clock: () => now, oauth: async (given) => {
      calls.push(given)
      const { session_id: ignored, ...known } = given
      return { status: 'verified-purpose-bound', ...known, approval_oauth_token: `gho_${'Q'.repeat(40)}` }
    } })
  }
  const core = newCore()
  const staged = { session_id, origin, owner_id: owner, manifest_b64: b64(rawManifest), identity_ref, identity_at: 993 }
  const intent = (row) => ({ review_id: row.review_id, origin, session_id, manifest_sha256: hash, confirmation: 'approve-exact-ciphertext' })
  const browser = (r) => ({ review_id: r.review_id, origin, session_id })

  function credential(challenge, { UV = true, webOrigin = origin, webRP = rpID, crossOrigin = false, counter = 1 } = {}) {
    const cd = JSON.stringify({ type: 'webauthn.get', challenge, origin: webOrigin, crossOrigin })
    const ad = Buffer.concat([bufferHash(webRP), Buffer.from([1 | (UV ? 4 : 0), 0, 0, 0, counter])])
    const mac = sign('SHA256', Buffer.concat([ad, bufferHash(cd)]), privateKey)
    return { id, rawId: id, type: 'public-key', clientExtensionResults: {}, response: {
      userHandle, authenticatorData: b64(ad), clientDataJSON: b64(cd), signature: b64(mac),
    } }
  }
  async function armed() {
    const row = await core.stage(staged)
    await core.review(browser(row))
    return { row, options: (await core.options(intent(row))).options }
  }
  async function verified() {
    const { row, options } = await armed()
    now += 1
    await core.verify({ ...intent(row), credential: credential(options.challenge) })
    return row
  }
  const consume = (r) => ({ challenge: r.review_id, confirmation: 'approve-exact-ciphertext', manifest_sha256: hash, origin, session_id })
  return { core, newCore, fixtureEnv: env, calls, staged, intent, browser, credential, armed, verified, consume,
    setClock: (value) => { now = value } }
}

test('real valid, user-verified WebAuthn assertion permits exact one-use signer evidence, not OAuth alone', async () => {
  const f = fixture()
  const staged = await f.core.stage(f.staged)
  await assert.rejects(f.core.consume(f.consume(staged)))
  const view = await f.core.review(f.browser(staged))
  assert.equal(view.manifest_sha256, hash)
  assert.equal(view.sha256, manifest.sha256)
  const { options } = await f.core.options(f.intent(staged))
  assert.equal(options.userVerification, 'required')
  assert.equal(options.rpId, rpID)
  f.setClock(1002)
  const checked = await f.core.verify({ ...f.intent(staged), credential: f.credential(options.challenge) })
  assert.equal(checked.status, 'owner_verified')
  const r = await f.core.consume(f.consume(staged))
  assert.equal(r.owner_id, owner)
  assert.equal(r.manifest_sha256, hash)
  assert.equal(r.identity_at, 993)
  assert.equal(r.authenticated_at, 1002)
  assert.equal(f.calls.length, 1)
  await assert.rejects(f.newCore().consume(f.consume(staged)))
  assert.equal(f.calls.length, 1)
})

test('valid cryptographic signature but missing UV, wrong RP, wrong origin, cross-origin or stale challenge denies', async () => {
  for (const settings of [{ UV: false }, { webRP: 'wrong.example.invalid' }, { webOrigin: 'https://other.example.invalid' },
    { crossOrigin: true }, { differentChallenge: true }]) {
    const f = fixture()
    const { row, options } = await f.armed()
    await assert.rejects(f.core.verify({ ...f.intent(row),
      credential: f.credential(settings.differentChallenge ? b64(Buffer.alloc(32, 2)) : options.challenge, settings) }))
    await assert.rejects(f.core.consume(f.consume(row)))
    assert.deepEqual(f.calls, [])
  }
})

test('wrong session, altered displayed file, no click, unpinned credential and stale identity all fail closed', async () => {
  const f = fixture()
  const row = await f.core.stage(f.staged)
  await assert.rejects(f.core.review({ ...f.browser(row), session_id: 'OtherSignedTestSession' }))
  await rejectAltered()
  async function rejectAltered() {
    await f.core.review(f.browser(row))
    await assert.rejects(f.core.options({ ...f.intent(row), manifest_sha256: '0'.repeat(64) }))
    await assert.rejects(f.core.options({ ...f.intent(row), confirmation: 'oauth-callback' }))
    const { options } = await f.core.options(f.intent(row))
    await assert.rejects(f.core.verify({ ...f.intent(row), credential: { ...f.credential(options.challenge), id: 'never-enrolled' } }))
    f.setClock(1084)
    await assert.rejects(f.core.verify({ ...f.intent(row), credential: f.credential(options.challenge) }))
  }
})

test('trusted stage refuses different numeric identity, expired authorization and ambiguous exact manifest', async () => {
  const f = fixture()
  for (const invalid of [{ owner_id: '99991' }, { identity_at: 900 },
    { manifest_b64: b64(rawManifest.replace('"version":', '"version":1,"version":')) }]) {
    await assert.rejects(f.core.stage({ ...f.staged, ...invalid }))
  }
  assert.equal(f.calls.length, 0)
})

test('simultaneous same assertion gives exactly one winner across durable transaction boundary', async () => {
  const f = fixture()
  const { row, options } = await f.armed()
  const data = { ...f.intent(row), credential: f.credential(options.challenge) }
  const results = await Promise.allSettled([f.core.verify(data), f.newCore().verify(data)])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(results.filter(r => r.status === 'rejected').length, 1)
  const consume = await Promise.allSettled([f.core.consume(f.consume(row)), f.newCore().consume(f.consume(row))])
  assert.equal(consume.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(f.calls.length, 1)
})

test('exact proof retained for only one private runtime lease; no ciphertext can be returned', async () => {
  const f = fixture()
  const row = await f.verified()
  const permit = await f.core.consume(f.consume(row))
  const { privateKey } = generateKeyPairSync('ed25519')
  const header = b64(canonical({ alg: 'EdDSA', kid: 'fixture-key', typ: 'hive-vault-approval+jwt' }))
  const payload = b64(canonical({ sub: owner, nonce: permit.approval_session_nonce, exp: 1040,
    action: 'export-ciphertext', manifest_sha256: hash, grant: manifest.grant, object_id: manifest.object_id,
    instance, sha256: manifest.sha256, size_bytes: manifest.size_bytes }))
  const signature = b64(sign(null, Buffer.from(`${header}.${payload}`), privateKey))
  const proof = `${header}.${payload}.${signature}`
  const saved = await f.core.recordProof({ ...f.browser(row), manifest_sha256: hash, approval_proof: proof })
  assert.equal(saved.status, 'approval_recorded')
  assert.equal((await f.core.inspectDelivery({ delivery_id: saved.delivery_id, origin, session_id })).sha256, manifest.sha256)
  await assert.rejects(f.core.inspectDelivery({ delivery_id: saved.delivery_id, origin, session_id: 'ForeignSignedSession' }))
  const r = await f.core.takeDelivery({ delivery_id: saved.delivery_id })
  assert.deepEqual(Object.keys(r).sort(), ['approval_proof', 'context', 'custody', 'delivery_id', 'manifest_b64'])
  assert.equal(r.manifest_b64, b64(rawManifest))
  assert.equal(r.approval_proof, proof)
  assert.equal(r.context.verified_at, 1001)
  assert.equal(r.context.actor, owner)
  await assert.rejects(f.newCore().takeDelivery({ delivery_id: saved.delivery_id }))
  await assert.rejects(f.newCore().inspectDelivery({ delivery_id: saved.delivery_id, origin, session_id }))
})

test('no credential enrolment or activation can be inferred from an owner marker or missing configuration', () => {
  const f = fixture()
  for (const change of [{ VAULT_OWNER_EVIDENCE_ENABLED: 'false' }, { VAULT_WEBAUTHN_OWNER_CREDENTIAL: undefined },
    { VAULT_WEBAUTHN_RPID: 'wrong.example.invalid' }, { VAULT_EVIDENCE_OWNER_ID: 'owner-login' }]) {
    assert.equal(ownerPolicy({ ...f.fixtureEnv, ...change }), null)
  }
})

test('owner can finish at 35 seconds, but an expired prompt never auto-refreshes', async () => {
  for (const seconds of [35, 46]) {
    const f = fixture()
    const { row, options } = await f.armed()
    f.setClock(1000 + seconds)
    const submission = { ...f.intent(row), credential: f.credential(options.challenge) }
    if (seconds === 35) {
      assert.equal((await f.core.verify(submission)).status, 'owner_verified')
    } else {
      await assert.rejects(f.core.verify(submission))
      await assert.rejects(f.core.options(f.intent(row)))
      await assert.rejects(f.core.consume(f.consume(row)))
      assert.equal(f.calls.length, 0)
    }
  }
})
