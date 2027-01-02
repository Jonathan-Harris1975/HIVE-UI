import { fixturePrivateIngress } from './hive-private-fixture.test-helper'
import { afterEach, expect, test, vi } from 'vitest'
import gateway, { LoginRateLimiter } from './index'
import {
  createGitHubOAuthState,
  createSessionToken,
  decryptGitHubOwnerToken,
  encryptGitHubOwnerToken,
  githubOAuthStateCookie,
  openGitHubOwnerGrant,
  sealGitHubOwnerGrant,
  GITHUB_OWNER_GRANT_TTL_SECONDS,
  sessionCookie,
  verifyGitHubOAuthState,
} from './security'
import { isPrivilegedBrowserPath } from './proxy-policy'

const TEXTBEE_SECRET = 'test-only-textbee-webhook-signing-secret'

test('persisted report links enter the authenticated API instead of the SPA', async () => {
  const env = {
    HIVE_UI_SESSION_SECRET: 'test-only-session-signing-secret',
    HIVE_ADMIN_TOKEN: 'test-only-admin-token',
    ...fixturePrivateIngress,
  } as Parameters<typeof gateway.fetch>[1]
  for (const document of ['html', 'repository-html']) {
    const response = await gateway.fetch(new Request(
      `https://hive.example/v1/system/lifecycle-reports/${document}?year=2026&week=44&repository=HIVE`,
    ), env)
    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe(
      `https://hive.example/api/v1/system/lifecycle-reports/${document}?year=2026&week=44&repository=HIVE`,
    )
    const protectedResponse = await gateway.fetch(new Request(response.headers.get('location')!), env)
    expect(protectedResponse.status).toBe(401)
  }
})

async function textBeeSignature(body: string, secret = TEXTBEE_SECRET): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)))
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

const textBeePayload = JSON.stringify({
  smsId: 'sms-test-1',
  message: 'Your Amazon security code is 123456',
  sender: 'Amazon',
  deviceId: 'device-test-1',
  webhookSubscriptionId: 'subscription-test-1',
  webhookEvent: 'MESSAGE_RECEIVED',
  idempotencyKey: 'delivery-test-1',
  receivedAt: '2026-10-25T12:00:00.000Z',
})

test('TextBee KDP OTP webhook verifies the raw signature and forwards to AIMS', async () => {
  const signature = await textBeeSignature(textBeePayload)
  const upstream = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ ok: true, accepted: true }, { status: 202 }))
  const response = await gateway.fetch(new Request('https://hive.example/webhooks/textbee/kdp-otp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-signature': signature },
    body: textBeePayload,
  }), {
    AIMS_API_BASE_URL: 'https://aims.example',
    AIMS_ADMIN_TOKEN: 'test-only-aims-token',
    TEXTBEE_WEBHOOK_SECRET: TEXTBEE_SECRET,
  } as Parameters<typeof gateway.fetch>[1])

  expect(response.status).toBe(202)
  expect(await response.json()).toMatchObject({ ok: true, accepted: true })
  expect(upstream).toHaveBeenCalledTimes(1)
  const [url, init] = upstream.mock.calls[0] as [URL | string, RequestInit]
  expect(String(url)).toBe('https://aims.example/kdp/otp/textbee')
  expect(new Headers(init.headers).get('authorization')).toBe('Bearer test-only-aims-token')
  expect(new TextDecoder().decode(init.body as ArrayBuffer)).toBe(textBeePayload)
})

test('TextBee KDP OTP webhook rejects a bad signature without forwarding SMS content', async () => {
  const upstream = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Must not reach AIMS'))
  const response = await gateway.fetch(new Request('https://hive.example/webhooks/textbee/kdp-otp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-signature': '0'.repeat(64) },
    body: textBeePayload,
  }), {
    AIMS_API_BASE_URL: 'https://aims.example',
    AIMS_ADMIN_TOKEN: 'test-only-aims-token',
    TEXTBEE_WEBHOOK_SECRET: TEXTBEE_SECRET,
  } as Parameters<typeof gateway.fetch>[1])

  expect(response.status).toBe(401)
  expect(await response.json()).toMatchObject({ code: 'invalid_webhook_signature' })
  expect(upstream).not.toHaveBeenCalled()
})

test('TextBee webhook returns a retryable response if AIMS is unavailable', async () => {
  const signature = await textBeeSignature(textBeePayload)
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('AIMS unavailable'))
  const response = await gateway.fetch(new Request('https://hive.example/webhooks/textbee/kdp-otp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-signature': signature },
    body: textBeePayload,
  }), {
    AIMS_API_BASE_URL: 'https://aims.example',
    AIMS_ADMIN_TOKEN: 'test-only-aims-token',
    TEXTBEE_WEBHOOK_SECRET: TEXTBEE_SECRET,
  } as Parameters<typeof gateway.fetch>[1])

  expect(response.status).toBe(503)
  expect(await response.json()).toMatchObject({ code: 'aims_kdp_forward_unavailable' })
})

test.each([
  [503, { accepted: false, reason: 'no_active_challenge' }, 'no_active_challenge'],
  [503, { accepted: false, reason: 'challenge_expired' }, 'challenge_expired'],
  [422, { accepted: false, reason: 'sender_not_allowed' }, 'sender_not_allowed'],
  [422, { accepted: false, reason: 'stale_message' }, 'stale_message'],
  [422, { accepted: false, reason: 'do not reveal this upstream value' }, 'aims_kdp_forward_failed'],
  [503, { accepted: true, reason: 'challenge_expired' }, 'aims_kdp_forward_failed'],
  [401, {}, 'aims_kdp_forward_unauthorized'],
  [404, {}, 'aims_kdp_forward_route_missing'],
  [429, {}, 'aims_kdp_forward_rate_limited'],
  [202, { ok: true, accepted: false }, 'aims_kdp_forward_unconfirmed'],
  [200, { ok: true, accepted: true }, 'aims_kdp_forward_unconfirmed'],
  [202, null, 'aims_kdp_forward_unconfirmed'],
])('TextBee forwards only safe AIMS diagnostics for %i: %o', async (status, body, code) => {
  const logger = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const details = { rawMessage: 'must not appear in response or logs', ...body }
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(body === null ? null : details, { status }))
  const signature = await textBeeSignature(textBeePayload)
  const response = await gateway.fetch(new Request('https://hive.example/webhooks/textbee/kdp-otp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-signature': signature },
    body: textBeePayload,
  }), {
    AIMS_API_BASE_URL: 'https://aims.example',
    AIMS_ADMIN_TOKEN: 'test-only-aims-token',
    TEXTBEE_WEBHOOK_SECRET: TEXTBEE_SECRET,
  } as Parameters<typeof gateway.fetch>[1])

  expect(response.status).toBe(503)
  expect(await response.json()).toEqual({ ok: false, code })
  expect(logger.mock.calls).toEqual([[{ event: 'kdp_otp_forward_failure', code, upstreamStatus: status }]])
})

afterEach(() => vi.restoreAllMocks())

for (const path of [
  'v1/execution-reviews/plan-123/decision',
  'v1/execution-reviews/plan-123/%64ecision',
  'v1/services/AIMS/proxy', 'v1/services/RAMS/%70roxy',
  'v1/repairs/run', 'v1/deployments/production',
  'v1/execute', 'v1/approvals', 'v1/%2564eploy', 'v1/%ZZ',
  'v1/github-approvals/%64ecision', 'v1/github-%61pprovals',
]) {
  test(`signed browser session cannot forward ${path}`, async () => {
    const secret = 'test-only-session-signing-secret'
    const { token } = await createSessionToken(secret, 3600, 1800, true, true)
    const upstream = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Must not reach upstream'))
    const request = new Request(`https://hive.example/api/${path}`, {
      method: 'POST',
      headers: { origin: 'https://hive.example', cookie: sessionCookie(token, 3600), 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approved', reviewer: 'forged-operator' }),
    })
    const env = {
      HIVE_UI_SESSION_SECRET: secret,
      HIVE_ADMIN_TOKEN: 'test-only-admin-token',
      ...fixturePrivateIngress,
    } as Parameters<typeof gateway.fetch>[1]
    const response = await gateway.fetch(request, env)
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'privileged_operation_denied' })
    expect(upstream).not.toHaveBeenCalled()
  })
}

for (const [path, method] of [
  ['v1/system/lifecycle-reviews/review-123/accept-fix', 'POST'],
  ['v1/db/purge-reset', 'POST'],
  ['v1/files/r2/uploads/objects', 'DELETE'],
  ['v1/model-registry/coding', 'POST'],
  ['v1/model-registry/coding/model-123', 'DELETE'],
] as const) {
  test(`signed browser session cannot submit ${method} ${path}`, async () => {
    const secret = 'test-only-session-signing-secret'
    const { token } = await createSessionToken(secret, 3600, 1800, true, true)
    const upstream = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Must not reach upstream'))
    const request = new Request(`https://hive.example/api/${path}`, {
      method,
      headers: { origin: 'https://hive.example', cookie: sessionCookie(token, 3600), 'content-type': 'application/json' },
      body: method === 'DELETE' ? undefined : JSON.stringify({ confirmation: 'test-only' }),
    })
    const env = {
      HIVE_UI_SESSION_SECRET: secret,
      HIVE_ADMIN_TOKEN: 'test-only-admin-token',
      ...fixturePrivateIngress,
    } as Parameters<typeof gateway.fetch>[1]
    const response = await gateway.fetch(request, env)
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'privileged_operation_denied' })
    expect(upstream).not.toHaveBeenCalled()
  })
}

