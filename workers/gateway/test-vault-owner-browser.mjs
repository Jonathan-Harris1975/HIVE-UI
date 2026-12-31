import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test from 'node:test'

registerHooks({
  resolve(specifier, context, next) {
    const local = ['./vault-approval-protocol', './vault-approval-gateway', './vault-owner-browser','./vault-login-intent']
    return next(local.includes(specifier) ? `${specifier}.ts` : specifier, context)
  },
})
const { ownerApprovalOperation, ownerBrowserApproval, vaultOwnerPage } = await import('./vault-owner-browser.ts')
const { canonical, gatewayToSignerUrl, jsonResult } = await import('./vault-approval-protocol.ts')
const origin = 'https://hive.example.invalid'
const review_id = Buffer.alloc(32, 15).toString('base64url')
const manifest_sha256 = 'e'.repeat(64)
const approval_proof = 'A.B.' + 'Z'.repeat(86)
const confirmation = 'approve-exact-ciphertext'
const date = Math.floor(Date.now() / 1000)
const session = { sid: 'FixtureOwnerSession', iat: date - 20, exp: date + 500, idle_exp: date + 100 }

function req(op, body, difference = {}) {
  return new Request(origin + '/api/v1/vault-approvals/' + op, {
    method: 'POST', body: canonical(body), headers: {
      'origin': origin, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', ...difference,
    },
  })
}

function setup(adjustment, file = new Uint8Array([0x85, 1, 2, 3]), returned = file) {
  const sha256 = createHash('sha256').update(file).digest('hex')
  const object_id = 'a'.repeat(32)
  const calls = []
  return { calls, env: {
    HIVE_VAULT_APPROVAL_UI_ORIGIN: origin,
    HIVE_VAULT_BROWSER_UV_ENABLED: 'true', HIVE_VAULT_BROWSER_APPROVAL_ENABLED: 'true',
    VAULT_BROWSER_OWNER_EVIDENCE: { async fetch(request) {
      const p = new URL(request.url)
      assert.equal(p.origin, 'https://vault-approval-evidence.internal')
      calls.push(p.pathname)
      const input = await request.json()
      assert.equal(input.session_id, session.sid)
      assert.equal(input.origin, origin)
      assert.equal(input.review_id, review_id)
      if (p.pathname === '/v1/review') return jsonResult(200, { object_id, sha256, size_bytes: file.length, expires_at: date + 60, manifest_sha256 })
      if (p.pathname === '/v1/options') return jsonResult(200, { options: { challenge: review_id,
        rpId: 'hive.example.invalid', userVerification: 'required', allowCredentials: [{ id: 'fixture' }] } })
      if (p.pathname === '/v1/verify') return jsonResult(200, { review_id, manifest_sha256, status: 'owner_verified' })
      assert.equal(input.approval_proof, approval_proof)
      return jsonResult(200, { status: 'approval_recorded', delivery_id: 'c'.repeat(32), object_id, sha256, size_bytes: file.length, manifest_sha256, expires_at: date + 60 })
    } },
    VAULT_BROWSER_APPROVAL_SIGNER: { async fetch(request) {
      calls.push('signer')
      assert.equal(request.url, gatewayToSignerUrl)
      assert.equal(request.headers.has('authorization'), false)
      assert.deepEqual(await request.json(), { challenge: review_id, origin, session_id: session.sid, confirmation, manifest_sha256 })
      return jsonResult(201, { manifest_sha256, approval_proof })
    } },
    VAULT_OWNER_DOWNLOAD_GATEWAY: { async fetch(request) {
      calls.push('relay')
      assert.equal(request.url, 'https://vault-owner-download.internal/v1/approved-owner-ciphertext')
      assert.deepEqual(await request.json(), { delivery_id: 'c'.repeat(32), origin, session_id: session.sid })
      return new Response(returned, { headers: {
        'cache-control': 'no-store', 'content-type': 'application/octet-stream',
        'content-length': String(file.length), 'x-vault-sha256': sha256,
      } })
    } },
    ...adjustment,
  } }
}

