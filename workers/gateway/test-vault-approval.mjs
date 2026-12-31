import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

registerHooks({
  resolve(specifier, context, next) {
    const local = ['./vault-approval-protocol', './vault-approval-gateway', './vault-approval-signer']
    return next(local.includes(specifier) ? `${specifier}.ts` : specifier, context)
  },
})
const { issueVaultApproval } = await import('./vault-approval-gateway.ts')
const { issueInPrivateSigner } = await import('./vault-approval-signer.ts')
const { canonical, evidenceConsumeUrl, gatewayToSignerUrl, jsonResult, intentAction } = await import('./vault-approval-protocol.ts')

const ORIGIN = 'https://hive.example.invalid'
const BROWSER_PATH = '/api/v1/vault-approvals/issue'
const NOW = 1000
const OWNER = 123456
const SIGNER_APP = 'DeferredVaultAppFixture'
const NONCE = Buffer.alloc(32, 7).toString('base64url')
const CHALLENGE = Buffer.alloc(32, 8).toString('base64url')
const HASH = 'a'.repeat(64)
const SESSION = { sid: 'SignedHiveSessionZ', iat: 950, exp: 1300, idle_exp: 1250 }
const INTENT = { challenge: CHALLENGE, confirmation: intentAction, manifest_sha256: HASH }
const EVIDENCE = {
  ...INTENT, origin: ORIGIN, session_id: SESSION.sid,
  issuer: 'dedicated-vault-github-oauth',
  owner_id: String(OWNER), approval_session_nonce: NONCE,
  identity_at: 954, authenticated_at: 980, presented_at: 975,
  instance: 'c'.repeat(32), grant: 'd'.repeat(32), object_id: 'e'.repeat(32),
  sha256: 'b'.repeat(64), size_bytes: 345,
  manifest_issued_at: 930, manifest_expires_at: 1098,
  approval_oauth_token: `gho_${'F'.repeat(40)}`,
}

function browser({ intent = INTENT, raw, headers, method = 'POST', url = ORIGIN + BROWSER_PATH } = {}) {
  return new Request(url, {
    method,
    headers: {
      'content-type': 'application/json', 'origin': ORIGIN, 'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', ...headers,
    },
    ...(method === 'POST' && { body: raw ?? canonical(intent) }),
  })
}

const GITHUB_TSTAMP = new Date(EVIDENCE.identity_at * 1000).toISOString()
function githubReply(change = {}) {
  return Response.json({ user: { id: OWNER }, app: { client_id: SIGNER_APP }, scopes: ['read:user'],
    created_at: GITHUB_TSTAMP, ...change })
}

async function fixture({ evidence = EVIDENCE, github, signerEnv = {}, gatewayEnv = {}, clock, signerResponse } = {}) {
  const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])
  const key = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64url')
  const events = []
  let consumed = false
  const signer = {
    VAULT_BROWSER_SIGNING_ENABLED: 'true',
    VAULT_APPROVAL_UI_ORIGIN: ORIGIN,
    VAULT_APPROVAL_GITHUB_OWNER_ID: String(OWNER),
    VAULT_APPROVAL_GITHUB_APP_ID: SIGNER_APP,
    VAULT_APPROVAL_GITHUB_APP_SECRET: 'FixtureSecretNoRealCredential',
    VAULT_APPROVAL_FORBIDDEN_PR_APP_ID: 'SeparatePrAppFixture',
    VAULT_APPROVAL_INSTANCE: EVIDENCE.instance,
    VAULT_APPROVAL_ISSUER: 'hive-vault-approval',
    VAULT_APPROVAL_AUDIENCE: 'hive-private-vault-release',
    VAULT_APPROVAL_KID: 'fixture-key-1',
    VAULT_APPROVAL_SIGNING_KEY_PKCS8: key,
    VAULT_BROWSER_APPROVAL_EVIDENCE: { async fetch(request) {
      assert.equal(request.url, evidenceConsumeUrl)
      events.push('evidence')
      assert.deepEqual(await request.json(), { ...INTENT, origin: ORIGIN, session_id: SESSION.sid })
      if (consumed) return jsonResult(409, { ok: false })
      consumed = true
      return jsonResult(200, evidence)
    } },
    ...signerEnv,
  }
  const gateway = {
    HIVE_VAULT_BROWSER_APPROVAL_ENABLED: 'true',
    HIVE_VAULT_APPROVAL_UI_ORIGIN: ORIGIN,
    VAULT_BROWSER_APPROVAL_SIGNER: { async fetch(request) {
      events.push('gateway')
      assert.equal(request.url, gatewayToSignerUrl)
      assert.equal(request.headers.has('authorization'), false)
      assert.equal(request.headers.has('cookie'), false)
      if (signerResponse) return signerResponse()
      return issueInPrivateSigner(request, signer, async (uri, opts) => {
        events.push('numeric-owner')
        assert.equal(uri, `https://api.github.com/applications/${SIGNER_APP}/token`)
        assert.equal(opts.redirect, 'error')
        assert.equal(opts.headers.authorization, `Basic ${btoa(SIGNER_APP + ':' + signer.VAULT_APPROVAL_GITHUB_APP_SECRET)}`)
        assert.deepEqual(JSON.parse(opts.body), { access_token: EVIDENCE.approval_oauth_token })
        return github?.() ?? githubReply()
      }, clock ?? (() => NOW))
    } },
    ...gatewayEnv,
  }
  return { gateway, pair, events }
}