test('unauthenticated callers cannot submit privileged decisions', async () => {
  const upstream = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Must not reach upstream'))
  const response = await gateway.fetch(new Request(
    'https://hive.example/api/v1/system/lifecycle-reviews/review-123/accept-fix',
    { method: 'POST', headers: { origin: 'https://hive.example' }, body: '{}' },
  ), {} as Parameters<typeof gateway.fetch>[1])
  expect(response.status).toBe(403)
  expect(upstream).not.toHaveBeenCalled()
})

test('GitHub owner token encryption is session-bound and tamper resistant', async () => {
  const secret = 'test-only-session-signing-secret'
  const { payload } = await createSessionToken(secret, 3600, 1800, true, true)
  const encrypted = await encryptGitHubOwnerToken('gho-test-owner-token', secret, payload.sid)
  expect(await decryptGitHubOwnerToken(encrypted, secret, payload.sid)).toBe('gho-test-owner-token')
  expect(await decryptGitHubOwnerToken(encrypted, secret, 'different-session-id-123')).toBeNull()
  expect(await decryptGitHubOwnerToken(`${encrypted[0] === 'A' ? 'B' : 'A'}${encrypted.slice(1)}`, secret, payload.sid)).toBeNull()
})

test('remembered owner grant enforces its expiry, scope and integrity on the server', async () => {
  const grant = await sealGitHubOwnerGrant('test-owner-token', 'original-config', 10_000)
  expect(await openGitHubOwnerGrant(grant, 'original-config', 10_001)).toBe('test-owner-token')
  expect(await openGitHubOwnerGrant(grant, 'new-config', 10_001)).toBeNull()
  expect(await openGitHubOwnerGrant(grant, 'original-config', 10_000 + GITHUB_OWNER_GRANT_TTL_SECONDS)).toBeNull()
  expect(await openGitHubOwnerGrant(`${grant[0] === 'A' ? 'B' : 'A'}${grant.slice(1)}`, 'original-config', 10_001)).toBeNull()
})

test('GitHub OAuth state is short-lived and bound to the HIVE UI session', async () => {
  const secret = 'test-only-session-signing-secret'
  const { payload } = await createSessionToken(secret, 3600, 1800, true, true)
  const state = await createGitHubOAuthState(secret, payload)
  const valid = await verifyGitHubOAuthState(state, secret)
  expect(valid?.sid).toBe(payload.sid)
  expect(await verifyGitHubOAuthState(`${state}x`, secret)).toBeNull()
})

test('GitHub cross-site callback stages encrypted state without the Strict session, then same-origin finish verifies the owner', async () => {
  const secret = 'test-only-session-signing-secret'
  const { token, payload } = await createSessionToken(secret, 3600, 1800, true, true)
  const state = await createGitHubOAuthState(secret, payload)
  const upstream = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ access_token: 'gho-test-owner-token', scope: 'public_repo' }))
    .mockResolvedValueOnce(Response.json({ login: 'Jonathan-Harris1975' }))
  const env = {
    HIVE_UI_SESSION_SECRET: secret,
    HIVE_GITHUB_RISK_APPROVALS_ENABLED: 'true',
    HIVE_UI_ACCESS_KEY: 'test-ui-access-key',
    HIVE_GITHUB_OAUTH_CLIENT_ID: 'test-client-id',
    HIVE_GITHUB_OAUTH_CLIENT_SECRET: 'test-client-secret',
    HIVE_GITHUB_OWNER_LOGIN: 'Jonathan-Harris1975',
  } as Parameters<typeof gateway.fetch>[1]
  const callback = await gateway.fetch(new Request(`https://hive.example/api/auth/github/callback?code=test-code&state=${encodeURIComponent(state)}`, {
    headers: { 'sec-fetch-site': 'cross-site', cookie: githubOAuthStateCookie(state).split(';')[0] },
  }), env)

  expect(callback.status).toBe(303)
  expect(callback.headers.get('location')).toBe('https://hive.example/github-approvals?github_auth=continue')
  expect(callback.headers.get('set-cookie')).not.toContain('test-code')
  expect(callback.headers.get('set-cookie')).not.toContain('__Host-hive_github_owner=')
  expect(upstream).not.toHaveBeenCalled()

  const continuation = callback.headers.get('set-cookie')!.split(';')[0]
  const finish = (session: string, origin = 'https://hive.example') => gateway.fetch(new Request('https://hive.example/api/auth/github/finish', {
    method: 'POST',
    headers: { origin, cookie: [session, continuation].filter(Boolean).join('; ') },
  }), env)
  expect((await finish('')).status).toBe(401)
  const other = await createSessionToken(secret, 3600, 1800, true, true)
  expect((await finish(sessionCookie(other.token, 3600).split(';')[0])).status).toBe(400)
  const authenticated = sessionCookie(token, 3600).split(';')[0]
  expect((await finish(authenticated, 'https://other.example')).status).toBe(403)
  expect(upstream).not.toHaveBeenCalled()

  const response = await finish(authenticated)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ ok: true, connected: true })
  expect(response.headers.get('set-cookie')).not.toContain('gho-test-owner-token')
  expect(response.headers.get('set-cookie')).toContain('__Host-hive_github_owner=;')
  expect(response.headers.get('set-cookie')).toContain('__Host-hive_github_grant=')
  expect(response.headers.get('set-cookie')).toContain('__Host-hive_github_oauth_state=;')
  expect(response.headers.get('set-cookie')).toContain(`Max-Age=${GITHUB_OWNER_GRANT_TTL_SECONDS}; HttpOnly; Secure; SameSite=Strict`)
  expect(upstream).toHaveBeenCalledTimes(2)

  const clock = vi.spyOn(Date, 'now')
  const activity = (cookie: string, afterSeconds: number) => {
    clock.mockReturnValue((payload.iat + afterSeconds) * 1000)
    return gateway.fetch(new Request('https://hive.example/api/auth/activity', {
      method: 'POST', headers: { origin: 'https://hive.example', cookie },
    }), env)
  }
  try {
    const active = await activity(authenticated, 1700)
    expect(active.status).toBe(200)
    const refreshed = active.headers.get('set-cookie')!.split(';')[0]
    const ownerCookie = response.headers.get('set-cookie')!.match(/__Host-hive_github_grant=[^;]+/)![0]
    const status = (cookie: string) => gateway.fetch(new Request('https://hive.example/api/auth/github/status', {
      headers: { origin: 'https://hive.example', cookie: `${cookie}; ${ownerCookie}` },
    }), env)
    clock.mockReturnValue((payload.iat + 1900) * 1000)
    upstream.mockResolvedValueOnce(Response.json({ login: 'Jonathan-Harris1975' }))
    expect(await (await status(refreshed)).json()).toMatchObject({ connected: true })
    expect((await status(authenticated)).status).toBe(401)
    clock.mockReturnValue((payload.exp + 1) * 1000)
    const expired = await status(refreshed)
    expect(expired.status).toBe(401)
    expect(expired.headers.get('set-cookie')).not.toContain('__Host-hive_github_grant')

    const loginEnv = {
      ...env,
      ...fixturePrivateIngress,
      HIVE_ADMIN_TOKEN: 'test-only-admin-token',
      LOGIN_RATE_LIMITER: {
        idFromName: () => 'rate-test',
        get: () => ({ fetch: (url: string) => Response.json(url.endsWith('/claim') ? { claimed: true } : { blocked: false, retryAfter: 0 }) }),
      },
      KOYEB_TOKEN: 'test-operations-token',
      KOYEB_SERVICE_ID_AIMS: 'test-aims',
    } as unknown as typeof env
    const callsBeforeLogin = upstream.mock.calls.length
    upstream.mockResolvedValueOnce(Response.json({ ready: true }))
    const loginRequest = (mode: 'start' | 'poll') => gateway.fetch(new Request('https://hive.example/api/auth/login', {
      method: 'POST', headers: { origin: 'https://hive.example', 'content-type': 'application/json', cookie: ownerCookie,
        'x-hive-login-wake': mode, 'x-hive-login-attempt': '10000000-0000-4000-8000-000000000010' },
      body: JSON.stringify({ access_key: 'test-ui-access-key' }),
    }), loginEnv)
    expect((await loginRequest('start')).status).toBe(202)
    const login = await loginRequest('poll')
    expect(login.status).toBe(200)
    const loginCalls = upstream.mock.calls.slice(callsBeforeLogin)
    expect(String(loginCalls[0]?.[0])).toBe('https://hive.sage.internal/readyz')
    expect(loginCalls.some(([url]) => String(url).includes('/services/test-hive'))).toBe(false)
    const newSession = login.headers.get('set-cookie')!.split(';')[0]
    expect(newSession).not.toBe(authenticated)
    upstream.mockResolvedValueOnce(Response.json({ login: 'Jonathan-Harris1975' }))
    expect(await (await status(newSession)).json()).toMatchObject({ connected: true })
    const logout = await gateway.fetch(new Request('https://hive.example/api/auth/logout', {
      method: 'POST', headers: { origin: 'https://hive.example', cookie: `${newSession}; ${ownerCookie}` },
    }), env)
    expect(logout.status).toBe(200)
    expect(logout.headers.get('set-cookie')).toContain('__Host-hive_session=;')
    expect(logout.headers.get('set-cookie')).not.toContain('__Host-hive_github_grant')
    expect((await status('')).status).toBe(401)
    const approvalWithoutLogin = await gateway.fetch(new Request('https://hive.example/api/v1/github-approvals/decision', {
      method: 'POST', headers: { origin: 'https://hive.example', cookie: ownerCookie }, body: '{}',
    }), env)
    expect(approvalWithoutLogin.status).toBe(401)
    for (const setting of ['HIVE_UI_ACCESS_KEY', 'HIVE_GITHUB_OWNER_LOGIN', 'HIVE_GITHUB_OAUTH_CLIENT_ID', 'HIVE_GITHUB_OAUTH_CLIENT_SECRET']) {
      const rotated = await gateway.fetch(new Request('https://hive.example/api/auth/github/status', {
        headers: { origin: 'https://hive.example', cookie: `${newSession}; ${ownerCookie}` },
      }), { ...env, [setting]: 'rotated' })
      expect(await rotated.json()).toMatchObject({ connected: false })
      expect(rotated.headers.get('set-cookie')).toContain('__Host-hive_github_grant=;')
    }
    const disconnect = await gateway.fetch(new Request('https://hive.example/api/auth/github/disconnect', {
      method: 'POST', headers: { origin: 'https://hive.example', cookie: `${newSession}; ${ownerCookie}` },
    }), env)
    expect(disconnect.headers.get('set-cookie')).toContain('__Host-hive_github_grant=;')
    expect(disconnect.headers.get('set-cookie')).toContain('__Host-hive_github_oauth_state=;')
    upstream.mockResolvedValueOnce(Response.json({}, { status: 401 }))
    const revoked = await status(newSession)
    expect(await revoked.json()).toMatchObject({ connected: false })
    expect(revoked.headers.get('set-cookie')).toContain('__Host-hive_github_grant=;')
  } finally {
    clock.mockRestore()
  }
})

