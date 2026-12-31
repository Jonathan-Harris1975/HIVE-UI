import {
  boundedJson, canonical, exact, gatewayToSignerUrl, hex32, hex64, intentAction,
  jsonResult, nonce, record, sec, sessionId, valid, validOrigin, type ApprovalBinding, type JsonRecord,
} from './vault-approval-protocol'
import { loginIntent, loginIntentConfigured, type VaultLoginIntentEnv } from './vault-login-intent'
import type { CheckedGatewaySession, VaultApprovalGatewayEnv } from './vault-approval-gateway'

export interface VaultOwnerBrowserEnv extends VaultApprovalGatewayEnv, VaultLoginIntentEnv {
  VAULT_LOGIN_REVIEW_PRODUCER?: ApprovalBinding
  HIVE_VAULT_BROWSER_UV_ENABLED?: string
  HIVE_VAULT_OWNER_RECEIPTS_ENABLED?: string
  VAULT_BROWSER_OWNER_EVIDENCE?: ApprovalBinding
  VAULT_OWNER_DOWNLOAD_GATEWAY?: ApprovalBinding
}

type Operation = 'start' | 'review' | 'options' | 'verify' | 'receipt'
const evidenceOrigin = 'https://vault-approval-evidence.internal'
const ownerDownload = 'https://vault-owner-download.internal/v1/approved-owner-ciphertext'
// Bound both Worker and Android buffering until separate memory acceptance.
const releaseMax = 9 * 1024 * 1024
const apiPrefix = '/api/v1/vault-approvals/'
export function ownerApprovalOperation(path: string): Operation | null {
  if (path === 'v1/vault-approvals/start') return 'start'
  if (path === 'v1/vault-approvals/review') return 'review'
  if (path === 'v1/vault-approvals/options') return 'options'
  if (path === 'v1/vault-approvals/verify') return 'verify'
  if (path === 'v1/vault-approvals/receipt') return 'receipt'
  return null
}
export const ownerApprovalPage = '/vault-approval'

async function service(binding: ApprovalBinding, uri: string, input: JsonRecord, max = 4096): Promise<JsonRecord> {
  const response = await binding.fetch(new Request(uri, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: canonical(input), signal: AbortSignal.timeout(10_000),
  }))
  if (!response.ok) throw new Error('approval denied')
  const value = record(await boundedJson(response, max))
  if (!value) throw new Error('approval denied')
  return value
}

function enabled(env: VaultOwnerBrowserEnv) {
  const selected = env.HIVE_VAULT_LOGIN_OWNER_ENABLED==='true'
    ? loginIntentConfigured(env)&&!!env.VAULT_LOGIN_REVIEW_PRODUCER&&env.HIVE_VAULT_BROWSER_UV_ENABLED!=='true'&&env.HIVE_VAULT_OWNER_RECEIPTS_ENABLED==='true'
    : env.HIVE_VAULT_BROWSER_UV_ENABLED==='true'
  return [undefined,'false','true'].includes(env.HIVE_VAULT_OWNER_RECEIPTS_ENABLED) && selected && env.HIVE_VAULT_BROWSER_APPROVAL_ENABLED === 'true'
    && env.VAULT_BROWSER_OWNER_EVIDENCE && env.VAULT_BROWSER_APPROVAL_SIGNER
    && env.VAULT_OWNER_DOWNLOAD_GATEWAY && validOrigin(env.HIVE_VAULT_APPROVAL_UI_ORIGIN)
}

function active(s: CheckedGatewaySession | null, now: number): s is CheckedGatewaySession {
  return !!s && valid(sessionId, s.sid) && sec(s.iat) && s.iat <= now && now - s.iat <= 300
    && sec(s.exp) && s.exp > now && sec(s.idle_exp) && s.idle_exp > now
}

