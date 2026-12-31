import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers'
import { OwnerEvidence, canonical, exact, ownerPolicy, ownerHistory } from './owner-evidence.mjs'
import { ownerCustody, ownerCustodySelected, ownerCustodyAvailable } from './owner-custody.mjs'
import { matchesCoverageVersion, readCoverage, recordCoverage, sameCoverage, coverageAck, readCoverageRequest } from './owner-coverage.mjs'

const privateHost = 'https://vault-approval-evidence.internal'
const MAX = 16_384
const privatePaths = new Map()
privatePaths.set('intake', ['/v1/stage','/v1/stage-login'])
privatePaths.set('gateway', ['/v1/review', '/v1/options', '/v1/verify', '/v1/verify-login', '/v1/record-proof', '/v1/arm-owner-receipt', '/v1/confirm-owner-receipt'])
privatePaths.set('signer', ['/v1/consume'])
privatePaths.set('relay', ['/v1/owner-delivery-evidence/inspect'])
privatePaths.set('release', ['/v1/owner-delivery-evidence/consume'])
const methods = {
  '/v1/stage': 'stage','/v1/stage-login':'stageLogin','/v1/verify-login':'verifyLogin', '/v1/review': 'review', '/v1/options': 'options', '/v1/verify': 'verify',
  '/v1/owner-delivery-evidence/inspect': 'inspectDelivery',
  '/v1/consume': 'consume', '/v1/record-proof': 'recordProof', '/v1/owner-delivery-evidence/consume': 'takeDelivery',
  '/v1/arm-owner-receipt':'armReceipt', '/v1/confirm-owner-receipt':'claimReceipt',
}
function result(status, value) {
  const body = canonical(value)
  return new Response(body, { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store',
    'content-length': String(new TextEncoder().encode(body).length), 'x-content-type-options': 'nosniff' } })
}
const deny = () => result(403, { status: 'denied' })

async function json(request) {
  if (!/^application\/json(?:; charset=utf-8)?$/i.test(request.headers.get('content-type') ?? '') ||
    request.headers.has('content-encoding') || request.headers.has('transfer-encoding')) throw Error('denied')
  const contentLength = request.headers.get('content-length')
  if (contentLength && (!/^[1-9][0-9]{0,4}$/.test(contentLength) || Number(contentLength) > MAX)) throw Error('denied')
  const reader = request.body?.getReader()
  if (!reader) throw Error('denied')
  let timers, complete = false, size = 0
  const all = new Uint8Array(MAX)
  try {
    const expires = new Promise((_, reject) => { timers = setTimeout(() => reject(Error('denied')), 4000) })
    for (;;) {
      const { value, done } = await Promise.race([reader.read(), expires])
      if (done) break
      if (size + value.byteLength > MAX) throw Error('denied')
      all.set(value, size)
      size += value.byteLength
    }
    complete = true
  } finally {
    clearTimeout(timers)
    if (!complete) void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  if (!size || (contentLength && Number(contentLength) !== size)) throw Error('denied')
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(all.subarray(0, size))
  const value = JSON.parse(text)
  if (!value || Object.getPrototypeOf(value) !== Object.prototype || canonical(value) !== text) throw Error('denied')
  return value
}

async function internal(env, role, request) {
  const policy = ownerPolicy(env)
  const url = new URL(request.url)
  if (!policy || !env.VAULT_OWNER_STORE || request.method !== 'POST' || url.origin !== privateHost ||
    url.search || !privatePaths.get(role)?.includes(url.pathname)) return deny()
  const store = env.VAULT_OWNER_STORE.getByName(policy.instance)
  return store.fetch(request)
}

export class VaultEvidenceIntake extends WorkerEntrypoint {
  fetch(request) { return internal(this.env, 'intake', request) }
}
export class VaultEvidenceGateway extends WorkerEntrypoint {
  fetch(request) { return internal(this.env, 'gateway', request) }
}
export class VaultEvidenceSigner extends WorkerEntrypoint {
  fetch(request) { return internal(this.env, 'signer', request) }
}
export class VaultEvidenceRelay extends WorkerEntrypoint {
  fetch(request) { return internal(this.env, 'relay', request) }
}
export class VaultEvidenceRelease extends WorkerEntrypoint {
  fetch(request) { return internal(this.env, 'release', request) }
}

// Only this named private service binding is used by SAGE. The legacy
// old grant/relay history is complete only after the reviewed exact immutable
// baseline is independently recorded by both named private components.
export class VaultEvidenceHistory extends WorkerEntrypoint {
  async fetch(request) {
    try {
      const policy=ownerPolicy(this.env)
      if(!policy || !ownerCustodySelected(this.env) || !this.env.VAULT_OWNER_STORE ||
        !this.env.VAULT_RECEIPT_RELAY_HISTORY) return deny()
      if(request.method==='POST'&&request.url===privateHost+'/v1/history-coverage') {
        const marker=await readCoverageRequest(request)
        if(!matchesCoverageVersion(this.env,marker,'evidence'))return deny()
        const body=canonical(marker),init={method:'POST',headers:{'content-type':'application/json'},body,redirect:'error',signal:AbortSignal.timeout(4000)}
        const relay=await this.env.VAULT_RECEIPT_RELAY_HISTORY.fetch(new Request('https://vault-release-relay-history.internal/v1/coverage',init))
        if(relay.status!==200||relay.headers.get('cache-control')!=='no-store'||!coverageAck(await json(relay),marker))return deny()
        return this.env.VAULT_OWNER_STORE.getByName(policy.instance).fetch(new Request(privateHost+'/v1/record-history-coverage',{...init,signal:AbortSignal.timeout(4000)}))
      }
      if(request.method!=='GET'||request.body||request.url!==privateHost+'/v1/history-aggregate')return deny()
      const signal=AbortSignal.timeout(4000)
      const [a,b]=await Promise.all([
        this.env.VAULT_OWNER_STORE.getByName(policy.instance).fetch(new Request(privateHost+'/v1/current-history',{signal,redirect:'error'})),
        this.env.VAULT_RECEIPT_RELAY_HISTORY.fetch(new Request('https://vault-release-relay-history.internal/v1/status',{signal,redirect:'error'})),
      ])
      if(a.status!==200 || b.status!==200 || [a,b].some(r=>r.headers.get('cache-control')!=='no-store')) return deny()
      const grants=await json(a),relay=await json(b)
      const count=v=>Number.isSafeInteger(v)&&v>=0
      const stamp=v=>v===null||typeof v==='string'&&Number.isFinite(Date.parse(v))
      if(!exact(grants,['revision','active','unresolved','lastActivityAt','coverage']) ||
        !exact(relay,['revision','active','unresolved','lastActivityAt','coverage']) ||
        !/^[a-f0-9]{64}$/.test(grants.revision) || !count(relay.revision) ||
        ![grants.active,relay.active,grants.unresolved,relay.unresolved].every(count) ||
        ![grants.lastActivityAt,relay.lastActivityAt].every(stamp)) return deny()
      const complete=sameCoverage(grants.coverage,relay.coverage)&&matchesCoverageVersion(this.env,grants.coverage,'evidence')
      const coverage=complete?grants.coverage:null
      const last=[grants.lastActivityAt,relay.lastActivityAt].filter(Boolean).sort().at(-1)??null
      const revision=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(
        canonical({coverage,grants:grants.revision,relay:relay.revision,active:[grants.active,relay.active],unresolved:[grants.unresolved,relay.unresolved]})))),
        b=>b.toString(16).padStart(2,'0')).join('')
      return result(200,{version:1,scope:'all-vault-owner-grants-and-browser-relay',observedAt:new Date().toISOString(),
        revision,complete,active:grants.active+relay.active,unresolved:grants.unresolved+relay.unresolved,
        coverageSince:coverage?.coverageSince??null,lastActivityAt:last})
    } catch {return deny()}
  }
}