test('GitHub OAuth callback rejects an unbound or missing state without contacting GitHub', async () => {
  const upstream = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Must not reach GitHub'))
  const response = await gateway.fetch(new Request('https://hive.example/api/auth/github/callback?code=test-code&state=forged', {
    headers: { cookie: '__Host-hive_github_oauth_state=forged' },
  }), {
    HIVE_UI_SESSION_SECRET: 'test-only-session-signing-secret',
    HIVE_GITHUB_RISK_APPROVALS_ENABLED: 'true',
    HIVE_UI_ACCESS_KEY: 'test-ui-access-key',
    HIVE_GITHUB_OAUTH_CLIENT_ID: 'test-client-id',
    HIVE_GITHUB_OAUTH_CLIENT_SECRET: 'test-client-secret',
    HIVE_GITHUB_OWNER_LOGIN: 'Jonathan-Harris1975',
  } as Parameters<typeof gateway.fetch>[1])
  expect(response.status).toBe(400)
  expect(await response.json()).toMatchObject({ code: 'github_oauth_state_invalid' })
  expect(upstream).not.toHaveBeenCalled()
})

test.each([
  [undefined, 'approvals_disabled'],
  ['true', 'oauth_not_configured'],
])('owner status separates a disabled approval switch from missing OAuth configuration', async (flag, reason) => {
  const secret = 'test-only-session-signing-secret'
  const { token } = await createSessionToken(secret, 3600, 1800, true, true)
  const upstream = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Must not reach upstream'))
  const response = await gateway.fetch(new Request('https://hive.example/api/auth/github/status', {
    headers: { origin: 'https://hive.example', cookie: sessionCookie(token, 3600) },
  }), {
    HIVE_UI_SESSION_SECRET: secret,
    HIVE_GITHUB_RISK_APPROVALS_ENABLED: flag,
  } as Parameters<typeof gateway.fetch>[1])

  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({
    ok: true, enabled: false, connected: false, expected_owner: null, disabled_reason: reason,
  })
  expect(upstream).not.toHaveBeenCalled()
})

test.each([
  [401, {}, 200, true],
  [403, {}, 503, false],
  [429, {}, 503, false],
  [502, {}, 503, false],
  [200, {}, 503, false],
  [200, { login: 'wrong-owner' }, 200, true],
  [200, { login: 'owner' }, 200, false],
  [0, {}, 503, false],
])('GitHub owner status distinguishes invalid credentials from transient failures (%s, %j)', async (status, payload, expectedStatus, clear) => {
  const secret = 'test-only-session-signing-secret'
  const session = await createSessionToken(secret, 3600, 1800, true, true)
  const encrypted = await encryptGitHubOwnerToken('test-owner-oauth-value', secret, session.payload.sid)
  const upstream = vi.spyOn(globalThis, 'fetch')
  if (status === 0) upstream.mockRejectedValueOnce(new Error('network'))
  else upstream.mockResolvedValueOnce(Response.json(payload, { status }))
  const response = await gateway.fetch(new Request('https://hive.example/api/auth/github/status', {
    headers: { origin: 'https://hive.example', cookie: `__Host-hive_session=${session.token}; __Host-hive_github_owner=${encrypted}` },
  }), {
    HIVE_UI_SESSION_SECRET: secret,
    HIVE_GITHUB_RISK_APPROVALS_ENABLED: 'true',
    HIVE_UI_ACCESS_KEY: 'test-ui-access-key',
    HIVE_GITHUB_OAUTH_CLIENT_ID: 'test-client-id',
    HIVE_GITHUB_OAUTH_CLIENT_SECRET: 'test-client-secret',
    HIVE_GITHUB_OWNER_LOGIN: 'owner',
  } as Parameters<typeof gateway.fetch>[1])
  expect(response.status).toBe(expectedStatus)
  if (!clear && expectedStatus === 200) {
    expect(response.headers.get('set-cookie')).toMatch(/__Host-hive_github_grant=[^;]+;/)
    expect(response.headers.get('set-cookie')).toContain('__Host-hive_github_owner=;')
  } else {
    expect(response.headers.get('set-cookie')?.includes('__Host-hive_github_grant=;') ?? false).toBe(clear)
  }
  if (expectedStatus === 503) expect(await response.json()).toMatchObject({ code: 'github_owner_status_unavailable' })
  else expect(await response.json()).toMatchObject({ connected: !clear })
})

test('GitHub high-risk queue stays disabled until both sides have been accepted', async () => {
  const secret = 'test-only-session-signing-secret'
  const { token } = await createSessionToken(secret, 3600, 1800, true, true)
  const upstream = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Must not reach upstream'))
  const response = await gateway.fetch(new Request('https://hive.example/api/v1/github-approvals', {
    headers: { origin: 'https://hive.example', cookie: sessionCookie(token, 3600) },
  }), {
    HIVE_UI_SESSION_SECRET: secret,
    HIVE_ADMIN_TOKEN: 'test-only-admin-token',
    ...fixturePrivateIngress,
  } as Parameters<typeof gateway.fetch>[1])
  expect(response.status).toBe(503)
  expect(await response.json()).toMatchObject({ code: 'github_risk_approvals_disabled' })
  expect(upstream).not.toHaveBeenCalled()
})

test('GitHub review detail uses the authenticated read lane and strips forged owner credentials', async () => {
  const secret = 'test-only-session-signing-secret'
  const { token } = await createSessionToken(secret, 3600, 1800, true, true)
  const upstream = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ ok: true, detail: {} }))
  const response = await gateway.fetch(new Request('https://hive.example/api/v1/github-approvals/detail?repository=owner%2FHIVE&number=7', {
    headers: { origin: 'https://hive.example', cookie: sessionCookie(token, 3600), 'x-hive-github-owner-token': 'forged-browser-token' },
  }), {
    HIVE_GITHUB_RISK_APPROVALS_ENABLED: 'true', HIVE_UI_SESSION_SECRET: secret,
    HIVE_ADMIN_TOKEN: 'test-only-admin-token', ...fixturePrivateIngress,
  } as Parameters<typeof gateway.fetch>[1])
  expect(response.status).toBe(200)
  const [url, init] = upstream.mock.calls[0] as [URL | string, RequestInit]
  expect(String(url)).toBe('https://hive.sage.internal/v1/github-approvals/detail?repository=owner%2FHIVE&number=7')
  const headers = new Headers(init.headers)
  expect(headers.get('authorization')).toBe('Bearer test-only-admin-token')
  expect(headers.has('x-hive-github-owner-token')).toBe(false)
  expect(headers.has('cookie')).toBe(false)
})

test.each([
  ['detail', 'GET', 401], ['detail', 'POST', 403], ['detail/admin', 'GET', 403],
  ['%64etail', 'GET', 403], ['detail', 'DELETE', 403],
])('GitHub review detail boundary rejects %s %s without an authorised route/session', async (path, method, status) => {
  const upstream = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Must not reach upstream'))
  const response = await gateway.fetch(new Request(`https://hive.example/api/v1/github-approvals/${path}`, {
    method, headers: { origin: 'https://hive.example' },
  }), {
    HIVE_GITHUB_RISK_APPROVALS_ENABLED: 'true', HIVE_UI_SESSION_SECRET: 'test-only-session-signing-secret',
    HIVE_ADMIN_TOKEN: 'test-only-admin-token', ...fixturePrivateIngress,
  } as Parameters<typeof gateway.fetch>[1])
  expect(response.status).toBe(status)
  expect(upstream).not.toHaveBeenCalled()
})

