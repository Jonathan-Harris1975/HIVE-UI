import { secureStringEqual, type SessionPayload } from './security'

/**
 * Always-online, route-less UI session custody. This namespace is not a
 * provider pause authority. Integrated mode adapts session custody to SAGE’s
 * authoritative joint session/work gate; it never forwards provider control.
 */
export interface SessionCustodyEnv {
  HIVE_POWER_CUSTODY_ENABLED?: string
  HIVE_SAGE_INGRESS?: Fetcher
  HIVE_SESSION_CUSTODY_ENABLED?: string
  HIVE_SESSION_CUSTODY?: DurableObjectNamespace
  HIVE_SESSION_CUSTODY_TOKEN?: string
  HIVE_SESSION_DRAIN_TOKEN?: string
  HIVE_ADMIN_TOKEN?: string
  HIVE_UI_ACCESS_KEY?: string
  HIVE_UI_SESSION_SECRET?: string
  HIVE_SAGE_INGRESS_TOKEN?: string
  HIVE_SAGE_WAKE_TOKEN?: string
}

export const HIVE_SESSION_CUSTODY_ORIGIN = 'https://hive-session-custody.internal'
export const HIVE_SESSION_CUSTODY_OBJECT_NAME = 'hive-ui-session-custody-v1'
const HOST = HIVE_SESSION_CUSTODY_ORIGIN
const KEY = HIVE_SESSION_CUSTODY_OBJECT_NAME
const POWER_SESSION_ORIGIN = 'https://hive-power.sage.internal/_sage/hive-power/session/'
const TOKEN = /^[A-Za-z0-9_-]{43,128}$/
const HEX = /^[a-f0-9]{64}$/
const FENCE = /^[a-f0-9]{32}$/
const maxSessions = 1024
type Lease = { sidHash: string; expiresAt: number; idleUntil: number }
type Custody = { version: 1; revision: number; frozenToken: string | null; sessions: Lease[] }
type SessionAction = 'admit' | 'check' | 'refresh' | 'revoke'
type PowerAction = 'status' | 'freeze-session-admission' | 'release-before-provider-pause'

function powerCustodySelected(env: SessionCustodyEnv): boolean {
  return env.HIVE_POWER_CUSTODY_ENABLED !== undefined && env.HIVE_POWER_CUSTODY_ENABLED !== ''
    && env.HIVE_POWER_CUSTODY_ENABLED !== 'false'
}

export function sessionCustodySelected(env: SessionCustodyEnv): boolean {
  return powerCustodySelected(env) || env.HIVE_SESSION_CUSTODY_ENABLED !== undefined && env.HIVE_SESSION_CUSTODY_ENABLED !== ''
    && env.HIVE_SESSION_CUSTODY_ENABLED !== 'false'
}

function credential(env: SessionCustodyEnv, role: 'session' | 'power'): string | null {
  const value = role === 'session' ? env.HIVE_SESSION_CUSTODY_TOKEN : env.HIVE_SESSION_DRAIN_TOKEN
  const other = role === 'session' ? env.HIVE_SESSION_DRAIN_TOKEN : env.HIVE_SESSION_CUSTODY_TOKEN
  if (typeof value !== 'string' || !TOKEN.test(value)) return null
  if ([other, env.HIVE_ADMIN_TOKEN, env.HIVE_UI_ACCESS_KEY, env.HIVE_UI_SESSION_SECRET,
    env.HIVE_SAGE_INGRESS_TOKEN, env.HIVE_SAGE_WAKE_TOKEN].some(secret => secret?.trim() === value)) return null
  return value
}
export function sessionCustodyConfigured(env: SessionCustodyEnv): boolean {
  return !sessionCustodySelected(env) || (env.HIVE_SESSION_CUSTODY_ENABLED === 'true'
    && !!env.HIVE_SESSION_CUSTODY && credential(env, 'session') !== null
    && (!powerCustodySelected(env) || env.HIVE_POWER_CUSTODY_ENABLED === 'true'
      && typeof env.HIVE_SAGE_INGRESS?.fetch === 'function'))
}
function nowSeconds() { return Math.floor(Date.now() / 1000) }
function integer(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 }
function validLease(value: unknown): value is Lease {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const lease = value as Partial<Lease>
  return typeof lease.sidHash === 'string' && HEX.test(lease.sidHash) && integer(lease.expiresAt)
    && integer(lease.idleUntil) && lease.idleUntil <= lease.expiresAt
}
function liveLease(lease: Lease, now: number): boolean {
  return lease.expiresAt > now && lease.idleUntil > now
}
function newLease(lease: Lease, now: number): boolean {
  return liveLease(lease, now) && lease.expiresAt - now <= 86_400 && lease.idleUntil - now <= 7200
}
function validState(value: unknown): value is Custody {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const state = value as Partial<Custody>
  return state.version === 1 && integer(state.revision) && state.revision < Number.MAX_SAFE_INTEGER
    && (state.frozenToken === null || typeof state.frozenToken === 'string' && FENCE.test(state.frozenToken))
    && Array.isArray(state.sessions) && state.sessions.length <= maxSessions && state.sessions.every(validLease)
    && new Set(state.sessions.map(lease => lease.sidHash)).size === state.sessions.length
    && (state.frozenToken === null || state.sessions.length === 0)
}