test('exact protected page verifies explicit WebAuthn approval and only then returns a verified ciphertext attachment', async () => {
  const { env, calls } = setup()
  const r = vaultOwnerPage(new Request(origin + '/vault-approval'), env, session)
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('x-frame-options'), 'DENY')
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  const html = await r.text()
  assert.match(html, /Approve this exact encrypted file/)
  assert.match(html, /confirm\.addEventListener\('click'/)
  assert.match(html, /navigator\.credentials\.get/)
  assert.match(html, /Save encrypted file/)
  assert.doesNotMatch(html, /approval_proof|delivery_id/)
  const review = await ownerBrowserApproval(req('review', { review_id }), env, session, 'review', date)
  assert.equal((await review.json()).manifest_sha256, manifest_sha256)
  const intent = { review_id, confirmation, manifest_sha256 }
  const options = await ownerBrowserApproval(req('options', intent), env, session, 'options', date)
  assert.equal((await options.json()).options.userVerification, 'required')
  const verify = await ownerBrowserApproval(req('verify', { ...intent, credential: { id: 'fixture' } }), env, session, 'verify', date)
  assert.equal(verify.status, 200)
  assert.equal(verify.headers.get('content-type'), 'application/octet-stream')
  assert.equal(verify.headers.get('content-disposition'), 'attachment; filename="vault-' + 'a'.repeat(32) + '.gpg"')
  assert.equal(verify.headers.get('cache-control'), 'no-store, max-age=0, no-transform')
  assert.deepEqual(new Uint8Array(await verify.arrayBuffer()), new Uint8Array([0x85, 1, 2, 3]))
  assert.deepEqual(calls, ['/v1/review', '/v1/options', '/v1/verify', 'signer', '/v1/record-proof', 'relay'])
})

test('cross-origin, missing signed session, injected file identity and disabled switch never mint', async () => {
  const { env, calls } = setup()
  const good = { review_id, confirmation, manifest_sha256, credential: {} }
  const cases = [
    [req('verify', good, { origin: 'https://evil.example.invalid' }), env, session, 403],
    [req('verify', good), env, null, 401],
    [req('verify', { ...good, owner_id: 123 }), env, session, 403],
    [req('verify', { ...good, approval_proof }), env, session, 403],
    [req('verify', good), { ...env, HIVE_VAULT_BROWSER_UV_ENABLED: 'false' }, session, 503],
  ]
  for (const [request, config, auth, status] of cases) {
    assert.equal((await ownerBrowserApproval(request, config, auth, 'verify', date)).status, status)
  }
  assert.deepEqual(calls, [])
})

test('no signer call without actual verified private broker response', async () => {
  const { env, calls } = setup({
    VAULT_BROWSER_OWNER_EVIDENCE: { fetch: () => jsonResult(200, { status: 'github-callback-completed', review_id, manifest_sha256 }) },
  })
  const response = await ownerBrowserApproval(req('verify', { review_id, confirmation, manifest_sha256, credential: {} }), env, session, 'verify', date)
  assert.equal(response.status, 403)
  assert.deepEqual(calls, [])
})

test('full 9 MiB ciphertext is accepted, oversize denied before retrieval', async () => {
  const file = new Uint8Array(9 * 1024 * 1024)
  file.set([0x85, 1, 2])
  const { env } = setup(undefined, file)
  const signed = { review_id, confirmation, manifest_sha256, credential: {} }
  const response = await ownerBrowserApproval(req('verify', signed), env, session, 'verify', date)
  assert.equal(response.status, 200)
  assert.equal(Number(response.headers.get('content-length')), file.length)
  assert.equal((await response.arrayBuffer()).byteLength, file.length)
  const over = setup(undefined, new Uint8Array(file.length + 1))
  assert.equal((await ownerBrowserApproval(req('verify', signed), over.env, session, 'verify', date)).status, 403)
  assert.equal(over.calls.includes('relay'), false)
})

test('changed or truncated attachment fails closed, no retry and no attachment header', async () => {
  const file = new Uint8Array([0x85, 1, 2, 3])
  for (const returned of [new Uint8Array([0x85, 1, 2, 8]), file.subarray(0, 3)]) {
    const { env, calls } = setup(undefined, file, returned)
    const signed = { review_id, confirmation, manifest_sha256, credential: {} }
    const response = await ownerBrowserApproval(req('verify', signed), env, session, 'verify', date)
    assert.equal(response.status, 403)
    assert.equal(response.headers.has('content-disposition'), false)
    assert.deepEqual(calls, ['/v1/verify', 'signer', '/v1/record-proof', 'relay'])
  }
})

