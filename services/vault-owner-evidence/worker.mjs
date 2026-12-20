import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers'
import { OwnerEvidence, canonical, exact, ownerPolicy } from './owner-evidence.mjs'

const privateHost = 'https://vault-approval-evidence.internal'
const MAX = 16_384
const privatePaths = new Map()
privatePaths.set('intake', ['/v1/stage'])
privatePaths.set('gateway', ['/v1/review', '/v1/options', '/v1/verify', '/v1/record-proof'])
privatePaths.set('signer', ['/v1/consume'])
privatePaths.set('relay', ['/v1/owner-delivery-evidence/inspect'])
privatePaths.set('release', ['/v1/owner-delivery-evidence/consume'])
const methods = {
  '/v1/stage': 'stage', '/v1/review': 'review', '/v1/options': 'options', '/v1/verify': 'verify',
  '/v1/owner-delivery-evidence/inspect': 'inspectDelivery',
  '/v1/consume': 'consume', '/v1/record-proof': 'recordProof', '/v1/owner-delivery-evidence/consume': 'takeDelivery',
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

export class VaultOwnerStore extends DurableObject {
  async fetch(request) {
    const policy = ownerPolicy(this.env)
    if (!policy || !this.env.VAULT_IDENTITY_OAUTH || request.method !== 'POST') return deny()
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
      const core = new OwnerEvidence({ policy, db, oauth })
      return result(200, await core[operation](value))
    } catch { return deny() }
  }
}

// All routes unavailable on the default/HTTP entry point. Named Service
// Bindings above must be explicitly pinned to their separate trusted roles.
export default { fetch: () => deny() }
