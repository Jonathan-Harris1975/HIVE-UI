// Explicit owner-only Vault preparation. Capability is scoped to power/status,
// never a file-release grant. Existing WebAuthn and manifest gates stay intact.
import { boundedJson, decodeBase64Url, encodeBase64Url, exact, hex32, jsonResult, numericOwner, record, valid } from './vault-approval-protocol'
import { readCookie, type SessionPayload } from './security'
import { loginOwnerSession, loginState, selectedLoginOwner, type VaultLoginStateEnv } from './vault-login-state'

export interface VaultRuntimeEnv extends VaultLoginStateEnv {
  HIVE_VAULT_WAKE_ENABLED?: string
  HIVE_VAULT_OWNER_RECEIPTS_ENABLED?: string
  HIVE_VAULT_WAKE_INGRESS_TOKEN?: string
  HIVE_VAULT_WAKE_OWNER_TOKEN?: string
  VAULT_SAGE_WAKE?: Fetcher
  HIVE_VAULT_ENTRY_OWNER_ID?: string
  HIVE_GITHUB_OWNER_LOGIN?: string
}
type OwnerGrant = { token: string; scope: string }
type GrantReader = () => Promise<OwnerGrant | null>
const root = '/api/v1/vault-runtime'
const sage = 'https://vault-wake.sage.internal/_sage/vault/wake'
const cookie = '__Host-hive_vault_prepare'
const tokenPattern = /^[A-Za-z0-9_-]{43,128}$/
const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/
const reasons = new Set([
  'vault-provider-starting', 'vault-provider-blocked', 'vault-provider-unverified', 'vault-prior-resume-held',
  'vault-attempt-expired', 'vault-provider-epoch-changed', 'vault-resume-unverified', 'vault-private-local-unverified',
  'vault-identity-unverified', 'vault-private-pair-proof-unverified', 'vault-private-identity-changed',
  'vault-admission-open-unverified', 'vault-admission-readback-unverified', 'vault-proof-expired', 'vault-pair-ready',
  'vault-controller-unverified',
])
const statuses = { ready: 200, starting: 202, blocked: 409, unknown: 503 } as const
type WakeState = keyof typeof statuses
type WakeResult = { ok: boolean; state: WakeState; requestId: string; observedAt: string | null; reason: string }
type Capability = { v: 1; aud: 'vault-prepare'; sid: string; owner: string; grant: string; requestId: string; iat: number; exp: number }
const encoder = new TextEncoder()

export function vaultRuntimeReserved(path: string): boolean {
  let decoded = path
  try { decoded = decodeURIComponent(path) } catch { /* reserve recognizable malformed path */ }
  return /^\/(?:api\/v1\/)?vault-runtime(?:[/%]|$)/i.test(decoded.replace(/\/{2,}/g, '/'))
}

