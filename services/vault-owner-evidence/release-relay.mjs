import { createRemoteJWKSet } from 'jose'
import { verifyAccessJwt } from './access-jwt.mjs'
import { ownerCustodySelected, ownerCustodyAvailable, validOwnerWork } from './owner-custody.mjs'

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
  need([undefined,'false','true'].includes(env.VAULT_OWNER_CUSTODY_ENABLED) && env.VAULT_RELEASE_RELAY_ENABLED === 'true' && env.VAULT_RELEASE_RELAY_STATE && env.VAULT_RELEASE_RELAY_EVIDENCE &&
    matches(issuer, /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/) && matches(audience, SHA) &&
    matches(client, /^[a-f0-9]{32}\.access$/) && matches(bearer, BEARER) && matches(instance, ID) &&
    origin === 'https://hive.jonathan-harris.online')
  const receipts=ownerCustodySelected(env)
  need(!receipts || ownerCustodyAvailable(env,'bind'))
  return { issuer, audience, client, bearer, instance, origin, receipts }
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
    need(c.receipts ? h.get('x-vault-owner-protocol') === 'offer-v1' : !h.has('x-vault-owner-protocol'))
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
    if (c.receipts) headers.set('x-vault-owner-protocol','offer-v1')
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

export function durableDispatch(storage, delivery, expires, now, work = null) {
  return storage.transactionSync(() => {
    const sql = storage.sql
    sql.exec('CREATE TABLE IF NOT EXISTS relay_dispatch (delivery_id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)')
    sql.exec('DELETE FROM relay_dispatch WHERE expires_at <= ?', now)
    const { count } = sql.exec('SELECT COUNT(*) AS count FROM relay_dispatch').one()
    if (count >= 256) return false
    const rows = sql.exec('INSERT OR IGNORE INTO relay_dispatch (delivery_id, expires_at) VALUES (?, ?) RETURNING delivery_id', delivery, expires)
    if ([...rows].length !== 1) return false
    if (work !== null) {
      need(validOwnerWork(work) && work.lane === 'owner-outbound' && work.deliveryId === delivery)
      sql.exec("CREATE TABLE IF NOT EXISTS relay_owner_receipts (delivery_id TEXT PRIMARY KEY, work_id TEXT UNIQUE NOT NULL, boot_id TEXT NOT NULL, epoch_id TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('dispatched','handedoff')))")
      sql.exec("CREATE TABLE IF NOT EXISTS relay_owner_history (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, unresolved INTEGER NOT NULL, last_activity INTEGER NOT NULL)")
      const receipt = [...sql.exec("INSERT INTO relay_owner_receipts(delivery_id,work_id,boot_id,epoch_id,state) VALUES(?,?,?,?,'dispatched') RETURNING delivery_id",delivery,work.workId,work.bootId,work.epochId)]
      need(receipt.length===1)
      sql.exec("INSERT INTO relay_owner_history(id,revision,unresolved,last_activity) VALUES(1,1,1,?) ON CONFLICT(id) DO UPDATE SET revision=revision+1,unresolved=unresolved+1,last_activity=MAX(last_activity,excluded.last_activity)",now)
    }
    return true
  })
}

export function durableRelayHandoff(storage,work,now) {
  if(!validOwnerWork(work) || work.lane!=='owner-outbound') return false
  return storage.transactionSync(()=>{
    const sql=storage.sql
    const rows=[...sql.exec("UPDATE relay_owner_receipts SET state='handedoff' WHERE delivery_id=? AND work_id=? AND boot_id=? AND epoch_id=? AND state='dispatched' RETURNING delivery_id",work.deliveryId,work.workId,work.bootId,work.epochId)]
    if(rows.length!==1) return false
    const meta=[...sql.exec("UPDATE relay_owner_history SET revision=revision+1,unresolved=unresolved-1,last_activity=MAX(last_activity,?) WHERE id=1 AND unresolved>0 RETURNING id",now)]
    need(meta.length===1)
    return true
  })
}

export function relayHistory(storage) {
  // Read only and bounded; no scan of retained completed receipt history.
  const sql=storage.sql
  if(sql.exec("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='relay_owner_history'").one().count!==1)
    return {revision:0,unresolved:0,lastActivityAt:null}
  const row=sql.exec('SELECT revision,unresolved,last_activity FROM relay_owner_history WHERE id=1').one()
  need(Number.isSafeInteger(row.revision)&&row.revision>0&&Number.isSafeInteger(row.unresolved)&&row.unresolved>=0&&tick(row.last_activity))
  return {revision:row.revision,unresolved:row.unresolved,lastActivityAt:new Date(row.last_activity*1000).toISOString()}
}

export class RelayState {
  #slot

  constructor({ sockets, open, admit, instance, clock = nowSeconds, receipts = false, authority, handedOff, historyRead }) {
    Object.assign(this, { sockets, open, admit, instance, clock, receipts, authority, handedOff, historyRead })
  }