export async function ownerBrowserApproval(
  request: Request, env: VaultOwnerBrowserEnv, session: CheckedGatewaySession | null, operation: Operation,
  now = Math.floor(Date.now() / 1000),
  recheck?: () => Promise<boolean>,
): Promise<Response> {
  const origin = env.HIVE_VAULT_APPROVAL_UI_ORIGIN
  const evidence = env.VAULT_BROWSER_OWNER_EVIDENCE
  const signer = env.VAULT_BROWSER_APPROVAL_SIGNER
  const download = env.VAULT_OWNER_DOWNLOAD_GATEWAY
  const url = new URL(request.url)
  const mode = request.headers.get('sec-fetch-mode')
  if (!enabled(env) || !evidence || !signer || !download || !origin) return jsonResult(503, { status: 'unavailable' })
  if (request.method !== 'POST' || url.origin !== origin || url.pathname !== apiPrefix + operation || url.search ||
    request.headers.get('origin') !== origin || request.headers.get('sec-fetch-site') !== 'same-origin' ||
    (mode !== 'cors' && mode !== 'same-origin') || request.headers.get('sec-fetch-dest') !== 'empty') return jsonResult(403, { status: 'denied' })
  if (!active(session, now)) return jsonResult(401, { status: 'signed_session_required' })
  try {
    const body = record(await boundedJson(request, 12_288))
    const context = { origin, session_id: session.sid }
    const selected = env.HIVE_VAULT_OWNER_RECEIPTS_ENABLED === 'true'
    const loginOnly=env.HIVE_VAULT_LOGIN_OWNER_ENABLED==='true'
    if(loginOnly&&(session.browser_fixture_operator!==true||!recheck||!await recheck()))throw new Error('approval denied')
    if(operation==='start'){
      if(!loginOnly||!env.VAULT_LOGIN_REVIEW_PRODUCER||!body||!exact(body,['object_id'])||!valid(hex32,body.object_id))throw new Error('approval denied')
      const assertion=await loginIntent(env,session,'stage-export',body)
      const r=await service(env.VAULT_LOGIN_REVIEW_PRODUCER,'https://vault-review-intake.internal/v1/start-login-review',{assertion})
      if(!exact(r,['review_id','object_id','sha256','size_bytes','manifest_sha256','expires_at'])||!nonce(r.review_id)||r.object_id!==body.object_id
        ||!valid(hex64,r.sha256)||!sec(r.size_bytes)||r.size_bytes>releaseMax||!valid(hex64,r.manifest_sha256)||!sec(r.expires_at)||r.expires_at<=now)throw new Error('approval denied')
      return jsonResult(200,r)
    }
    if(loginOnly&&operation==='options')throw new Error('approval denied')

    if (operation === 'receipt') {
      if (!selected || !body || !exact(body,['delivery_id','proof']) ||
        !valid(hex32,body.delivery_id) || !valid(hex64,body.proof)) throw new Error('approval denied')
      const receipt = await service(evidence, evidenceOrigin+'/v1/confirm-owner-receipt',{...body,...context})
      if (!exact(receipt,['status','delivery_id']) || receipt.status !== 'receipt_confirmed' ||
        receipt.delivery_id !== body.delivery_id) throw new Error('approval denied')
      return jsonResult(200,{status:'receipt_confirmed'})
    }
    const expected = operation === 'review' ? ['review_id'] : ['review_id', 'confirmation', 'manifest_sha256']
    if (operation === 'verify'&&!loginOnly) expected.push('credential')
    if (!body || !exact(body, expected) || !nonce(body.review_id)) throw new Error('approval denied')
    if (operation !== 'review' && (body.confirmation !== intentAction || !valid(hex64, body.manifest_sha256))) {
      throw new Error('approval denied')
    }
    const assertion=loginOnly&&operation==='verify'?await loginIntent(env,session,'approve-export',body):undefined
    const response = await service(evidence, `${evidenceOrigin}/v1/${assertion?'verify-login':operation}`, { ...body, ...context, ...(assertion?{assertion}:{}) })
    if (operation === 'review') {
      const { object_id, sha256, size_bytes, manifest_sha256, expires_at } = response
      if (!exact(response, ['object_id', 'sha256', 'size_bytes', 'manifest_sha256', 'expires_at']) ||
        !valid(hex32, object_id) || !valid(hex64, sha256) || !sec(size_bytes) || size_bytes > releaseMax ||
        !valid(hex64, manifest_sha256) || !sec(expires_at) || expires_at <= now) throw new Error('approval denied')
      return jsonResult(200, { object_id, sha256, size_bytes, manifest_sha256, expires_at })
    }
    if (operation === 'options') {
      const options = record(response.options)
      if (!exact(response, ['options']) || !options || !nonce(options.challenge) || options.userVerification !== 'required'
        || options.rpId !== url.hostname || !Array.isArray(options.allowCredentials) ||
        options.allowCredentials.length !== 1) throw new Error('approval denied')
      return jsonResult(200, { options })
    }
    if (!exact(response, ['status', 'manifest_sha256', 'review_id']) || response.status !== 'owner_verified'
      || response.manifest_sha256 !== body.manifest_sha256 || response.review_id !== body.review_id) throw new Error('approval denied')
    if(loginOnly&&(!recheck||!await recheck()))throw new Error('approval denied')
    const proof = await service(signer, gatewayToSignerUrl, {
      ...context, challenge: body.review_id, confirmation: intentAction, manifest_sha256: body.manifest_sha256,
    })
    if (!exact(proof, ['approval_proof', 'manifest_sha256']) || proof.manifest_sha256 !== body.manifest_sha256
      || !valid(/^[A-Za-z0-9_-]{1,400}\.[A-Za-z0-9_-]{1,1800}\.[A-Za-z0-9_-]{86}$/, proof.approval_proof)) {
      throw new Error('approval denied')
    }
    const saved = await service(evidence, `${evidenceOrigin}/v1/record-proof`, {
      ...context, review_id: body.review_id, manifest_sha256: body.manifest_sha256, approval_proof: proof.approval_proof,
    })
    if (!exact(saved, ['status', 'delivery_id', 'object_id', 'sha256', 'size_bytes', 'manifest_sha256', 'expires_at'])
      || saved.status !== 'approval_recorded' || !valid(hex32, saved.delivery_id) || !valid(hex32, saved.object_id)
      || !valid(hex64, saved.sha256) || !sec(saved.size_bytes) || saved.size_bytes > releaseMax
      || saved.manifest_sha256 !== body.manifest_sha256 || !sec(saved.expires_at) || saved.expires_at <= now) {
      throw new Error('approval denied')
    }
    const deadline = AbortSignal.timeout(25_000)
    const browserSignal = request.signal
    const relaySignal = browserSignal ? AbortSignal.any([browserSignal, deadline]) : deadline
    if (relaySignal.aborted) throw new Error('approval denied')
    if(loginOnly&&(!recheck||!await recheck()))throw new Error('approval denied')
    const ciphertext = await download.fetch(new Request(ownerDownload, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: canonical({ ...context, delivery_id: saved.delivery_id }), signal: relaySignal,
    }))
    if (selected ? ciphertext.headers.get('x-vault-owner-protocol') !== 'receipt-v1' :
      ciphertext.headers.has('x-vault-owner-protocol')) throw new Error('approval denied')
    const bytes = await exactCiphertext(ciphertext, saved.size_bytes, saved.sha256)
    const receiptHeaders: Record<string,string> = {}
    if (selected) {
      const challenge = crypto.getRandomValues(new Uint8Array(32))
      const proof = await ownerPossessionProof(challenge,bytes)
      const armed = await service(evidence, evidenceOrigin+'/v1/arm-owner-receipt',
        {...context,delivery_id:saved.delivery_id,expected_proof:proof})
      if (!exact(armed,['status','delivery_id']) || armed.status!=='receipt_armed' ||
        armed.delivery_id!==saved.delivery_id) throw new Error('approval denied')
      receiptHeaders['x-vault-receipt-challenge']=Array.from(challenge,b=>b.toString(16).padStart(2,'0')).join('')
      receiptHeaders['x-vault-delivery-id']=saved.delivery_id
    }
    if (relaySignal.aborted || Math.floor(Date.now() / 1000) >= saved.expires_at) throw new Error('approval denied')
    return new Response(bytes, {
      status: 200,
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': String(bytes.length),
        'content-disposition': `attachment; filename="vault-${saved.object_id}.gpg"`,
        'x-vault-sha256': saved.sha256,
        'cache-control': 'no-store, max-age=0, no-transform',
        'cross-origin-resource-policy': 'same-origin',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
        ...receiptHeaders,
      },
    })
  } catch {
    return jsonResult(403, { status: 'denied' })
  }
}