function enabled(env: VaultRuntimeEnv) {
  const ingress = env.HIVE_VAULT_WAKE_INGRESS_TOKEN
  const owner = env.HIVE_VAULT_WAKE_OWNER_TOKEN
  return env.HIVE_VAULT_WAKE_ENABLED === 'true' && !!env.VAULT_SAGE_WAKE && valid(tokenPattern, ingress)
    && valid(tokenPattern, owner) && ingress !== owner && valid(numericOwner, env.HIVE_VAULT_ENTRY_OWNER_ID)
    && (selectedLoginOwner(env) || typeof env.HIVE_GITHUB_OWNER_LOGIN === 'string' && /^[A-Za-z0-9-]{1,39}$/.test(env.HIVE_GITHUB_OWNER_LOGIN))
    && !Object.entries(env).some(([name, value]) => !['HIVE_VAULT_WAKE_INGRESS_TOKEN', 'HIVE_VAULT_WAKE_OWNER_TOKEN'].includes(name)
      && /TOKEN|KEY|SECRET|PASSWORD/.test(name) && (value === ingress || value === owner))
}
function fresh(session: SessionPayload | null, now: number): session is SessionPayload {
  return !!session && session.iat <= now && session.iat + 300 > now && session.exp > now && session.idle_exp > now
}
function browserRequest(request: Request, method: 'GET' | 'POST') {
  const mode = request.headers.get('sec-fetch-mode')
  return request.method === method && request.headers.get('sec-fetch-site') === 'same-origin'
    && request.headers.get('sec-fetch-dest') === 'empty' && (mode === 'cors' || mode === 'same-origin')
    && (method === 'GET' || request.headers.get('origin') === new URL(request.url).origin)
}
function fail(status: number, reason: string) { return jsonResult(status, { ok: false, reason }) }
async function fingerprint(grant: OwnerGrant) {
  return encodeBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify([grant.scope, grant.token])))))
}
async function key(secret: string) {
  return crypto.subtle.importKey('raw', encoder.encode('hive:vault-prepare:v1:' + secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}
async function seal(secret: string, cap: Capability) {
  const value = encodeBase64Url(encoder.encode(JSON.stringify(cap)))
  const proof = await crypto.subtle.sign('HMAC', await key(secret), encoder.encode(value))
  return value + '.' + encodeBase64Url(new Uint8Array(proof))
}
async function unseal(secret: string, request: Request, session: SessionPayload, owner: string, grant: OwnerGrant, now: number) {
  try {
    const raw = readCookie(request, cookie) || ''
    if (raw.length > 2048) return null
    const parts = raw.split('.')
    if (parts.length !== 2) return null
    if (!await crypto.subtle.verify('HMAC', await key(secret), decodeBase64Url(parts[1], 43), encoder.encode(parts[0]))) return null
    const value = record(JSON.parse(new TextDecoder().decode(decodeBase64Url(parts[0], 1500))))
    if (!value || !exact(value, ['v', 'aud', 'sid', 'owner', 'grant', 'requestId', 'iat', 'exp']) || value.v !== 1
      || value.aud !== 'vault-prepare' || value.sid !== session.sid || value.owner !== owner || value.grant !== await fingerprint(grant)
      || !valid(hex32, value.requestId) || typeof value.iat !== 'number' || typeof value.exp !== 'number'
      || !Number.isSafeInteger(value.iat) || !Number.isSafeInteger(value.exp) || value.iat > now || value.exp <= now
      || value.exp - value.iat > 300 || value.exp > session.exp || value.exp > session.iat + 300) return null
    return value as Capability
  } catch { return null }
}
function withCookie(response: Response, value: string, maxAge: number) {
  const headers = new Headers(response.headers)
  headers.append('set-cookie', cookie + '=' + value + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=' + maxAge)
  return new Response(response.body, { status: response.status, headers })
}
async function ownerVerified(env: VaultRuntimeEnv, grant: OwnerGrant): Promise<boolean> {
  try {
    const deadline = AbortSignal.timeout(5_000)
    const reply = await fetch('https://api.github.com/user', {
      headers: { authorization: 'Bearer ' + grant.token, accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28', 'user-agent': 'HIVE-Vault-Owner-Verification' },
      redirect: 'error', signal: deadline,
    })
    if (!reply.ok || !reply.body || !(reply.headers.get('content-type') || '').startsWith('application/json')) return false
    const reader = reply.body.getReader()
    const output = new Uint8Array(32_768)
    let size = 0
    let abort: (() => void) | undefined
    const timedOut = new Promise<never>((_, reject) => {
      abort = () => reject(new Error('Owner identity deadline exceeded'))
      if (deadline.aborted) abort()
      else deadline.addEventListener('abort', abort, { once: true })
    })
    try {
      for (;;) {
        const chunk = await Promise.race([reader.read(), timedOut])
        if (chunk.done) break
        if (size + chunk.value.length > output.length) return false
        output.set(chunk.value, size)
        size += chunk.value.length
      }
    } finally {
      if (abort) deadline.removeEventListener('abort', abort)
      void reader.cancel().catch(() => {})
      reader.releaseLock()
    }
    const value = record(JSON.parse(new TextDecoder().decode(output.subarray(0, size))))
    return typeof value?.login === 'string' && value.login.toLowerCase() === env.HIVE_GITHUB_OWNER_LOGIN?.toLowerCase()
      && typeof value.id === 'number' && Number.isSafeInteger(value.id) && String(value.id) === env.HIVE_VAULT_ENTRY_OWNER_ID
  } catch { return false }
}
async function sageRequest(env: VaultRuntimeEnv, requestId: string, start: boolean, now: number): Promise<WakeResult | null> {
  if (!enabled(env) || !hex32.test(requestId)) return null
  try {
    const binding = env.VAULT_SAGE_WAKE!
    const response = await binding.fetch(new Request(start ? sage : sage + '/' + requestId, {
      method: start ? 'POST' : 'GET', redirect: 'manual',
      headers: { authorization: 'Bearer ' + env.HIVE_VAULT_WAKE_OWNER_TOKEN,
        'x-sage-vault-wake-ingress-token': env.HIVE_VAULT_WAKE_INGRESS_TOKEN!,
        accept: 'application/json', ...(start ? { 'idempotency-key': requestId } : {}) },
      signal: AbortSignal.timeout(8_000),
    }))
    if (response.headers.has('location') || !response.headers.get('cache-control')?.includes('no-store')) return null
    const value = record(await boundedJson(response, 1024, false))
    if ([401, 403, 404].includes(response.status) || response.status === 409 && value?.ok === false && value?.status === 'wake_attempt_reused'
      || response.status === 503 && value?.ok === false && ['wake_unconfigured', 'vault_wake_unconfigured', 'vault_wake_disabled'].some(reason => value?.status === reason || value?.code === reason))
      return { ok: false, state: 'blocked', requestId, observedAt: null, reason: 'vault-controller-unverified' }
    if (!value || !exact(value, ['ok', 'state', 'requestId', 'observedAt', 'reason']) || !valid(hex32, value.requestId)
      || !start && value.requestId !== requestId || typeof value.state !== 'string' || !Object.hasOwn(statuses, value.state)
      || typeof value.ok !== 'boolean' || typeof value.reason !== 'string' || !reasons.has(value.reason)
      || statuses[value.state as WakeState] !== response.status) return null
    const received = Math.max(now, Math.floor(Date.now() / 1000))
    const observed = typeof value.observedAt === 'string' && iso.test(value.observedAt) ? Date.parse(value.observedAt) : NaN
    if (value.observedAt !== null && !Number.isFinite(observed)) return null
    if (value.state === 'ready' && (value.ok !== true || value.reason !== 'vault-pair-ready' || !Number.isFinite(observed)
      || observed > (received + 5) * 1000 || observed < (received - 60) * 1000)) return null
    return value as WakeResult
  } catch { return null }
}
async function admitOwnerDemand(env: VaultRuntimeEnv, requestId: string): Promise<boolean> {
  // Warm owner grant/release paths must possess the common pair demand,
  // not merely a prior readiness receipt. The explicit owner capability is
  // authenticated before this fixed, body-free SAGE call. No retry.
  if (!enabled(env) || !hex32.test(requestId)) return false
  try {
    const response=await env.VAULT_SAGE_WAKE!.fetch(new Request(sage+'/'+requestId+'/demand',{
      method:'POST',redirect:'manual',headers:{
        authorization:'Bearer '+env.HIVE_VAULT_WAKE_OWNER_TOKEN,
        'x-sage-vault-wake-ingress-token':env.HIVE_VAULT_WAKE_INGRESS_TOKEN!,accept:'application/json'},
      signal:AbortSignal.timeout(8_000),
    }))
    if (response.status!==200 || response.headers.has('location') ||
        response.headers.get('cache-control')!=='no-store') return false
    const value=record(await boundedJson(response,1024,false))
    if (!value || !exact(value,['version','requestId','demandRevision','observedAt','allowed']) ||
      value.version!==1 || value.requestId!==requestId || value.allowed!==true ||
      !Number.isSafeInteger(value.demandRevision) || (value.demandRevision as number)<1 ||
      typeof value.observedAt!=='string' || !iso.test(value.observedAt)) return false
    const at=Date.parse(value.observedAt), now=Date.now()
    return Number.isFinite(at) && at<=now+5000 && at>=now-60000
  } catch { return false }
}

export async function vaultRuntimeGateway(request: Request, env: VaultRuntimeEnv, session: SessionPayload | null,
  secret: string, readGrant: GrantReader, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  const url = new URL(request.url)
  const path = url.pathname
  const id = /^\/api\/v1\/vault-runtime\/status\/([0-9a-f]{32})$/.exec(path)?.[1]
  if (url.search || ![root + '/availability', root + '/authorize', root + '/prepare'].includes(path) && !id) return fail(404, 'vault_path_denied')
  const method = path === root + '/availability' || id ? 'GET' : 'POST'
  if (!browserRequest(request, method)) return fail(403, 'vault_origin_denied')
  if (!session || secret.length < 24) return fail(401, 'vault_session_required')
  if (!enabled(env)) return path === root + '/availability' ? jsonResult(200, { ok: true, state: 'off' }) : fail(503, 'vault_wake_disabled')
  if (!fresh(session, now)) return path === root + '/availability' ? jsonResult(200, { ok: true, state: 'reauth' }) : fail(403, 'vault_fresh_session_required')
  if (selectedLoginOwner(env)) {
    if (!loginOwnerSession(env,session,now)) return fail(403,'vault_login_owner_required')
    if (path === root + '/availability') return jsonResult(200,{ok:true,state:'available',authorization:'hive-login'})
    if (path === root + '/authorize') {
      let input
      try { input=record(await boundedJson(request,256)) } catch {return fail(400,'vault_request_invalid')}
      if (!input||!exact(input,['action','requestId'])||input.action!=='authorize-vault-prepare'||!valid(hex32,input.requestId))return fail(400,'vault_request_invalid')
      const state=await loginState(env,session,'authorize',input.requestId)
      return state?jsonResult(200,{ok:true,state:'authorized',requestId:state.id}):fail(409,'vault_original_attempt_held')
    }
    if (id) {
      const state=await loginState(env,session,'read')
      if(!state||state.phase==='authorized'||state.effectiveId!==id)return fail(403,'vault_attempt_denied')
      const result=await sageRequest(env,id,false,now)
      return result?jsonResult(statuses[result.state],result):fail(503,'vault_status_unverified')
    }
    let input
    try {input=record(await boundedJson(request,128))}catch{return fail(400,'vault_request_invalid')}
    if(!input||!exact(input,['requestId'])||!valid(hex32,input.requestId))return fail(403,'vault_attempt_denied')
    const state=await loginState(env,session,'claim',input.requestId)
    if(!state)return fail(409,'vault_original_attempt_held')
    const result=await sageRequest(env,state.id,true,now)
    if(!result)return fail(503,'vault_status_unverified')
    if(!await loginState(env,session,'settle',state.id,result.requestId))return fail(503,'vault_status_unverified')
    return jsonResult(statuses[result.state],result)
  }
  const grant = await readGrant().catch(() => null)
  if (path === root + '/availability') return jsonResult(200, { ok: true, state: grant ? 'available' : 'owner_required' })
  if (!grant) return fail(403, 'vault_owner_required')
  const owner = env.HIVE_VAULT_ENTRY_OWNER_ID!
  if (path === root + '/authorize') {
    let input
    try { input = record(await boundedJson(request, 256)) } catch { return fail(400, 'vault_request_invalid') }
    if (!input || !exact(input, ['action', 'requestId']) || input.action !== 'authorize-vault-prepare' || !valid(hex32, input.requestId))
      return fail(400, 'vault_request_invalid')
    if (!await ownerVerified(env, grant)) return fail(403, 'vault_owner_unverified')
    const exp = Math.min(now + 300, session.iat + 300, session.exp, session.idle_exp)
    if (exp <= Math.floor(Date.now() / 1000)) return fail(403, 'vault_fresh_session_required')
    const cap: Capability = { v: 1, aud: 'vault-prepare', sid: session.sid, owner,
      grant: await fingerprint(grant), requestId: input.requestId, iat: now, exp }
    return withCookie(jsonResult(200, { ok: true, state: 'authorized', requestId: cap.requestId }), await seal(secret, cap), exp - now)
  }
  const cap = await unseal(secret, request, session, owner, grant, now)
  if (!cap) return fail(403, 'vault_prepare_authorization_required')
  if (id) {
    if (id !== cap.requestId) return fail(403, 'vault_attempt_denied')
    const result = await sageRequest(env, id, false, now)
    return result ? jsonResult(statuses[result.state], result) : fail(503, 'vault_status_unverified')
  }
  let input
  try { input = record(await boundedJson(request, 128)) } catch { return fail(400, 'vault_request_invalid') }
  if (!input || !exact(input, ['requestId']) || input.requestId !== cap.requestId) return fail(403, 'vault_attempt_denied')
  if (!await ownerVerified(env, grant)) return fail(403, 'vault_owner_unverified')
  // The capability can authorize only this explicit attempt; SAGE independently
  // verifies exact idempotency and retains the durable conditional mailbox.
  const result = await sageRequest(env, cap.requestId, true, now)
  if (!result) return fail(503, 'vault_status_unverified')
  return withCookie(jsonResult(statuses[result.state], result), await seal(secret, { ...cap, requestId: result.requestId }), cap.exp - now)
}

// Candidate bootstrap only. Its caller must select exactly the no-bearer
// enrollment boundary; never mint a ready capability or demand Vault power.
export async function authorizedVaultCandidateSession(env: VaultRuntimeEnv, session: SessionPayload | null,
  readGrant: GrantReader, now = Math.floor(Date.now() / 1000)): Promise<SessionPayload | null> {
  if (selectedLoginOwner(env)) return null
  if (!fresh(session, now) || !valid(numericOwner, env.HIVE_VAULT_ENTRY_OWNER_ID)
    || typeof env.HIVE_GITHUB_OWNER_LOGIN !== 'string' || !/^[A-Za-z0-9-]{1,39}$/.test(env.HIVE_GITHUB_OWNER_LOGIN)) return null
  const grant = await readGrant().catch(() => null)
  if (!grant || !await ownerVerified(env, grant)) return null
  // Verification is remote and can consume the remaining session lifetime.
  return fresh(session, Math.floor(Date.now() / 1000)) ? session : null
}

// Required separately at each existing Vault owner entry/release boundary.
// This only supplies an authenticated owner session to the unchanged exact
// WebAuthn, manifest, challenge and one-use release gates.
export async function authorizedVaultReadySession(request: Request, env: VaultRuntimeEnv, session: SessionPayload | null,
  secret: string, readGrant: GrantReader, now = Math.floor(Date.now() / 1000)): Promise<SessionPayload | null> {
  if (!enabled(env) || secret.length < 24 || !fresh(session, now) ||
    ![undefined,'false','true'].includes(env.HIVE_VAULT_OWNER_RECEIPTS_ENABLED)) return null
  if (selectedLoginOwner(env)) {
    if (!loginOwnerSession(env,session,now)||env.HIVE_VAULT_OWNER_RECEIPTS_ENABLED!=='true') return null
    const state=await loginState(env,session,'read')
    if (!state||state.phase==='authorized')return null
    const result=await sageRequest(env,state.effectiveId,false,Math.floor(Date.now()/1000))
    if(result?.state!=='ready'||!loginOwnerSession(env,session))return null
    if(env.HIVE_VAULT_OWNER_RECEIPTS_ENABLED==='true'&&!await admitOwnerDemand(env,state.effectiveId))return null
    return loginOwnerSession(env,session)?session:null
  }
  const grant = await readGrant().catch(() => null)
  if (!grant) return null
  const cap = await unseal(secret, request, session, env.HIVE_VAULT_ENTRY_OWNER_ID!, grant, now)
  if (!cap || !await ownerVerified(env, grant)) return null
  const result = await sageRequest(env, cap.requestId, false, Math.floor(Date.now() / 1000))
  if (result?.state !== 'ready' || cap.exp <= Math.floor(Date.now() / 1000)) return null
  if (env.HIVE_VAULT_OWNER_RECEIPTS_ENABLED==='true' && !await admitOwnerDemand(env,cap.requestId)) return null
  return cap.exp > Math.floor(Date.now()/1000) ? session : null
}
