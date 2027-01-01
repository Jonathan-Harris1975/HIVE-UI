import {
  clearSessionCookie,
  clearGitHubOAuthStateCookie,
  clearGitHubOwnerTokenCookie,
  clearGitHubOwnerGrantCookie,
  createCommsHandoffToken,
  createGitHubOAuthState,
  createSessionToken,
  parseIdleTimeout,
  parseSessionTtl,
  refreshSessionToken,
  readCookie,
  resolveCommsHandoffSecret,
  resolveSessionSigningSecret,
  secureStringEqual,
  sessionCookie,
  SESSION_COOKIE_NAME,
  GITHUB_OAUTH_STATE_COOKIE_NAME,
  GITHUB_OWNER_COOKIE_NAME,
  GITHUB_OWNER_GRANT_COOKIE_NAME,
  decryptGitHubOwnerToken,
  encryptGitHubOwnerToken,
  githubOAuthStateCookie,
  githubOwnerGrantCookie,
  openGitHubOwnerGrant,
  sealGitHubOwnerGrant,
  verifyCommsHandoffToken,
  verifyGitHubOAuthState,
  verifySessionToken,
  type SessionPayload,
} from './security'
import { isPrivilegedBrowserPath } from './proxy-policy'
import { ownerApprovalOperation, ownerApprovalPage, ownerBrowserApproval, vaultOwnerPage, type VaultOwnerBrowserEnv } from './vault-owner-browser'
import { candidateHandoffRequest, ownerEntryReserved, vaultOwnerEntry, type VaultOwnerEntryEnv } from './vault-owner-entry'
import { vaultLoginStateObject, vaultLoginStateOrigin, selectedLoginOwner } from './vault-login-state'
import { authorizedVaultCandidateSession, authorizedVaultReadySession, vaultRuntimeGateway, vaultRuntimeReserved, type VaultRuntimeEnv } from './vault-runtime-gateway'
import { claimMatchesDecision, grantObjectName, grantOrigin, ownerGrantMigrationAllowed, ownerGrantObject,
   ownerVaultConfigured, ownerVaultSelected, readOwnerGrant, revokeOwnerGrant, storeOwnerGrant, submitOwnerDecision,
   type GithubOwnerVaultEnv } from './github-owner-vault'
import { HIVE_UI_VERSION } from '../../shared/version'
import { HIVE_UI_BUILD_BRANCH, HIVE_UI_BUILD_SHA } from './build-meta'
import { backendTimeoutMs, configuredBackends, isRetryableUpstreamStatus, isTimeoutError, validateBackendBaseUrl } from './upstream'
import { hiveIngress, hiveWakeIngress, type HiveSageIngressEnv } from './hive-sage-ingress'
import {
  HiveSessionCustody, HIVE_SESSION_CUSTODY_OBJECT_NAME, HIVE_SESSION_CUSTODY_ORIGIN,
  recordSessionCustody, sessionCustodyConfigured, sessionCustodySelected, type SessionCustodyEnv,
} from './session-custody'
import { handleTextBeeKdpOtpWebhook } from './textbee-webhook'
import { validGrowthMonth } from '../../shared/growth-intelligence'
import { readGrowthIntelligence } from './growth-intelligence'
import { restrictedCapabilityPath } from '../../shared/restricted-workspace'
import { readRestrictedStatus } from './restricted-workspace'
import { redactedGatewayBase, redactedFreeChatPath } from '../../shared/redacted-analysis'
import { handleRedactedAnalysis, handleRedactedFreeChat } from './redacted-analysis'
import { handlePublicWebSearch } from './public-web-search'
import { webSearchPath } from '../../shared/public-web-search'
import { decodeFixtureBody, fixtureRoot } from './browser-control-custody'
import { privateBrowserGateway, privateBrowserRoot, releasePrivateBrowser, type PrivateBrowserGatewayEnv } from './private-browser-gateway'
import { fixtureInternalRevoke, fixtureOrigin } from './browser-control-live-fixture'
export { PrivateBrowserTest } from './browser-control-live-fixture'
export { NotificationPushHub } from './background-push'

interface Env extends VaultOwnerBrowserEnv, VaultOwnerEntryEnv, PrivateBrowserGatewayEnv, HiveSageIngressEnv, SessionCustodyEnv, VaultRuntimeEnv, GithubOwnerVaultEnv {
  HIVE_VAULT_IDENTITY_CONTINUATION_SECRET?: string
  ASSETS: Fetcher
  HIVE_UI_BUILD_SHA?: string
  HIVE_UI_BUILD_BRANCH?: string
  HIVE_API_TIMEOUT_MS?: string
  HIVE_WEB_SEARCH_ENABLED?: string
  HIVE_PRIVATE_BROWSER_TEST_ENABLED?: string
  PRIVATE_BROWSER_TEST?: DurableObjectNamespace
  HIVE_SECURE_CF_CHAT_ENABLED?: string
  HIVE_REDACTED_ANALYSIS_ENABLED?: string
  HIVE_REDACTED_ANALYSIS_PAID_ENABLED?: string
  AIMS_API_BASE_URL?: string
  AIMS_ADMIN_TOKEN?: string
  TEXTBEE_WEBHOOK_SECRET?: string
  HIVE_ADMIN_TOKEN: string
  HIVE_UI_ACCESS_KEY?: string
  HIVE_UI_SESSION_SECRET?: string
  HIVE_GITHUB_OAUTH_CLIENT_ID?: string
  HIVE_GITHUB_OAUTH_CLIENT_SECRET?: string
  HIVE_GITHUB_OWNER_LOGIN?: string
  HIVE_GITHUB_RISK_APPROVALS_ENABLED?: string
  LOGIN_RATE_LIMITER: DurableObjectNamespace
  NOTIFICATION_PUSH_HUB?: DurableObjectNamespace
  HIVE_UI_SESSION_TTL_SECONDS?: string
  HIVE_UI_IDLE_TIMEOUT_SECONDS?: string
  KOYEB_TOKEN?: string
  KOYEB_SERVICE_ID_AIMS?: string
  HIVE_COMMS_HANDOFF_SECRET?: string
  HIVE_COMMS_ACTOR?: string
  HIVE_COMMS_ROLE?: string
  HIVE_COMMS_URL?: string
}

interface ErrorBody {
  ok: false
  code: string
  detail: string
  request_id: string
}

interface LoginAttempt {
  failures: number
  resetAt: number
}

const UI_VERSION = HIVE_UI_VERSION
const LOGIN_WINDOW_MS = 10 * 60 * 1000
const LOGIN_MAX_FAILURES = 5
const HIVE_LOGIN_WAKE_TIMEOUT_MS = 95_000
const HIVE_WAKE_CLAIM_OBJECT = 'hive-login-wake-v1'
const HIVE_WAKE_CLAIM_ORIGIN = 'https://hive-login-wake'
const HIVE_WAKE_ATTEMPT = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

async function claimLoginWake(env: Env, attempt: string): Promise<boolean> {
  const stub = env.LOGIN_RATE_LIMITER.get(env.LOGIN_RATE_LIMITER.idFromName(HIVE_WAKE_CLAIM_OBJECT))
  const response = await stub.fetch(HIVE_WAKE_CLAIM_ORIGIN + '/claim', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ attempt }),
  })
  if (!response.ok) throw new Error('Wake claim unavailable')
  const receipt = await response.json() as { claimed?: unknown }
  if (typeof receipt.claimed !== 'boolean') throw new Error('Invalid wake claim')
  return receipt.claimed
}

const REQUEST_HEADER_DENYLIST = new Set([
  'accept-encoding',
  'authorization',
  'cf-connecting-ip',
  'cf-ipcountry',
  'cf-ray',
  'cf-visitor',
  'connection',
  'content-length',
  'cookie',
  'host',
  'keep-alive',
  'origin',
  'proxy-authenticate',
  'proxy-authorization',
  'referer',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-port',
  'x-forwarded-proto',
  'x-hive-ui-key',
  'x-hive-github-owner-token',
  'x-sage-hive-ingress-token',
])

const RESPONSE_HEADER_DENYLIST = new Set([
  'access-control-allow-credentials',
  'access-control-allow-headers',
  'access-control-allow-methods',
  'access-control-allow-origin',
  'access-control-expose-headers',
  'access-control-max-age',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'server',
  'set-cookie',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'via',
  'x-powered-by',
])

function hardenHeaders(headers: Headers, requestId: string): Headers {
  headers.set('cache-control', 'no-store, max-age=0')
  headers.set('cross-origin-opener-policy', 'same-origin')
  headers.set('cross-origin-resource-policy', 'same-origin')
  headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()')
  headers.set('referrer-policy', 'no-referrer')
  headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains')
  headers.set('x-content-type-options', 'nosniff')
  headers.set('x-frame-options', 'DENY')
  headers.set('x-hive-ui-version', UI_VERSION)
  headers.set('x-request-id', requestId)
  headers.set('x-robots-tag', 'noindex, nofollow, noarchive, nosnippet')
  const vary = headers.get('vary')
  if (!vary) headers.set('vary', 'Cookie')
  else if (!vary.toLowerCase().split(',').map((value) => value.trim()).includes('cookie')) headers.set('vary', `${vary}, Cookie`)
  return headers
}

function jsonResponse(
  body: Record<string, unknown> | ErrorBody,
  status: number,
  requestId: string,
  extraHeaders?: HeadersInit,
): Response {
  const headers = new Headers(extraHeaders)
  headers.set('content-type', 'application/json; charset=utf-8')
  return new Response(JSON.stringify(body), {
    status,
    headers: hardenHeaders(headers, requestId),
  })
}

function errorResponse(
  code: string,
  detail: string,
  status: number,
  requestId: string,
  extraHeaders?: HeadersInit,
): Response {
  return jsonResponse({ ok: false, code, detail, request_id: requestId }, status, requestId, extraHeaders)
}

function redirectWithCookies(location: string, requestId: string, cookies: string[] = []): Response {
  const headers = new Headers({ location })
  for (const cookie of cookies) headers.append('set-cookie', cookie)
  return new Response(null, { status: 303, headers: hardenHeaders(headers, requestId) })
}

function getRequestId(request: Request): string {
  const supplied = request.headers.get('x-request-id')?.trim() ?? ''
  return /^[A-Za-z0-9._:-]{8,128}$/.test(supplied) ? supplied : crypto.randomUUID()
}

function isSafeProxyPath(path: string): boolean {
  if (!path || path.length > 1024) return false
  if (path.includes('\\') || path.includes('..') || path.includes('//') || path.includes('://')) return false
  if (/%(?:2f|5c|2e)/i.test(path)) return false
  return path === 'health' || path === 'livez' || path === 'readyz' || path.startsWith('v1/')
}

function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get('origin')
  if (origin && origin !== new URL(request.url).origin) return false
  const fetchSite = request.headers.get('sec-fetch-site')
  return !fetchSite || fetchSite === 'same-origin' || fetchSite === 'none'
}

function getClientKey(request: Request): string {
  const ip = request.headers.get('cf-connecting-ip')?.trim()
  if (ip) return ip
  const userAgent = request.headers.get('user-agent')?.slice(0, 120) ?? 'unknown'
  return `unknown:${userAgent}`
}

