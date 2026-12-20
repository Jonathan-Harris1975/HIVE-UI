export const SESSION_COOKIE_NAME = '__Host-hive_session'
export const DEFAULT_SESSION_TTL_SECONDS = 43_200
export const DEFAULT_IDLE_TIMEOUT_SECONDS = 1_800
export const MIN_SESSION_TTL_SECONDS = 900
export const MAX_SESSION_TTL_SECONDS = 86_400
export const MIN_IDLE_TIMEOUT_SECONDS = 300
export const MAX_IDLE_TIMEOUT_SECONDS = 7_200

export interface SessionPayload {
  v: 1
  iat: number
  exp: number
  sid: string
  idle_exp: number
  hive_owner: boolean
  aims_owner: boolean
  // Set only after the configured UI access key passes the login flow.
  browser_fixture_operator?: true
}

export interface GitHubOAuthStatePayload {
  v: 1
  iat: number
  exp: number
  sid: string
  nonce: string
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function base64UrlDecode(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null
  try {
    const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4)
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    if (base64UrlEncode(bytes) !== value) return null
    return bytes
  } catch {
    return null
  }
}

function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  const length = Math.max(left.length, right.length)
  let difference = left.length ^ right.length
  for (let index = 0; index < length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0)
  }
  return difference === 0
}

async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)))
}

async function hmac(secret: string, value: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(value)))
}

export async function secureStringEqual(left: string, right: string): Promise<boolean> {
  const [leftDigest, rightDigest] = await Promise.all([digest(left), digest(right)])
  return constantTimeEqual(leftDigest, rightDigest)
}

export async function resolveSessionSigningSecret(configuredSecret: string | undefined): Promise<string> {
  return configuredSecret?.trim() ?? ''
}

export async function resolveCommsHandoffSecret(configuredSecret: string | undefined): Promise<string> {
  return configuredSecret?.trim() ?? ''
}

export async function createGitHubOAuthState(secret: string, session: SessionPayload, nowSeconds = Math.floor(Date.now() / 1000)): Promise<string> {
  const nonce = crypto.getRandomValues(new Uint8Array(18))
  const payload: GitHubOAuthStatePayload = {
    v: 1,
    iat: nowSeconds,
    exp: nowSeconds + 600,
    sid: session.sid,
    nonce: base64UrlEncode(nonce),
  }
  const payloadPart = base64UrlEncode(encoder.encode(JSON.stringify(payload)))
  return `${payloadPart}.${base64UrlEncode(await hmac(secret, payloadPart))}`
}

export async function verifyGitHubOAuthState(token: string, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): Promise<GitHubOAuthStatePayload | null> {
  if (!token || token.length > 2048 || !secret.trim()) return null
  const [payloadPart, signaturePart, ...extra] = token.split('.')
  if (!payloadPart || !signaturePart || extra.length) return null
  const supplied = base64UrlDecode(signaturePart)
  if (!supplied || !constantTimeEqual(supplied, await hmac(secret, payloadPart))) return null
  const payloadBytes = base64UrlDecode(payloadPart)
  if (!payloadBytes) return null
  try {
    const payload = JSON.parse(decoder.decode(payloadBytes)) as Partial<GitHubOAuthStatePayload>
    if (payload.v !== 1 || typeof payload.iat !== 'number' || typeof payload.exp !== 'number'
      || typeof payload.sid !== 'string' || typeof payload.nonce !== 'string'
      || payload.iat > nowSeconds + 60 || payload.exp <= nowSeconds || payload.exp - payload.iat > 600
      || !/^[A-Za-z0-9_-]{16,64}$/.test(payload.sid) || !/^[A-Za-z0-9_-]{20,40}$/.test(payload.nonce)) return null
    return payload as GitHubOAuthStatePayload
  } catch {
    return null
  }
}

export async function encryptGitHubOwnerToken(token: string, secret: string, sid: string): Promise<string> {
  if (!token || token.length > 4096 || !secret.trim() || !/^[A-Za-z0-9_-]{16,64}$/.test(sid)) throw new Error('GitHub owner token cannot be stored.')
  const keyBytes = new Uint8Array(32)
  keyBytes.set(await digest(`hive-github-owner-token-v1:${secret}`))
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt'])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(sid) }, key, encoder.encode(token))
  const bytes = new Uint8Array(iv.length + encrypted.byteLength)
  bytes.set(iv, 0)
  bytes.set(new Uint8Array(encrypted), iv.length)
  return base64UrlEncode(bytes)
}

export async function decryptGitHubOwnerToken(value: string, secret: string, sid: string): Promise<string | null> {
  if (!value || value.length > 8192 || !secret.trim() || !/^[A-Za-z0-9_-]{16,64}$/.test(sid)) return null
  const bytes = base64UrlDecode(value)
  if (!bytes || bytes.length < 29) return null
  try {
    const keyBytes = new Uint8Array(32)
    keyBytes.set(await digest(`hive-github-owner-token-v1:${secret}`))
    const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['decrypt'])
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: encoder.encode(sid) },
      key,
      bytes.slice(12),
    )
    const token = decoder.decode(decrypted)
    return token.length > 0 && token.length <= 4096 ? token : null
  } catch {
    return null
  }
}