test('GitHub approval decision forwards only the session-bound owner token to HIVE', async () => {
  const secret = 'test-only-session-signing-secret'
  const { token, payload } = await createSessionToken(secret, 3600, 1800, true, true)
  const encrypted = await encryptGitHubOwnerToken('gho-test-owner-token', secret, payload.sid)
  const upstream = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ ok: true }, { status: 200 }))
  const response = await gateway.fetch(new Request('https://hive.example/api/v1/github-approvals/decision', {
    method: 'POST',
    headers: {
      origin: 'https://hive.example',
      cookie: `${sessionCookie(token, 3600).split(';')[0]}; __Host-hive_github_owner=${encrypted}`,
      'content-type': 'application/json',
      'x-hive-github-owner-token': 'forged-browser-token',
    },
    body: JSON.stringify({ repository: 'owner/repo', number: 2, expected_head_sha: 'a'.repeat(40), decision: 'approve', note: 'reviewed', idempotency_key: 'i'.repeat(20) }),
  }), {
    HIVE_GITHUB_RISK_APPROVALS_ENABLED: 'true',
    HIVE_UI_ACCESS_KEY: 'test-ui-access-key',
    HIVE_GITHUB_OAUTH_CLIENT_ID: 'test-client-id',
    HIVE_GITHUB_OAUTH_CLIENT_SECRET: 'test-client-secret',
    HIVE_GITHUB_OWNER_LOGIN: 'owner',
    HIVE_UI_SESSION_SECRET: secret,
    HIVE_ADMIN_TOKEN: 'test-only-admin-token',
    ...fixturePrivateIngress,
  } as Parameters<typeof gateway.fetch>[1])
  expect(response.status).toBe(200)
  expect(upstream).toHaveBeenCalledTimes(1)
  const [, init] = upstream.mock.calls[0] as [URL | string, RequestInit]
  const headers = new Headers(init.headers)
  expect(headers.get('authorization')).toBe('Bearer test-only-admin-token')
  expect(headers.get('x-hive-github-owner-token')).toBe('gho-test-owner-token')
})

test('GitHub approval decision fails closed when the owner session token is absent', async () => {
  const secret = 'test-only-session-signing-secret'
  const { token } = await createSessionToken(secret, 3600, 1800, true, true)
  const upstream = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Must not reach upstream'))
  const response = await gateway.fetch(new Request('https://hive.example/api/v1/github-approvals/decision', {
    method: 'POST',
    headers: { origin: 'https://hive.example', cookie: sessionCookie(token, 3600), 'content-type': 'application/json' },
    body: '{}',
  }), {
    HIVE_GITHUB_RISK_APPROVALS_ENABLED: 'true',
    HIVE_UI_SESSION_SECRET: secret,
    HIVE_ADMIN_TOKEN: 'test-only-admin-token',
    ...fixturePrivateIngress,
  } as Parameters<typeof gateway.fetch>[1])
  expect(response.status).toBe(401)
  expect(await response.json()).toMatchObject({ code: 'github_owner_auth_required' })
  expect(upstream).not.toHaveBeenCalled()
})

test('HIVE outage returns an explicit unknown-state error instead of a cached success', async () => {
  const secret = 'test-only-session-signing-secret'
  const { token } = await createSessionToken(secret, 3600, 1800, true, true)
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('upstream unavailable'))
  const response = await gateway.fetch(new Request('https://hive.example/api/health', {
    headers: { origin: 'https://hive.example', cookie: sessionCookie(token, 3600) },
  }), {
    HIVE_UI_SESSION_SECRET: secret,
    HIVE_ADMIN_TOKEN: 'test-only-admin-token',
    ...fixturePrivateIngress,
  } as Parameters<typeof gateway.fetch>[1])
  expect(response.status).toBe(502)
  expect(await response.json()).toMatchObject({ code: 'backend_unreachable' })
  expect(response.headers.get('cache-control')).toContain('no-store')
})

test('authenticated health probe retries a sole backend once after timeout', async () => {
  const secret = 'test-only-session-signing-secret'
  const { token } = await createSessionToken(secret, 3600, 1800, true, true)
  const upstream = vi.spyOn(globalThis, 'fetch')
    .mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'))
    .mockResolvedValueOnce(Response.json({ ok: true }))
  const env = {
    HIVE_UI_SESSION_SECRET: secret, HIVE_ADMIN_TOKEN: 'test-only-admin-token',
    ...fixturePrivateIngress,
  } as Parameters<typeof gateway.fetch>[1]
  const response = await gateway.fetch(new Request('https://hive.example/api/health', {
    headers: { origin: 'https://hive.example', cookie: sessionCookie(token, 3600) },
  }), env)
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ ok: true })
  expect(upstream).toHaveBeenCalledTimes(2)
  expect(upstream.mock.calls.map(([url]) => String(url))).toEqual([
    'https://hive.sage.internal/health', 'https://hive.sage.internal/health',
  ])
  expect(response.headers.get('x-hive-backend-retry')).toBe('1')
  expect(response.headers.get('x-hive-backend-failover')).toBeNull()
})

test('health retry remains bounded and never converts persistent timeout into success', async () => {
  const secret = 'test-only-session-signing-secret'
  const { token } = await createSessionToken(secret, 3600, 1800, true, true)
  const upstream = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new DOMException('Timed out', 'TimeoutError'))
  const env = {
    HIVE_UI_SESSION_SECRET: secret, HIVE_ADMIN_TOKEN: 'test-only-admin-token',
    ...fixturePrivateIngress,
  } as Parameters<typeof gateway.fetch>[1]
  const response = await gateway.fetch(new Request('https://hive.example/api/health', {
    headers: { origin: 'https://hive.example', cookie: sessionCookie(token, 3600) },
  }), env)
  expect(response.status).toBe(504)
  expect(await response.json()).toMatchObject({ code: 'backend_timeout' })
  expect(upstream).toHaveBeenCalledTimes(2)
})

test('ordinary reads and mutations do not gain a same-origin retry', async () => {
  const secret = 'test-only-session-signing-secret'
  const { token } = await createSessionToken(secret, 3600, 1800, true, true)
  const upstream = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new DOMException('Timed out', 'TimeoutError'))
  const env = {
    HIVE_UI_SESSION_SECRET: secret, HIVE_ADMIN_TOKEN: 'test-only-admin-token',
    ...fixturePrivateIngress,
  } as Parameters<typeof gateway.fetch>[1]
  for (const method of ['GET', 'POST']) {
    upstream.mockClear()
    const response = await gateway.fetch(new Request('https://hive.example/api/v1/models', {
      method, headers: { origin: 'https://hive.example', cookie: sessionCookie(token, 3600) },
    }), env)
    expect(response.status).toBe(method === 'GET' ? 504 : 502)
    expect(upstream).toHaveBeenCalledTimes(1)
  }
})

test('upstream HTTP 403 remains an explicit rejection with its request correlation', async () => {
  const secret = 'test-only-session-signing-secret'
  const { token } = await createSessionToken(secret, 3600, 1800, true, true)
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
    ok: false,
    code: 'repair_provider_forbidden',
    detail: 'The configured repair provider rejected the handoff.',
  }), { status: 403, headers: { 'content-type': 'application/json' } }))
  const response = await gateway.fetch(new Request('https://hive.example/api/v1/system/lifecycle-reviews', {
    headers: {
      origin: 'https://hive.example',
      cookie: sessionCookie(token, 3600),
      'x-request-id': 'hive-ui-repair-403',
    },
  }), {
    HIVE_UI_SESSION_SECRET: secret,
    HIVE_ADMIN_TOKEN: 'test-only-admin-token',
    ...fixturePrivateIngress,
  } as Parameters<typeof gateway.fetch>[1])
  expect(response.status).toBe(403)
  expect(response.headers.get('x-request-id')).toBe('hive-ui-repair-403')
  expect(await response.json()).toMatchObject({ code: 'repair_provider_forbidden' })
})

test('chat deletion is a normal session-authenticated operation, not a privileged operator action', () => {
  expect(isPrivilegedBrowserPath('v1/db/conversations/conversation-123', 'DELETE')).toBe(false)
  expect(isPrivilegedBrowserPath('v1/db/conversations/conversation-123', 'GET')).toBe(false)
  expect(isPrivilegedBrowserPath('v1/db/purge-reset', 'DELETE')).toBe(true)
})