test('success emits one canonical compact Ed25519 JWS tied to verified owner, exact manifest, session and expiry', async () => {
  const { gateway, pair, events } = await fixture()
  const response = await issueVaultApproval(browser(), gateway, SESSION, NOW)
  assert.equal(response.status, 201)
  assert.deepEqual(events, ['gateway', 'evidence', 'numeric-owner'])
  const result = await response.json()
  assert.deepEqual(Object.keys(result), ['approval_proof', 'manifest_sha256'])
  const [header, payload, signature] = result.approval_proof.split('.')
  assert.ok(await crypto.subtle.verify('Ed25519', pair.publicKey, Buffer.from(signature, 'base64url'), Buffer.from(`${header}.${payload}`)))
  const canonicalHeader = { alg: 'EdDSA', kid: 'fixture-key-1', typ: 'hive-vault-approval+jwt' }
  assert.equal(Buffer.from(header, 'base64url').toString(), canonical(canonicalHeader))
  const canonicalClaims = {
    iss: 'hive-vault-approval', aud: 'hive-private-vault-release', sub: String(OWNER), iat: NOW, nbf: NOW, exp: 1044,
    nonce: NONCE, instance: EVIDENCE.instance, grant: EVIDENCE.grant, object_id: EVIDENCE.object_id,
    sha256: EVIDENCE.sha256, size_bytes: EVIDENCE.size_bytes, manifest_sha256: HASH, action: 'export-ciphertext',
  }
  assert.equal(Buffer.from(payload, 'base64url').toString(), canonical(canonicalClaims))
  assert.equal(result.manifest_sha256, HASH)
  assert.equal(response.headers.get('cache-control'), 'no-store, max-age=0')
  assert.equal(response.headers.has('access-control-allow-origin'), false)
  assert.equal(response.headers.has('content-disposition'), false)
  assert.equal((await issueVaultApproval(browser(), gateway, SESSION, NOW)).status, 403)
  assert.deepEqual(events, ['gateway', 'evidence', 'numeric-owner', 'gateway', 'evidence'])
})

test('default-off or missing signer offers no issuance path, signed UI cookie alone insufficient', async () => {
  for (const gatewayEnv of [{ HIVE_VAULT_BROWSER_APPROVAL_ENABLED: 'false' }, { VAULT_BROWSER_APPROVAL_SIGNER: undefined }]) {
    const { gateway, events } = await fixture({ gatewayEnv })
    assert.equal((await issueVaultApproval(browser(), gateway, SESSION, NOW)).status, 503)
    assert.deepEqual(events, [])
  }
  for (const signerEnv of [{ VAULT_BROWSER_APPROVAL_EVIDENCE: undefined }, { VAULT_BROWSER_SIGNING_ENABLED: 'false' },
    { VAULT_APPROVAL_FORBIDDEN_PR_APP_ID: SIGNER_APP }]) {
    const { gateway, events } = await fixture({ signerEnv })
    assert.equal((await issueVaultApproval(browser(), gateway, SESSION, NOW)).status, 403)
    assert.deepEqual(events, ['gateway'])
  }
})

test('rejects forged or noninteractive request before signer', async () => {
  const { gateway, events } = await fixture()
  for (const options of [
    { headers: { 'origin': 'https://operator.example.invalid' } },
    { headers: { 'sec-fetch-site': 'same-site' } },
    { headers: { 'sec-fetch-mode': 'navigate' } },
    { headers: { 'sec-fetch-dest': 'iframe' } },
    { method: 'GET' },
    { url: ORIGIN + BROWSER_PATH + '?target=other' },
  ]) assert.equal((await issueVaultApproval(browser(options), gateway, SESSION, NOW)).status, 403)
  for (const session of [null, { ...SESSION, iat: 680 }, { ...SESSION, iat: 1001 }, { ...SESSION, idle_exp: 999 },
    { ...SESSION, sid: 'browser-input' }]) {
    assert.equal((await issueVaultApproval(browser(), gateway, session, NOW)).status, 401)
  }
  assert.deepEqual(events, [])
})