export async function ownerPossessionProof(challenge: Uint8Array, bytes: Uint8Array): Promise<string> {
  if (challenge.length!==32 || !bytes.length || bytes.length>releaseMax) throw new Error('approval denied')
  const combined=new Uint8Array(32+bytes.length)
  combined.set(challenge)
  combined.set(bytes,32)
  try {
    const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',combined))
    return Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('')
  } finally { combined.fill(0) }
}

async function exactCiphertext(response: Response, size: number, expected: string): Promise<Uint8Array<ArrayBuffer>> {
  if (response.status !== 200 || response.headers.get('content-type') !== 'application/octet-stream' ||
    response.headers.get('content-length') !== String(size) || response.headers.get('x-vault-sha256') !== expected ||
    response.headers.get('cache-control') !== 'no-store' || response.headers.has('content-encoding') ||
    response.headers.has('transfer-encoding') || response.headers.has('content-disposition')) throw new Error('approval denied')
  const reader = response.body?.getReader()
  if (!reader) throw new Error('approval denied')
  let taken = 0
  let complete = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const bytes = new Uint8Array(size)
  try {
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('approval denied')), 10_000) })
    for (;;) {
      const { value, done } = await Promise.race([reader.read(), timeout])
      if (done) break
      if (taken + value.length > size) throw new Error('approval denied')
      bytes.set(value, taken)
      taken += value.length
    }
    complete = true
  } finally {
    clearTimeout(timer)
    if (!complete) void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('')
  if (taken !== size || digest !== expected) throw new Error('approval denied')
  return bytes
}