test('privilege policy preserves ordinary UI and evidence routes', () => {
  for (const path of [
    'health', 'v1/models', 'v1/chat/stream', 'v1/files/upload',
    'v1/execution-reviews', 'v1/execution-reviews/plan-123',
    'v1/execution-reviews/plan-123/audit-trail', 'v1/execution-preview',
    'v1/services/AIMS/ensure-ready', 'v1/system/lifecycle-reviews',
    'v1/db/purge-reset/targets', 'v1/db/purge-reset/preview',
    'v1/model-registry/coding', 'v1/files/r2/uploads/objects',
  ]) expect(isPrivilegedBrowserPath(path, 'GET'), path).toBe(false)
  expect(isPrivilegedBrowserPath('v1/db/purge-reset/preview', 'POST')).toBe(false)
  expect(isPrivilegedBrowserPath('v1/system/ops-events', 'GET')).toBe(false)
  expect(isPrivilegedBrowserPath('v1/system/ops-events', 'DELETE')).toBe(false)
  expect(isPrivilegedBrowserPath('v1/system/ops-events', 'POST')).toBe(true)
  expect(isPrivilegedBrowserPath('v1/system/ops-events/nested', 'DELETE')).toBe(true)
})


test('redaction assets allow only the reviewed editor script on both HTML URLs', async () => {
  const env = {
    ASSETS: { fetch: async () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }) },
  } as unknown as Parameters<typeof gateway.fetch>[1]
  for (const path of ['/tools/device-redaction.html', '/tools/device-redaction']) {
    const response = await gateway.fetch(new Request('https://hive.example' + path), env)
    const policy = response.headers.get('content-security-policy')
    expect(response.status).toBe(200)
    expect(policy).toMatch(/script-src 'sha256-[A-Za-z0-9+/]{43}=';/)
    expect(policy).not.toContain("script-src 'self'")
    expect(policy).toContain("connect-src 'none'")
    expect(policy).toContain("form-action 'none'")
    expect(response.headers.get('cache-control')).toContain('no-transform')
  }
})

test('health exposes the complete source SHA and retains the legacy short commit', async () => {
  const { HIVE_UI_BUILD_SHA } = await import('./build-meta')
  const configuredSha = '0123456789abcdef0123456789abcdef01234567'
  const expectedSha = HIVE_UI_BUILD_SHA === 'development' ? configuredSha : HIVE_UI_BUILD_SHA
  const env = { HIVE_UI_BUILD_SHA: configuredSha } as Parameters<typeof gateway.fetch>[1]
  const response = await gateway.fetch(new Request('https://hive.example/health'), env)
  expect(response.status).toBe(200)
  const health = await response.json() as { source_sha: string; commit: string }
  expect(health.source_sha).toBe(expectedSha)
  expect(health.source_sha).toHaveLength(40)
  expect(health.commit).toBe(expectedSha.slice(0, 12))
  expect(response.headers.get('cache-control')).toContain('no-store')
})

for (const query of ['?clear_all=true', '?event_id=event-123']) {
  test(`inbox cleanup ${query} requires a same-origin authenticated session`, async () => {
    const secret = 'test-only-session-signing-secret'
    const { token } = await createSessionToken(secret, 3600, 1800, true, true)
    const upstream = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ ok: true }))
    const env = {
      HIVE_UI_SESSION_SECRET: secret,
      HIVE_ADMIN_TOKEN: 'test-only-admin-token',
      ...fixturePrivateIngress,
    } as Parameters<typeof gateway.fetch>[1]
    const url = `https://hive.example/api/v1/system/ops-events${query}`
    const anonymous = await gateway.fetch(new Request(url, { method: 'DELETE', headers: { origin: 'https://hive.example' } }), env)
    expect(anonymous.status).toBe(401)
    const crossOrigin = await gateway.fetch(new Request(url, { method: 'DELETE', headers: { origin: 'https://evil.example', cookie: sessionCookie(token, 3600) } }), env)
    expect(crossOrigin.status).toBe(403)
    expect(upstream).not.toHaveBeenCalled()
    const response = await gateway.fetch(new Request(url, { method: 'DELETE', headers: { origin: 'https://hive.example', cookie: sessionCookie(token, 3600) } }), env)
    expect(response.status).toBe(200)
    expect(upstream).toHaveBeenCalledTimes(1)
    expect(String(upstream.mock.calls[0][0])).toBe(`https://hive.sage.internal/v1/system/ops-events${query}`)
    expect(upstream.mock.calls[0][1]?.method).toBe('DELETE')
  })
}

test('document policy allows bundled notification audio only from this origin', async () => {
  const response = await gateway.fetch(new Request('https://hive.example/ops'), {
    ASSETS: { fetch: vi.fn().mockResolvedValue(new Response('<html></html>', { headers: { 'content-type': 'text/html' } })) },
  } as unknown as Parameters<typeof gateway.fetch>[1])
  const csp = response.headers.get('content-security-policy') || ''
  expect(csp).toContain("media-src 'self';")
  expect(csp).toContain("object-src 'none';")
})

test('keeps the production evidence timeout separate from ordinary reads', async () => {
  const secret = 'test-only-session-signing-secret'
  const { token } = await createSessionToken(secret, 3600, 1800, true, true)
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ ok: true }))
  const timeout = vi.spyOn(AbortSignal, 'timeout')
  const env = {
    HIVE_UI_SESSION_SECRET: secret, HIVE_ADMIN_TOKEN: 'test-only-admin-token',
    ...fixturePrivateIngress, HIVE_API_TIMEOUT_MS: '10000',
  } as Parameters<typeof gateway.fetch>[1]
  for (const path of ['v1/system/production-manager', 'v1/system/runtime-stats']) {
    timeout.mockClear()
    const response = await gateway.fetch(new Request(`https://hive.example/api/${path}`, {
      headers: { origin: 'https://hive.example', cookie: sessionCookie(token, 3600) },
    }), env)
    expect(response.status).toBe(200)
    expect(timeout).toHaveBeenCalledWith(path.endsWith('production-manager') ? 60_000 : 10_000)
  }
})

test('only the two interactive chat POSTs receive the bounded generation budget without replay', async () => {
  const secret = 'test-only-session-signing-secret'
  const { token } = await createSessionToken(secret, 3600, 1800, true, true)
  const timeout = vi.spyOn(AbortSignal, 'timeout')
  const upstream = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new DOMException('test timeout', 'TimeoutError'))
  const env = {
    HIVE_UI_SESSION_SECRET: secret, HIVE_ADMIN_TOKEN: 'test-only-admin-token',
    ...fixturePrivateIngress, HIVE_API_FALLBACK_URLS: 'https://secondary.example',
    HIVE_API_TIMEOUT_MS: '10000',
  } as Parameters<typeof gateway.fetch>[1]
  for (const [path, budget] of [
    ['v1/chat/with-file', 120_000],
    ['v1/chat/stream', 120_000],
    ['v1/chat/conversations/sample/auto-title', 10_000],
    ['v1/files/upload-text', 10_000],
  ] as const) {
    timeout.mockClear()
    upstream.mockClear()
    const response = await gateway.fetch(new Request(`https://hive.example/api/${path}`, {
      method: 'POST',
      headers: { origin: 'https://hive.example', cookie: sessionCookie(token, 3600), 'content-type': 'application/json' },
      body: '{}',
    }), env)
    expect(timeout).toHaveBeenCalledWith(budget)
    expect(upstream).toHaveBeenCalledTimes(1)
    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({ code: 'backend_write_outcome_unknown' })
  }
})

test('closing interactive chat aborts the one upstream request immediately', async () => {
  const secret = 'test-only-session-signing-secret'
  const { token } = await createSessionToken(secret, 3600, 1800, true, true)
  const controller = new AbortController()
  let upstreamSignal: AbortSignal | null | undefined
  const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    upstreamSignal = init?.signal
    controller.abort()
    expect(upstreamSignal?.aborted).toBe(true)
    throw upstreamSignal?.reason
  })
  const headers = { origin: 'https://hive.example', cookie: sessionCookie(token, 3600) }
  const env = {
    HIVE_UI_SESSION_SECRET: secret, HIVE_ADMIN_TOKEN: 'test-only-admin-token',
    ...fixturePrivateIngress, HIVE_API_FALLBACK_URLS: 'https://secondary.example',
  } as Parameters<typeof gateway.fetch>[1]
  const response = await gateway.fetch(new Request('https://hive.example/api/v1/chat/stream', {
    method: 'POST', headers, signal: controller.signal, body: '{}',
  }), env)
  expect(upstreamSignal?.aborted).toBe(true)
  expect(upstream).toHaveBeenCalledTimes(1)
  expect(await response.json()).toMatchObject({ code: 'backend_write_outcome_unknown' })
})

test('reads at interactive chat paths keep the ordinary gateway deadline', async () => {
  const secret = 'test-only-session-signing-secret'
  const { token } = await createSessionToken(secret, 3600, 1800, true, true)
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 405 }))
  const timeout = vi.spyOn(AbortSignal, 'timeout')
  const headers = { origin: 'https://hive.example', cookie: sessionCookie(token, 3600) }
  const env = {
    HIVE_UI_SESSION_SECRET: secret, HIVE_ADMIN_TOKEN: 'test-only-admin-token',
    ...fixturePrivateIngress, HIVE_API_TIMEOUT_MS: '10000',
  } as Parameters<typeof gateway.fetch>[1]
  for (const method of ['GET', 'HEAD']) {
    for (const path of ['v1/chat/stream', 'v1/chat/with-file']) {
      timeout.mockClear()
      const response = await gateway.fetch(new Request(`https://hive.example/api/${path}`, { method, headers }), env)
      expect(response.status).toBe(405)
      expect(timeout).toHaveBeenCalledWith(10_000)
    }
  }
})

