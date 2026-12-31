import { verifyLoginIntent } from './login-intent.mjs'
import { generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server'

const ID = /^[a-f0-9]{32}$/
const HASH = /^[a-f0-9]{64}$/
const SESSION = /^[A-Za-z0-9_-]{16,64}$/
const UID = /^[1-9][0-9]{0,15}$/
const META = ['action', 'expires_at', 'grant', 'instance', 'issued_at', 'object_id', 'sha256', 'size_bytes', 'version']
const confirm = 'approve-exact-ciphertext'
const identityScope = 'dedicated-vault-github-oauth'
const cap = 34603008
const lifetime = 90
const encoder = new TextEncoder()

export const canonical = (object) => JSON.stringify(Object.fromEntries(Object.entries(object).sort(
  ([a], [b]) => a < b ? -1 : a > b ? 1 : 0,
)))
export const base64url = (bytes) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))
  .replace(/=+$/g, '').replaceAll('+', '-').replaceAll('/', '_')
export function decode(value, max) {
  if (typeof value !== 'string' || value.length > max || !/^[A-Za-z0-9_-]+$/.test(value)) throw Error('denied')
  const bytes = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (b) => b.charCodeAt(0))
  if (base64url(bytes) !== value) throw Error('denied')
  return bytes
}
export const exact = (v, names) => v && Object.getPrototypeOf(v) === Object.prototype
  && Object.keys(v).length === names.length && names.every((k) => Object.hasOwn(v, k))
const matches = (v, re) => typeof v === 'string' && re.test(v)
const tick = (value) => Number.isSafeInteger(value) && value > 0
const random = (n) => base64url(crypto.getRandomValues(new Uint8Array(n)))
const opaque = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
function demand(v) { if (!v) throw Error('denied') }
async function sha(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    (b) => b.toString(16).padStart(2, '0')).join('')
}

export function ownerPolicy(env) {
  try {
    const origin = new URL(env.VAULT_EVIDENCE_ORIGIN)
    const rpID = origin.hostname
    if(env.VAULT_LOGIN_OWNER_EVIDENCE_ENABLED==='true') {
      demand(env.VAULT_OWNER_EVIDENCE_ENABLED==='true'&&origin.origin===env.VAULT_EVIDENCE_ORIGIN&&origin.protocol==='https:'&&!origin.port
        &&matches(env.VAULT_EVIDENCE_INSTANCE,ID)&&matches(env.VAULT_EVIDENCE_OWNER_ID,UID)
        &&matches(env.VAULT_LOGIN_GATEWAY_KID,/^[A-Za-z0-9_-]{8,80}$/)&&decode(env.VAULT_LOGIN_GATEWAY_PUBLIC_KEY_SPKI,160).length===44)
      return {origin:origin.origin,instance:env.VAULT_EVIDENCE_INSTANCE,owner:env.VAULT_EVIDENCE_OWNER_ID,id:'hive-ui-login-v1',initialCounter:0,
        loginOnly:true,loginKid:env.VAULT_LOGIN_GATEWAY_KID,loginPublicKey:env.VAULT_LOGIN_GATEWAY_PUBLIC_KEY_SPKI}
    }
    demand([undefined,'false'].includes(env.VAULT_LOGIN_OWNER_EVIDENCE_ENABLED))
    const item = JSON.parse(env.VAULT_WEBAUTHN_OWNER_CREDENTIAL)
    demand(env.VAULT_OWNER_EVIDENCE_ENABLED === 'true' && origin.origin === env.VAULT_EVIDENCE_ORIGIN &&
      origin.protocol === 'https:' && !origin.port && rpID === env.VAULT_WEBAUTHN_RPID &&
      /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/.test(rpID) &&
      matches(env.VAULT_EVIDENCE_INSTANCE, ID) && matches(env.VAULT_EVIDENCE_OWNER_ID, UID) &&
      exact(item, ['id', 'public_key', 'user_handle', 'initial_counter']) &&
      Number.isSafeInteger(item.initial_counter) && item.initial_counter >= 0)
    const key = decode(item.public_key, 4096)
    const id = decode(item.id, 2048)
    const userHandle = decode(item.user_handle, 86)
    demand(id.length > 0 && key.length > 0 && userHandle.length === 32)
    return { origin: origin.origin, rpID, instance: env.VAULT_EVIDENCE_INSTANCE, owner: env.VAULT_EVIDENCE_OWNER_ID,
      id: item.id, userHandle: item.user_handle, publicKey: key, initialCounter: item.initial_counter }
  } catch { return null }
}