export class VaultOwnerStore extends DurableObject {
  async fetch(request) {
    const policy = ownerPolicy(this.env)
    if (policy && ownerCustodySelected(this.env) && request.method==='GET' && !request.body &&
      request.url===privateHost+'/v1/current-history') {
      try {return result(200,{...await ownerHistory(await this.ctx.storage.get('v1')),coverage:await readCoverage(this.ctx.storage,this.env,'evidence')})} catch {return deny()}
    }
    if(policy&&ownerCustodySelected(this.env)&&request.method==='POST'&&request.url===privateHost+'/v1/record-history-coverage') {
      try {return result(200,await recordCoverage(this.ctx.storage,this.env,'evidence',await readCoverageRequest(request)))} catch {return deny()}
    }
    if (!policy || !policy.loginOnly && !this.env.VAULT_IDENTITY_OAUTH || request.method !== 'POST') return deny()
    try {
      const path = new URL(request.url).pathname
      const operation = methods[path]
      if (!Object.hasOwn(methods, path)) return deny()
      let value = await json(request)
      if (operation === 'takeDelivery') {
        if (!exact(value, ['delivery_id', 'instance']) || value.instance !== policy.instance) return deny()
        value = { delivery_id: value.delivery_id }
      }
      const db = {
        atomic: (change) => this.ctx.storage.transaction(async (txn) => {
          const updated = await change(await txn.get('v1'))
          await txn.put('v1', updated.after)
          return updated.result
        }),
      }
      const oauth = async (descriptor) => {
        const response = await this.env.VAULT_IDENTITY_OAUTH.fetch(new Request('https://vault-identity.internal/v1/resolve-export', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: canonical(descriptor),
          signal: AbortSignal.timeout(3500),
        }))
        if (response.status !== 200) throw Error('denied')
        return json(response)
      }
      if (![undefined,'false','true'].includes(this.env.VAULT_OWNER_CUSTODY_ENABLED)) return deny()
      const receipts=ownerCustodySelected(this.env)
      if(receipts&&(!ownerCustodyAvailable(this.env,'finish')||!await readCoverage(this.ctx.storage,this.env,'evidence')))return deny()
      const core = new OwnerEvidence({ policy, db, oauth, ownerReceipts:receipts })
      if (operation==='armReceipt' || operation==='claimReceipt') {
        if (!ownerCustodySelected(this.env)) return deny()
        if (operation==='claimReceipt') {
          const claim=await core.claimReceipt(value)
          if (await ownerCustody(this.env,'finish',claim)!==true) return deny()
          return result(200,await core.confirmReceipt(claim))
        }
      }
      return result(200, await core[operation](value))
    } catch { return deny() }
  }
}

// All routes unavailable on the default/HTTP entry point. Named Service
// Bindings above must be explicitly pinned to their separate trusted roles.
export default { fetch: () => deny() }