test('public web search is signed-session only, default-off and exact path/method', async () => {
  const secret = 'test-only-session-signing-secret'
  const { token } = await createSessionToken(secret, 3600, 1800, true, true)
  const origin = 'https://hive.example'
  const headers = { origin, cookie: sessionCookie(token, 3600), 'content-type': 'application/json' }
  const env = {
    HIVE_UI_SESSION_SECRET: secret, HIVE_ADMIN_TOKEN: 'test-only-admin-token',
    ...fixturePrivateIngress, HIVE_API_FALLBACK_URLS: 'https://secondary.example',
  } as Parameters<typeof gateway.fetch>[1]
  const upstream = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not reach a backend'))
  const path = origin + '/api/v1/chat/web-search'
  const status = await gateway.fetch(new Request(path + '/status', { headers }), env)
  expect(status.status).toBe(200)
  expect(await status.json()).toEqual({ available: false })
  const off = await gateway.fetch(new Request(path, { method: 'POST', headers, body: '{"query":"public council website"}' }), env)
  expect(off.status).toBe(503)
  expect((await gateway.fetch(new Request(path, { method: 'POST', body: '{}' }), env)).status).toBe(401)
  expect((await gateway.fetch(new Request(path, { method: 'POST', headers: { ...headers, origin: 'https://other.example' }, body: '{}' }), env)).status).toBe(403)
  expect((await gateway.fetch(new Request(path + '?query=hidden', { method: 'POST', headers, body: '{}' }), env)).status).toBe(404)
  expect((await gateway.fetch(new Request(path + '/unexpected', { headers }), env)).status).toBe(404)
  expect((await gateway.fetch(new Request(path, { headers }), env)).status).toBe(405)
  expect(upstream).not.toHaveBeenCalled()
})

test('public search sends only one canonical query to the existing primary and never follows redirects', async () => {
  const secret = 'test-only-session-signing-secret'
  const { token } = await createSessionToken(secret, 3600, 1800, true, true)
  const origin = 'https://hive.example'
  const headers = { origin, cookie: sessionCookie(token, 3600), 'content-type': 'application/json' }
  const env = {
    HIVE_UI_SESSION_SECRET: secret, HIVE_ADMIN_TOKEN: 'test-only-admin-token',
    ...fixturePrivateIngress, HIVE_API_FALLBACK_URLS: 'https://secondary.example', HIVE_WEB_SEARCH_ENABLED: 'true',
  } as Parameters<typeof gateway.fetch>[1]
  const upstream = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
    provider: 'Tavily', results: [
      { title: 'Example report', url: 'https://www.gov.uk/example-report?tracking=fixture#section', snippet: 'Public source excerpt.' },
      { title: 'Private address', url: 'https://127.0.0.1/admin', snippet: 'Drop it' },
      { title: 'Untrusted dynamic host', url: 'https://test-host.localtest.me/reference', snippet: '' },
      { title: 'Unsafe link', url: 'javascript:alert(1)', snippet: '' },
    ],
  })).mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://unapproved.example' } }))
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(Response.json({ available: true }))
    .mockResolvedValueOnce(new Response(null, { status: 500 }))
  const path = origin + '/api/v1/chat/web-search'
  for (const body of ['{"query":"public council website","files":[]}', '{"query":"a public report","query":"other text"}',
    '{"query":"private@example.com"}', JSON.stringify({ query: 'x'.repeat(1100) })]) {
    expect((await gateway.fetch(new Request(path, { method: 'POST', headers, body }), env)).status).toBe(400)
  }
  expect(upstream).not.toHaveBeenCalled()
  const run = () => gateway.fetch(new Request(path, { method: 'POST', headers, body: '{"query":"public council website"}' }), env)
  const success = await run()
  expect(await success.json()).toEqual({ provider: 'Tavily', results: [
    { title: 'Example report', url: 'https://www.gov.uk/example-report', snippet: 'Public source excerpt.' },
  ] })
  expect(success.headers.get('cache-control')).toContain('no-store')
  expect(upstream).toHaveBeenCalledWith('https://hive.sage.internal/v1/chat/web-search', expect.objectContaining({
    body: '{"query":"public council website"}', redirect: 'manual', method: 'POST', cache: 'no-store',
    headers: expect.any(Headers),
  }))
  expect(Object.fromEntries(new Headers(upstream.mock.calls[0]?.[1]?.headers))).toEqual({
    accept: 'application/json', authorization: 'Bearer test-only-admin-token',
    'content-type': 'application/json', 'x-sage-hive-ingress-token': 'z'.repeat(43),
  })
  expect((await run()).status).toBe(502)
  const limit = await run()
  expect(limit.status).toBe(429)
  expect(await limit.json()).toMatchObject({ code: 'web_search_limit' })
  const getStatus = () => gateway.fetch(new Request(path + '/status', { headers }), env)
  expect(await (await getStatus()).json()).toEqual({ available: true })
  expect(await (await getStatus()).json()).toEqual({ available: false })
  expect(upstream).toHaveBeenCalledTimes(5)
})

test('private browser enters the real HIVE gateway and logout revokes its private lease handle', async () => {
  const appOrigin = 'https://hive.jonathan-harris.online'
  const secret = 'private-browser-test-session-signing-material'
  const revoked = new Set<string>()
  const broker = vi.fn(async (req: Request) => {
    const handle = req.headers.get('x-hive-workspace-owner')!
    if (new URL(req.url).pathname === '/revoke') {
      revoked.add(handle)
      return new Response(null,{ status: 204 })
    }
    return new Response(null,{ status: revoked.has(handle) ? 404 : 204 })
  })
  const env = {
    HIVE_UI_SESSION_SECRET: secret,
    HIVE_PRIVATE_BROWSER_ENABLED: 'true',
    HIVE_PRIVATE_BROWSER_BROKER: { fetch: broker },
  } as unknown as Parameters<typeof gateway.fetch>[1]
  const auth = await createSessionToken(secret, 900, 300, true, false, Math.floor(Date.now() / 1000), true)
  const cookie = sessionCookie(auth.token, 900).split(';')[0]
  function open(c?: string) {
    return gateway.fetch(new Request(appOrigin + '/api/v1/browser-workspace/open',{
      method: 'POST', body: '{}', headers: { origin:appOrigin, 'content-type':'application/json', ...(c ? { cookie:c } : {}) },
    }),env)
  }
  expect((await open()).status).toBe(401)
  expect((await open(cookie)).status).toBe(200)
  expect((await gateway.fetch(new Request(appOrigin + '/api/v1/%62rowser-workspace/open',{
    method:'POST', body:'{}', headers:{ origin:appOrigin, cookie, 'content-type':'application/json' },
  }),env)).status).toBe(404)
  expect((await gateway.fetch(new Request(appOrigin + '/api/auth/logout',{
    method:'POST', headers:{ origin:appOrigin, cookie },
  }),env)).status).toBe(200)
  expect((await open(cookie)).status).toBe(404)
  expect(broker.mock.calls.map(([req]) => new URL(req.url).pathname)).toEqual(['/open','/revoke','/open'])
  expect(broker.mock.calls.every(([req]) => !req.headers.has('cookie'))).toBe(true)
})

test('cold-start poll reports pending without session or AIMS action, then completes when ready', async () => {
  const env = {
    HIVE_UI_ACCESS_KEY: 'test-ui-access-key',
    HIVE_UI_SESSION_SECRET: 'test-only-session-signing-secret',
    ...fixturePrivateIngress,
    HIVE_ADMIN_TOKEN: 'test-only-admin-token',
    LOGIN_RATE_LIMITER: {
      idFromName: () => 'rate-test',
      get: () => ({ fetch: (url: string) => Response.json(url.endsWith('/claim') ? { claimed: true } : { blocked: false, retryAfter: 0 }) }),
    },
    KOYEB_TOKEN: 'test-operations-token',
    KOYEB_SERVICE_ID_AIMS: 'test-aims',
  } as unknown as Parameters<typeof gateway.fetch>[1]
  const upstream = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response('starting', { status: 503 }))
    .mockRejectedValueOnce(new DOMException('probe timed out', 'TimeoutError'))
    .mockResolvedValueOnce(Response.json({ ready: true }))
  const login = (mode: 'start' | 'poll') => gateway.fetch(new Request('https://hive.example/api/auth/login', {
    method: 'POST',
    headers: { origin: 'https://hive.example', 'content-type': 'application/json', 'x-hive-login-wake': mode, 'x-hive-login-attempt': '10000000-0000-4000-8000-000000000011' },
    body: JSON.stringify({ access_key: 'test-ui-access-key' }),
  }), env)
  expect((await login('start')).status).toBe(202)
  expect(upstream).not.toHaveBeenCalled()
  for (let attempt = 0; attempt < 2; attempt++) {
    const pending = await login('poll')
    expect(pending.status).toBe(202)
    expect(pending.headers.get('set-cookie')).toBeNull()
    expect(pending.headers.get('retry-after')).toBe('2')
    expect(await pending.json()).toMatchObject({ authenticated: false, code: 'hive_waking', hive_state: 'starting' })
    expect(upstream).toHaveBeenCalledTimes(attempt + 1)
  }
  const ready = await login('poll')
  expect(ready.status).toBe(200)
  expect(ready.headers.get('set-cookie')).toContain('__Host-hive_session=')
  expect(await ready.json()).toMatchObject({ authenticated: true, hive_state: 'healthy' })
  expect(upstream.mock.calls.map(([url]) => String(url))).toEqual([
    'https://hive.sage.internal/readyz', 'https://hive.sage.internal/readyz', 'https://hive.sage.internal/readyz',
  ])
})