async function verifiedManifest(raw, policy, now) {
  const bytes = decode(raw, 4096)
  demand(bytes.length <= 2048)
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  const value = JSON.parse(text)
  demand(exact(value, META) && canonical(value) === text && value.version === 1 && value.action === 'export-ciphertext' &&
    value.instance === policy.instance && matches(value.grant, ID) && matches(value.object_id, ID) &&
    matches(value.sha256, HASH) && tick(value.size_bytes) && value.size_bytes <= cap &&
    tick(value.issued_at) && tick(value.expires_at) && now >= value.issued_at && value.expires_at > now &&
    value.expires_at - value.issued_at <= 600)
  return { value, sha: await sha(bytes) }
}

function recordFor(state, input, policy, now) {
  demand(input.origin === policy.origin && matches(input.session_id, SESSION) && matches(input.review_id, /^[A-Za-z0-9_-]{43}$/))
  const row = state.records[input.review_id]
  demand(row && row.session_id === input.session_id && row.expires > now)
  return row
}

function projection(r) {
  return { object_id: r.manifest.object_id, sha256: r.manifest.sha256, size_bytes: r.manifest.size_bytes,
    manifest_sha256: r.manifest_sha256, expires_at: r.expires }
}

const arm = (value) => exact(value, ['review_id', 'origin', 'session_id', 'manifest_sha256', 'confirmation']) &&
  value.confirmation === confirm && matches(value.manifest_sha256, HASH)

export class OwnerEvidence {
  constructor({ policy, db, oauth, clock = () => Math.floor(Date.now() / 1000),
    webauthn = { generateAuthenticationOptions, verifyAuthenticationResponse }, ownerReceipts = false }) {
    this.policy = policy
    this.db = db
    this.oauth = oauth
    this.clock = clock
    this.webauthn = webauthn
    this.ownerReceipts = ownerReceipts
  }

  async transact(change) {
    demand(this.policy)
    return this.db.atomic(async (existing) => {
      const state = existing ?? { credential: this.policy.id, counter: this.policy.initialCounter, records: {} }
      demand(state.credential === this.policy.id)
      const now = this.clock()
      for (const [k, row] of Object.entries(state.records)) if (row.expires <= now && (!row.receipt || row.receipt.state === 'finished')) delete state.records[k]
      return { after: state, result: change(state, now) }
    })
  }

  // Only a dedicated trusted intake gateway may call this; no browser path.
  // Identity metadata comes from separately verified OAuth evidence, not browser.
  async stage(input) {
    demand(this.policy && !this.policy.loginOnly && exact(input, ['manifest_b64', 'session_id', 'origin', 'identity_ref', 'identity_at', 'owner_id']) &&
      input.origin === this.policy.origin && input.owner_id === this.policy.owner &&
      matches(input.identity_ref, ID) && matches(input.session_id, SESSION) && tick(input.identity_at))
    const manifest = await verifiedManifest(input.manifest_b64, this.policy, this.clock())
    const id = random(32)
    return this.transact((state, now) => {
      const expires = Math.min(input.identity_at + lifetime, manifest.value.expires_at)
      demand(input.identity_at <= now && now < expires && Object.keys(state.records).length < 32 &&
        !Object.values(state.records).some((r) => r.manifest.grant === manifest.value.grant) && !state.records[id])
      state.records[id] = {
        origin: input.origin, session_id: input.session_id, identity_at: input.identity_at, identity_ref: input.identity_ref,
        owner_id: input.owner_id, manifest_b64: input.manifest_b64, manifest_sha256: manifest.sha, manifest: manifest.value,
        expires, status: 'staged',
      }
      return { review_id: id, ...projection(state.records[id]) }
    })
  }