test('legacy direct browser issue and encoded variants stay reserved with no proof route', () => {
  assert.equal(ownerApprovalOperation('v1/vault-approvals/verify'), 'verify')
  for (const path of ['v1/vault-approvals/issue','v1/vault-approvals/%69ssue','v1//vault-approvals/verify',
    'v1/vault-approvals/verify/','V1/vault-approvals/review','v1/vault-approvals/download']) {
    assert.equal(ownerApprovalOperation(path), null)
  }
  const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
  const reserved = source.indexOf("if (approvalNamespace === 'v1/vault-approvals')")
  assert.ok(reserved > -1)
  assert.match(source.slice(reserved, reserved + 1000), /ownerApprovalOperation\(path\)[\s\S]*vault_approval_path_denied/)
  assert.match(source.slice(reserved, reserved + 1200), /no-store, max-age=0, no-transform/)
  assert.doesNotMatch(source, /issueVaultApproval\(/)
})


test('incoming owner disconnect aborts the exact post-approval private download and never retries', async () => {
  const controller = new AbortController()
  const good = { review_id, confirmation, manifest_sha256, credential: {} }
  let dispatch
  const entered = new Promise((resolve) => { dispatch = resolve })
  let attempts = 0
  const { env } = setup({ VAULT_OWNER_DOWNLOAD_GATEWAY: { async fetch(outgoing) {
    attempts++
    const ended = new Promise((resolve) => outgoing.signal.addEventListener('abort', resolve, { once: true }))
    dispatch(outgoing)
    await ended
    throw Error('cancelled')
  } } })
  const incoming = new Request(req('verify', good), { signal: controller.signal })
  const pending = ownerBrowserApproval(incoming, env, session, 'verify', date)
  const outgoing = await entered
  assert.equal(outgoing.url, 'https://vault-owner-download.internal/v1/approved-owner-ciphertext')
  assert.equal(outgoing.signal.aborted, false)
  controller.abort()
  assert.equal(outgoing.signal.aborted, true)
  assert.equal((await pending).status, 403)
  assert.equal(attempts, 1)
})

test('selected proof of ciphertext possession uses random challenge, exact same session and explicit receipt',async()=>{
  const {env}=setup({HIVE_VAULT_OWNER_RECEIPTS_ENABLED:'true'})
  const old=env.VAULT_BROWSER_OWNER_EVIDENCE.fetch
  const oldRelay=env.VAULT_OWNER_DOWNLOAD_GATEWAY.fetch
  let armed,claimed
  env.VAULT_BROWSER_OWNER_EVIDENCE.fetch=async request=>{
    if(request.url.endsWith('/arm-owner-receipt')) { armed=await request.json()
      return jsonResult(200,{status:'receipt_armed',delivery_id:armed.delivery_id}) }
    if(request.url.endsWith('/confirm-owner-receipt')) { claimed=await request.json()
      return jsonResult(200,{status:'receipt_confirmed',delivery_id:claimed.delivery_id}) }
    return old(request)
  }
  env.VAULT_OWNER_DOWNLOAD_GATEWAY.fetch=async request=>{
    const r=await oldRelay(request),headers=new Headers(r.headers)
    headers.set('x-vault-owner-protocol','receipt-v1')
    return new Response(r.body,{status:r.status,headers})
  }
  const v=await ownerBrowserApproval(req('verify',{review_id,confirmation,manifest_sha256,credential:{}}),env,session,'verify',date)
  assert.equal(v.status,200)
  const challenge=v.headers.get('x-vault-receipt-challenge'),delivery_id=v.headers.get('x-vault-delivery-id')
  assert.match(challenge,/^[a-f0-9]{64}$/);assert.equal(delivery_id,'c'.repeat(32))
  const bytes=await v.arrayBuffer()
  const proof=createHash('sha256').update(Buffer.from(challenge,'hex')).update(Buffer.from(bytes)).digest('hex')
  assert.deepEqual(armed,{delivery_id,origin,session_id:session.sid,expected_proof:proof})
  assert.equal(v.headers.has('x-vault-work-id'),false)
  assert.equal(v.headers.has('x-vault-expected-proof'),false)
  assert.equal((await ownerBrowserApproval(req('receipt',{delivery_id,proof}),env,null,'receipt',date)).status,401)
  assert.equal((await ownerBrowserApproval(req('receipt',{delivery_id,proof}),env,session,'receipt',date)).status,200)
  assert.deepEqual(claimed,{delivery_id,origin,session_id:session.sid,proof})
  const page=await vaultOwnerPage(new Request(origin+'/vault-approval'),env,session).text()
  assert.ok(page.indexOf("post('receipt'")<page.indexOf('URL.createObjectURL'))
  assert.equal((await ownerBrowserApproval(req('receipt',{delivery_id,proof}),setup().env,session,'receipt',date)).status,403)
})

test('HIVE login-only page has no device credential flow and exact fresh session assertion, explicit confirmation and current session recheck',async()=>{
  const keys=await crypto.subtle.generateKey('Ed25519',true,['sign','verify'])
  const priv=Buffer.from(await crypto.subtle.exportKey('pkcs8',keys.privateKey)).toString('base64url')
  const pub=Buffer.from(await crypto.subtle.exportKey('spki',keys.publicKey)).toString('base64url')
  const {verifyLoginIntent}=await import('../../services/vault-owner-evidence/login-intent.mjs')
  const login={...session,browser_fixture_operator:true}
  const inst='f'.repeat(32),owner='123456',kid='fixture-login-key'
  const {env,calls}=setup({HIVE_VAULT_LOGIN_OWNER_ENABLED:'true',HIVE_VAULT_BROWSER_UV_ENABLED:'false',HIVE_VAULT_OWNER_RECEIPTS_ENABLED:'true',
    HIVE_VAULT_ENTRY_OWNER_ID:owner,VAULT_LOGIN_INSTANCE:inst,VAULT_LOGIN_GATEWAY_KID:kid,VAULT_LOGIN_GATEWAY_SIGNING_KEY_PKCS8:priv})
  const policy={loginOnly:true,origin,owner,instance:inst,loginKid:kid,loginPublicKey:pub}
  const metadata={review_id,object_id:'a'.repeat(32),sha256:'d'.repeat(64),size_bytes:4,manifest_sha256,expires_at:date+60}
  env.VAULT_LOGIN_REVIEW_PRODUCER={async fetch(r){
    calls.push('start');assert.equal(r.url,'https://vault-review-intake.internal/v1/start-login-review')
    const body=await r.json();assert.deepEqual(Object.keys(body),['assertion'])
    const claim=await verifyLoginIntent(body.assertion,policy,'stage-export',Math.floor(Date.now()/1000))
    assert.equal(claim.object_id,metadata.object_id);assert.equal(claim.session_id,login.sid)
    return jsonResult(200,metadata)
  }}
  env.VAULT_BROWSER_OWNER_EVIDENCE={async fetch(r){
    calls.push(new URL(r.url).pathname)
    const body=await r.json()
    if(r.url.endsWith('/verify-login')){
      const claim=await verifyLoginIntent(body.assertion,policy,'approve-export',Math.floor(Date.now()/1000))
      assert.equal(claim.review_id,review_id);assert.equal(claim.manifest_sha256,manifest_sha256)
      return jsonResult(200,{status:'owner_verified',review_id,manifest_sha256})
    }
    throw Error('unexpected')
  }}
  const html=await vaultOwnerPage(new Request(origin+'/vault-approval'),env,login).text()
  assert.match(html,/Review file/);assert.match(html,/Approve this exact encrypted file/)
  assert.doesNotMatch(html,/navigator\.credentials|PublicKeyCredential|localStorage|sessionStorage|indexedDB/)
  assert.match(html,/const res=await post\('verify',intent,true\)/)
  assert.equal((await ownerBrowserApproval(req('start',{object_id:metadata.object_id}),env,login,'start',date,async()=>true)).status,200)
  const intent={review_id,confirmation,manifest_sha256}
  assert.equal((await ownerBrowserApproval(req('options',intent),env,login,'options',date,async()=>true)).status,403)
  assert.equal((await ownerBrowserApproval(req('verify',{...intent,credential:{}}),env,login,'verify',date,async()=>true)).status,403)
  let checks=0
  assert.equal((await ownerBrowserApproval(req('verify',intent),env,login,'verify',date,async()=>++checks===1)).status,403)
  assert.deepEqual(calls,['start','/v1/verify-login'])
  assert.equal((await ownerBrowserApproval(req('start',{object_id:metadata.object_id}),env,session,'start',date,async()=>true)).status,403)
})