const ownerReceiptScript = `
    const challenge = res.headers.get('x-vault-receipt-challenge')
    const delivery_id = res.headers.get('x-vault-delivery-id')
    {
      if (!/^[a-f0-9]{64}$/.test(challenge || '') || !/^[a-f0-9]{32}$/.test(delivery_id || '')) throw new Error('denied')
      const combined = new Uint8Array(32 + bytes.length)
      combined.set(Uint8Array.from(challenge.match(/../g), pair => parseInt(pair,16)))
      combined.set(bytes,32)
      let proof
      try {
        proof = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',combined)), b=>b.toString(16).padStart(2,'0')).join('')
      } finally { combined.fill(0) }
      const receipt = await post('receipt',{delivery_id,proof})
      if (receipt?.status !== 'receipt_confirmed') throw new Error('denied')
    }
`

const ownerPageScript = (loginOnly:boolean) => `
const api = '/api/v1/vault-approvals/'
const status = document.getElementById('status')
const confirm = document.getElementById('confirm')
const details = document.getElementById('details')
const save = document.getElementById('save')
let local = null
let revoke = null
function forget() {
  if (local) URL.revokeObjectURL(local)
  local = null
  save.hidden = true
  save.removeAttribute('href')
  if (revoke) clearTimeout(revoke)
}
window.addEventListener('pagehide', forget)
save.addEventListener('click', () => {
  status.textContent = 'Save requested in your browser. Check your Downloads for the encrypted file.'
  setTimeout(forget, 1000)
})
let review_id = ${loginOnly?"''":'location.hash.slice(1)'}
let manifest = null
const canonical = (obj) => JSON.stringify(Object.fromEntries(Object.keys(obj).sort().map((k) => [k, obj[k]])))
async function post(route, body, binary = false) {
  const res = await fetch(api + route, {
    method: 'POST', headers: {'content-type': 'application/json'}, body: canonical(body),
    credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.timeout(binary ? 55_000 : 20_000),
  })
  if (!res.ok) throw new Error('denied')
  return binary ? res : res.json()
}
async function show() {
  ${loginOnly?`if (!window.isSecureContext) throw new Error('denied')
  const object_id = document.getElementById('object-input').value.trim()
  if (!/^[a-f0-9]{32}$/.test(object_id)) throw new Error('denied')
  const staged=await post('start',{object_id})
  review_id=staged.review_id
  if(!/^[A-Za-z0-9_-]{43}$/.test(review_id))throw new Error('denied')`:`if (!/^[A-Za-z0-9_-]{43}$/.test(review_id) || !window.isSecureContext ||
    typeof PublicKeyCredential?.parseRequestOptionsFromJSON !== 'function') throw new Error('unavailable')`}
  manifest = await post('review', {review_id})
  for (const k of ['object_id','sha256','size_bytes','manifest_sha256']) {
    document.getElementById(k).textContent = String(manifest[k])
  }
  details.hidden = false
  if (!/^[a-f0-9]{32}$/.test(manifest.object_id) || !/^[a-f0-9]{64}$/.test(manifest.sha256) ||
    !Number.isInteger(manifest.size_bytes) || manifest.size_bytes < 1 || manifest.size_bytes > 9437184) throw new Error('denied')
  status.textContent = 'Check these exact encrypted file details. You can save the file only after approval.'
  confirm.disabled = false
}
confirm.addEventListener('click', async () => {
  if (!manifest) return
  confirm.disabled = true
  status.textContent = '${loginOnly?'Approving the exact encrypted file with your signed-in HIVE session.':'Verify your identity with your enrolled vault passkey.'}'
  const intent = {review_id, manifest_sha256: manifest.manifest_sha256, confirmation: 'approve-exact-ciphertext'}
  try {
    ${loginOnly?`const res=await post('verify',intent,true)`:`const {options} = await post('options', intent)
    const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(options)
    if (publicKey.userVerification !== 'required') throw new Error('denied')
    const assertion = await navigator.credentials.get({publicKey, signal: AbortSignal.timeout(45_000)})
    if (!assertion || typeof assertion.toJSON !== 'function') throw new Error('denied')
    const res = await post('verify', {...intent, credential: assertion.toJSON()}, true)`}
    const name = 'vault-' + manifest.object_id + '.gpg'
    if (res.headers.get('content-type') !== 'application/octet-stream' ||
      res.headers.get('content-length') !== String(manifest.size_bytes) || res.headers.get('x-vault-sha256') !== manifest.sha256 ||
      res.headers.get('content-disposition') !== 'attachment; filename="' + name + '"') throw new Error('denied')
    const reader = res.body?.getReader()
    if (!reader) throw new Error('denied')
    const bytes = new Uint8Array(manifest.size_bytes)
    let read = 0
    try {
      for (;;) {
        const {done, value} = await reader.read()
        if (done) break
        if (read + value.length > bytes.length) throw new Error('denied')
        bytes.set(value, read)
        read += value.length
      }
    } finally {
      void reader.cancel().catch(() => {})
      reader.releaseLock()
    }
    const sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('')
    if (read !== bytes.length || sha !== manifest.sha256) throw new Error('denied')
    /* OWNER_RECEIPT */
    // This is verified browser possession, not proof of an OS save.
    local = URL.createObjectURL(new Blob([bytes], {type: 'application/octet-stream'}))
    save.href = local
    save.download = name
    save.hidden = false
    revoke = setTimeout(forget, 60000)
    status.textContent = 'Encrypted file verified. Tap Save encrypted file to save it to this device.'
  } catch {
    forget()
    status.textContent = 'Approval or retrieval could not be confirmed. Start a fresh request rather than retrying this challenge.'
  }
})
${loginOnly?`document.getElementById('review-file').addEventListener('click', async () => {
  if (manifest) return
  document.getElementById('review-file').disabled=true
  try { await show() } catch { status.textContent='Vault approval is unavailable or expired. No file was downloaded.' }
})
status.textContent='Enter the verified encrypted file reference to review it. Nothing is downloaded until you approve and save.'`:
  `show().catch(() => { status.textContent = 'Vault approval is unavailable or expired. No file was downloaded.' })`}
`