  async stageLogin(input) {
    demand(this.policy?.loginOnly===true&&exact(input,['manifest_b64','assertion']))
    const claim=await verifyLoginIntent(input.assertion,this.policy,'stage-export',this.clock())
    const manifest=await verifiedManifest(input.manifest_b64,this.policy,this.clock())
    demand(manifest.value.object_id===claim.object_id)
    const id=random(32)
    return this.transact((state,now)=>{
      const expires=Math.min(claim.iat+lifetime,claim.login_at+300,manifest.value.expires_at)
      demand(now<claim.exp&&now<expires&&Object.keys(state.records).length<32&&!state.records[id]
        &&!Object.values(state.records).some(r=>r.manifest.grant===manifest.value.grant||r.login_nonce===claim.nonce))
      state.records[id]={origin:claim.origin,session_id:claim.session_id,identity_at:claim.iat,login_at:claim.login_at,
        login_nonce:claim.nonce,owner_id:claim.owner_id,manifest_b64:input.manifest_b64,manifest_sha256:manifest.sha,manifest:manifest.value,expires,status:'staged'}
      return {review_id:id,...projection(state.records[id])}
    })
  }
  async verifyLogin(input) {
    demand(this.policy?.loginOnly===true&&exact(input,['review_id','origin','session_id','manifest_sha256','confirmation','assertion']))
    const {assertion,...intent}=input
    demand(arm(intent))
    const claim=await verifyLoginIntent(assertion,this.policy,'approve-export',this.clock())
    demand(claim.review_id===input.review_id&&claim.manifest_sha256===input.manifest_sha256&&claim.origin===input.origin&&claim.session_id===input.session_id)
    return this.transact((state,now)=>{
      const row=recordFor(state,input,this.policy,now)
      demand(row.status==='reviewed'&&row.manifest_sha256===input.manifest_sha256&&row.login_at===claim.login_at&&row.presented_at<=claim.iat&&now<claim.exp&&claim.nonce!==row.login_nonce)
      row.approval_session_nonce=random(32);row.verified_at=now;row.status='verified'
      return {review_id:input.review_id,manifest_sha256:row.manifest_sha256,status:'owner_verified'}
    })
  }
  async review(input) {
    demand(exact(input, ['review_id', 'origin', 'session_id']))
    return this.transact((state, now) => {
      const row = recordFor(state, input, this.policy, now)
      demand(row.status === 'staged' || row.status === 'reviewed')
      if (row.status === 'staged') {
        row.status = 'reviewed'
        row.presented_at = now
      }
      return projection(row)
    })
  }

  async options(input) {
    demand(this.policy && !this.policy.loginOnly && arm(input))
    const options = await this.webauthn.generateAuthenticationOptions({
      rpID: this.policy.rpID, allowCredentials: [{ id: this.policy.id }], userVerification: 'required', timeout: 45_000,
    })
    demand(decode(options.challenge, 43).length === 32)
    return this.transact((state, now) => {
      const row = recordFor(state, input, this.policy, now)
      demand(row.status === 'reviewed' && input.manifest_sha256 === row.manifest_sha256)
      row.status = 'armed'
      row.webauthn_challenge = options.challenge
      row.webauthn_expires = Math.min(row.expires, now + 45)
      return { options }
    })
  }