async function loginLimiterRequest(env: Env, request: Request, method: 'GET' | 'POST' | 'DELETE'): Promise<{ blocked: boolean; retryAfter: number }> {
  if (!env.LOGIN_RATE_LIMITER) throw new Error('LOGIN_RATE_LIMITER Durable Object binding is not configured.')
  const key = getClientKey(request)
  const id = env.LOGIN_RATE_LIMITER.idFromName(key)
  const stub = env.LOGIN_RATE_LIMITER.get(id)
  const response = await stub.fetch('https://login-rate-limiter/attempt', { method })
  if (!response.ok) throw new Error('Login rate limiter is unavailable.')
  return await response.json() as { blocked: boolean; retryAfter: number }
}

async function loginRateLimit(env: Env, request: Request): Promise<{ blocked: boolean; retryAfter: number }> {
  return loginLimiterRequest(env, request, 'GET')
}

async function recordLoginFailure(env: Env, request: Request): Promise<{ blocked: boolean; retryAfter: number }> {
  return loginLimiterRequest(env, request, 'POST')
}

async function clearLoginFailures(env: Env, request: Request): Promise<void> {
  await loginLimiterRequest(env, request, 'DELETE')
}

async function readLoginKey(request: Request): Promise<string | null> {
  const contentType = request.headers.get('content-type') ?? ''
  if (!contentType.toLowerCase().includes('application/json')) return null
  const contentLength = Number.parseInt(request.headers.get('content-length') ?? '0', 10)
  if (Number.isFinite(contentLength) && contentLength > 4096) return null

  const text = await request.text()
  if (text.length > 4096) return null
  try {
    const parsed = JSON.parse(text) as { access_key?: unknown }
    return typeof parsed.access_key === 'string' ? parsed.access_key.trim() : null
  } catch {
    return null
  }
}

async function readSession(request: Request, secret: string, env: Env): Promise<SessionPayload | null> {
  const token = readCookie(request, SESSION_COOKIE_NAME)
  const session = await verifySessionToken(token, secret)
  return session && await recordSessionCustody(env, 'check', session) ? session : null
}

async function readSessionForLogout(request: Request, secret: string): Promise<SessionPayload | null> {
  const token = readCookie(request, SESSION_COOKIE_NAME)
  return verifySessionToken(token, secret, Math.floor(Date.now() / 1000), true)
}

type KoyebServiceState = 'healthy' | 'starting' | 'standby' | 'down' | 'unknown'
async function wakeHiveForLogin(env: Env, requestId: string, poll = false, startWake = true): Promise<{ ok: boolean; state: KoyebServiceState }> {
  // Koyeb wakes Scale-to-Zero services on HTTP traffic; manual scaling can override that policy.
  const ingress = hiveIngress(env)
  const backend = validateBackendBaseUrl(ingress.base)
  if (!backend) {
    console.error('HIVE login wake failed: backend origin is not configured', { request_id: requestId })
    return { ok: false, state: 'down' }
  }

  const adminToken = env.HIVE_ADMIN_TOKEN?.trim()
  if (!adminToken) return { ok: false, state: 'down' }
  const readyUrl = new URL('/readyz', backend)
  const probeTimeoutMs = backendTimeoutMs(env.HIVE_API_TIMEOUT_MS)
  const wakeWindowMs = poll ? Math.min(probeTimeoutMs, 5_000) : HIVE_LOGIN_WAKE_TIMEOUT_MS
  const deadline = Date.now() + wakeWindowMs
  let retryDelayMs = 500
  let attempts = 0
  let lastStatus: number | undefined
  let lastError: string | undefined

  const wakeRequired = env.HIVE_SAGE_WAKE_ENABLED === 'true' || ingress.selected
  if (wakeRequired && startWake) {
    const wakeOnly = hiveWakeIngress(env)
    if (!wakeOnly) return { ok: false, state: 'down' }
    try {
      const wake = await wakeOnly('https://hive.sage.internal/_sage/wake', {
        method: 'POST', headers: { accept: 'application/json', 'x-request-id': requestId },
        signal: AbortSignal.timeout(Math.min(probeTimeoutMs, 5_000)),
      })
      // SAGE's existing durable mailbox owns mutation admission and reconciliation.
      // A receipt admits a wake; it does not prove application readiness.
      if (![200, 202].includes(wake.status)) {
        const uncertain = wake.status === 408 || wake.status === 429 || wake.status >= 500
        const envelope = wake.status === 503
          ? await wake.json().catch(() => null) as { code?: unknown; status?: unknown } | null : null
        // SAGE's exact disabled response uses status; accept the older code
        // alias too, but unknown/truncated 503 remains an uncertain outcome.
        const rejected = envelope?.status === 'wake_unconfigured' || envelope?.code === 'wake_unconfigured'
        if (!wake.bodyUsed) await wake.body?.cancel()
        return { ok: false, state: poll && uncertain && !rejected ? 'starting' : 'down' }
      }
      const receipt = await wake.json() as { ok?: unknown; state?: unknown }
      if (!receipt || receipt.ok !== true || !['healthy', 'starting'].includes(String(receipt.state))) {
        return { ok: false, state: poll ? 'starting' : 'down' }
      }
    } catch {
      // A lost response is uncertain. Continue with readiness-only polls,
      // never a second wake mutation within this browser attempt.
      return { ok: false, state: poll ? 'starting' : 'down' }
    }
    if (poll) return { ok: false, state: 'starting' }
  }

  while (Date.now() < deadline) {
    const remainingMs = deadline - Date.now()
    attempts += 1
    try {
      const response = await ingress.fetcher(readyUrl.toString(), {
        method: 'GET',
        headers: { accept: 'application/json', 'cache-control': 'no-store', authorization: `Bearer ${adminToken}`, 'x-request-id': requestId },
        redirect: 'manual',
        cache: 'no-store',
        signal: AbortSignal.timeout(Math.min(probeTimeoutMs, remainingMs)),
      })
      if (response.ok) {
        await response.body?.cancel()
        return { ok: true, state: 'healthy' }
      }

      lastStatus = response.status
      await response.body?.cancel()
      if (!isRetryableUpstreamStatus(response.status) && ![408, 429, 500].includes(response.status)) break
      if (poll) return { ok: false, state: 'starting' }
    } catch (error) {
      lastError = error instanceof Error ? error.name : 'network_error'
      if (poll) return { ok: false, state: 'starting' }
    }

    const timeLeftMs = deadline - Date.now()
    if (timeLeftMs <= 0) break
    await new Promise((resolve) => setTimeout(resolve, Math.min(retryDelayMs, timeLeftMs)))
    retryDelayMs = Math.min(retryDelayMs * 2, 5_000)
  }

  console.error('HIVE login wake/readiness request failed', {
    request_id: requestId,
    attempts,
    elapsed_ms: wakeWindowMs - Math.max(0, deadline - Date.now()),
    ...(lastStatus ? { status: lastStatus } : {}),
    ...(lastError ? { error: lastError } : {}),
  })
  return { ok: false, state: 'down' }
}

// Historical ownership claims remain readable for compatibility, but AIMS
// always-on production is never paused by login, expiry or logout.
async function releaseSessionServices(session: SessionPayload | null): Promise<{ aims: string; hive: string }> {
  return { aims: 'not-owned', hive: session?.hive_owner ? 'automatic-idle' : 'not-owned' }
}

function githubOwnerGrantScope(request: Request, env: Env, sessionSecret: string): string {
  const accessKey = env.HIVE_UI_ACCESS_KEY?.trim()
  const clientId = env.HIVE_GITHUB_OAUTH_CLIENT_ID?.trim()
  const clientSecret = env.HIVE_GITHUB_OAUTH_CLIENT_SECRET?.trim()
  const owner = env.HIVE_GITHUB_OWNER_LOGIN?.trim().toLowerCase()
  if (!sessionSecret || !accessKey || !clientId || !clientSecret || !owner) return ''
  // A key, owner, origin or OAuth configuration change invalidates remembered
  // grants. Domain separation prevents this key being used for session signing.
  return JSON.stringify(['hive:github-owner-grant:v1', new URL(request.url).origin, owner, clientId, clientSecret, accessKey, sessionSecret])
}

async function readGitHubOwnerCredential(request: Request, env: Env, sessionSecret: string, session: SessionPayload) {
  const scope = githubOwnerGrantScope(request, env, sessionSecret)
  const grant = readCookie(request, GITHUB_OWNER_GRANT_COOKIE_NAME)
  if (!scope) return { token: null, scope, legacy: false, invalidGrant: Boolean(grant) }
  if (ownerVaultSelected(env)) {
    if (!ownerVaultConfigured(env)) return { token: null, scope, legacy: false, invalidGrant: false, unavailable: true }
    try {
      const stored = await readOwnerGrant(env, scope, session)
      if (stored) return { token: stored.token, scope, legacy: false, invalidGrant: false }
    } catch { return { token: null, scope, legacy: false, invalidGrant: false, unavailable: true } }
    // No old ciphertext is used for decisions or Vault access. Status may
    // migrate it after verifying the actual owner and successfully saving it.
    return { token: null, scope, legacy: false, invalidGrant: false }
  }
  if (grant) {
    const token = await openGitHubOwnerGrant(grant, scope)
    return { token, scope, legacy: false, invalidGrant: !token }
  }
  // The legacy cookie remains usable only by its original live HIVE session.
  const token = await decryptGitHubOwnerToken(readCookie(request, GITHUB_OWNER_COOKIE_NAME), sessionSecret, session.sid)
  return { token, scope, legacy: Boolean(token), invalidGrant: false }
}

function vaultGrantReader(request: Request, env: Env, secret: string, session: SessionPayload | null) {
  return async () => {
    if (!session) return null
    const grant = await readGitHubOwnerCredential(request, env, secret, session)
    return grant.token && grant.scope ? { token: grant.token, scope: grant.scope } : null
  }
}

function clearGitHubOwnerCredentials(clearContinuation = false): Headers {
  const headers = new Headers()
  headers.append('set-cookie', clearGitHubOwnerTokenCookie())
  headers.append('set-cookie', clearGitHubOwnerGrantCookie())
  if (clearContinuation) headers.append('set-cookie', clearGitHubOAuthStateCookie())
  return headers
}