async function hashSid(sid: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('hive-session-custody-v1:' + sid)))
  return [...bytes].map(value => value.toString(16).padStart(2, '0')).join('')
}

/** Call only with a session payload already verified by the main UI gateway. */
export async function recordSessionCustody(env: SessionCustodyEnv, action: SessionAction, session: SessionPayload): Promise<boolean> {
  if (!sessionCustodySelected(env)) return true
  if (!sessionCustodyConfigured(env)) return false
  const token = credential(env, 'session')
  const binding = env.HIVE_SESSION_CUSTODY
  if (!token || !binding) return false
  try {
    const body = { sidHash: await hashSid(session.sid), expiresAt: session.exp, idleUntil: session.idle_exp }
    const response = await binding.get(binding.idFromName(KEY)).fetch(HOST + '/' + action, {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(3000),
    })
    if (response.status !== 200) {
      await response.body?.cancel()
      return false
    }
    if (powerCustodySelected(env)) return await exactSessionReceipt(response)
    const result = await response.json() as { ok?: unknown; scope?: unknown }
    return result?.ok === true && result.scope === 'ui-session-only'
  } catch {
    // Missing/unknown authoritative custody may not authenticate, issue or refresh a cookie.
    return false
  }
}

async function readRequestBody(request: Request | Response): Promise<string> {
  if (!request.body) return ''
  const reader = request.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let raw = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return raw + decoder.decode()
      bytes += value.byteLength
      if (bytes > 1024) {
        await reader.cancel()
        throw new Error('request limit')
      }
      raw += decoder.decode(value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
}
function exactKeys(value: Record<string, unknown>, expected: string[]): boolean {
  return Object.keys(value).sort().join(',') === [...expected].sort().join(',')
}

function reply(ok: boolean, status = 200, extra: Record<string, unknown> = {}) {
  return Response.json({ ok, scope: 'ui-session-only', provider_pause_safe: false, ...extra }, {
    status, headers: { 'cache-control': 'no-store' },
  })
}

// The SAGE response is an admission receipt, never evidence of provider-pause safety.
async function exactSessionReceipt(response: Response): Promise<boolean> {
  if (response.status !== 200 || response.headers.has('location')
    || response.headers.get('content-type')?.split(';')[0] !== 'application/json'
    || !response.headers.get('cache-control')?.includes('no-store')) {
    await response.body?.cancel()
    return false
  }
  try {
    const result = JSON.parse(await readRequestBody(response))
    return !!result && typeof result === 'object' && !Array.isArray(result)
      && exactKeys(result, ['ok', 'scope', 'provider_pause_safe'])
      && result.ok === true && result.scope === 'ui-session-only'
      && result.provider_pause_safe === false
  } catch { return false }
}

async function forwardPowerSession(env: SessionCustodyEnv, action: SessionAction, lease: Lease): Promise<Response> {
  const token = credential(env, 'session')
  const binding = env.HIVE_SAGE_INGRESS
  if (!sessionCustodyConfigured(env) || !token || !binding) return reply(false, 503)
  // Construct the exact body anew, with no browser cookie, raw ID, original headers
  // or caller-chosen URL. Read and mutation uncertainty is never retried here.
  try {
    const response = await binding.fetch(new Request(POWER_SESSION_ORIGIN + action, {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ sidHash: lease.sidHash, expiresAt: lease.expiresAt, idleUntil: lease.idleUntil }),
      redirect: 'manual', signal: AbortSignal.timeout(3000),
    }))
    return await exactSessionReceipt(response) ? reply(true) : reply(false, 503)
  } catch { return reply(false, 503) }
}

