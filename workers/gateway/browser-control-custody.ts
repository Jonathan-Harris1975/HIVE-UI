import { readCookie, SESSION_COOKIE_NAME, verifySessionToken } from './security'

const OWNER_ORIGIN = 'https://hive.jonathan-harris.online'
const MAX_LEASE_SECONDS = 60
const LIMIT = 16
export const fixtureRoot = '/api/private-browser-fixture'
const ROOT = fixtureRoot
const ID = /^[a-f0-9]{32}$/

// This fixture has no provider transport, account sign-in, arbitrary URL,
// keyboard, forms, files, screenshots, or raw DevTools messages.
type FixturePage = 'start' | 'details'
interface Lease { owner: string; expires: number; page: FixturePage; seq: number }

function reply(status: number, body: Record<string, unknown>): Response {
  return Response.json(body, { status, headers: {
    'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  } })
}

function summary(lease: Lease) {
  return lease.page === 'start'
    ? { title: 'Browser control fixture', page: 'start', action: 'open_details', seq: lease.seq }
    : { title: 'Fixture details', page: 'details', action: 'go_back', seq: lease.seq }
}

// Reads at most 192 bytes, and requires exact browser serialisation; duplicate
// fields, extra keys, body compression, and a mismatched length fail closed.
export async function decodeFixtureBody(request: Request): Promise<unknown> {
  const length = request.headers.get('Content-Length')
  if (request.headers.get('Content-Type') !== 'application/json'
      || request.headers.has('Content-Encoding') || !request.body
      || (length !== null && (!/^\d{1,3}$/.test(length) || +length > 192))) return null
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let count = 0
  const abort = AbortSignal.any([request.signal, AbortSignal.timeout(2_000)])
  const cancel = () => { void reader.cancel().catch(() => undefined) }
  abort.addEventListener('abort', cancel, { once: true })
  try {
    if (abort.aborted) { cancel(); return null }
    while (!abort.aborted) {
      const next = await reader.read()
      if (abort.aborted) return null
      if (next.done) {
        if (length !== null && +length !== count) return null
        const bytes = new Uint8Array(count)
        let index = 0
        for (const chunk of chunks) { bytes.set(chunk, index); index += chunk.byteLength }
        const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
        const value: unknown = JSON.parse(raw)
        return JSON.stringify(value) === raw ? value : null
      }
      count += next.value.byteLength
      if (count > 192) { cancel(); return null }
      chunks.push(next.value)
    }
    return null
  } catch {
    cancel()
    return null
  } finally {
    abort.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

function input(raw: unknown): { lease: string; seq: number; action: string } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (Object.keys(o).length !== 3 || !Object.hasOwn(o, 'lease') || !Object.hasOwn(o, 'seq')
      || !Object.hasOwn(o, 'action') || typeof o.lease !== 'string' || !ID.test(o.lease)
      || typeof o.seq !== 'number' || !Number.isSafeInteger(o.seq) || o.seq < 0 || o.seq > LIMIT
      || (o.action !== 'open_details' && o.action !== 'go_back' && o.action !== 'close')) return null
  return { lease: o.lease, seq: o.seq, action: o.action }
}

/**
 * Synthetic-only control. In production testing a named Durable Object
 * coordinates the lease; an object restart drops it. This is not a provider
 * session or quota store. No data besides synthetic state and lease metadata.
 */
export function createPrivateBrowserFixture(
  signingSecret: string, now: () => number = () => Math.floor(Date.now() / 1000),
): ((request: Request) => Promise<Response>) & { revoke(owner: string, sessionExpiry: number): void } {
  const leases = new Map<string, Lease>()
  const revoked = new Map<string, number>()
  let refuseUntil = 0
  const handle = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    if (url.origin !== OWNER_ORIGIN || url.search || ![ROOT + '/open', ROOT + '/action'].includes(url.pathname))
      return reply(404, { error: 'not_found' })
    if (request.method !== 'POST') return reply(405, { error: 'method' })
    if (request.headers.get('Origin') !== OWNER_ORIGIN
        || (request.headers.has('Sec-Fetch-Site') && request.headers.get('Sec-Fetch-Site') !== 'same-origin'))
      return reply(403, { error: 'origin' })
    if (signingSecret.trim().length < 24) return reply(503, { error: 'unavailable' })
    const session = await verifySessionToken(readCookie(request, SESSION_COOKIE_NAME), signingSecret, now())
    if (!session) return reply(401, { error: 'sign_in' })
    if (session.browser_fixture_operator !== true) return reply(403, { error: 'owner_required' })
    const raw = await decodeFixtureBody(request)
    const at = now()
    for (const [id, expiry] of revoked) if (at >= expiry) revoked.delete(id)
    if (Math.min(session.exp, session.idle_exp) <= at || revoked.has(session.sid)) return reply(401, { error: 'sign_in' })
    if (refuseUntil > at) return reply(503, { error: 'unavailable' })
    for (const [id, lease] of leases) if (at >= lease.expires) leases.delete(id)
    if (url.pathname.endsWith('/open')) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length !== 0)
        return reply(400, { error: 'invalid_request' })
      // One lease across the whole fixture, even across two authenticated tabs.
      if (leases.size) return reply(409, { error: 'already_open' })
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
      const lease: Lease = {
        owner: session.sid, expires: Math.min(at + MAX_LEASE_SECONDS, session.exp, session.idle_exp), page: 'start', seq: 0,
      }
      leases.set(id, lease)
      return reply(200, { lease: id, expires: lease.expires, view: summary(lease) })
    }
    const op = input(raw)
    if (!op) return reply(400, { error: 'invalid_request' })
    const lease = leases.get(op.lease)
    if (!lease || lease.owner !== session.sid) return reply(404, { error: 'not_found' })
    if (op.seq !== lease.seq) return reply(409, { error: 'stale_action' })
    if (op.action === 'close') {
      leases.delete(op.lease)
      return reply(200, { closed: true })
    }
    if (lease.seq >= LIMIT) return reply(409, { error: 'fixture_limit' })
    if (op.action !== summary(lease).action) return reply(409, { error: 'unknown_action' })
    const updated: Lease = { ...lease, seq: lease.seq + 1, page: lease.page === 'start' ? 'details' : 'start' }
    leases.set(op.lease, updated)
    return reply(200, { view: summary(updated) })
  }
  return Object.assign(handle, { revoke(owner: string, sessionExpiry: number) {
    for (const [id, lease] of leases) if (lease.owner === owner) leases.delete(id)
    for (const [id, expiry] of revoked) if (now() >= expiry) revoked.delete(id)
    if (revoked.size >= 128 && !revoked.has(owner)) {
      refuseUntil = Math.max(refuseUntil, sessionExpiry)
    } else if (sessionExpiry > now()) {
      revoked.set(owner, sessionExpiry)
    }
  } })
}