test('SAGE login admits owner wake and separately proves readiness without hitting the public HIVE origin', async () => {
  let ready = false
  const admin = 'a'.repeat(256)
  const binding = vi.fn(async (request: Request) => {
    expect(request.headers.get('x-sage-hive-ingress-token')).toBe('z'.repeat(43))
    const path = new URL(request.url).pathname
    expect(request.headers.get('authorization')).toBe(path === '/_sage/wake' ? 'Bearer ' + 'w'.repeat(43) : 'Bearer ' + admin)
    expect(request.headers.has('cookie')).toBe(false)
    if (path === '/_sage/wake') return Response.json({ ok: true, state: 'starting' }, { status: 202 })
    if (path === '/readyz') return Response.json({ ready }, { status: ready ? 200 : 503 })
    return new Response(null, { status: 404 })
  })
  const env = {
    HIVE_UI_ACCESS_KEY: 'test-ui-access-key',
    HIVE_UI_SESSION_SECRET: 'test-only-session-signing-secret',
    HIVE_API_BASE_URL: 'https://old-origin.example',
    HIVE_ADMIN_TOKEN: admin,
    HIVE_SAGE_INGRESS_ENABLED: 'true',
    HIVE_SAGE_INGRESS_TOKEN: 'z'.repeat(43),
    HIVE_SAGE_WAKE_TOKEN: 'w'.repeat(43),
    HIVE_SAGE_INGRESS: { fetch: binding },
    LOGIN_RATE_LIMITER: {
      idFromName: () => 'rate-test',
      get: () => ({ fetch: (url: string) => Response.json(url.includes('/claim') ? { claimed: true } : { blocked: false, retryAfter: 0 }) }),
    },
    KOYEB_TOKEN: 'test-operations-token',
    KOYEB_SERVICE_ID_AIMS: 'test-aims',
  } as unknown as Parameters<typeof gateway.fetch>[1]
  const upstream = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ status: 'healthy' }))
  const login = (key: string, mode = 'start') => gateway.fetch(new Request('https://hive.example/api/auth/login', {
    method: 'POST',
    headers: { origin: 'https://hive.example', 'content-type': 'application/json', 'x-hive-login-wake': mode,
      'x-hive-login-attempt': '10000000-0000-4000-8000-000000000001' },
    body: JSON.stringify({ access_key: key }),
  }), env)
  expect((await login('wrong')).status).toBe(401)
  expect(binding).not.toHaveBeenCalled()
  const savedWake = env.HIVE_SAGE_WAKE_TOKEN
  delete env.HIVE_SAGE_WAKE_TOKEN
  expect((await login('test-ui-access-key')).status).toBe(503)
  expect(binding).not.toHaveBeenCalled()
  expect(upstream).not.toHaveBeenCalled()
  env.HIVE_SAGE_WAKE_TOKEN = savedWake
  const pending = await login('test-ui-access-key')
  expect(pending.status).toBe(202)
  expect(pending.headers.get('set-cookie')).toBeNull()
  expect(upstream).not.toHaveBeenCalled()
  ready = true
  const admitted = await login('test-ui-access-key', 'poll')
  expect(admitted.status).toBe(200)
  expect(admitted.headers.get('set-cookie')).toContain('__Host-hive_session=')
  expect(binding.mock.calls.map(([req]) => new URL(req.url).pathname)).toEqual(['/_sage/wake', '/readyz'])
  expect(upstream).not.toHaveBeenCalled()
})

test('private route uses one durable claim then read-only private readiness after a lost response', async () => {
  const secret = 'test-only-session-signing-secret'
  const attempt = '10000000-0000-4000-8000-000000000002'
  const second = '10000000-0000-4000-8000-000000000003'
  const claimObject = 'hive-login-wake-v1'
  const storage = new Map<string, unknown>()
  const txn = {
    async get(key: string) { return storage.get(key) },
    async put(key: string, value: unknown) { storage.set(key, value) },
  }
  const state = {
    id: claimObject, storage: { transaction: async (callback: (value: typeof txn) => Promise<unknown>) => callback(txn) },
  } as unknown as DurableObjectState
  const binding = vi.fn(async (request: Request) => {
    if (new URL(request.url).pathname === '/readyz') {
      expect(request.method).toBe('GET')
      expect(request.headers.get('authorization')).toBe('Bearer test-admin-value')
      return Response.json({ ready }, { status: ready ? 200 : 503 })
    }
    expect(request.url).toBe('https://hive.sage.internal/_sage/wake')
    expect(request.method).toBe('POST')
    expect(request.headers.get('authorization')).toBe('Bearer ' + 'w'.repeat(43))
    expect(request.headers.get('x-sage-hive-ingress-token')).toBe('z'.repeat(43))
    expect(request.headers.get('x-request-id')).toBe(attempt)
    expect(request.body).toBeNull()
    throw new DOMException('Wake response lost after receipt may have been written', 'TimeoutError')
  })
  let ready = false
  const upstream = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not reach public origin'))
  const env = {
    HIVE_UI_SESSION_SECRET: secret, HIVE_UI_ACCESS_KEY: 'test-ui-access-key',
    HIVE_ADMIN_TOKEN: 'test-admin-value', HIVE_API_BASE_URL: 'https://backend.example',
    HIVE_SAGE_INGRESS_ENABLED: 'true', HIVE_SAGE_WAKE_ENABLED: 'true',
    HIVE_SAGE_INGRESS_TOKEN: 'z'.repeat(43), HIVE_SAGE_WAKE_TOKEN: 'w'.repeat(43),
    HIVE_SAGE_INGRESS: { fetch: binding },
    LOGIN_RATE_LIMITER: {
      idFromName: (key: string) => key,
      get: (key: string) => ({ fetch: (url: string, init: RequestInit) => key === claimObject
        ? object.fetch(new Request(url, init)) : Response.json({ blocked: false, retryAfter: 0 }) }),
    },
  } as unknown as Parameters<typeof gateway.fetch>[1]
  const object = new LoginRateLimiter(state, env)
  const signIn = (mode: string, id = attempt, key = 'test-ui-access-key') => gateway.fetch(new Request('https://hive.example/api/auth/login', {
    method: 'POST',
    headers: { origin: 'https://hive.example', 'content-type': 'application/json', 'x-hive-login-wake': mode, 'x-hive-login-attempt': id },
    body: JSON.stringify({ access_key: key }),
  }), env)
  expect((await signIn('start', attempt, 'wrong')).status).toBe(401)
  expect((await signIn('start', 'invalid')).status).toBe(400)
  expect(binding).not.toHaveBeenCalled()
  const prior = await signIn('start')
  expect(prior.status).toBe(202)
  expect(prior.headers.get('set-cookie')).toBeNull()
  expect(binding.mock.calls.filter(([req]) => new URL(req.url).pathname === '/_sage/wake')).toHaveLength(1)
  expect(upstream).not.toHaveBeenCalled()
  // Replay of the exact start, and a distinct concurrent attempt, are both
  // reduced to read-only readiness checks by the persistent coordination record.
  expect((await signIn('start')).status).toBe(202)
  expect((await signIn('start', second)).status).toBe(202)
  expect((await signIn('poll')).status).toBe(202)
  expect(binding.mock.calls.filter(([req]) => new URL(req.url).pathname === '/_sage/wake')).toHaveLength(1)
  ready = true
  const admitted = await signIn('poll')
  expect(admitted.status).toBe(200)
  expect(admitted.headers.get('set-cookie')).toContain('__Host-hive_session=')
  expect(binding.mock.calls.filter(([req]) => new URL(req.url).pathname === '/_sage/wake')).toHaveLength(1)
  // Even a legacy AIMS-owned session cannot pause always-on production.
  const session = await createSessionToken(secret, 3600, 1800, false, true)
  const logout = await gateway.fetch(new Request('https://hive.example/api/auth/logout', {
    method: 'POST', headers: { origin: 'https://hive.example', cookie: sessionCookie(session.token, 3600) },
  }), { ...env, KOYEB_TOKEN: 'test-operations-token', KOYEB_SERVICE_ID_AIMS: 'test-aims' })
  expect(logout.status).toBe(200)
  expect(binding.mock.calls.map(([req]) => new URL(req.url).pathname)).toEqual(['/_sage/wake', '/readyz', '/readyz', '/readyz', '/readyz'])
  expect(upstream).not.toHaveBeenCalled()
})