test('browser cannot submit identity, object, proof, or bypass explicit confirmation', async () => {
  const { gateway, events } = await fixture()
  for (const intent of [
    { ...INTENT, owner_id: OWNER }, { ...INTENT, object_id: EVIDENCE.object_id },
    { ...INTENT, confirmation: 'auto' }, { ...INTENT, challenge: 'invalid' },
  ]) assert.equal((await issueVaultApproval(browser({ intent }), gateway, SESSION, NOW)).status, 400)
  const dup = canonical(INTENT).replace('"confirmation":', `"confirmation":"${intentAction}","confirmation":`)
  assert.equal((await issueVaultApproval(browser({ raw: dup }), gateway, SESSION, NOW)).status, 400)
  const big = 'z'.repeat(1200)
  assert.equal((await issueVaultApproval(browser({ raw: big }), gateway, SESSION, NOW)).status, 400)
  assert.deepEqual(events, [])
})

test('denies wrong-app authentic owner, correct-app wrong numeric owner, PR-like scope, absent check', async () => {
  for (const github of [
    () => githubReply({ app: { client_id: 'DifferentApp' } }),
    () => githubReply({ user: { id: OWNER + 1, login: 'same-owner-looking-name' } }),
    () => githubReply({ scopes: ['public_repo'] }),
    () => githubReply({ created_at: new Date((EVIDENCE.identity_at - 31) * 1000).toISOString() }),
    () => githubReply({ created_at: null }),
    () => new Response(null, { status: 404 }),
  ]) {
    const { gateway, events } = await fixture({ github })
    const response = await issueVaultApproval(browser(), gateway, SESSION, NOW)
    assert.equal(response.status, 403)
    assert.deepEqual(events, ['gateway', 'evidence', 'numeric-owner'])
    assert.deepEqual(await response.json(), { code: 'vault_approval_denied', ok: false })
  }
})

test('requires a fresh challenge, recent owner session, matching manifest and opaque nonce', async () => {
  for (const field of [
    { session_id: 'DifferentValidSession' }, { authenticated_at: 974 }, { identity_at: 910 }, { presented_at: 1001 },
    { manifest_sha256: '0'.repeat(64) }, { owner_id: '654321' }, { approval_session_nonce: CHALLENGE },
    { instance: 'f'.repeat(32) }, { manifest_expires_at: 999 },
  ]) {
    const { gateway, events } = await fixture({ evidence: { ...EVIDENCE, ...field } })
    assert.equal((await issueVaultApproval(browser(), gateway, SESSION, NOW)).status, 403)
    assert.deepEqual(events, ['gateway', 'evidence'])
  }
})

test('expiration during provider verification denies instead of signing', async () => {
  const moments = [NOW, 1044]
  const { gateway, events } = await fixture({ clock: () => moments.shift() ?? 1044 })
  assert.equal((await issueVaultApproval(browser(), gateway, SESSION, NOW)).status, 403)
  assert.deepEqual(events, ['gateway', 'evidence', 'numeric-owner'])
})

test('malformed or mismatched private signer response is never forwarded', async () => {
  const { gateway, events } = await fixture({
    signerResponse: () => jsonResult(201, { approval_proof: 'X.Y.Z', manifest_sha256: '9'.repeat(64) }),
  })
  assert.equal((await issueVaultApproval(browser(), gateway, SESSION, NOW)).status, 403)
  assert.deepEqual(events, ['gateway'])
})

test('login-only signer independently signs exact one-use evidence without any GitHub request',async()=>{
  const {approval_oauth_token:ignored,...rest}=EVIDENCE
  assert.ok(ignored)
  const evidence={...rest,issuer:'hive-ui-owner-login'}
  const disabled=await fixture({evidence})
  assert.equal((await issueVaultApproval(browser(),disabled.gateway,SESSION,NOW)).status,403)
  const selected=await fixture({evidence,signerEnv:{VAULT_LOGIN_OWNER_SIGNING_ENABLED:'true',VAULT_APPROVAL_GITHUB_APP_ID:undefined,VAULT_APPROVAL_GITHUB_APP_SECRET:undefined,VAULT_APPROVAL_FORBIDDEN_PR_APP_ID:undefined}})
  const reply=await issueVaultApproval(browser(),selected.gateway,SESSION,NOW)
  assert.equal(reply.status,201)
  assert.deepEqual(selected.events,['gateway','evidence'])
  const proof=(await reply.json()).approval_proof
  const [h,p,s]=proof.split('.')
  assert.ok(await crypto.subtle.verify('Ed25519',selected.pair.publicKey,Buffer.from(s,'base64url'),Buffer.from(h+'.'+p)))
  assert.equal((await issueVaultApproval(browser(),selected.gateway,SESSION,NOW)).status,403)
})