export function vaultOwnerPage(
  request: Request, env: VaultOwnerBrowserEnv, session: CheckedGatewaySession | null,
): Response {
  const now = Math.floor(Date.now() / 1000)
  if (!enabled(env) || request.method !== 'GET' || new URL(request.url).origin !== env.HIVE_VAULT_APPROVAL_UI_ORIGIN
    || new URL(request.url).search || !active(session, now)) return jsonResult(503, { status: 'unavailable' })
  const csp = Array.from(crypto.getRandomValues(new Uint8Array(18)), b => b.toString(16).padStart(2, '0')).join('')
  const loginOnly=env.HIVE_VAULT_LOGIN_OWNER_ENABLED==='true'
  if(loginOnly&&session.browser_fixture_operator!==true)return jsonResult(403,{status:'denied'})
  const script = ownerPageScript(loginOnly).replace('/* OWNER_RECEIPT */',
    env.HIVE_VAULT_OWNER_RECEIPTS_ENABLED === 'true' ? ownerReceiptScript : '')
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Approve an encrypted vault export</title><main><h1>Approve an encrypted vault export</h1><p id="status" role="status">Loading exact file details…</p>
${loginOnly?`<label for="object-input">Encrypted file reference</label><input id="object-input" type="text" autocomplete="off" spellcheck="false" maxlength="32">
<button type="button" id="review-file">Review file</button>`: ''}
<dl id="details" hidden><dt>Encrypted file reference</dt><dd><code id="object_id"></code></dd><dt>SHA-256</dt><dd><code id="sha256"></code></dd>
<dt>Size in bytes</dt><dd id="size_bytes"></dd><dt>Approval manifest SHA-256</dt><dd><code id="manifest_sha256"></code></dd></dl>
<button type="button" id="confirm" disabled>Approve this exact encrypted file</button><a id="save" hidden>Save encrypted file</a></main><script nonce="${csp}">${script}</script></html>`
  return new Response(html, { headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store, max-age=0', 'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'cross-origin-resource-policy': 'same-origin',
    'permissions-policy': loginOnly?'publickey-credentials-get=(), publickey-credentials-create=()':'publickey-credentials-get=(self), publickey-credentials-create=()',
    'content-security-policy': `default-src 'none'; script-src 'nonce-${csp}'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
  } })
}
