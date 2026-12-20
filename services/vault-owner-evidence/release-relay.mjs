import { createRemoteJWKSet } from 'jose'
import { verifyAccessJwt } from './delivery-access.mjs'

export const host = 'https://hive-vault-release-relay.jonathan-harris.online'
export const control = host + '/v1/runtime-control'
export const upload = host + '/v1/runtime-ciphertext'
export const ownerUrl = 'https://vault-owner-download.internal/v1/approved-owner-ciphertext'
export const evidenceUrl = 'https://vault-approval-evidence.internal/v1/owner-delivery-evidence/inspect'
export const internal = 'https://vault-release-relay-do.internal'
const CAP = 9 * 1024 * 1024
const ID = /^[a-f0-9]{32}$/
const SHA = /^[a-f0-9]{64}$/
const BEARER = /^[A-Za-z0-9_-]{43,86}$/
const SESSION = /^[A-Za-z0-9_-]{16,64}$/
const encoder = new TextEncoder()
const media = 'application/octet-stream'
const matches = (v, re) => typeof v === 'string' && re.test(v)
const tick = (v) => Number.isSafeInteger(v) && v > 0
const need = (value) => { if (!value) throw Error('denied') }
const nowSeconds = () => Math.floor(Date.now() / 1000)
export const canonical = (v) => JSON.stringify(Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)))
const exact = (v, fields) => v && Object.getPrototypeOf(v) === Object.prototype &&
  Object.keys(v).length === fields.length && fields.every((key) => Object.hasOwn(v, key))
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
const random = (length) => hex(crypto.getRandomValues(new Uint8Array(length)))
const safeHeaders = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
const result = (status, state) => new Response(canonical({ status: state }), {
  status, headers: { ...safeHeaders, 'content-type': 'application/json' },
})
export const deny = () => result(403, 'denied')
const ACK = canonical({ status: 'verified-ciphertext-handed-off' })
const ackLength = encoder.encode(ACK).byteLength

export function fixedAck() {
  const body = encoder.encode(ACK)
  return new Response(body, { status: 200, headers: {
    ...safeHeaders, 'content-type': 'application/json', 'content-length': String(body.byteLength),
  } })
}


async function read(message, limit, expected, signal) {
  const reader = message.body?.getReader()
  need(reader && !signal?.aborted)
  let total = 0, complete = false, abort
  const target = new Uint8Array(limit)
  try {
    const stopped = new Promise((_, reject) => {
      abort = () => reject(Error('denied'))
      if (signal?.aborted) abort()
      else signal?.addEventListener('abort', abort, { once: true })
    })
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), stopped])
      if (done) break
      need(value instanceof Uint8Array && total + value.byteLength <= limit)
      target.set(value, total)
      total += value.byteLength
    }
    need(total > 0 && (expected === null || expected === total) && !signal?.aborted)
    complete = true
    return target.subarray(0, total)
  } finally {
    signal?.removeEventListener('abort', abort)
    if (!complete) {
      target.fill(0)
      void reader.cancel().catch(() => {})
    }
    reader.releaseLock()
  }
}

async function json(message, signal, requireCanonical = true) {
  const h = message.headers
  const length = h.get('content-length')
  need(h.get('content-type') === 'application/json' && !h.has('content-encoding') && !h.has('transfer-encoding') &&
    (length === null || /^[1-9][0-9]{0,3}$/.test(length) && Number(length) <= 2048))
  const bytes = await read(message, 2048, length === null ? null : Number(length), signal)
  const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  const v = JSON.parse(raw)
  need(v && Object.getPrototypeOf(v) === Object.prototype && (!requireCanonical || canonical(v) === raw))
  return v
}

export function policy(env) {
  const issuer = env.VAULT_RELEASE_RELAY_ACCESS_ISSUER
  const audience = env.VAULT_RELEASE_RELAY_ACCESS_AUDIENCE
  const client = env.VAULT_RELEASE_RELAY_ACCESS_CLIENT_ID
  const bearer = env.VAULT_RELEASE_RELAY_RUNTIME_BEARER
  const instance = env.VAULT_RELEASE_RELAY_INSTANCE
  const origin = env.VAULT_RELEASE_RELAY_UI_ORIGIN
  need(env.VAULT_RELEASE_RELAY_ENABLED === 'true' && env.VAULT_RELEASE_RELAY_STATE && env.VAULT_RELEASE_RELAY_EVIDENCE &&
    matches(issuer, /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/) && matches(audience, SHA) &&
    matches(client, /^[a-f0-9]{32}\.access$/) && matches(bearer, BEARER) && matches(instance, ID) &&
    origin === 'https://hive.jonathan-harris.online')
  return { issuer, audience, client, bearer, instance, origin }
}

async function accessJWT(assertion, c) {
  const keys = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', c.issuer), { timeoutDuration: 4000 })
  return verifyAccessJwt(assertion, c, keys)
}