export function parseIdleTimeout(raw: string | undefined): number {
  if (!raw) return DEFAULT_IDLE_TIMEOUT_SECONDS
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed)) return DEFAULT_IDLE_TIMEOUT_SECONDS
  return Math.min(MAX_IDLE_TIMEOUT_SECONDS, Math.max(MIN_IDLE_TIMEOUT_SECONDS, parsed))
}

export function parseSessionTtl(raw: string | undefined): number {
  if (!raw) return DEFAULT_SESSION_TTL_SECONDS
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed)) return DEFAULT_SESSION_TTL_SECONDS
  return Math.min(MAX_SESSION_TTL_SECONDS, Math.max(MIN_SESSION_TTL_SECONDS, parsed))
}

export async function createSessionToken(
  secret: string,
  ttlSeconds: number,
  idleTimeoutSeconds = DEFAULT_IDLE_TIMEOUT_SECONDS,
  hiveOwner = false,
  aimsOwner = false,
  nowSeconds = Math.floor(Date.now() / 1000),
  browserFixtureOperator = false,
): Promise<{ token: string; payload: SessionPayload }> {
  const nonce = crypto.getRandomValues(new Uint8Array(18))
  const payload: SessionPayload = {
    v: 1,
    iat: nowSeconds,
    exp: nowSeconds + ttlSeconds,
    sid: base64UrlEncode(nonce),
    idle_exp: Math.min(nowSeconds + ttlSeconds, nowSeconds + idleTimeoutSeconds),
    hive_owner: hiveOwner,
    aims_owner: aimsOwner,
    ...(browserFixtureOperator ? { browser_fixture_operator: true as const } : {}),
  }
  const payloadPart = base64UrlEncode(encoder.encode(JSON.stringify(payload)))
  const signaturePart = base64UrlEncode(await hmac(secret, payloadPart))
  return { token: `${payloadPart}.${signaturePart}`, payload }
}

export async function verifySessionToken(
  token: string,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
  allowIdleExpired = false,
): Promise<SessionPayload | null> {
  if (!token || token.length > 2048) return null
  const parts = token.split('.')
  if (parts.length !== 2) return null

  const [payloadPart, signaturePart] = parts
  const suppliedSignature = base64UrlDecode(signaturePart)
  if (!suppliedSignature) return null

  const expectedSignature = await hmac(secret, payloadPart)
  if (!constantTimeEqual(suppliedSignature, expectedSignature)) return null

  const payloadBytes = base64UrlDecode(payloadPart)
  if (!payloadBytes) return null

  try {
    const parsed = JSON.parse(decoder.decode(payloadBytes)) as Partial<SessionPayload>
    if (
      parsed.v !== 1
      || typeof parsed.iat !== 'number'
      || typeof parsed.exp !== 'number'
      || typeof parsed.idle_exp !== 'number'
      || typeof parsed.sid !== 'string'
      || typeof parsed.hive_owner !== 'boolean'
      || typeof parsed.aims_owner !== 'boolean'
      || (parsed.browser_fixture_operator !== undefined && parsed.browser_fixture_operator !== true)
    ) {
      return null
    }
    if (!Number.isFinite(parsed.iat) || !Number.isFinite(parsed.exp) || !Number.isFinite(parsed.idle_exp)) return null
    if (parsed.iat > nowSeconds + 60 || parsed.exp <= nowSeconds || parsed.exp - parsed.iat > MAX_SESSION_TTL_SECONDS) return null
    if (!allowIdleExpired && parsed.idle_exp <= nowSeconds) return null
    if (parsed.idle_exp > parsed.exp || parsed.idle_exp < parsed.iat) return null
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(parsed.sid)) return null
    return parsed as SessionPayload
  } catch {
    return null
  }
}

