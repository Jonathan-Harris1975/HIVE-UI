import { ownerCustody, ownerCustodySelected, ownerCustodyAvailable, validOwnerWork } from '../vault-owner-evidence/owner-custody.mjs'

const inputUrl = 'https://vault-owner-download.internal/v1/approved-owner-ciphertext'
const evidenceUrl = 'https://vault-approval-evidence.internal/v1/owner-delivery-evidence/inspect'
const cryptoUrl = 'http://hive-vault-crypto.hive-vault.internal:8000/v1/owner-ciphertext-release'
const cap = 9 * 1024 * 1024
const id = /^[a-f0-9]{32}$/
const hash = /^[a-f0-9]{64}$/
const session = /^[A-Za-z0-9_-]{16,64}$/
const token = /^[A-Za-z0-9_-]{43,86}$/
const type = 'application/octet-stream'
const canonical = (obj) => JSON.stringify(Object.fromEntries(Object.keys(obj).sort().map((key) => [key, obj[key]])))
const exact = (obj, fields) => obj && Object.getPrototypeOf(obj) === Object.prototype &&
  Object.keys(obj).length === fields.length && fields.every((key) => Object.hasOwn(obj, key))
const matches = (str, pattern) => typeof str === 'string' && pattern.test(str)
const fail = () => new Response('{"status":"denied"}', { status: 403, headers: {
  'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
} })
function demand(ok) { if (!ok) throw Error('denied') }

async function read(body, max, exactLength) {
  const reader = body?.getReader()
  demand(reader)
  let total = 0
  let completed = false
  let timer
  const all = new Uint8Array(max)
  try {
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('denied')), 10_000) })
    for (;;) {
      const { value, done } = await Promise.race([reader.read(), timeout])
      if (done) break
      demand(total + value.byteLength <= max)
      all.set(value, total)
      total += value.byteLength
    }
    completed = true
  } finally {
    clearTimeout(timer)
    if (!completed) void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  demand(total > 0 && (!exactLength || total === max))
  return all.subarray(0, total)
}

async function json(message) {
  const h = message.headers
  demand(h.get('content-type') === 'application/json' && !h.has('content-encoding') && !h.has('transfer-encoding'))
  const length = h.get('content-length')
  demand(length === null || (/^[1-9][0-9]{0,3}$/.test(length) && Number(length) <= 1024))
  const raw = await read(message.body, length === null ? 1024 : Number(length), length !== null)
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)
  const parsed = JSON.parse(text)
  demand(parsed && Object.getPrototypeOf(parsed) === Object.prototype && canonical(parsed) === text)
  return parsed
}

function pinnedOrigin(v) {
  if (typeof v !== 'string') return false
  try {
    const url = new URL(v)
    return url.origin === v && url.protocol === 'https:' && !url.port && /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/.test(url.hostname)
  } catch { return false }
}

export async function relay(request, env, clock = () => Math.floor(Date.now() / 1000), authority = ownerCustody) {
  try {
    demand([undefined,'false','true'].includes(env.VAULT_OWNER_CUSTODY_ENABLED) && env.VAULT_OWNER_RELAY_ENABLED === 'true' && pinnedOrigin(env.VAULT_RELAY_UI_ORIGIN) &&
      matches(env.VAULT_CRYPTO_RELEASE_CALLER_TOKEN, token) && env.VAULT_BROWSER_DELIVERY_EVIDENCE &&
      env.VAULT_CRYPTO_RELEASE_VPC && request.url === inputUrl && request.method === 'POST')
    const selected = ownerCustodySelected(env)
    demand(!selected || ownerCustodyAvailable(env,'bind'))
    const input = await json(request)
    demand(exact(input, ['delivery_id', 'origin', 'session_id']) && input.origin === env.VAULT_RELAY_UI_ORIGIN &&
      matches(input.session_id, session) && matches(input.delivery_id, id))
    const evidence = await env.VAULT_BROWSER_DELIVERY_EVIDENCE.fetch(new Request(evidenceUrl, {
      method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
      body: canonical(input), signal: AbortSignal.timeout(5000),
    }))
    demand(evidence.status === 200 && evidence.headers.get('cache-control') === 'no-store')
    const scope = await json(evidence)
    demand(exact(scope, ['status', 'delivery_id', 'object_id', 'sha256', 'size_bytes', 'manifest_sha256', 'expires_at']) &&
      scope.status === 'verified' && scope.delivery_id === input.delivery_id && matches(scope.object_id, id) &&
      matches(scope.sha256, hash) && matches(scope.manifest_sha256, hash) && Number.isSafeInteger(scope.size_bytes) &&
      scope.size_bytes > 0 && scope.size_bytes <= cap && Number.isSafeInteger(scope.expires_at) && scope.expires_at > clock())
    // Sole outbound runtime path: a scoped, provisioned VPC Service binding.
    // Never use ordinary fetch(), DNS guess, redirect or alternate network.
    const result = await env.VAULT_CRYPTO_RELEASE_VPC.fetch(new Request(cryptoUrl, {
      method: 'POST', redirect: 'error',
      headers: { 'content-type': 'application/json', 'authorization': `Bearer ${env.VAULT_CRYPTO_RELEASE_CALLER_TOKEN}` },
      body: canonical({ delivery_id: input.delivery_id }), signal: AbortSignal.timeout(25_000),
    }))
    const h = result.headers
    demand(result.status === 200 && h.get('content-type') === type && h.get('content-length') === String(scope.size_bytes) &&
      h.get('x-vault-sha256') === scope.sha256 && h.get('x-vault-release-state') === 'claim-consumed' &&
      h.get('cache-control') === 'no-store, no-transform' && !h.has('content-disposition') &&
      !h.has('content-encoding') && !h.has('transfer-encoding'))
    const bytes = await read(result.body, scope.size_bytes, true)
    const actual = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    demand(Array.from(actual, (b) => b.toString(16).padStart(2, '0')).join('') === scope.sha256 && scope.expires_at > clock())
    if (selected) {
      const work = {version:1,service:'vault-crypto',lane:'owner-inbound',deliveryId:input.delivery_id,
        bootId:h.get('x-vault-boot-id'),epochId:h.get('x-vault-work-epoch-id'),workId:h.get('x-vault-work-id')}
      demand(validOwnerWork(work) && await authority(env,'verify',work) === true &&
        await authority(env,'bind',work) === true && await authority(env,'handoff',work) === true &&
        scope.expires_at > clock())
    } else {
      demand(!h.has('x-vault-boot-id') && !h.has('x-vault-work-epoch-id') && !h.has('x-vault-work-id'))
    }
    return new Response(bytes, { status: 200, headers: {
      'content-type': type, 'content-length': String(bytes.length), 'x-vault-sha256': scope.sha256,
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
      ...(selected ? {'x-vault-owner-protocol':'receipt-v1'} : {}),
    } })
  } catch {
    // A failed call may already have consumed the grant: one attempt only.
    return fail()
  }
}

export const noPublicRoute = () => fail()