test.each([
  [{ ok: false, status: 'wake_unconfigured' }, 503],
  [{ ok: false, code: 'wake_unconfigured' }, 503],
  [{ ok: false, status: 'temporarily_unavailable' }, 202],
  [null, 202],
])('exact SAGE disabled envelope is terminal, ambiguous 503 is readiness-only: %j', async (body, expected) => {
  const binding = vi.fn(async (req: Request) => new URL(req.url).pathname === '/readyz'
    ? Response.json({ ready: false }, { status: 503 })
    : body === null ? new Response('unverified', { status: 503 }) : Response.json(body, { status: 503 }))
  const upstream = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ ready: false }, { status: 503 }))
  const env = {
    HIVE_UI_SESSION_SECRET: 'test-only-session-signing-secret', HIVE_UI_ACCESS_KEY: 'test-ui-access-key',
    HIVE_ADMIN_TOKEN: 'fixture-admin-token', HIVE_API_BASE_URL: 'https://backend.example',
    HIVE_SAGE_INGRESS_ENABLED: 'true', HIVE_SAGE_WAKE_ENABLED: 'true',
    HIVE_SAGE_INGRESS_TOKEN: 'z'.repeat(43), HIVE_SAGE_WAKE_TOKEN: 'w'.repeat(43),
    HIVE_SAGE_INGRESS: { fetch: binding },
    LOGIN_RATE_LIMITER: {
      idFromName: () => 'fixture',
      get: () => ({ fetch: (url: string) => Response.json(url.endsWith('/claim') ? { claimed: true } : { blocked: false, retryAfter: 0 }) }),
    },
  } as unknown as Parameters<typeof gateway.fetch>[1]
  const login = (mode: string) => gateway.fetch(new Request('https://hive.example/api/auth/login', {
    method: 'POST', headers: { origin: 'https://hive.example', 'content-type': 'application/json',
      'x-hive-login-wake': mode, 'x-hive-login-attempt': '10000000-0000-4000-8000-000000000004' },
    body: JSON.stringify({ access_key: 'test-ui-access-key' }),
  }), env)
  const start = await login('start')
  expect(start.status).toBe(expected)
  expect(start.headers.get('set-cookie')).toBeNull()
  expect(upstream).not.toHaveBeenCalled()
  expect(binding).toHaveBeenCalledTimes(1)
  if (expected === 202) {
    expect((await login('poll')).status).toBe(202)
    expect(upstream).not.toHaveBeenCalled()
    expect(binding.mock.calls.map(([req]) => new URL(req.url).pathname)).toEqual(['/_sage/wake', '/readyz'])
  }
})

test('disabled private application transport fails closed and never tries a stale public origin', async () => {
  const upstream = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('Invalid host header', { status: 400 }))
  const binding = vi.fn()
  const env = {
    HIVE_UI_SESSION_SECRET: 'test-only-session-signing-secret', HIVE_UI_ACCESS_KEY: 'test-ui-access-key',
    HIVE_API_BASE_URL: 'https://backend.example', HIVE_SAGE_INGRESS_ENABLED: 'false', HIVE_SAGE_INGRESS: { fetch: binding },
    LOGIN_RATE_LIMITER: {
      idFromName: () => 'fixture', get: () => ({ fetch: () => Response.json({ blocked: false, retryAfter: 0 }) }),
    },
  } as unknown as Parameters<typeof gateway.fetch>[1]
  const result = await gateway.fetch(new Request('https://hive.example/api/auth/login', {
    method: 'POST', headers: { origin: 'https://hive.example', 'content-type': 'application/json',
      'x-hive-login-wake': 'start', 'x-hive-login-attempt': '10000000-0000-4000-8000-000000000005' },
    body: JSON.stringify({ access_key: 'test-ui-access-key' }),
  }), env)
  expect(result.status).toBe(503)
  expect(result.headers.get('set-cookie')).toBeNull()
  expect(upstream).not.toHaveBeenCalled()
  expect(binding).not.toHaveBeenCalled()
})

test('private-only HIVE gateway denies signed-in reads and login if ingress is disabled, absent or malformed', async () => {
  const secret = 'test-only-session-signing-secret'
  const { token } = await createSessionToken(secret, 3600, 1800, true, true)
  const publicFetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not reach public origin'))
  const binding = vi.fn(async () => Response.json({ ok: true }))
  const env = {
    HIVE_UI_SESSION_SECRET: secret, HIVE_ADMIN_TOKEN: 'test-only-admin-token',
    HIVE_UI_ACCESS_KEY: 'test-ui-access-key',
    ...fixturePrivateIngress,
    HIVE_SAGE_WAKE_ENABLED: 'true',
    HIVE_SAGE_INGRESS: { fetch: binding } as unknown as Fetcher,
    HIVE_API_BASE_URL: 'https://old-origin.example',
    HIVE_API_FALLBACK_URLS: 'https://old-fallback.example',
    LOGIN_RATE_LIMITER: {
      idFromName: () => 'rate-test',
      get: () => ({ fetch: () => Response.json({ blocked: false, retryAfter: 0 }) }),
    },
  } as unknown as Parameters<typeof gateway.fetch>[1]
  for (const setting of [undefined, '', 'false', 'TRUE']) {
    const disabled = { ...env, HIVE_SAGE_INGRESS_ENABLED: setting }
    const response = await gateway.fetch(new Request('https://hive.example/api/health', {
      headers: { origin: 'https://hive.example', cookie: sessionCookie(token, 3600) },
    }), disabled)
    expect(response.status).toBe(503)
    const login = await gateway.fetch(new Request('https://hive.example/api/auth/login', {
      method: 'POST',
      headers: { origin: 'https://hive.example', 'content-type': 'application/json', 'x-hive-login-wake': 'start', 'x-hive-login-attempt': '10000000-0000-4000-8000-000000000012' },
      body: JSON.stringify({ access_key: 'test-ui-access-key' }),
    }), disabled)
    expect(login.status).toBe(503)
    expect(login.headers.get('set-cookie')).toBeNull()
  }
  expect(binding).not.toHaveBeenCalled()
  expect(publicFetch).not.toHaveBeenCalled()
})

test('TextBee SAGE selection preserves the exact signed raw bytes, suite bearer and idempotency without direct egress', async () => {
  const direct = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Direct transport prohibited'))
  const roleToken = 'q'.repeat(43)
  const raw = '  ' + textBeePayload + '\n'
  const signature = await textBeeSignature(raw)
  const binding = vi.fn(async (request: Request) => {
    expect(request.url).toBe('https://aims.sage.binding.internal/ingress/aims/hive-ui/kdp/otp/textbee')
    expect(request.method).toBe('POST')
    expect(request.redirect).toBe('manual')
    expect(request.headers.get('authorization')).toBe('Bearer test-only-aims-token')
    expect(request.headers.get('x-idempotency-key')).toBe('delivery-test-1')
    expect(request.headers.get('x-request-id')).toBe('fixture-request-1')
    expect(request.headers.get('x-sage-aims-hive-ui-binding-token')).toBe(roleToken)
    expect(request.headers.has('x-signature')).toBe(false)
    expect(await request.text()).toBe(raw)
    return Response.json({ ok: true, accepted: true }, { status: 202 })
  })
  const env = { AIMS_SAGE_INGRESS_ENABLED: 'true', AIMS_SAGE: { fetch: binding } as unknown as Fetcher,
    AIMS_HIVE_UI_SAGE_BINDING_TOKEN: roleToken, AIMS_ADMIN_TOKEN: 'test-only-aims-token', TEXTBEE_WEBHOOK_SECRET: TEXTBEE_SECRET,
    AIMS_API_BASE_URL: 'https://legacy.example' } as Parameters<typeof gateway.fetch>[1]
  const req = (sig: string) => new Request('https://hive.example/webhooks/textbee/kdp-otp', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-signature': sig,
      'x-request-id': 'fixture-request-1', 'x-sage-aims-hive-ui-binding-token': 'caller-canary' }, body: raw,
  })
  expect((await gateway.fetch(req('0'.repeat(64)), env)).status).toBe(401)
  expect(binding).not.toHaveBeenCalled()
  const response = await gateway.fetch(req(signature), env)
  expect(response.status).toBe(202)
  expect(await response.json()).toEqual({ ok: true, accepted: true })
  expect(binding).toHaveBeenCalledTimes(1)
  expect(direct).not.toHaveBeenCalled()
})

test('TextBee selected SAGE missing binding or denied response preserves safe retryable behavior with no fallback', async () => {
  const direct = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Direct transport prohibited'))
  const binding = vi.fn(async () => new Response('private-canary', { status: 403 }))
  const signature = await textBeeSignature(textBeePayload)
  const env = { AIMS_SAGE_INGRESS_ENABLED: 'true', AIMS_SAGE: { fetch: binding } as unknown as Fetcher,
    AIMS_HIVE_UI_SAGE_BINDING_TOKEN: 'q'.repeat(43), AIMS_ADMIN_TOKEN: 'test-only-aims-token',
    TEXTBEE_WEBHOOK_SECRET: TEXTBEE_SECRET, AIMS_API_BASE_URL: 'https://legacy.example' } as Parameters<typeof gateway.fetch>[1]
  const req = () => new Request('https://hive.example/webhooks/textbee/kdp-otp', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-signature': signature }, body: textBeePayload,
  })
  const absent = await gateway.fetch(req(), { ...env, AIMS_SAGE: undefined })
  expect(absent.status).toBe(503)
  expect(binding).not.toHaveBeenCalled()
  const denied = await gateway.fetch(req(), env)
  expect(denied.status).toBe(503)
  expect(await denied.json()).toEqual({ ok: false, code: 'aims_kdp_forward_unauthorized' })
  expect(binding).toHaveBeenCalledTimes(1)
  expect(direct).not.toHaveBeenCalled()
})