export async function refreshSessionToken(
  secret: string,
  session: SessionPayload,
  idleTimeoutSeconds: number,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<{ token: string; payload: SessionPayload }> {
  const payload: SessionPayload = {
    ...session,
    idle_exp: Math.min(session.exp, nowSeconds + idleTimeoutSeconds),
  }
  const payloadPart = base64UrlEncode(encoder.encode(JSON.stringify(payload)))
  const signaturePart = base64UrlEncode(await hmac(secret, payloadPart))
  return { token: `${payloadPart}.${signaturePart}`, payload }
}

export interface CommsHandoffPayload {
  v: 1
  iat: number
  exp: number
  actor: string
  role: 'admin' | 'reviewer' | 'operator' | 'read_only'
  aud: 'aims-comms'
}

export async function createCommsHandoffToken(
  secret: string,
  actor: string,
  role: CommsHandoffPayload['role'],
  ttlSeconds = 300,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<string> {
  const boundedTtl = Math.min(600, Math.max(60, ttlSeconds))
  const payload: CommsHandoffPayload = {
    v: 1,
    iat: nowSeconds,
    exp: nowSeconds + boundedTtl,
    actor: actor.trim().slice(0, 200),
    role,
    aud: 'aims-comms',
  }
  if (!secret.trim() || !payload.actor) throw new Error('Communications handoff is not configured.')
  const payloadPart = base64UrlEncode(encoder.encode(JSON.stringify(payload)))
  const signaturePart = base64UrlEncode(await hmac(secret, payloadPart))
  return `${payloadPart}.${signaturePart}`
}

export async function verifyCommsHandoffToken(
  token: string,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<CommsHandoffPayload | null> {
  if (!token || token.length > 4096 || !secret.trim()) return null
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const [payloadPart, signaturePart] = parts
  const suppliedSignature = base64UrlDecode(signaturePart)
  if (!suppliedSignature) return null
  const expectedSignature = await hmac(secret, payloadPart)
  if (!constantTimeEqual(suppliedSignature, expectedSignature)) return null
  const payloadBytes = base64UrlDecode(payloadPart)
  if (!payloadBytes) return null

  try {
    const parsed = JSON.parse(decoder.decode(payloadBytes)) as Partial<CommsHandoffPayload>
    const role = parsed.role
    if (
      parsed.v !== 1
      || parsed.aud !== 'aims-comms'
      || typeof parsed.iat !== 'number'
      || typeof parsed.exp !== 'number'
      || typeof parsed.actor !== 'string'
      || !['admin', 'reviewer', 'operator', 'read_only'].includes(String(role))
    ) return null
    if (!Number.isFinite(parsed.iat) || !Number.isFinite(parsed.exp)) return null
    if (parsed.iat > nowSeconds + 60 || parsed.exp <= nowSeconds || parsed.exp - parsed.iat > 600) return null
    const actor = parsed.actor.trim().slice(0, 200)
    if (!actor) return null
    return { v: 1, iat: parsed.iat, exp: parsed.exp, actor, role: role as CommsHandoffPayload['role'], aud: 'aims-comms' }
  } catch {
    return null
  }
}

export function readCookie(request: Request, name: string): string {
  const cookieHeader = request.headers.get('cookie') ?? ''
  for (const entry of cookieHeader.split(';')) {
    const separator = entry.indexOf('=')
    if (separator < 0) continue
    const key = entry.slice(0, separator).trim()
    if (key !== name) continue
    return entry.slice(separator + 1).trim()
  }
  return ''
}

export function sessionCookie(token: string, maxAgeSeconds: number): string {
  return `${SESSION_COOKIE_NAME}=${token}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Strict`
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`
}

export const GITHUB_OWNER_COOKIE_NAME = '__Host-hive_github_owner'
// A remembered connection is independent of the rolling HIVE login. All
// consumers must still validate a live HIVE session before opening this grant.
export const GITHUB_OWNER_GRANT_COOKIE_NAME = '__Host-hive_github_grant'
export const GITHUB_OWNER_GRANT_TTL_SECONDS = 30 * 24 * 3600

const GITHUB_OWNER_GRANT_BINDING = 'remembered-github-owner-v1'

export async function sealGitHubOwnerGrant(token: string, scope: string, now = Math.floor(Date.now() / 1000)): Promise<string> {
  if (!scope || !token || token.length > 2_048) throw new Error('GitHub owner grant cannot be stored.')
  return encryptGitHubOwnerToken(JSON.stringify({ token, exp: now + GITHUB_OWNER_GRANT_TTL_SECONDS }), scope, GITHUB_OWNER_GRANT_BINDING)
}

export async function openGitHubOwnerGrant(value: string, scope: string, now = Math.floor(Date.now() / 1000)): Promise<string | null> {
  if (!scope) return null
  const plaintext = await decryptGitHubOwnerToken(value, scope, GITHUB_OWNER_GRANT_BINDING)
  try {
    const payload = JSON.parse(plaintext ?? 'null') as { token?: unknown; exp?: unknown } | null
    if (!payload || !Number.isSafeInteger(payload.exp) || Number(payload.exp) <= now
      || Number(payload.exp) > now + GITHUB_OWNER_GRANT_TTL_SECONDS
      || typeof payload.token !== 'string' || !payload.token || payload.token.length > 2_048) return null
    return payload.token
  } catch {
    return null
  }
}

export function githubOwnerGrantCookie(value: string): string {
  return `${GITHUB_OWNER_GRANT_COOKIE_NAME}=${value}; Path=/; Max-Age=${GITHUB_OWNER_GRANT_TTL_SECONDS}; HttpOnly; Secure; SameSite=Strict`
}

export function clearGitHubOwnerGrantCookie(): string {
  return `${GITHUB_OWNER_GRANT_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`
}

export const GITHUB_OAUTH_STATE_COOKIE_NAME = '__Host-hive_github_oauth_state'

export function clearGitHubOwnerTokenCookie(): string {
  return `${GITHUB_OWNER_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`
}

export function githubOAuthStateCookie(value: string): string {
  return `${GITHUB_OAUTH_STATE_COOKIE_NAME}=${value}; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax`
}

export function clearGitHubOAuthStateCookie(): string {
  return `${GITHUB_OAUTH_STATE_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`
}