export class HiveSessionCustody {
  constructor(private readonly state: DurableObjectState, private readonly env: SessionCustodyEnv) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const action = url.pathname.slice(1) as SessionAction | PowerAction
    const sessionActions: SessionAction[] = ['admit', 'check', 'refresh', 'revoke']
    const powerActions: PowerAction[] = ['status', 'freeze-session-admission', 'release-before-provider-pause']
    const role = sessionActions.includes(action as SessionAction) ? 'session' : powerActions.includes(action as PowerAction) ? 'power' : null
    if (url.origin !== HOST || url.search || request.method !== 'POST' || !role) return reply(false, 404)
    if (!sessionCustodySelected(this.env) || this.env.HIVE_SESSION_CUSTODY_ENABLED !== 'true') return reply(false, 503)
    const token = credential(this.env, role)
    if (!token || !await secureStringEqual(request.headers.get('authorization') ?? '', 'Bearer ' + token)) return reply(false, 401)
    const length = request.headers.get('content-length')
    if (length && (!/^\d+$/.test(length) || Number(length) > 1024)) return reply(false, 413)
    let input: Record<string, unknown>
    try {
      const raw = await readRequestBody(request)
      input = JSON.parse(raw)
      if (!input || typeof input !== 'object' || Array.isArray(input)) return reply(false, 400)
    } catch { return reply(false, 400) }

    if (!exactKeys(input, action === 'status' ? [] : action === 'freeze-session-admission'
      ? ['expectedRevision', 'token'] : action === 'release-before-provider-pause'
        ? ['expectedRevision', 'token', 'providerMutationKnownNotSent'] : ['sidHash', 'expiresAt', 'idleUntil'])) return reply(false, 400)

    // In unified mode the existing private DO is only a session adapter. Its
    // old inventory (even empty or frozen) cannot certify the SAGE D1 ledger,
    // and never grants separate pause authority. Invalid selected configuration
    // also fails closed instead of falling back to legacy local state.
    if (powerCustodySelected(this.env)) {
      if (role !== 'session') return reply(false, 404)
      if (!validLease(input)) return reply(false, 400)
      return forwardPowerSession(this.env, action as SessionAction, input)
    }

    // Durable Object storage transaction serializes concurrent admissions, refresh,
    // revocation and a future session-only freeze across browser/Worker isolates.
    try {
      return await this.state.storage.transaction(async txn => {
        const saved = await txn.get<Custody>(KEY)
        if (saved && !validState(saved)) return reply(false, 503)
        const now = nowSeconds()
        const current: Custody = saved ?? { version: 1, revision: 0, frozenToken: null, sessions: [] }
        const sessions = current.sessions.filter(lease => liveLease(lease, now)).map(lease => ({ ...lease }))
        const next: Custody = { ...current, sessions }
        const changed = () => JSON.stringify(next) !== JSON.stringify(current)
        const persist = async () => {
          if (changed() || !saved) {
            if (next.revision >= Number.MAX_SAFE_INTEGER - 1) throw new Error('revision exhausted')
            next.revision += 1
            await txn.put(KEY, next)
          }
        }
        const aggregate = () => ({ revision: next.revision, active_sessions: sessions.length, frozen: next.frozenToken !== null, initialized: !!saved })
        if (action === 'status') return reply(true, 200, aggregate())
        if (action === 'freeze-session-admission') {
          if (!saved || !integer(input.expectedRevision) || input.expectedRevision !== current.revision
            || typeof input.token !== 'string' || !FENCE.test(input.token)) return reply(false, 409)
          if (next.frozenToken || sessions.length) return reply(false, 409, aggregate())
          next.frozenToken = input.token
          await persist()
          return reply(true, 200, aggregate())
        }
        if (action === 'release-before-provider-pause') {
          // Never reopen after an uncertain provider mutation. The integrated
          // cross-service drain will need separately authenticated new-boot proof.
          if (input.providerMutationKnownNotSent !== true || !next.frozenToken || input.token !== next.frozenToken
            || input.expectedRevision !== current.revision) return reply(false, 409)
          next.frozenToken = null
          await persist()
          return reply(true, 200, aggregate())
        }
        if (!validLease(input)) return reply(false, 400)
        const lease = sessions.find(value => value.sidHash === input.sidHash)
        if (action === 'revoke') {
          next.sessions = sessions.filter(value => value.sidHash !== input.sidHash)
          await persist()
          return reply(true)
        }
        if (next.frozenToken || !newLease(input, now)) return reply(false, 409)
        if (action === 'admit') {
          if (lease || sessions.length >= maxSessions) return reply(false, 409)
          sessions.push({ sidHash: input.sidHash, expiresAt: input.expiresAt, idleUntil: input.idleUntil })
          await persist()
          return reply(true)
        }
        if (!lease || lease.expiresAt !== input.expiresAt) return reply(false, 401)
        if (action === 'check') {
          if (input.idleUntil > lease.idleUntil) return reply(false, 401)
          return reply(true)
        }
        if (action === 'refresh') {
          lease.idleUntil = Math.max(lease.idleUntil, input.idleUntil)
          await persist()
          return reply(true)
        }
        return reply(false, 404)
      })
    } catch {
      return reply(false, 503)
    }
  }
}