  clear(socket) {
    if (this.#slot && this.#slot.socket === socket) this.#slot.cancel()
  }

  async fetch(req) {
    try {
      if (req.url === internal + '/connect' && req.method === 'GET') return this.connect(req)
      if (req.url === internal + '/owner' && req.method === 'POST') return await this.owner(req)
      if (req.url === internal + '/upload' && req.method === 'POST') return await this.upload(req)
      if (req.url===internal+'/history' && req.method==='GET' && this.receipts && typeof this.historyRead==='function') {
        const snapshot=this.historyRead()
        return new Response(canonical({...snapshot,active:this.#slot?1:0}),{status:200,
          headers:{...safeHeaders,'content-type':'application/json'}})
      }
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
    need(this.receipts ? req.headers.get('x-vault-owner-protocol') === 'offer-v1' : !req.headers.has('x-vault-owner-protocol'))
    return this.open({ epoch: random(16), expiry, spent: false, ...(this.receipts ? { protocol:'offer-v1' } : {}) })
  }

  async owner(req) {
    const v = await json(req, AbortSignal.any([req.signal, AbortSignal.timeout(1000)]))
    const now = this.clock()
    need(!this.#slot && !req.signal.aborted && exact(v, ['delivery_id', 'sha256', 'size_bytes', 'expires_at']) && validApproval(v, now))
    const sockets = this.sockets().filter((s) => s.readyState === 1)
    need(sockets.length === 1)
    const socket = sockets[0]
    const control = socket.deserializeAttachment()
    need(exact(control, ['epoch', 'expiry', 'spent', ...(this.receipts ? ['protocol'] : [])]) && (!this.receipts || control.protocol === 'offer-v1') && control.spent === false && matches(control.epoch, ID) &&
      tick(control.expiry) && control.expiry > now + 1)
    const expires = Math.min(v.expires_at, control.expiry, now + 25)
    need(expires > now && !req.signal.aborted && (this.receipts ? typeof this.authority === 'function' && typeof this.handedOff==='function' : this.admit(v.delivery_id, v.expires_at, now) === true))
    if (!this.receipts) socket.serializeAttachment({ ...control, spent: true })
    const ticket = this.receipts ? null : random(32)
    const offerId = this.receipts ? random(16) : null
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
      this.#slot = { socket, epoch: control.epoch, ticket, expires, v, cancelled, finish, cancel, receiving: false, offerId, accepting:false, work:null }
      req.signal.addEventListener('abort', cancel, { once: true })
      timer = setTimeout(cancel, Math.max(1, (expires - this.clock()) * 1000))
      try {
        need(!req.signal.aborted && socket.readyState === 1 && this.clock() < expires)
        // Selected offer carries no ticket, lease or dispatch authority.
        socket.send(canonical({ delivery_id: v.delivery_id, epoch: control.epoch,
          expires_at: expires, instance: this.instance, ...(this.receipts ? {type:'offer',offer_id:offerId} : {ticket}) }))
      } catch { cancel() }
    })
  }

  async message(socket, text) {
    const slot = this.#slot
    try {
      need(this.receipts && slot && slot.socket === socket && !slot.accepting && !slot.ticket &&
        typeof text === 'string' && text.length <= 512 && this.clock() < slot.expires && socket.readyState === 1)
      slot.accepting = true // no second accept, including while independent calls await
      const v = JSON.parse(text)
      need(canonical(v) === text && v.type === 'accept' && v.offer_id === slot.offerId)
      const {type,offer_id,...work} = v
      need(validOwnerWork(work) && work.lane === 'owner-outbound' && work.deliveryId === slot.v.delivery_id)
      need(await this.authority('verify',work) === true)
      need(this.#slot === slot && !slot.cancelled.signal.aborted && socket.readyState === 1 && this.clock() < slot.expires)
      need(await this.authority('bind',work) === true)
      need(this.#slot === slot && !slot.cancelled.signal.aborted && socket.readyState === 1 && this.clock() < slot.expires)
      // This trusted relay's irreversible anti-replay dispatch occurs only
      // after exact durable admission and independent one-use binding.
      need(this.admit(slot.v.delivery_id,slot.v.expires_at,this.clock(),work) === true)
      const control = socket.deserializeAttachment()
      need(control?.protocol === 'offer-v1' && control.epoch === slot.epoch && control.spent === false)
      socket.serializeAttachment({...control,spent:true})
      slot.work = work
      slot.ticket = random(32)
      socket.send(canonical({delivery_id:slot.v.delivery_id,epoch:slot.epoch,expires_at:slot.expires,
        instance:this.instance,ticket:slot.ticket}))
      return true
    } catch {
      if (slot?.socket === socket) slot.cancel()
      if (socket.readyState === 1) socket.close(1008,'closed')
      return false
    }
  }

  async upload(req) {
    const slot = this.#slot
    const h = req.headers
    const authExpiry = Number(h.get('x-relay-auth-exp'))
    if (!slot || !slot.ticket || slot.receiving || h.get('x-vault-ticket') !== slot.ticket || h.get('x-vault-epoch') !== slot.epoch ||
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
      if (this.receipts) {
        need(validOwnerWork(slot.work) && await this.authority('handoff',slot.work) === true)
        need(!signal.aborted && this.#slot === slot && slot.socket.readyState === 1 &&
          this.clock() < Math.min(authExpiry,slot.expires) && this.handedOff(slot.work,this.clock())===true)
      }
      slot.finish(new Response(bytes, { status: 200, headers: {
        ...safeHeaders, 'content-type': media, 'content-length': String(bytes.length), 'x-vault-sha256': actual,
        ...(this.receipts ? {'x-vault-owner-protocol':'receipt-v1'} : {}),
      } }))
      return fixedAck()
    } catch {
      bytes?.fill(0)
      slot.cancel()
      return deny()
    }
  }
}