export async function runtimeFetch(request, env, jwt = accessJWT, clock = nowSeconds,
  equal = (a, b) => crypto.subtle.timingSafeEqual(a, b)) {
  try {
    const c = policy(env)
    const isControl = request.url === control && request.method === 'GET'
    const isUpload = request.url === upload && request.method === 'POST'
    const h = request.headers
    need((isControl || isUpload) && !h.has('origin') && !h.has('cookie') &&
      !h.has('content-encoding') && !h.has('transfer-encoding') && !h.has('range') && !h.has('content-range') &&
      !h.has('sec-websocket-protocol') && (isControl ? h.get('upgrade')?.toLowerCase() === 'websocket' &&
        !request.body && (!h.has('content-length') || h.get('content-length') === '0') : !h.has('upgrade')))
    const supplied = /^Bearer ([A-Za-z0-9_-]{43,86})$/.exec(h.get('authorization') || '')?.[1]
    const assertion = h.get('cf-access-jwt-assertion')
    need(supplied?.length === c.bearer.length && equal(encoder.encode(supplied), encoder.encode(c.bearer)) &&
      matches(assertion, /^[A-Za-z0-9_-]{1,1200}\.[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{1,1200}$/))
    const p = await jwt(assertion, c)
    const now = clock()
    need(p?.iss === c.issuer && Array.isArray(p.aud) && p.aud.length === 1 && p.aud[0] === c.audience &&
      p.type === 'app' && p.sub === '' && p.common_name === c.client && tick(p.iat) && p.iat <= now &&
      tick(p.exp) && p.exp > now && (p.nbf === undefined || tick(p.nbf) && p.nbf <= now))
    const headers = new Headers({ 'x-relay-auth-exp': String(p.exp) })
    for (const name of isControl ? ['upgrade'] : [
      'content-type', 'content-length', 'x-vault-ticket', 'x-vault-epoch', 'x-vault-sha256', 'x-vault-release-state',
    ]) if (h.has(name)) headers.set(name, h.get(name))
    const stub = env.VAULT_RELEASE_RELAY_STATE.getByName(c.instance)
    const response = await stub.fetch(new Request(internal + (isControl ? '/connect' : '/upload'), {
      method: request.method, headers, body: request.body, duplex: 'half', signal: request.signal, redirect: 'error',
    }))
    if (isControl) return response
    const replyHeaders = response.headers
    need(response.status === 200 && replyHeaders.get('content-type') === 'application/json' &&
      replyHeaders.get('cache-control') === 'no-store' && replyHeaders.get('content-length') === String(ackLength) &&
      !replyHeaders.has('transfer-encoding') && !replyHeaders.has('content-encoding'))
    const bytes = await read(response, ackLength, ackLength, AbortSignal.any([request.signal, AbortSignal.timeout(1000)]))
    need(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) === ACK)
    // A service binding can present a streamed Response. Emit a fresh fixed-length
    // body at the actual HTTP edge rather than forwarding that stream framing.
    return fixedAck()
  } catch { return deny() }
}

export async function ownerFetch(request, env, clock = nowSeconds) {
  try {
    const c = policy(env)
    need(request.url === ownerUrl && request.method === 'POST')
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)])
    const v = await json(request, signal)
    need(exact(v, ['delivery_id', 'origin', 'session_id']) && v.origin === c.origin &&
      matches(v.delivery_id, ID) && matches(v.session_id, SESSION))
    const response = await env.VAULT_RELEASE_RELAY_EVIDENCE.fetch(new Request(evidenceUrl, {
      method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' }, body: canonical(v), signal,
    }))
    need(response.status === 200 && response.headers.get('cache-control') === 'no-store')
    const approval = await json(response, signal, false)
    need(exact(approval, ['status', 'delivery_id', 'object_id', 'sha256', 'size_bytes', 'manifest_sha256', 'expires_at']) &&
      approval.status === 'verified' && approval.delivery_id === v.delivery_id && matches(approval.object_id, ID) &&
      matches(approval.manifest_sha256, SHA) && validApproval(approval, clock()))
    const body = canonical({ delivery_id: approval.delivery_id, sha256: approval.sha256,
      size_bytes: approval.size_bytes, expires_at: approval.expires_at })
    return await env.VAULT_RELEASE_RELAY_STATE.getByName(c.instance).fetch(new Request(internal + '/owner', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: request.signal, redirect: 'error',
    }))
  } catch { return deny() }
}

function validApproval(v, now) {
  return matches(v.delivery_id, ID) && matches(v.sha256, SHA) && tick(v.size_bytes) &&
    v.size_bytes <= CAP && tick(v.expires_at) && v.expires_at > now
}

export function durableDispatch(storage, delivery, expires, now) {
  return storage.transactionSync(() => {
    const sql = storage.sql
    sql.exec('CREATE TABLE IF NOT EXISTS relay_dispatch (delivery_id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)')
    sql.exec('DELETE FROM relay_dispatch WHERE expires_at <= ?', now)
    const { count } = sql.exec('SELECT COUNT(*) AS count FROM relay_dispatch').one()
    if (count >= 256) return false
    const rows = sql.exec('INSERT OR IGNORE INTO relay_dispatch (delivery_id, expires_at) VALUES (?, ?) RETURNING delivery_id', delivery, expires)
    return [...rows].length === 1
  })
}