async function handleAuth(request: Request, env: Env, path: string, requestId: string): Promise<Response> {
  const configuredKey = env.HIVE_UI_ACCESS_KEY?.trim() ?? ''
  const sessionSecret = await resolveSessionSigningSecret(env.HIVE_UI_SESSION_SECRET)

  if (path === 'auth/github/callback') {
    if (request.method !== 'GET') return errorResponse('method_not_allowed', 'Use GET for the GitHub OAuth callback.', 405, requestId, { allow: 'GET' })
    if (env.HIVE_GITHUB_RISK_APPROVALS_ENABLED?.trim().toLowerCase() !== 'true'
      || !configuredKey || !sessionSecret || !env.HIVE_GITHUB_OAUTH_CLIENT_ID?.trim() || !env.HIVE_GITHUB_OAUTH_CLIENT_SECRET?.trim() || !env.HIVE_GITHUB_OWNER_LOGIN?.trim()) {
      return errorResponse('github_owner_auth_not_configured', 'GitHub owner authorisation is not configured.', 503, requestId, { 'set-cookie': clearGitHubOAuthStateCookie() })
    }
    const url = new URL(request.url)
    const state = url.searchParams.get('state') ?? ''
    const stateCookie = readCookie(request, GITHUB_OAUTH_STATE_COOKIE_NAME)
    const verified = stateCookie && state === stateCookie
      ? await verifyGitHubOAuthState(state, sessionSecret)
      : null
    if (!verified) {
      return errorResponse(
        'github_oauth_state_invalid',
        'GitHub authorisation expired or did not originate from this HIVE session. Start again from HIVE.',
        400,
        requestId,
        { 'set-cookie': clearGitHubOAuthStateCookie() },
      )
    }
    const returnedError = url.searchParams.get('error')
    const code = url.searchParams.get('code') ?? ''
    if (returnedError || !/^[A-Za-z0-9_-]{1,200}$/.test(code)) {
      const target = new URL('/github-approvals?github_auth=denied', url.origin)
      return redirectWithCookies(target.toString(), requestId, [clearGitHubOAuthStateCookie()])
    }
    // A browser does not send the Strict HIVE session cookie on GitHub's
    // cross-site return. Store only an encrypted, session-bound continuation
    // until the owner completes the connection from the same-origin page.
    const continuation = await encryptGitHubOwnerToken(JSON.stringify({ code, state }), `hive:github-oauth-continuation:${sessionSecret}`, verified.sid)
    const target = new URL('/github-approvals?github_auth=continue', url.origin)
    return redirectWithCookies(target.toString(), requestId, [githubOAuthStateCookie(continuation)])
  }

  if (path === 'auth/github/finish') {
    if (request.method !== 'POST') return errorResponse('method_not_allowed', 'Use POST to finish GitHub owner authorisation.', 405, requestId, { allow: 'POST' })
    if (!isSameOriginRequest(request)) return errorResponse('cross_origin_denied', 'Cross-origin GitHub authorisation requests are not allowed.', 403, requestId)
    if (env.HIVE_GITHUB_RISK_APPROVALS_ENABLED?.trim().toLowerCase() !== 'true'
      || !configuredKey || !sessionSecret || !env.HIVE_GITHUB_OAUTH_CLIENT_ID?.trim() || !env.HIVE_GITHUB_OAUTH_CLIENT_SECRET?.trim() || !env.HIVE_GITHUB_OWNER_LOGIN?.trim()) {
      return errorResponse('github_owner_auth_not_configured', 'GitHub owner authorisation is not configured.', 503, requestId, { 'set-cookie': clearGitHubOAuthStateCookie() })
    }
    const session = await readSession(request, sessionSecret, env)
    if (!session) {
      return errorResponse(
        'github_oauth_session_invalid',
        'The HIVE session used to start GitHub authorisation has expired. Sign in and start again.',
        401, requestId, { 'set-cookie': clearGitHubOAuthStateCookie() },
      )
    }
    const clearState = { 'set-cookie': clearGitHubOAuthStateCookie() }
    const encryptedContinuation = readCookie(request, GITHUB_OAUTH_STATE_COOKIE_NAME)
    const plaintext = await decryptGitHubOwnerToken(encryptedContinuation, `hive:github-oauth-continuation:${sessionSecret}`, session.sid)
    let code = ''
    let state = ''
    try {
      const parsed = JSON.parse(plaintext ?? 'null') as { code?: unknown; state?: unknown } | null
      code = typeof parsed?.code === 'string' ? parsed.code : ''
      state = typeof parsed?.state === 'string' ? parsed.state : ''
    } catch {
      // Invalid continuation is treated like a missing one below.
    }
    const verified = await verifyGitHubOAuthState(state, sessionSecret)
    if (verified?.sid !== session.sid || !/^[A-Za-z0-9_-]{1,200}$/.test(code)) {
      return errorResponse('github_oauth_state_invalid', 'GitHub authorisation expired or did not originate from this HIVE session. Start again from HIVE.', 400, requestId, clearState)
    }
    const redirectUri = `${new URL(request.url).origin}/api/auth/github/callback`
    try {
      const tokenResponse = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({
          client_id: env.HIVE_GITHUB_OAUTH_CLIENT_ID.trim(),
          client_secret: env.HIVE_GITHUB_OAUTH_CLIENT_SECRET.trim(),
          code,
          redirect_uri: redirectUri,
          state,
        }),
        signal: AbortSignal.timeout(10_000),
      })
      if (!tokenResponse.ok) throw new Error('GitHub token exchange failed')
      const tokenPayload = await tokenResponse.json() as { access_token?: unknown; scope?: unknown; error?: unknown }
      const ownerToken = typeof tokenPayload.access_token === 'string' ? tokenPayload.access_token : ''
      const scopes = typeof tokenPayload.scope === 'string' ? tokenPayload.scope.split(/[ ,]+/) : []
      if (!ownerToken || !scopes.includes('public_repo')) throw new Error('GitHub owner review permission was not granted')
      const ownerResponse = await fetch('https://api.github.com/user', {
        headers: { authorization: `Bearer ${ownerToken}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'HIVE-High-Risk-Approval' },
        signal: AbortSignal.timeout(10_000),
      })
      if (!ownerResponse.ok) throw new Error('GitHub owner identity could not be verified')
      const ownerPayload = await ownerResponse.json() as { login?: unknown }
      if (typeof ownerPayload.login !== 'string' || ownerPayload.login.toLowerCase() !== env.HIVE_GITHUB_OWNER_LOGIN.trim().toLowerCase()) {
        throw new Error('Connected GitHub account is not the configured repository owner')
      }
      const encryptedGrant = await sealGitHubOwnerGrant(ownerToken, githubOwnerGrantScope(request, env, sessionSecret))
      if (Math.min(session.exp, session.idle_exp) <= Math.floor(Date.now() / 1000)) {
        return errorResponse('github_oauth_session_invalid', 'The HIVE session expired during GitHub authorisation. Sign in and start again.', 401, requestId, clearState)
      }
      const cookies = new Headers(clearState)
      if (ownerVaultSelected(env)) {
        await storeOwnerGrant(env, githubOwnerGrantScope(request, env, sessionSecret), session, ownerToken)
        cookies.append('set-cookie', clearGitHubOwnerGrantCookie())
      } else cookies.append('set-cookie', githubOwnerGrantCookie(encryptedGrant))
      cookies.append('set-cookie', clearGitHubOwnerTokenCookie())
      return jsonResponse({ ok: true, connected: true }, 200, requestId, cookies)
    } catch {
      console.warn('GitHub owner OAuth completion failed', { request_id: requestId })
      return errorResponse(
        'github_oauth_completion_failed',
        'HIVE could not verify the GitHub owner session. Check the OAuth configuration and permission, then reconnect.',
        400, requestId, clearState,
      )
    }
  }

  if (path === 'auth/login') {
    if (!configuredKey) {
      return errorResponse('ui_access_not_configured', 'HIVE UI access is not configured.', 503, requestId)
    }
    if (!sessionSecret) {
      return errorResponse('ui_session_secret_not_configured', 'HIVE UI session signing is not configured.', 503, requestId)
    }
    if (request.method !== 'POST') {
      return errorResponse('method_not_allowed', 'Use POST for UI login.', 405, requestId, { allow: 'POST' })
    }
    if (!isSameOriginRequest(request)) {
      return errorResponse('cross_origin_denied', 'Cross-origin login requests are not allowed.', 403, requestId)
    }

    let limit
    try {
      limit = await loginRateLimit(env, request)
    } catch {
      return errorResponse('login_rate_limiter_unavailable', 'Login protection is temporarily unavailable.', 503, requestId)
    }
    if (limit.blocked) {
      return errorResponse(
        'login_rate_limited',
        `Too many failed access attempts. Try again in ${limit.retryAfter} seconds.`,
        429,
        requestId,
        { 'retry-after': String(limit.retryAfter) },
      )
    }

    const suppliedKey = await readLoginKey(request)
    const valid = suppliedKey !== null && await secureStringEqual(suppliedKey, configuredKey)
    if (!valid) {
      let failure: { blocked: boolean; retryAfter: number }
      try { failure = await recordLoginFailure(env, request) } catch {
        return errorResponse('login_rate_limiter_unavailable', 'Login protection is temporarily unavailable.', 503, requestId)
      }
      if (failure.blocked) {
        return errorResponse('login_rate_limited', `Too many failed access attempts. Try again in ${failure.retryAfter} seconds.`, 429, requestId, {
          'retry-after': String(failure.retryAfter),
          'x-hive-auth-state': 'login-failed',
        })
      }
      return errorResponse('invalid_ui_access', 'Invalid HIVE UI access key.', 401, requestId, {
        'x-hive-auth-state': 'login-failed',
      })
    }

    try { await clearLoginFailures(env, request) } catch {
      return errorResponse('login_rate_limiter_unavailable', 'Login protection is temporarily unavailable.', 503, requestId)
    }
    // Browser clients opt into a bounded readiness poll rather than holding one
    // HTTP request open across the entire Koyeb cold start. No session or AIMS
    // power action is issued for an intermediate response.
    const wakeMode = request.headers.get('x-hive-login-wake')
    const attempt = request.headers.get('x-hive-login-attempt')
    const explicit = wakeMode === 'start' || (wakeMode === 'poll' && attempt !== null)
    const poll = explicit || wakeMode === 'poll'
    if (explicit && (!attempt || !HIVE_WAKE_ATTEMPT.test(attempt))) {
      return errorResponse('invalid_login_attempt', 'Refresh the HIVE console before signing in.', 400, requestId)
    }
    // Old cached clients cannot issue repeated unkeyed wake requests.
    if (!explicit && (env.HIVE_SAGE_WAKE_ENABLED === 'true' || hiveIngress(env).selected)) {
      return errorResponse('login_client_update_required', 'Refresh the HIVE console before signing in.', 409, requestId)
    }
    if (!sessionCustodyConfigured(env)) {
      return errorResponse('session_custody_unavailable', 'HIVE session custody is temporarily unavailable.', 503, requestId)
    }
    let startWake = !explicit || wakeMode === 'start'
    if (startWake && explicit && attempt && (env.HIVE_SAGE_WAKE_ENABLED === 'true' || hiveIngress(env).selected)) {
      if (!hiveIngress(env).base || !hiveWakeIngress(env) || !env.HIVE_ADMIN_TOKEN?.trim()) {
        return errorResponse('hive_wake_unconfigured', 'HIVE wake service is unavailable.', 503, requestId)
      }
      try {
        // Persist before dispatch; a repeated start (even after a lost response)
        // cannot claim another mutation. SAGE retains its separate global mailbox.
        startWake = await claimLoginWake(env, attempt)
      } catch {
        return errorResponse('hive_wake_claim_unavailable', 'HIVE wake admission is temporarily unavailable.', 503, requestId)
      }
    }
    const hiveLifecycle = await wakeHiveForLogin(env, attempt ?? requestId, poll, startWake)
    if (poll && hiveLifecycle.state === 'starting') {
      return jsonResponse({ ok: false, authenticated: false, code: 'hive_waking', hive_state: 'starting' }, 202, requestId, { 'retry-after': '2' })
    }
    if (!hiveLifecycle.ok) {
      return errorResponse('hive_wake_failed', 'HIVE is not ready yet. Try again shortly.', 503, requestId)
    }
    // AIMS is an always-on independent production service, never a login prerequisite
    // or lifecycle resource owned by a new HIVE session.
    const ttlSeconds = parseSessionTtl(env.HIVE_UI_SESSION_TTL_SECONDS)
    const idleTimeoutSeconds = parseIdleTimeout(env.HIVE_UI_IDLE_TIMEOUT_SECONDS)
    const { token, payload } = await createSessionToken(
      sessionSecret,
      ttlSeconds,
      idleTimeoutSeconds,
      false,
      false,
      Math.floor(Date.now() / 1000),
      true,
    )
    if (!await recordSessionCustody(env, 'admit', payload)) {
      // The owner's wake request may be queued, but a frozen or uncertain
      // session inventory must never issue a new signed-in browser cookie.
      if (poll) return jsonResponse({ ok: false, authenticated: false, code: 'hive_waking', hive_state: 'starting' }, 202, requestId, { 'retry-after': '2' })
      return errorResponse('session_custody_unavailable', 'HIVE session custody is temporarily unavailable.', 503, requestId)
    }
    return jsonResponse(
      {
        ok: true,
        authenticated: true,
        expires_at: new Date(payload.exp * 1000).toISOString(),
        idle_expires_at: new Date(payload.idle_exp * 1000).toISOString(),
        idle_timeout_seconds: idleTimeoutSeconds,
        hive_state: hiveLifecycle.state,
        aims_state: 'unknown',
      },
      200,
      requestId,
      {
        'set-cookie': sessionCookie(token, ttlSeconds),
        'x-hive-auth-state': 'authenticated',
      },
    )
  }

  if (!sessionSecret) {
    return errorResponse('ui_session_secret_not_configured', 'HIVE UI session signing is not configured.', 503, requestId)
  }

  if (path.startsWith('auth/github/')) {
    if (!isSameOriginRequest(request)) return errorResponse('cross_origin_denied', 'Cross-origin GitHub authorisation requests are not allowed.', 403, requestId)
    const session = await readSession(request, sessionSecret, env)
    if (!session) {
      return errorResponse(
        'ui_session_invalid',
        'The HIVE UI session is missing or expired.',
        401,
        requestId,
        { 'x-hive-auth-state': 'session-invalid', 'set-cookie': clearGitHubOwnerTokenCookie() },
      )
    }
    const oauthClientId = env.HIVE_GITHUB_OAUTH_CLIENT_ID?.trim() ?? ''
    const ownerLogin = env.HIVE_GITHUB_OWNER_LOGIN?.trim() ?? ''
    const approvalSwitchEnabled = env.HIVE_GITHUB_RISK_APPROVALS_ENABLED?.trim().toLowerCase() === 'true'
    const ownerAppConfigured = Boolean(oauthClientId && env.HIVE_GITHUB_OAUTH_CLIENT_SECRET?.trim() && ownerLogin)
    const ownerAuthEnabled = approvalSwitchEnabled && ownerAppConfigured && Boolean(configuredKey)
    if (path === 'auth/github/status' && !ownerAuthEnabled) {
      return jsonResponse({
        ok: true, enabled: false, connected: false, expected_owner: ownerLogin || null,
        disabled_reason: approvalSwitchEnabled ? 'oauth_not_configured' : 'approvals_disabled',
      }, 200, requestId)
    }
    if (path === 'auth/github/disconnect') {
      if (request.method !== 'POST') return errorResponse('method_not_allowed', 'Use POST to disconnect GitHub owner authorisation.', 405, requestId, { allow: 'POST' })
      if (ownerVaultSelected(env)) {
        try { await revokeOwnerGrant(env, githubOwnerGrantScope(request, env, sessionSecret), session) }
        catch { return errorResponse('github_owner_grant_unavailable', 'Server owner grant could not be revoked; try again.', 503, requestId) }
      }
      return jsonResponse({ ok: true, enabled: ownerAuthEnabled, connected: false }, 200, requestId, clearGitHubOwnerCredentials(true))
    }
    if (!ownerAuthEnabled) return errorResponse('github_owner_auth_not_configured', 'GitHub owner authorisation is not configured.', 503, requestId)
    if (path === 'auth/github/start') {
      if (request.method !== 'GET') return errorResponse('method_not_allowed', 'Use GET to begin GitHub owner authorisation.', 405, requestId, { allow: 'GET' })
      const state = await createGitHubOAuthState(sessionSecret, session)
      const callback = `${new URL(request.url).origin}/api/auth/github/callback`
      const authorize = new URL('https://github.com/login/oauth/authorize')
      authorize.searchParams.set('client_id', oauthClientId)
      authorize.searchParams.set('redirect_uri', callback)
      authorize.searchParams.set('scope', 'public_repo')
      authorize.searchParams.set('state', state)
      return new Response(null, { status: 303, headers: hardenHeaders(new Headers({ location: authorize.toString(), 'set-cookie': githubOAuthStateCookie(state) }), requestId) })
    }
    if (path === 'auth/github/status') {
      if (request.method !== 'GET') return errorResponse('method_not_allowed', 'Use GET to inspect GitHub owner authorisation.', 405, requestId, { allow: 'GET' })
      const credential = await readGitHubOwnerCredential(request, env, sessionSecret, session)
      if (credential.unavailable) return errorResponse('github_owner_grant_unavailable','Server owner grant temporarily unavailable; reconnecting is not required.',503,requestId)
      const { scope } = credential
      let { token, legacy, invalidGrant } = credential
      if (ownerVaultSelected(env) && !token && ownerVaultConfigured(env) && scope && await ownerGrantMigrationAllowed(env,scope,session).catch(()=>false)) {
        // Safe migration of an existing sealed cookie on the next authenticated status read only.
        const remembered = readCookie(request, GITHUB_OWNER_GRANT_COOKIE_NAME)
        token = remembered ? await openGitHubOwnerGrant(remembered, scope) : await decryptGitHubOwnerToken(readCookie(request, GITHUB_OWNER_COOKIE_NAME), sessionSecret, session.sid)
        legacy = Boolean(token)
        invalidGrant = Boolean(remembered && !token)
      }
      if (!token) return jsonResponse({ ok: true, enabled: true, connected: false, expected_owner: ownerLogin }, 200, requestId,
        invalidGrant ? clearGitHubOwnerCredentials() : undefined)
      try {
        const response = await fetch('https://api.github.com/user', {
          headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/vnd.github+json',
            'x-github-api-version': '2022-11-28',
            'user-agent': 'HIVE-High-Risk-Approval',
          },
          signal: AbortSignal.timeout(10_000),
        })
        if (response.status === 401) {
          if (ownerVaultSelected(env)) await revokeOwnerGrant(env, scope, session)
          return jsonResponse({ ok: true, enabled: true, connected: false, expected_owner: ownerLogin }, 200, requestId, clearGitHubOwnerCredentials())
        }
        if (!response.ok) throw new Error('GitHub identity check unavailable')
        const owner = await response.json() as { login?: unknown }
        if (typeof owner.login !== 'string' || !owner.login) throw new Error('GitHub identity response invalid')
        const connected = owner.login.toLowerCase() === ownerLogin.toLowerCase()
        const headers = connected ? new Headers() : clearGitHubOwnerCredentials()
        if (ownerVaultSelected(env)) {
          if (connected && legacy && scope) await storeOwnerGrant(env, scope, session, token, true)
          if (!connected) await revokeOwnerGrant(env, scope, session)
          headers.append('set-cookie', clearGitHubOwnerGrantCookie())
          headers.append('set-cookie', clearGitHubOwnerTokenCookie())
        } else if (connected && legacy && scope) {
          headers.append('set-cookie', githubOwnerGrantCookie(await sealGitHubOwnerGrant(token, scope)))
          headers.append('set-cookie', clearGitHubOwnerTokenCookie())
        }
        return jsonResponse(
          { ok: true, enabled: true, connected, actor: connected ? owner.login : null, expected_owner: ownerLogin },
          200,
          requestId,
          headers,
        )
      } catch {
        return errorResponse('github_owner_status_unavailable', 'GitHub could not verify the connection right now. Refresh live state to try again; reconnecting is not required.', 503, requestId)
      }
    }
    return errorResponse('auth_route_not_found', 'Unknown HIVE GitHub authorisation route.', 404, requestId)
  }

  if (path === 'auth/session') {
    if (request.method !== 'GET') {
      return errorResponse('method_not_allowed', 'Use GET to inspect the UI session.', 405, requestId, { allow: 'GET' })
    }
    const session = await readSession(request, sessionSecret, env)
    if (!session) {
      const signedExpiredSession = await readSessionForLogout(request, sessionSecret)
      if (signedExpiredSession && signedExpiredSession.idle_exp <= Math.floor(Date.now() / 1000)) {
        await releaseSessionServices(signedExpiredSession)
      }
      return errorResponse('ui_session_invalid', 'The HIVE UI session is missing or expired.', 401, requestId, {
        'x-hive-auth-state': 'session-invalid',
        'set-cookie': clearSessionCookie(),
      })
    }
    const idleTimeoutSeconds = parseIdleTimeout(env.HIVE_UI_IDLE_TIMEOUT_SECONDS)
    return jsonResponse(
      {
        ok: true,
        authenticated: true,
        expires_at: new Date(session.exp * 1000).toISOString(),
        idle_expires_at: new Date(session.idle_exp * 1000).toISOString(),
        idle_timeout_seconds: idleTimeoutSeconds,
      },
      200,
      requestId,
      { 'x-hive-auth-state': 'authenticated' },
    )
  }

  if (path === 'auth/activity') {
    if (request.method !== 'POST') {
      return errorResponse('method_not_allowed', 'Use POST to record UI activity.', 405, requestId, { allow: 'POST' })
    }
    if (!isSameOriginRequest(request)) {
      return errorResponse('cross_origin_denied', 'Cross-origin activity requests are not allowed.', 403, requestId)
    }
    const session = await readSession(request, sessionSecret, env)
    if (!session) {
      return errorResponse('ui_session_invalid', 'The HIVE UI session is missing or expired.', 401, requestId, {
        'x-hive-auth-state': 'session-invalid',
        'set-cookie': clearSessionCookie(),
      })
    }
    const idleTimeoutSeconds = parseIdleTimeout(env.HIVE_UI_IDLE_TIMEOUT_SECONDS)
    const refreshed = await refreshSessionToken(sessionSecret, session, idleTimeoutSeconds)
    if (!await recordSessionCustody(env, 'refresh', refreshed.payload)) {
      return errorResponse('session_custody_unavailable', 'HIVE session custody is temporarily unavailable.', 503, requestId)
    }
    const maxAge = Math.max(1, refreshed.payload.exp - Math.floor(Date.now() / 1000))
    return jsonResponse(
      {
        ok: true,
        authenticated: true,
        expires_at: new Date(refreshed.payload.exp * 1000).toISOString(),
        idle_expires_at: new Date(refreshed.payload.idle_exp * 1000).toISOString(),
        idle_timeout_seconds: idleTimeoutSeconds,
      },
      200,
      requestId,
      { 'set-cookie': sessionCookie(refreshed.token, maxAge), 'x-hive-auth-state': 'authenticated' },
    )
  }

  if (path === 'auth/logout') {
    if (request.method !== 'POST') {
      return errorResponse('method_not_allowed', 'Use POST for UI logout.', 405, requestId, { allow: 'POST' })
    }
    if (!isSameOriginRequest(request)) {
      return errorResponse('cross_origin_denied', 'Cross-origin logout requests are not allowed.', 403, requestId)
    }
    const session = await readSessionForLogout(request, sessionSecret)
    // Always clear the device's cookie. A lost authoritative revoke keeps its
    // lease until natural signed-cookie expiry and therefore prevents unsafe pause.
    const custodyReleased = !session || await recordSessionCustody(env, 'revoke', session)
    const testStub = session?.browser_fixture_operator === true ? browserTestStub(env) : undefined
    let browserTestRelease = 'not-configured'
    if (testStub) {
      try {
        const stopped = await testStub.fetch(fixtureInternalRevoke, { method: 'POST', headers: { cookie: browserTestCookie(request) } })
        browserTestRelease = stopped.status === 204 ? 'closed' : 'unconfirmed'
      } catch { browserTestRelease = 'unconfirmed' }
    }
    const [releases, privateBrowserRelease] = await Promise.all([
      releaseSessionServices(session), releasePrivateBrowser(env, session, sessionSecret),
    ])
    const logoutHeaders = new Headers({ 'x-hive-auth-state': 'signed-out' })
    logoutHeaders.append('set-cookie', clearSessionCookie())
    logoutHeaders.append('set-cookie', clearGitHubOwnerTokenCookie())
    logoutHeaders.append('set-cookie', clearGitHubOAuthStateCookie())
    return jsonResponse(
      { ok: true, authenticated: false, hive_release: releases.hive, aims_release: releases.aims,
        browser_test_release: browserTestRelease, private_browser_release: privateBrowserRelease,
        ...(sessionCustodySelected(env) ? { session_custody: custodyReleased ? 'revoked' : 'unconfirmed' } : {}) },
      200,
      requestId,
      logoutHeaders,
    )
  }

  return errorResponse('auth_route_not_found', 'Unknown HIVE UI authentication route.', 404, requestId)
}


async function handleCommsHandoff(request: Request, env: Env, requestId: string): Promise<Response> {
  if (request.method !== 'GET') return errorResponse('method_not_allowed', 'Use GET to open the Communications Interface.', 405, requestId, { allow: 'GET' })
  if (!isSameOriginRequest(request)) return errorResponse('cross_origin_denied', 'Cross-origin handoff requests are not allowed.', 403, requestId)

  const sessionSecret = await resolveSessionSigningSecret(env.HIVE_UI_SESSION_SECRET)
  if (!sessionSecret) return errorResponse('ui_session_secret_not_configured', 'HIVE UI session signing is not configured.', 503, requestId)
  const session = await readSession(request, sessionSecret, env)
  if (!session) {
    return errorResponse('ui_session_invalid', 'The HIVE UI session is missing or expired.', 401, requestId, {
      'x-hive-auth-state': 'session-invalid',
      'set-cookie': clearSessionCookie(),
    })
  }

  const secret = await resolveCommsHandoffSecret(env.HIVE_COMMS_HANDOFF_SECRET)
  if (!secret) return errorResponse('comms_handoff_not_configured', 'Communications Interface handoff is not configured.', 503, requestId)

  const actor = env.HIVE_COMMS_ACTOR?.trim() || 'hive-owner'
  const rawRole = env.HIVE_COMMS_ROLE?.trim().toLowerCase() || 'read_only'
  if (!['admin', 'reviewer', 'operator', 'read_only'].includes(rawRole)) {
    return errorResponse('comms_role_invalid', 'HIVE communications role configuration is invalid.', 503, requestId)
  }
  const role = rawRole as 'admin' | 'reviewer' | 'operator' | 'read_only'
  const token = await createCommsHandoffToken(secret, actor, role)
  let communicationsUrl: URL
  try {
    communicationsUrl = new URL(env.HIVE_COMMS_URL?.trim() || 'https://chat.jonathan-harris.online/console/')
  } catch {
    return errorResponse('comms_handoff_url_invalid', 'Communications Interface URL is invalid.', 503, requestId)
  }
  if (communicationsUrl.protocol !== 'https:' || communicationsUrl.username || communicationsUrl.password) {
    return errorResponse('comms_handoff_url_invalid', 'Communications Interface URL must be an HTTPS origin.', 503, requestId)
  }
  if (communicationsUrl.pathname === '/' || communicationsUrl.pathname === '') communicationsUrl.pathname = '/console/'
  else if (!communicationsUrl.pathname.endsWith('/')) communicationsUrl.pathname += '/'
  const handoffRequestUrl = new URL(request.url)
  const embedded = handoffRequestUrl.searchParams.get('embed') === '1'
  communicationsUrl.search = embedded ? '?embed=1' : ''
  communicationsUrl.hash = `handoff=${encodeURIComponent(token)}`
  const location = communicationsUrl.toString()
  if (handoffRequestUrl.searchParams.get('format') === 'json') {
    return jsonResponse({ ok: true, url: location }, 200, requestId, { 'cache-control': 'no-store' })
  }

  return new Response(null, {
    status: 302,
    headers: {
      location,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-request-id': requestId,
    },
  })
}


async function handleCommsIdentity(request: Request, env: Env, requestId: string): Promise<Response> {
  if (request.method !== 'GET') {
    return errorResponse('method_not_allowed', 'Use GET to verify a Communications Interface handoff.', 405, requestId, { allow: 'GET' })
  }
  const authorization = request.headers.get('authorization')?.trim() ?? ''
  const token = authorization.replace(/^Bearer\s+/i, '')
  if (!token || token === authorization) {
    return errorResponse('comms_handoff_invalid', 'Communications handoff token is missing or invalid.', 401, requestId)
  }
  const secret = await resolveCommsHandoffSecret(env.HIVE_COMMS_HANDOFF_SECRET)
  if (!secret) {
    return errorResponse('comms_handoff_not_configured', 'Communications Interface handoff is not configured.', 503, requestId)
  }
  const identity = await verifyCommsHandoffToken(token, secret)
  if (!identity) {
    return errorResponse('comms_handoff_invalid', 'Communications handoff token is invalid or expired.', 401, requestId)
  }
  return jsonResponse({ ok: true, actor: identity.actor, role: identity.role }, 200, requestId, { 'cache-control': 'no-store' })
}

function buildUpstreamHeaders(request: Request, adminToken: string, requestId: string): Headers {
  const headers = new Headers()
  request.headers.forEach((value, name) => {
    const lowerName = name.toLowerCase()
    if (REQUEST_HEADER_DENYLIST.has(lowerName) || lowerName.startsWith('cf-') || lowerName.startsWith('x-forwarded-')) return
    headers.append(name, value)
  })
  headers.set('authorization', `Bearer ${adminToken}`)
  headers.set('x-request-id', requestId)
  headers.set('x-hive-ui-version', UI_VERSION)
  return headers
}

function buildResponseHeaders(upstreamHeaders: Headers, requestId: string): Headers {
  const headers = new Headers()
  upstreamHeaders.forEach((value, name) => {
    const lowerName = name.toLowerCase()
    if (RESPONSE_HEADER_DENYLIST.has(lowerName) || lowerName.startsWith('cf-') || lowerName.startsWith('x-envoy-')) return
    headers.append(name, value)
  })
  return hardenHeaders(headers, requestId)
}

function browserTestStub(env: Env) {
  const binding = env.PRIVATE_BROWSER_TEST
  return binding?.get(binding.idFromName('hive-operator-browser-fixture-v1'))
}

function browserTestCookie(request: Request): string {
  return `${SESSION_COOKIE_NAME}=${readCookie(request, SESSION_COOKIE_NAME)}`
}

async function routeBrowserTest(request: Request, env: Env, requestId: string): Promise<Response> {
  const url = new URL(request.url)
  const status = url.pathname === fixtureRoot + '/status'
  if (url.origin !== fixtureOrigin || url.search || ![fixtureRoot + '/open', fixtureRoot + '/action', fixtureRoot + '/status'].includes(url.pathname))
    return errorResponse('browser_test_not_found', 'Unknown browser test route.', 404, requestId)
  if (request.method !== (status ? 'GET' : 'POST')) return errorResponse('method_not_allowed', 'Unsupported browser test method.', 405, requestId)
  if (!isSameOriginRequest(request) || (!status && request.headers.get('origin') !== fixtureOrigin)) {
    return errorResponse('cross_origin_denied', 'Same-origin browser testing is required.', 403, requestId)
  }
  const secret = await resolveSessionSigningSecret(env.HIVE_UI_SESSION_SECRET)
  const session = secret.length >= 24 ? await readSession(request, secret, env) : null
  if (!session) return errorResponse('ui_session_invalid', 'Sign in to use the browser test.', 401, requestId)
  const stub = env.HIVE_PRIVATE_BROWSER_TEST_ENABLED === 'true' && session.browser_fixture_operator === true ? browserTestStub(env) : undefined
  if (!stub) return status ? jsonResponse({ available: false }, 200, requestId) : errorResponse('browser_test_off', 'The operator browser test is off.', 503, requestId)
  if (status) return jsonResponse({ available: true }, 200, requestId)
  try {
    const value = await decodeFixtureBody(request)
    if (value === null) return errorResponse('browser_test_invalid', 'Invalid browser test request.', 400, requestId)
    const headers = { origin: fixtureOrigin, cookie: browserTestCookie(request), 'content-type': 'application/json' }
    const res = await stub.fetch(new Request(request.url, { method: 'POST', headers, body: JSON.stringify(value), signal: request.signal }))
    return new Response(res.body, { status: res.status, headers: hardenHeaders(new Headers(res.headers), requestId) })
  } catch {
    return errorResponse('browser_test_unavailable', 'The synthetic browser test could not be reached.', 503, requestId)
  }
}

async function handleApi(request: Request, env: Env, path: string): Promise<Response> {
  const requestId = getRequestId(request)

  if (path === 'auth/comms-handoff') return handleCommsHandoff(request, env, requestId)
  if (path === 'auth/comms-identity') return handleCommsIdentity(request, env, requestId)
  if (path.startsWith('auth/')) return handleAuth(request, env, path, requestId)
  // This namespace is metadata only and must never fall through to HIVE,
  // AIMS, the public chat proxy, or the generic privileged browser routes.
  let approvalNamespace = ''
  try { approvalNamespace = decodeURIComponent(path).toLowerCase().split('/').filter(Boolean).slice(0, 2).join('/') }
  catch { /* generic malformed-path check below */ }
  if (vaultRuntimeReserved(new URL(request.url).pathname)) {
    const secret = await resolveSessionSigningSecret(env.HIVE_UI_SESSION_SECRET)
    const session = secret.length >= 24 ? await readSession(request, secret, env) : null
    const result = await vaultRuntimeGateway(request, env, session, secret, vaultGrantReader(request, env, secret, session))
    return new Response(result.body, { status: result.status, headers: hardenHeaders(new Headers(result.headers), requestId) })
  }
  if (approvalNamespace === 'v1/vault-approvals') {
    const operation = ownerApprovalOperation(path)
    if (!operation) {
      return errorResponse('vault_approval_path_denied', 'Unknown vault approval route.', 404, requestId)
    }
    const secret = await resolveSessionSigningSecret(env.HIVE_UI_SESSION_SECRET)
    const authenticated = secret.length >= 24 ? await readSession(request, secret, env) : null
    const owner = await authorizedVaultReadySession(request, env, authenticated, secret, vaultGrantReader(request, env, secret, authenticated))
    const result = await ownerBrowserApproval(request, env, owner, operation,Math.floor(Date.now()/1000),async()=>{
      if(!owner||secret.length<24)return false
      const current=await readSession(request,secret,env)
      return !!current&&current.sid===owner.sid&&current.iat===owner.iat&&current.browser_fixture_operator===true
        &&current.iat+300>Math.floor(Date.now()/1000)
    })
    const headers = hardenHeaders(new Headers(result.headers), requestId)
    if (headers.get('content-type') === 'application/octet-stream') headers.set('cache-control', 'no-store, max-age=0, no-transform')
    return new Response(result.body, { status: result.status, headers })
  }

  // This reserved namespace must never proxy unknown or encoded versions.
  let testPath = ''
  try { testPath = decodeURIComponent(new URL(request.url).pathname).toLowerCase() } catch { /* handled below */ }
  if (testPath === privateBrowserRoot || testPath.startsWith(privateBrowserRoot + '/')) {
    const secret = await resolveSessionSigningSecret(env.HIVE_UI_SESSION_SECRET)
    const session = secret.length >= 24 ? await readSession(request, secret, env) : null
    return privateBrowserGateway(request, env, session, secret)
  }
  if (testPath === fixtureRoot || testPath.startsWith(fixtureRoot + '/')) return routeBrowserTest(request, env, requestId)

  if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) {
    return errorResponse('method_not_allowed', 'This HTTP method is not supported by the HIVE proxy.', 405, requestId)
  }
  let decodedPath: string
  try {
    decodedPath = decodeURIComponent(path)
  } catch {
    return errorResponse('privileged_operation_denied', 'Malformed encoded API paths are not available through HIVE-UI.', 403, requestId)
  }
  if (decodedPath.startsWith('v1/github-approvals') && decodedPath !== path) {
    return errorResponse('privileged_operation_denied', 'Encoded GitHub review paths are not available through HIVE-UI.', 403, requestId)
  }
  const githubApprovalRoute = path === 'v1/github-approvals' && request.method === 'GET'
    || path === 'v1/github-approvals/audit' && request.method === 'GET'
    || path === 'v1/github-approvals/detail' && request.method === 'GET'
    || path === 'v1/github-approvals/decision' && request.method === 'POST'
  if (path.startsWith('v1/github-approvals') && !githubApprovalRoute) {
    return errorResponse('privileged_operation_denied', 'Only the live high-risk queue, review detail, audit read and owner-authenticated decision routes are available.', 403, requestId)
  }
  if (githubApprovalRoute && env.HIVE_GITHUB_RISK_APPROVALS_ENABLED?.trim().toLowerCase() !== 'true') {
    return errorResponse('github_risk_approvals_disabled', 'Owner-authenticated GitHub reviews remain disabled pending production acceptance.', 503, requestId)
  }
  if (isPrivilegedBrowserPath(path, request.method)) {
    console.warn('Privileged browser operation denied', { request_id: requestId })
    return errorResponse('privileged_operation_denied', 'Use the trusted operator channel for approvals, repairs and deployments.', 403, requestId)
  }
  if (!isSafeProxyPath(path)) {
    return errorResponse('proxy_path_denied', 'This API path is not available through HIVE-UI.', 404, requestId)
  }
  if (!isSameOriginRequest(request)) {
    return errorResponse('cross_origin_denied', 'Cross-origin API requests are not allowed.', 403, requestId)
  }

  const sessionSecret = await resolveSessionSigningSecret(env.HIVE_UI_SESSION_SECRET)
  if (!sessionSecret) {
    return errorResponse('ui_session_secret_not_configured', 'HIVE UI session signing is not configured.', 503, requestId)
  }
  const session = await readSession(request, sessionSecret, env)
  if (!session) {
    const signedExpiredSession = await readSessionForLogout(request, sessionSecret)
    if (signedExpiredSession && signedExpiredSession.idle_exp <= Math.floor(Date.now() / 1000)) {
        await releaseSessionServices(signedExpiredSession)
      }
    return errorResponse('ui_session_invalid', 'The HIVE UI session is missing or expired.', 401, requestId, {
      'x-hive-auth-state': 'session-invalid',
      'set-cookie': clearSessionCookie(),
    })
  }

  const restrictedNamespace = decodedPath.toLowerCase().split('/').filter(Boolean).slice(0, 3).join('/')
  if (restrictedNamespace === webSearchPath.slice(1)) {
    const url = new URL(request.url)
    const isStatus = path === webSearchPath.slice(1) + '/status'
    if (path !== decodedPath || url.search || (!isStatus && path !== webSearchPath.slice(1))) {
      return errorResponse('web_search_path_denied', 'Unknown public search route.', 404, requestId)
    }
    const method = isStatus ? 'GET' : 'POST'
    if (request.method !== method) {
      return errorResponse('method_not_allowed', 'Unsupported public search method.', 405, requestId, { allow: method })
    }
    if (!isStatus && request.headers.get('origin') !== url.origin) {
      return errorResponse('cross_origin_denied', 'Same-origin public search is required.', 403, requestId)
    }
    const ingress = hiveIngress(env)
    const response = await handlePublicWebSearch(request, isStatus, env.HIVE_WEB_SEARCH_ENABLED, ingress.base, env.HIVE_ADMIN_TOKEN, ingress.fetcher)
    return new Response(response.body, { status: response.status, headers: hardenHeaders(new Headers(response.headers), requestId) })
  }
  if (restrictedNamespace === redactedFreeChatPath.slice(1)) {
    const url = new URL(request.url)
    const status = path === redactedFreeChatPath.slice(1) + '/status'
    if (decodedPath !== path || url.search || (!status && path !== redactedFreeChatPath.slice(1))) {
      return errorResponse('redacted_chat_path_denied', 'Unknown redacted Chat route.', 404, requestId)
    }
    const method = status ? 'GET' : 'POST'
    if (request.method !== method) return errorResponse('method_not_allowed', 'Unsupported redacted Chat method.', 405, requestId, { allow: method })
    if (!status && request.headers.get('origin') !== url.origin) {
      return errorResponse('cross_origin_denied', 'Same-origin Chat is required.', 403, requestId)
    }
    const ingress = hiveIngress(env)
    const enabled = env.HIVE_SAGE_INGRESS_ENABLED === 'true' ? env.HIVE_SECURE_CF_CHAT_ENABLED : undefined
    const response = await handleRedactedFreeChat(request, status, enabled, ingress.base, env.HIVE_ADMIN_TOKEN, ingress.fetcher)
    return new Response(response.body, { status: response.status, headers: hardenHeaders(new Headers(response.headers), requestId) })
  }
  if (restrictedNamespace === redactedGatewayBase.slice(1)) {
    const url = new URL(request.url)
    const prefix = redactedGatewayBase.slice(1) + '/'
    const action = path.slice(prefix.length)
    if (decodedPath !== path || !path.startsWith(prefix) || url.search
      || (action !== 'readiness' && action !== 'analyse' && action !== 'paid/availability' && action !== 'paid/analyse')) {
      return errorResponse('redacted_path_denied', 'Unknown redacted analysis route.', 404, requestId)
    }
    const method = action === 'readiness' || action === 'paid/availability' ? 'GET' : 'POST'
    if (request.method !== method) {
      return errorResponse('method_not_allowed', 'Unsupported redacted analysis method.', 405, requestId, { allow: method })
    }
    if (method === 'POST' && request.headers.get('origin') !== url.origin) {
      return errorResponse('cross_origin_denied', 'Same-origin analysis is required.', 403, requestId)
    }
    const enabled = action.startsWith('paid/') ? env.HIVE_REDACTED_ANALYSIS_PAID_ENABLED : env.HIVE_REDACTED_ANALYSIS_ENABLED
    const ingress = hiveIngress(env)
    const response = await handleRedactedAnalysis(
      request, action, enabled, ingress.base, env.HIVE_ADMIN_TOKEN,
      action === 'analyse' ? Math.max(20_000, backendTimeoutMs(env.HIVE_API_TIMEOUT_MS)) : backendTimeoutMs(env.HIVE_API_TIMEOUT_MS),
      ingress.fetcher,
    )
    return new Response(response.body, {
      status: response.status, headers: hardenHeaders(new Headers(response.headers), requestId),
    })
  }
  if (restrictedNamespace === 'v1/system/restricted-workspace') {
    // Shared HIVE UI sessions can read only inert readiness, never authorize processing.
    if (path !== restrictedCapabilityPath.slice(1) || decodedPath !== path || new URL(request.url).search) {
      return errorResponse('restricted_path_denied', 'Unknown restricted workspace status route.', 404, requestId)
    }
    if (request.method !== 'GET') {
      return errorResponse('method_not_allowed', 'Use GET for restricted workspace status.', 405, requestId, { allow: 'GET' })
    }
    const ingress = hiveIngress(env)
    const reason = await readRestrictedStatus(ingress.base, env.HIVE_ADMIN_TOKEN, request, ingress.fetcher)
    return jsonResponse({ schema: 'restricted-workspace/v1', enabled: false, mode: 'off', reason },
      200, requestId, { 'cache-control': 'no-store' })
  }

  const intelligencePrefix = 'v1/system/growth-intelligence/'
  if (decodedPath.startsWith(intelligencePrefix)) {
    // This is an exact, read-only owner-console route, not an open AIMS proxy.
    const kind = path.slice(intelligencePrefix.length)
    if (decodedPath !== path || (kind !== 'brand' && kind !== 'commercial')) {
      return errorResponse('growth_path_denied', 'Unknown growth evidence route.', 404, requestId)
    }
    if (request.method !== 'GET') return errorResponse('method_not_allowed', 'Use GET for growth evidence.', 405, requestId, { allow: 'GET' })
    if (env.HIVE_COMMS_ROLE?.trim().toLowerCase() !== 'admin') {
      return errorResponse('growth_access_denied', 'This report is only available to the configured HIVE admin console.', 403, requestId)
    }
    const url = new URL(request.url)
    const month = url.searchParams.get('month') ?? ''
    if (!validGrowthMonth(month) || [...url.searchParams].length !== 1) {
      return errorResponse('growth_month_invalid', 'Supply one reporting month in YYYY-MM format.', 400, requestId)
    }
    const report = await readGrowthIntelligence(kind, month, env.AIMS_API_BASE_URL, env.AIMS_ADMIN_TOKEN, url.origin)
    if (!report) return errorResponse('growth_evidence_unavailable', 'Dated aggregate evidence is unavailable.', 503, requestId)
    return jsonResponse({ ok: true, kind, report }, 200, requestId)
  }

  let ownerToken: string | null = null
  const sageOwnerDecision = path === 'v1/github-approvals/decision' && ownerVaultSelected(env)
  if (sageOwnerDecision && (!ownerVaultConfigured(env) || env.HIVE_SAGE_INGRESS_ENABLED !== 'true')) {
    return errorResponse('github_owner_grant_unavailable', 'Private owner decision transport is unavailable.', 503, requestId)
  }
  if (path === 'v1/github-approvals/decision' && !sageOwnerDecision) {
    ownerToken = (await readGitHubOwnerCredential(request, env, sessionSecret, session)).token
    if (!ownerToken) return errorResponse('github_owner_auth_required', 'Connect the configured repository-owner GitHub account before submitting a review.', 401, requestId)
  }

  // Device management is handled by the always-on edge only after the
  // existing same-origin and signed-session checks. Never forward cookies,
  // bearer credentials or arbitrary URLs to the notification object.
  const pushPrefix = 'v1/system/background-push/'
  if (path.startsWith(pushPrefix)) {
    const action = path.slice(pushPrefix.length)
    const method = request.method
    const allowed = (action === 'key' && method === 'GET')
      || (action === 'devices' && method === 'DELETE')
      || (['register', 'status', 'revoke', 'test'].includes(action) && method === 'POST')
    if (!allowed) return errorResponse('push_operation_denied', 'Unknown notification operation.', 404, requestId)
    if (!env.NOTIFICATION_PUSH_HUB) return errorResponse('push_unavailable', 'Background alerts are unavailable.', 503, requestId)
    const length = Number(request.headers.get('content-length') || '0')
    if (length > 4096) return errorResponse('push_request_invalid', 'Notification request is too large.', 400, requestId)
    try {
      const body = method === 'POST' ? await request.text() : undefined
      if (body && body.length > 4096) return errorResponse('push_request_invalid', 'Notification request is too large.', 400, requestId)
      const stub = env.NOTIFICATION_PUSH_HUB.get(env.NOTIFICATION_PUSH_HUB.idFromName('owner-devices-v1'))
      const response = await stub.fetch('https://notification-push/' + action, {
        method, body, headers: { 'content-type': 'application/json' },
      })
      return new Response(response.body, { status: response.status, headers: hardenHeaders(new Headers(response.headers), requestId) })
    } catch {
      return errorResponse('push_unavailable', 'Background alerts are unavailable.', 503, requestId)
    }
  }

  const adminToken = env.HIVE_ADMIN_TOKEN?.trim() ?? ''
  if (!adminToken) {
    return errorResponse('proxy_not_configured', 'The HIVE backend admin token is not configured.', 503, requestId)
  }

  const requestOrigin = new URL(request.url).origin
  const ingress = hiveIngress(env)
  const backends = configuredBackends(ingress.base, ingress.fallbacks, requestOrigin)
  if (!backends.length) {
    return errorResponse('proxy_not_configured', 'No valid HIVE backend origin is configured.', 503, requestId)
  }

  const incomingUrl = new URL(request.url)
  const retrySafe = request.method === 'GET' || request.method === 'HEAD'
  let requestBody = retrySafe ? undefined : await request.arrayBuffer()
  let privateOwnerGrant: Awaited<ReturnType<typeof readOwnerGrant>> = null
  let originalOwnerDecision: Record<string,unknown> | null = null
  if (sageOwnerDecision) {
    try {
      if (request.method !== 'POST' || incomingUrl.search || !requestBody || requestBody.byteLength>8192) throw new Error('invalid')
      privateOwnerGrant = await readOwnerGrant(env, githubOwnerGrantScope(request,env,sessionSecret),session)
      if (!privateOwnerGrant) return errorResponse('github_owner_auth_required','Connect the configured repository owner account before deciding.',401,requestId)
      const parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(requestBody)) as Record<string,unknown>
      const keys=['repository','number','expected_head_sha','expected_base_sha','expected_policy_version','review_snapshot_id','decision','note','idempotency_key']
      if (!parsed || Object.keys(parsed).length!==keys.length || !keys.every(k=>Object.hasOwn(parsed,k))) throw new Error('invalid')
      originalOwnerDecision=parsed
      const data=new TextEncoder().encode(JSON.stringify({...parsed,sage_owner_context:privateOwnerGrant.context}))
      requestBody=data.buffer as ArrayBuffer
    } catch {return errorResponse('github_owner_preflight_unavailable','Owner decision was not submitted; check current state.',503,requestId)}
  }
  const defaultTimeoutMs = backendTimeoutMs(env.HIVE_API_TIMEOUT_MS)
  // File chat does retrieval, model generation and persistence before returning JSON.
  // The streaming route needs room for the body as well as the first response headers.
  // Keep an absolute limit, caller cancellation and the no-replay policy on both.
  const interactiveChat = request.method === 'POST' && (
    path === 'v1/chat/with-file' || path === 'v1/chat/stream'
  )
  const timeoutMs = interactiveChat
    ? 120_000
    : retrySafe && path === 'v1/system/production-manager'
      ? Math.max(60_000, defaultTimeoutMs)
      : defaultTimeoutMs
  // A sole backend may be waking or briefly restarting. Only the exact,
  // read-only health probe gets one additional attempt against that origin.
  // Keep all ordinary proxy requests, especially mutations, unchanged.
  const retryHealth = retrySafe && path === 'health' && backends.length === 1
  const attempts = retryHealth ? [backends[0], backends[0]] : backends
  let lastFailure: unknown = null

  for (let index = 0; index < attempts.length; index += 1) {
    const backend = attempts[index]
    const upstreamUrl = new URL(`/${path}`, backend.origin)
    upstreamUrl.search = incomingUrl.search
    const hasFallback = retrySafe && index < attempts.length - 1

    try {
      const upstreamHeaders = buildUpstreamHeaders(request, adminToken, requestId)
      if (ownerToken) upstreamHeaders.set('x-hive-github-owner-token', ownerToken)
      const upstream = await ingress.fetcher(upstreamUrl.toString(), {
        method: request.method,
        headers: upstreamHeaders,
        redirect: 'manual',
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)]),
        ...(requestBody !== undefined ? { body: requestBody } : {}),
      })

      if (upstream.status >= 300 && upstream.status < 400) {
        console.error('HIVE upstream returned an unexpected redirect', {
          request_id: requestId,
          path,
          status: upstream.status,
          backend: backend.host,
        })
        if (hasFallback && !retryHealth) {
          await upstream.body?.cancel()
          continue
        }
        await upstream.body?.cancel()
        return errorResponse('upstream_redirect_denied', 'The HIVE backend returned an unexpected redirect.', 502, requestId)
      }

      if (hasFallback && !request.signal.aborted && isRetryableUpstreamStatus(upstream.status)) {
        console.warn(retryHealth ? 'HIVE health probe is retrying its sole backend' : 'HIVE read request is failing over to a secondary backend', {
          request_id: requestId,
          path,
          status: upstream.status,
          backend: backend.host,
        })
        await upstream.body?.cancel()
        continue
      }

      if (sageOwnerDecision && privateOwnerGrant && upstream.status===200) {
        try {
          const preflight=await upstream.json() as {ok?:unknown,state?:unknown,provider_action?:unknown,claim?:unknown,replayed?:unknown,review_id?:unknown,audit_id?:unknown,decision?:unknown}
          if (preflight.ok===true && preflight.replayed===true && typeof preflight.review_id==='number'
            && preflight.review_id>0 && preflight.audit_id==='github-pr-review:'+originalOwnerDecision?.idempotency_key
            && preflight.decision===originalOwnerDecision?.decision) return jsonResponse(preflight,
            200,requestId)
          if (preflight.ok!==true || preflight.state!=='preflight' || preflight.provider_action!==false
            || !originalOwnerDecision || !await claimMatchesDecision(preflight.claim,originalOwnerDecision)) throw new Error('invalid')
          // Re-read current session and grant identity before side effect; only an authenticated encrypted grant envelope leaves HIVE-UI for the private owner binding.
          const liveSession=await readSession(request,sessionSecret,env)
          const currentGrant=liveSession&&await readOwnerGrant(env,githubOwnerGrantScope(request,env,sessionSecret),liveSession)
          if (!currentGrant || currentGrant.context.session_digest!==privateOwnerGrant.context.session_digest
            || currentGrant.context.grant_digest!==privateOwnerGrant.context.grant_digest
            || currentGrant.context.grant_expires_at!==privateOwnerGrant.context.grant_expires_at) throw new Error('invalid')
          const executed=await submitOwnerDecision(env,preflight.claim,currentGrant)
          if (executed.status!==200) {await executed.body?.cancel();throw new Error('unconfirmed')}
          const result=await executed.json() as {ok?:unknown,review_id?:unknown,audit_id?:unknown,
            repository?:unknown,pull_request?:unknown,head_sha?:unknown,decision?:unknown,authenticated_actor?:unknown}
          if (result.ok!==true || typeof result.review_id!=='number' || !Number.isSafeInteger(result.review_id)
            || result.review_id<=0 || result.audit_id!=='github-pr-review:'+originalOwnerDecision.idempotency_key
            || result.repository!==originalOwnerDecision.repository || result.pull_request!==originalOwnerDecision.number
            || result.head_sha!==originalOwnerDecision.expected_head_sha || result.decision!==originalOwnerDecision.decision
            || typeof result.authenticated_actor!=='string' || result.authenticated_actor.toLowerCase()!==currentGrant.context.actor.toLowerCase()) throw new Error('unconfirmed')
          return jsonResponse(result,200,requestId)
        } catch {return errorResponse('github_owner_decision_unverified','Owner decision outcome unverified; reconcile the original durable attempt before retrying.',502,requestId)}
      }
      const responseHeaders = buildResponseHeaders(upstream.headers, requestId)
      responseHeaders.set('x-hive-backend-origin', backend.host)
      if (index > 0) responseHeaders.set(retryHealth ? 'x-hive-backend-retry' : 'x-hive-backend-failover', String(index))
      return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: responseHeaders })
    } catch (error) {
      lastFailure = error
      console.error('HIVE proxy request failed', {
        request_id: requestId,
        path,
        backend: backend.host,
        timeout_ms: timeoutMs,
        error: error instanceof Error ? error.message : String(error),
      })
      if (hasFallback && !request.signal.aborted) continue

      const timedOut = isTimeoutError(error)
      if (!retrySafe) {
        return errorResponse(
          'backend_write_outcome_unknown',
          timedOut
            ? 'The HIVE backend did not confirm this change before the request timed out. Check the current state before retrying.'
            : 'The HIVE backend connection failed before this change was confirmed. Check the current state before retrying.',
          502,
          requestId,
        )
      }
      return errorResponse(
        timedOut ? 'backend_timeout' : 'backend_unreachable',
        timedOut ? 'The HIVE backend took too long to respond.' : 'The HIVE backend could not be reached.',
        timedOut ? 504 : 502,
        requestId,
      )
    }
  }

  return errorResponse(
    isTimeoutError(lastFailure) ? 'backend_timeout' : 'backend_unreachable',
    isTimeoutError(lastFailure) ? 'The HIVE backend took too long to respond.' : 'The HIVE backend could not be reached.',
    isTimeoutError(lastFailure) ? 504 : 502,
    requestId,
  )

}


function healthHeaders(): Headers {
  return new Headers({
    'cache-control': 'no-store, max-age=0',
    'content-type': 'application/json; charset=utf-8',
    'cross-origin-resource-policy': 'same-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'referrer-policy': 'no-referrer',
    'strict-transport-security': 'max-age=31536000; includeSubDomains',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'x-robots-tag': 'noindex, nofollow, noarchive',
  })
}

function handleHealth(request: Request, env: Env): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const headers = healthHeaders()
    headers.set('allow', 'GET, HEAD')
    return new Response(JSON.stringify({ ok: false, status: 'method_not_allowed' }), { status: 405, headers })
  }
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers: healthHeaders() })
  return new Response(JSON.stringify({
    ok: true,
    status: 'healthy',
    service: 'HIVE-UI',
    version: UI_VERSION,
    branch: HIVE_UI_BUILD_BRANCH !== 'development' ? HIVE_UI_BUILD_BRANCH : (env.HIVE_UI_BUILD_BRANCH ?? null),
    commit: (HIVE_UI_BUILD_SHA !== 'development' ? HIVE_UI_BUILD_SHA : env.HIVE_UI_BUILD_SHA)?.slice(0, 12) ?? null,
    source_sha: HIVE_UI_BUILD_SHA !== 'development' ? HIVE_UI_BUILD_SHA : (env.HIVE_UI_BUILD_SHA ?? null),
    time: new Date().toISOString(),
  }), { status: 200, headers: healthHeaders() })
}

function secureAssetResponse(response: Response, isDeviceRedaction: boolean): Response {
  const headers = new Headers(response.headers)
  const cacheControl = isDeviceRedaction
    ? 'no-store, max-age=0, no-transform'
    : response.headers.get('cache-control') || 'no-store, max-age=0'
  headers.set('cache-control', cacheControl)
  headers.set('cross-origin-opener-policy', 'same-origin')
  headers.set('cross-origin-resource-policy', 'same-origin')
  headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()')
  headers.set('referrer-policy', 'no-referrer')
  headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains')
  headers.set('x-content-type-options', 'nosniff')
  headers.set('x-frame-options', 'DENY')
  headers.set('x-robots-tag', 'noindex, nofollow, noarchive, nosnippet')

  const contentType = headers.get('content-type') || ''
  if (contentType.includes('text/html')) {
    const policy = isDeviceRedaction ? [
      "default-src 'none';",
      "script-src 'sha256-cFRZpPfcmHIKeESgB7R2kERkIfQY7OmfOasU51ikbzg=';",
      "script-src-attr 'none';",
      "style-src 'self';",
      "connect-src 'none';",
      "form-action 'none';",
      "base-uri 'none';",
      "frame-ancestors 'none';",
      "object-src 'none';",
      "worker-src 'none'",
    ] : [
        "default-src 'self';",
        "script-src 'self';",
        "script-src-attr 'none';",
        "style-src 'self';",
        "style-src-elem 'self';",
        "style-src-attr 'unsafe-inline';",
        "img-src 'self' data: blob:;",
        "connect-src 'self';",
        "font-src 'self' data:;",
        'frame-src https://chat.jonathan-harris.online;',
        'child-src https://chat.jonathan-harris.online;',
        "object-src 'none';",
        "base-uri 'self';",
        "frame-ancestors 'none';",
        "form-action 'self';",
        "manifest-src 'self';",
        "worker-src 'self' blob:;",
        "media-src 'self';",
        'upgrade-insecure-requests',
    ]
    headers.set('content-security-policy', policy.join(' '))
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

async function serveAssets(request: Request, env: Env): Promise<Response> {
  let response = await env.ASSETS.fetch(request)
  if (response.status === 404 && request.method === 'GET') {
    const url = new URL(request.url)
    const lastSegment = url.pathname.split('/').pop() ?? ''
    if (!lastSegment.includes('.')) {
      url.pathname = '/index.html'
      url.search = ''
      response = await env.ASSETS.fetch(new Request(url.toString(), request))
    }
  }
  const pathname = new URL(request.url).pathname
  const isDeviceRedaction = /^\/tools\/device-redaction(?:\.html)?\/?$/.test(pathname)
  return secureAssetResponse(response, isDeviceRedaction)
}

export class LoginRateLimiter {
  constructor(private readonly state: DurableObjectState, private readonly env: Env) {}
  async alarm() {
    await this.state.storage.transaction(async txn=>{
      const row=await txn.get<{expires:number}>('vault-login-preparation-v1')
      if(row&&Number.isSafeInteger(row.expires)&&row.expires*1000<=Date.now())await txn.delete('vault-login-preparation-v1')
    })
  }


  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    // Cloudflare preview uploads cannot apply new DO class migrations. Use
    // the already migrated SQLite class, a separate fixed object identity,
    // and an exact host boundary. Neither protocol may access the other's state.
    const custodyId = this.env.HIVE_SESSION_CUSTODY?.idFromName(HIVE_SESSION_CUSTODY_OBJECT_NAME)
    const custodyObject = !!custodyId && this.state.id.toString() === custodyId.toString()
    const grantId=this.env.HIVE_GITHUB_OWNER_GRANT_CUSTODY?.idFromName(grantObjectName)
    const grantObject=!!grantId && this.state.id.toString()===grantId.toString()
    if (url.origin===grantOrigin) return ownerGrantObject(request,this.state,this.env)
    if (grantObject) return new Response('Not found',{status:404})
    if (url.origin === HIVE_SESSION_CUSTODY_ORIGIN) {
      if (!custodyObject) return new Response('Not found', { status: 404 })
      return new HiveSessionCustody(this.state, this.env).fetch(request)
    }
    if (url.origin === vaultLoginStateOrigin) return vaultLoginStateObject(request,this.state,this.env)
    const wakeId = this.env.LOGIN_RATE_LIMITER?.idFromName(HIVE_WAKE_CLAIM_OBJECT)
    const wakeObject = !!wakeId && this.state.id.toString() === wakeId.toString()
    if (url.origin === HIVE_WAKE_CLAIM_ORIGIN) {
      if (!wakeObject || custodyObject || url.pathname !== '/claim' || url.search || request.method !== 'POST') {
        return new Response('Not found', { status: 404 })
      }
      const raw = await request.text()
      if (raw.length > 100) return new Response('Invalid claim', { status: 400 })
      let attempt: unknown
      try { attempt = (JSON.parse(raw) as { attempt?: unknown }).attempt } catch {
        return new Response('Invalid claim', { status: 400 })
      }
      if (typeof attempt !== 'string' || !HIVE_WAKE_ATTEMPT.test(attempt)) return new Response('Invalid claim', { status: 400 })
      const exactAttempt = attempt
      const claimed = await this.state.storage.transaction(async txn => {
        const now = Date.now()
        const record = await txn.get<{ attempts: Record<string, number>; activeUntil: number }>('wake-claims-v1')
        const attempts = Object.fromEntries(Object.entries(record?.attempts ?? {}).filter(([, expires]) => expires > now))
        if (Object.hasOwn(attempts, exactAttempt)) return false
        if (Object.keys(attempts).length >= 128) throw new Error('Wake claim capacity exceeded')
        // Keep the exact identity for ten minutes; the browser only polls for
        // 150s. Coalesce concurrent user attempts for the same 150s interval.
        attempts[exactAttempt] = now + LOGIN_WINDOW_MS
        const active = (record?.activeUntil ?? 0) > now
        await txn.put('wake-claims-v1', { attempts, activeUntil: active ? record!.activeUntil : now + 150_000 })
        return !active
      })
      return Response.json({ claimed })
    }
    if (wakeObject || custodyObject || url.origin !== 'https://login-rate-limiter' || url.pathname !== '/attempt' || url.search) {
      return new Response('Not found', { status: 404 })
    }
    const now = Date.now()
    let attempt = await this.state.storage.get<LoginAttempt>('attempt')
    if (attempt && attempt.resetAt <= now) {
      await this.state.storage.delete('attempt')
      attempt = undefined
    }

    if (request.method === 'DELETE') {
      await this.state.storage.delete('attempt')
      return Response.json({ blocked: false, retryAfter: 0 })
    }
    if (request.method === 'POST') {
      const next: LoginAttempt = attempt
        ? { failures: attempt.failures + 1, resetAt: attempt.resetAt }
        : { failures: 1, resetAt: now + LOGIN_WINDOW_MS }
      await this.state.storage.put('attempt', next)
      const blocked = next.failures >= LOGIN_MAX_FAILURES
      return Response.json({ blocked, retryAfter: blocked ? Math.max(1, Math.ceil((next.resetAt - now) / 1000)) : 0 })
    }
    if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 })
    const blocked = Boolean(attempt && attempt.failures >= LOGIN_MAX_FAILURES)
    return Response.json({ blocked, retryAfter: blocked && attempt ? Math.max(1, Math.ceil((attempt.resetAt - now) / 1000)) : 0 })
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    // Persisted weekly HTML uses backend-root report links. Route those
    // documents through the same authenticated gateway as the Operations UI.
    if (request.method === 'GET' && [
      '/v1/system/lifecycle-reports/html',
      '/v1/system/lifecycle-reports/repository-html',
    ].includes(url.pathname)) {
      url.pathname = `/api${url.pathname}`
      return Response.redirect(url.toString(), 307)
    }
    if (vaultRuntimeReserved(url.pathname) && !url.pathname.startsWith('/api/')) return errorResponse('vault_path_denied', 'Unknown Vault route.', 404, getRequestId(request))
    if (ownerEntryReserved(url.pathname)) {
      if(selectedLoginOwner(env))return errorResponse('vault_enrollment_unavailable','Vault uses the signed-in HIVE session.',404,getRequestId(request))
      const secret = await resolveSessionSigningSecret(env.HIVE_UI_SESSION_SECRET)
      const session = secret.length >= 24 ? await readSession(request, secret, env) : null
      const separate = env.HIVE_VAULT_IDENTITY_CONTINUATION_SECRET?.trim()
      const continuation = separate && separate !== secret && separate !== env.HIVE_GITHUB_OAUTH_CLIENT_SECRET ? {
        secret: separate, read: readCookie, seal: encryptGitHubOwnerToken, equal: secureStringEqual,
        open: (value: string | null | undefined, scoped: string, purpose: string) =>
          decryptGitHubOwnerToken(value ?? '', scoped, purpose),
      } : undefined
      const owner = candidateHandoffRequest(request, env)
        ? await authorizedVaultCandidateSession(env, session, vaultGrantReader(request, env, secret, session))
        : await authorizedVaultReadySession(request, env, session, secret, vaultGrantReader(request, env, secret, session))
      return vaultOwnerEntry(request, env, owner, continuation)
    }
    if (url.pathname === ownerApprovalPage) {
      const secret = await resolveSessionSigningSecret(env.HIVE_UI_SESSION_SECRET)
      const session = secret.length >= 24 ? await readSession(request, secret, env) : null
      const owner = await authorizedVaultReadySession(request, env, session, secret, vaultGrantReader(request, env, secret, session))
      return vaultOwnerPage(request, env, owner)
    }
    if (url.pathname === '/health') return handleHealth(request, env)
    if (url.pathname === '/webhooks/textbee/kdp-otp') return handleTextBeeKdpOtpWebhook(request, env)
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api\/?/, '')
      return handleApi(request, env, path)
    }
    return serveAssets(request, env)
  },
} satisfies ExportedHandler<Env>
