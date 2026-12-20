import { createRemoteJWKSet, jwtVerify } from 'jose'
import { exact, decode } from './owner-evidence.mjs'

const receiver = 'https://vault-approval-evidence.internal/v1/owner-delivery-evidence/consume'
const path = '/v1/owner-delivery-evidence/consume'
const cap = 9 * 1024 * 1024
const bounds = 12_288
const id = /^[a-f0-9]{32}$/
const sha = /^[a-f0-9]{64}$/
const opaque = /^[A-Za-z0-9_-]{43,86}$/
const serviceID = /^[a-f0-9]{32}\.access$/
const enc = new TextEncoder()
const valid = (value, re) => typeof value === 'string' && re.test(value)
const tick = (n) => Number.isSafeInteger(n) && n > 0
const demand = (value) => { if (!value) throw Error('denied') }
function sort(v) {
  if (Array.isArray(v)) return v.map(sort)
  if (!v || typeof v !== 'object') return v
  return Object.fromEntries(Object.keys(v).sort().map((key) => [key, sort(v[key])]))
}
const encode = (object) => JSON.stringify(sort(object))

function staticResult(status, obj) {
  const bytes = enc.encode(encode(obj))
  return new Response(bytes, { status, headers: {
    'content-type': 'application/json', 'content-length': String(bytes.length), 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  } })
}

async function readJson(message, max, canonical = true) {
  const h = message.headers
  demand(h.get('content-type') === 'application/json' && !h.has('content-encoding') && !h.has('transfer-encoding'))
  const declared = h.get('content-length')
  demand(declared === null || (/^[1-9][0-9]{0,4}$/.test(declared) && Number(declared) <= max))
  const reader = message.body?.getReader()
  demand(reader)
  let size = 0, complete = false, timer
  const bytes = new Uint8Array(max)
  try {
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('denied')), 4000) })
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), timeout])
      if (done) break
      demand(size + value.length <= max)
      bytes.set(value, size)
      size += value.length
    }
    complete = true
  } finally {
    clearTimeout(timer)
    if (!complete) void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  demand(size && (declared === null || Number(declared) === size))
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, size))
  const json = JSON.parse(text)
  demand(json && Object.getPrototypeOf(json) === Object.prototype && (!canonical || encode(json) === text))
  return json
}

async function actualJWT(assertion, { issuer, audience }) {
  const keys = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer), { timeoutDuration: 4000, cooldownDuration: 5000 })
  return verifyAccessJwt(assertion, { issuer, audience }, keys)
}

export async function verifyAccessJwt(assertion, { issuer, audience }, keySet) {
  const { payload } = await jwtVerify(assertion, keySet, {
    issuer, audience, algorithms: ['RS256'], requiredClaims: ['exp', 'iat', 'sub', 'common_name', 'type'],
  })
  return payload
}

function config(env) {
  const host = env.VAULT_DELIVERY_ACCESS_HOST
  const issuer = env.VAULT_DELIVERY_ACCESS_ISSUER
  const audience = env.VAULT_DELIVERY_ACCESS_AUDIENCE
  const client = env.VAULT_DELIVERY_ACCESS_CLIENT_ID
  const bearer = env.VAULT_DELIVERY_RUNTIME_CALLER_TOKEN
  const instance = env.VAULT_DELIVERY_INSTANCE
  const binding = env.VAULT_DELIVERY_EVIDENCE_RELEASE
  const owner = env.VAULT_DELIVERY_OWNER_ID
  const origin = env.VAULT_DELIVERY_OWNER_ORIGIN
  demand(env.VAULT_DELIVERY_ACCESS_ENABLED === 'true' && binding && valid(instance, id) &&
    valid(host, /^hive-vault-delivery-evidence\.(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/) &&
    valid(issuer, /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/) && valid(audience, sha) &&
    valid(client, serviceID) && valid(bearer, opaque) && valid(owner, /^[1-9][0-9]{0,15}$/) &&
    valid(origin, /^https:\/\/(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/))
  return { host, issuer, audience, client, bearer, instance, binding, owner, origin }
}

export async function handleDeliveryEvidence(request, env, jwt = actualJWT, clock = () => Math.floor(Date.now() / 1000)) {
  try {
    const c = config(env)
    demand(request.url === 'https://' + c.host + path && request.method === 'POST' &&
      !request.headers.has('origin') && !request.headers.has('cookie'))
    const bearer = request.headers.get('authorization')?.slice(7)
    const assertion = request.headers.get('cf-access-jwt-assertion')
    demand(request.headers.get('authorization')?.startsWith('Bearer ') && valid(bearer, opaque) &&
      bearer.length === c.bearer.length && crypto.subtle.timingSafeEqual(enc.encode(bearer), enc.encode(c.bearer)) &&
      valid(assertion, /^[A-Za-z0-9_-]{1,1200}\.[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{1,1200}$/))
    const p = await jwt(assertion, c)
    const now = clock()
    demand(p?.iss === c.issuer && Array.isArray(p.aud) && p.aud.length === 1 && p.aud[0] === c.audience &&
      p.type === 'app' && p.sub === '' && p.common_name === c.client && tick(p.iat) && p.iat <= now &&
      tick(p.exp) && p.exp > now && (p.nbf === undefined || (tick(p.nbf) && p.nbf <= now)))
    const input = await readJson(request, 1024)
    demand(exact(input, ['delivery_id', 'instance']) && input.instance === c.instance && valid(input.delivery_id, id))
    const response = await c.binding.fetch(new Request(receiver, {
      method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
      body: encode(input), signal: AbortSignal.timeout(8_000),
    }))
    demand(response.status === 200 && response.headers.get('cache-control') === 'no-store')
    const row = await readJson(response, bounds, false)
    demand(exact(row, ['delivery_id', 'manifest_b64', 'approval_proof', 'context', 'custody']) &&
      row.delivery_id === input.delivery_id && decode(row.manifest_b64, 4096).length <= 2048 &&
      valid(row.approval_proof, /^[A-Za-z0-9_-]{1,400}\.[A-Za-z0-9_-]{1,1800}\.[A-Za-z0-9_-]{86}$/) &&
      exact(row.context, ['actor', 'origin', 'nonce', 'verified_at']) && row.context.actor === c.owner &&
      row.context.origin === c.origin && decode(row.context.nonce, 43).length === 32 && tick(row.context.verified_at) &&
      exact(row.custody, ['instance', 'object_id', 'sha256', 'size_bytes']) && row.custody.instance === c.instance &&
      valid(row.custody.object_id, id) && valid(row.custody.sha256, sha) && tick(row.custody.size_bytes) && row.custody.size_bytes <= cap)
    // Normalize nested object keys to the Python vault runtime's exact JSON
    // contract. This is metadata only and no browser cookie can call it.
    return staticResult(200, row)
  } catch { return staticResult(403, { status: 'denied' }) }
}

export default { fetch: (request, env) => handleDeliveryEvidence(request, env) }