export class RelayState {
  #slot

  constructor({ sockets, open, admit, instance, clock = nowSeconds }) {
    Object.assign(this, { sockets, open, admit, instance, clock })
  }

  clear(socket) {
    if (this.#slot && this.#slot.socket === socket) this.#slot.cancel()
  }

  async fetch(req) {
    try {
      if (req.url === internal + '/connect' && req.method === 'GET') return this.connect(req)
      if (req.url === internal + '/owner' && req.method === 'POST') return await this.owner(req)
      if (req.url === internal + '/upload' && req.method === 'POST') return await this.upload(req)
      return deny()
    } catch { return deny() }
  }

  connect(req) {
    const expiry = Number(req.headers.get('x-relay-auth-exp'))
    need(tick(expiry) && expiry > this.clock())
    for (const s of this.sockets()) {
      const saved = s.deserializeAttachment()
      if (saved?.expiry > this.clock() && s.readyState === 1) return deny()
      this.clear(s)
      s.close(1008, 'closed')
    }
    return this.open({ epoch: random(16), expiry, spent: false })
  }

  async owner(req) {
    const v = await json(req, AbortSignal.any([req.signal, AbortSignal.timeout(1000)]))
    const now = this.clock()
    need(!this.#slot && !req.signal.aborted && exact(v, ['delivery_id', 'sha256', 'size_bytes', 'expires_at']) && validApproval(v, now))
    const sockets = this.sockets().filter((s) => s.readyState === 1)
    need(sockets.length === 1)
    const socket = sockets[0]
    const control = socket.deserializeAttachment()
    need(exact(control, ['epoch', 'expiry', 'spent']) && control.spent === false && matches(control.epoch, ID) &&
      tick(control.expiry) && control.expiry > now + 1)
    const expires = Math.min(v.expires_at, control.expiry, now + 25)
    need(expires > now && this.admit(v.delivery_id, v.expires_at, now) === true && !req.signal.aborted)
    socket.serializeAttachment({ ...control, spent: true })
    const ticket = random(32)
    const cancelled = new AbortController()
    return await new Promise((resolve) => {
      let done = false, timer
      const finish = (response) => {
        if (done) return
        done = true
        clearTimeout(timer)
        req.signal.removeEventListener('abort', cancel)
        this.#slot = undefined
        if (response.status !== 200) cancelled.abort()
        // Never send another ticket on this control connection.
        // On success the runner closes after the HTTPS ACK.
        if (response.status !== 200 && socket.readyState === 1) socket.close(1008, 'closed')
        resolve(response)
      }
      const cancel = () => finish(deny())
      this.#slot = { socket, epoch: control.epoch, ticket, expires, v, cancelled, finish, cancel, receiving: false }
      req.signal.addEventListener('abort', cancel, { once: true })
      timer = setTimeout(cancel, Math.max(1, (expires - this.clock()) * 1000))
      try {
        need(!req.signal.aborted && socket.readyState === 1 && this.clock() < expires)
        socket.send(canonical({ delivery_id: v.delivery_id, epoch: control.epoch,
          expires_at: expires, instance: this.instance, ticket }))
      } catch { cancel() }
    })
  }

  async upload(req) {
    const slot = this.#slot
    const h = req.headers
    const authExpiry = Number(h.get('x-relay-auth-exp'))
    if (!slot || slot.receiving || h.get('x-vault-ticket') !== slot.ticket || h.get('x-vault-epoch') !== slot.epoch ||
      !tick(authExpiry) || authExpiry <= this.clock()) return deny()
    slot.receiving = true
    let bytes
    try {
      need(h.get('content-type') === media && h.get('content-length') === String(slot.v.size_bytes) &&
        h.get('x-vault-sha256') === slot.v.sha256 && h.get('x-vault-release-state') === 'claim-consumed')
      const signal = AbortSignal.any([req.signal, slot.cancelled.signal,
        AbortSignal.timeout(Math.max(1, (Math.min(authExpiry, slot.expires) - this.clock()) * 1000))])
      bytes = await read(req, slot.v.size_bytes, slot.v.size_bytes, signal)
      const actual = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
      need(!signal.aborted && this.#slot === slot && slot.socket.readyState === 1 &&
        this.clock() < Math.min(authExpiry, slot.expires) && actual === slot.v.sha256)
      slot.finish(new Response(bytes, { status: 200, headers: {
        ...safeHeaders, 'content-type': media, 'content-length': String(bytes.length), 'x-vault-sha256': actual,
      } }))
      return fixedAck()
    } catch {
      bytes?.fill(0)
      slot.cancel()
      return deny()
    }
  }
}