  async verify(input) {
    demand(this.policy && !this.policy.loginOnly && exact(input, ['review_id', 'origin', 'session_id', 'manifest_sha256', 'confirmation', 'credential']))
    const { credential, ...intent } = input
    demand(arm(intent) && credential?.id === this.policy.id && credential.rawId === this.policy.id &&
      credential.type === 'public-key' && credential.response &&
      (!credential.response.userHandle || credential.response.userHandle === this.policy.userHandle))
    const clientData = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decode(credential.response.clientDataJSON, 4096)))
    demand(clientData?.crossOrigin !== true && !Object.hasOwn(clientData, 'topOrigin'))
    const snapshot = await this.transact((state, now) => {
      const row = recordFor(state, input, this.policy, now)
      demand(row.status === 'armed' && row.manifest_sha256 === input.manifest_sha256 && now < row.webauthn_expires)
      // Permanently burn the challenge before externally validating its response.
      row.status = 'verifying'
      return { challenge: row.webauthn_challenge, counter: state.counter }
    })
    const check = await this.webauthn.verifyAuthenticationResponse({
      response: credential, expectedChallenge: snapshot.challenge, expectedOrigin: this.policy.origin,
      expectedRPID: this.policy.rpID, expectedType: 'webauthn.get', requireUserVerification: true,
      credential: { id: this.policy.id, publicKey: this.policy.publicKey, counter: snapshot.counter },
    })
    demand(check.verified === true && check.authenticationInfo?.userVerified === true &&
      check.authenticationInfo.credentialID === this.policy.id)
    const next = check.authenticationInfo.newCounter
    demand(Number.isSafeInteger(next) && next >= snapshot.counter)
    const nonce = random(32)
    return this.transact((state, now) => {
      const row = recordFor(state, input, this.policy, now)
      demand(row.status === 'verifying' && row.webauthn_challenge === snapshot.challenge &&
        state.counter === snapshot.counter && now < row.webauthn_expires)
      state.counter = next
      row.approval_session_nonce = nonce
      row.verified_at = now
      row.status = 'verified'
      delete row.webauthn_challenge
      return { review_id: input.review_id, manifest_sha256: row.manifest_sha256, status: 'owner_verified' }
    })
  }

  async consume(input) {
    demand(exact(input, ['challenge', 'confirmation', 'manifest_sha256', 'origin', 'session_id']))
    const { challenge, ...fields } = input
    const intent = { ...fields, review_id: challenge }
    demand(arm(intent))
    const row = await this.transact((state, now) => {
      const found = recordFor(state, intent, this.policy, now)
      demand(found.status === 'verified' && found.manifest_sha256 === input.manifest_sha256)
      found.status = 'consumed'
      return structuredClone(found)
    })
    if(this.policy.loginOnly) return {
      ...input, issuer:'hive-ui-owner-login',owner_id:row.owner_id,identity_at:row.identity_at,authenticated_at:row.verified_at,presented_at:row.presented_at,
      approval_session_nonce:row.approval_session_nonce,instance:row.manifest.instance,grant:row.manifest.grant,object_id:row.manifest.object_id,
      sha256:row.manifest.sha256,size_bytes:row.manifest.size_bytes,manifest_issued_at:row.manifest.issued_at,manifest_expires_at:row.manifest.expires_at,
    }
    const github = await this.oauth({
      identity_ref: row.identity_ref, session_id: row.session_id, identity_at: row.identity_at, owner_id: row.owner_id,
    })
    demand(exact(github, ['status', 'identity_ref', 'identity_at', 'owner_id', 'approval_oauth_token']) &&
      github.status === 'verified-purpose-bound' && github.identity_ref === row.identity_ref &&
      github.identity_at === row.identity_at && github.owner_id === row.owner_id &&
      matches(github.approval_oauth_token, /^gho_[A-Za-z0-9]{24,250}$/))
    return {
      ...input, issuer: identityScope, owner_id: row.owner_id,
      identity_at: row.identity_at, authenticated_at: row.verified_at, presented_at: row.presented_at,
      approval_session_nonce: row.approval_session_nonce, approval_oauth_token: github.approval_oauth_token,
      instance: row.manifest.instance, grant: row.manifest.grant, object_id: row.manifest.object_id,
      sha256: row.manifest.sha256, size_bytes: row.manifest.size_bytes,
      manifest_issued_at: row.manifest.issued_at, manifest_expires_at: row.manifest.expires_at,
    }
  }

  async recordProof(input) {
    demand(exact(input, ['review_id', 'manifest_sha256', 'origin', 'session_id', 'approval_proof']) &&
      matches(input.approval_proof, /^[A-Za-z0-9_-]{1,400}\.[A-Za-z0-9_-]{1,1800}\.[A-Za-z0-9_-]{86}$/))
    const signed = JSON.parse(new TextDecoder().decode(decode(input.approval_proof.split('.')[1], 1800)))
    return this.transact((state, now) => {
      const row = recordFor(state, input, this.policy, now)
      demand(row.status === 'consumed' && input.manifest_sha256 === row.manifest_sha256 && signed.nonce === row.approval_session_nonce &&
        signed.sub === row.owner_id && signed.action === 'export-ciphertext' && signed.manifest_sha256 === row.manifest_sha256 &&
        signed.grant === row.manifest.grant && signed.object_id === row.manifest.object_id &&
        signed.instance === row.manifest.instance && signed.sha256 === row.manifest.sha256 &&
        signed.size_bytes === row.manifest.size_bytes && Number.isSafeInteger(signed.exp) &&
        signed.exp > now && signed.exp <= row.expires)
      // The runtime must still independently verify the proof's signature;
      // a receipt is not delivery and does not release any bytes.
      row.status = 'accepted'
      row.accepted_at=now
      row.proof = input.approval_proof
      row.delivery_id = opaque()
      row.expires = signed.exp
      return { status: 'approval_recorded', delivery_id: row.delivery_id, ...projection(row) }
    })
  }

  async inspectDelivery(input) {
    demand(exact(input, ['delivery_id', 'origin', 'session_id']) && matches(input.delivery_id, ID) &&
      this.policy && input.origin === this.policy.origin && matches(input.session_id, SESSION))
    return this.transact((state) => {
      const row = Object.values(state.records).find((r) => r.delivery_id === input.delivery_id)
      demand(row && row.status === 'accepted' && row.session_id === input.session_id && row.origin === input.origin)
      return { status: 'verified', delivery_id: input.delivery_id, ...projection(row) }
    })
  }

  async armReceipt(input) {
    demand(exact(input,['delivery_id','origin','session_id','expected_proof']) &&
      matches(input.delivery_id,ID) && matches(input.expected_proof,HASH) &&
      input.origin===this.policy.origin && matches(input.session_id,SESSION))
    return this.transact((state,now) => {
      const row=Object.values(state.records).find(r=>r.delivery_id===input.delivery_id)
      demand(row && row.status==='delivery_leased' && row.session_id===input.session_id &&
        row.origin===input.origin && row.expires>now && this.ownerReceipts && row.receipt?.state==='leased')
      // Expected digest is computed independently by the authenticated gateway
      // over a random challenge and the entire verified ciphertext. Never
      // retain ciphertext, challenge bytes, or an external download URL.
      row.receipt={id:opaque(),state:'armed',expected:input.expected_proof,updatedAt:now}
      return {status:'receipt_armed',delivery_id:input.delivery_id}
    })
  }

  async claimReceipt(input) {
    demand(exact(input,['delivery_id','origin','session_id','proof']) && matches(input.delivery_id,ID) &&
      matches(input.proof,HASH) && input.origin===this.policy.origin && matches(input.session_id,SESSION))
    const claimed=await this.transact((state,now)=>{
      const row=Object.values(state.records).find(r=>r.delivery_id===input.delivery_id)
      demand(row && row.status==='delivery_leased' && row.session_id===input.session_id &&
        row.origin===input.origin && row.expires>now && row.receipt?.state==='armed' &&
        row.receipt.expected===input.proof)
      row.receipt.state='claimed' // unknown SAGE outcome stays retained; no replay
      row.receipt.updatedAt=now
      return {deliveryId:input.delivery_id,receiptId:row.receipt.id,proof:input.proof}
    })
    return {deliveryId:claimed.deliveryId,receiptId:claimed.receiptId,
      receiptHash:await sha(encoder.encode(canonical(claimed)))}
  }

  async confirmReceipt(claim) {
    demand(exact(claim,['deliveryId','receiptId','receiptHash']) && matches(claim.deliveryId,ID) &&
      matches(claim.receiptId,ID) && matches(claim.receiptHash,HASH))
    return this.transact((state,now)=>{
      const row=Object.values(state.records).find(r=>r.delivery_id===claim.deliveryId)
      demand(row && row.receipt?.state==='claimed' && row.receipt.id===claim.receiptId)
      row.receipt.state='finished'
      row.receipt.updatedAt=now
      row.receipt.hash=claim.receiptHash
      delete row.receipt.expected
      return {status:'receipt_confirmed',delivery_id:claim.deliveryId}
    })
  }

  async takeDelivery(input) {
    demand(exact(input, ['delivery_id']) && matches(input.delivery_id, ID))
    return this.transact((state,now) => {
      const row = Object.values(state.records).find((r) => r.delivery_id === input.delivery_id)
      demand(row && row.status === 'accepted')
      row.status = 'delivery_leased'
      row.leased_at=now
      if (this.ownerReceipts) row.receipt={state:'leased',updatedAt:now}
      const approval = row.proof
      delete row.proof
      return {
        delivery_id: input.delivery_id, manifest_b64: row.manifest_b64, approval_proof: approval,
        context: { actor: row.owner_id, origin: row.origin, nonce: row.approval_session_nonce, verified_at: row.verified_at },
        custody: { instance: row.manifest.instance, object_id: row.manifest.object_id,
          sha256: row.manifest.sha256, size_bytes: row.manifest.size_bytes },
      }
    })
  }
}

// Current owner-grant aggregate: bounded by the existing store's admission cap.
// Expired selected unresolved leases are retained; old pre-protocol expired
// history was not retained, so this cannot certify historical completeness.
export async function ownerHistory(state, now=Math.floor(Date.now()/1000)) {
  const rows=Object.entries(state?.records??{}).sort(([a],[b])=>a.localeCompare(b))
  demand(rows.length<=32)
  let active=0, unresolved=0, last=0
  const projection=[]
  for(const [id,row] of rows) {
    const pending=row.receipt && row.receipt.state!=='finished'
    const live=row.expires>now && row.receipt?.state!=='finished'
    if(live) active++
    if(pending || row.status==='delivery_leased' && !row.receipt) unresolved++
    for(const at of [row.identity_at,row.presented_at,row.verified_at,row.accepted_at,row.leased_at,row.receipt?.updatedAt])
      if(tick(at)) last=Math.max(last,at)
    projection.push([id,row.status,row.receipt?.state??null,row.expires,Boolean(live),Boolean(pending)])
  }
  const revision=await sha(encoder.encode(JSON.stringify(projection)))
  return {revision,active,unresolved,lastActivityAt:last?new Date(last*1000).toISOString():null}
}
