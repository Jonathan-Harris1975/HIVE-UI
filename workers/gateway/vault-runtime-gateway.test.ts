import { afterEach, expect, test, vi } from 'vitest'
import gateway from './index'
import { createSessionToken, githubOwnerGrantCookie, sealGitHubOwnerGrant, sessionCookie } from './security'
import { canonical } from './vault-approval-protocol'
const origin = 'https://hive.example'
const secret = 'test-only-session-signing-secret'
const ownerID = '123456'
const ownerLogin = 'exact-owner'
const attempt = 'a'.repeat(32)
const other = 'b'.repeat(32)
const review = 'c'.repeat(43)
const now = () => new Date().toISOString()
const base = origin + '/api/v1/vault-runtime'

async function fixture({
  legacyOwner = false, noGrant = false, stale = false, wrongOwner = false, disabled = false, receipts = false,
} = {}) {
  const clock = Math.floor(Date.now() / 1000)
  const session = await createSessionToken(secret, 3600, 1800, legacyOwner, false, stale ? clock - 301 : clock, true)
  const scope = JSON.stringify(['hive:github-owner-grant:v1', origin, ownerLogin, 'fixture-client', 'fixture-client-secret', 'fixture-access', secret])
  const ownerGrant = githubOwnerGrantCookie(await sealGitHubOwnerGrant('fixture-owner-credential', scope)).split(';')[0]
  const cookie = sessionCookie(session.token, 3600).split(';')[0] + (noGrant ? '' : '; ' + ownerGrant)
  let state: 'starting' | 'ready' | 'unknown' = 'starting'
  let staleReceipt = false
  let revoked = wrongOwner
  let returnedId = attempt
  let demandAllowed=true
  const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    expect(String(url)).toBe('https://api.github.com/user')
    expect(new Headers(options?.headers).get('authorization')).toBe('Bearer fixture-owner-credential')
    expect(options?.redirect).toBe('error')
    return Response.json({ login: revoked ? 'other-owner' : ownerLogin, id: Number(ownerID) })
  })
  const sage = vi.fn(async (request: Request) => {
    expect(request.redirect).toBe('manual')
    expect(request.headers.get('authorization')).toBe('Bearer ' + 'w'.repeat(43))
    expect(request.headers.get('x-sage-vault-wake-ingress-token')).toBe('z'.repeat(43))
    expect(request.headers.has('cookie')).toBe(false)
    expect(request.body).toBeNull()
    if(request.method==='POST' && request.url.endsWith('/demand')) {
      expect(request.url).toBe('https://vault-wake.sage.internal/_sage/vault/wake/'+returnedId+'/demand')
      expect(request.headers.has('idempotency-key')).toBe(false)
      return Response.json({version:1,requestId:returnedId,demandRevision:1,observedAt:now(),allowed:demandAllowed},
        {status:demandAllowed?200:409,headers:{'cache-control':'no-store'}})
    }
    if (request.method === 'POST') {
      expect(request.url).toBe('https://vault-wake.sage.internal/_sage/vault/wake')
      expect(request.headers.get('idempotency-key')).toBe(attempt)
    } else {
      expect(request.url).toBe('https://vault-wake.sage.internal/_sage/vault/wake/' + returnedId)
      expect(request.headers.has('idempotency-key')).toBe(false)
    }
    return Response.json({
      ok: state === 'ready', state, requestId: returnedId,
      observedAt: staleReceipt ? new Date(Date.now() - 61000).toISOString() : now(),
      reason: state === 'ready' ? 'vault-pair-ready' : state === 'starting' ? 'vault-provider-starting' : 'vault-controller-unverified',
    }, { status: state === 'ready' ? 200 : state === 'starting' ? 202 : 503, headers: { 'cache-control': 'no-store' } })
  })
  const evidence = vi.fn(async () => new Response(canonical({
    object_id: 'd'.repeat(32), sha256: 'e'.repeat(64), size_bytes: 12, manifest_sha256: 'f'.repeat(64), expires_at: clock + 100,
  }), { headers: { 'cache-control': 'no-store', 'content-type': 'application/json' } }))
  const download = vi.fn(() => { throw new Error('Never download in fixture') })
  const env = {
    HIVE_UI_SESSION_SECRET: secret, HIVE_UI_ACCESS_KEY: 'fixture-access',
    HIVE_GITHUB_OAUTH_CLIENT_ID: 'fixture-client', HIVE_GITHUB_OAUTH_CLIENT_SECRET: 'fixture-client-secret',
    HIVE_GITHUB_OWNER_LOGIN: ownerLogin, HIVE_VAULT_ENTRY_OWNER_ID: ownerID, HIVE_VAULT_WAKE_ENABLED: disabled ? 'false' : 'true',
    HIVE_VAULT_WAKE_INGRESS_TOKEN: 'z'.repeat(43), HIVE_VAULT_WAKE_OWNER_TOKEN: 'w'.repeat(43),
    VAULT_SAGE_WAKE: { fetch: sage }, HIVE_VAULT_OWNER_RECEIPTS_ENABLED:receipts?'true':undefined, HIVE_VAULT_BROWSER_UV_ENABLED: 'true', HIVE_VAULT_BROWSER_APPROVAL_ENABLED: 'true',
    HIVE_VAULT_APPROVAL_UI_ORIGIN: origin, VAULT_BROWSER_OWNER_EVIDENCE: { fetch: evidence },
    VAULT_BROWSER_APPROVAL_SIGNER: { fetch: download }, VAULT_OWNER_DOWNLOAD_GATEWAY: { fetch: download },
  } as unknown as Parameters<typeof gateway.fetch>[1]
  let preparedCookie = ''
  const send = (url: string, body?: Record<string, unknown>, options: { anonymous?: boolean; headers?: HeadersInit; env?: typeof env; cap?: string } = {}) => {
    const headers = new Headers({
      origin, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty',
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(!options.anonymous ? { cookie: cookie + (options.cap ?? preparedCookie ? '; ' + (options.cap ?? preparedCookie) : '') } : {}),
    })
    new Headers(options.headers).forEach((value, key) => headers.set(key, value))
    return gateway.fetch(new Request(url, { method: body ? 'POST' : 'GET', headers, ...(body ? { body: canonical(body) } : {}) }), options.env ?? env)
  }
  const authorize = async () => {
    const response = await send(base + '/authorize', { action: 'authorize-vault-prepare', requestId: attempt })
    preparedCookie = response.headers.get('set-cookie')?.split(';')[0] ?? ''
    return response
  }
  const prepare = async () => {
    const response = await send(base + '/prepare', { requestId: attempt })
    preparedCookie = response.headers.get('set-cookie')?.split(';')[0] ?? preparedCookie
    return response
  }
  const release = () => send(origin + '/api/v1/vault-approvals/review', { review_id: review })
  return { send, authorize, prepare, release, sage, upstream, evidence, download, env,
    ready: () => { state = 'ready' }, expire: () => { staleReceipt = true }, revoke: () => { revoked = true },
    coalesce: () => { returnedId = other }, denyDemand:()=>{demandAllowed=false}, capability: () => preparedCookie }
}
afterEach(() => vi.restoreAllMocks())

test('ordinary session, legacy lifecycle owner, invalid key and disabled lane never wake or authorize release', async () => {
  const f = await fixture({ legacyOwner: true })
  expect((await f.send(base + '/prepare', { requestId: attempt })).status).toBe(403)
  expect((await f.release()).status).toBe(401)
  expect((await f.send(base + '/authorize', { action: 'authorize-vault-prepare', requestId: attempt }, { anonymous: true })).status).toBe(401)
  expect((await f.send(base + '/authorize', { action: 'authorize-vault-prepare', requestId: attempt },
    { headers: { origin: 'https://outside.example' } })).status).toBe(403)
  expect((await f.send(origin + '/api/v1/%76ault-runtime/unknown')).status).toBe(404)
  expect(f.sage).not.toHaveBeenCalled()
  expect(f.evidence).not.toHaveBeenCalled()
  expect(f.upstream).not.toHaveBeenCalled()
  const disabled = await fixture({ disabled: true })
  expect((await disabled.authorize()).status).toBe(503)
  expect((await disabled.release()).status).toBe(401)
  expect(disabled.sage).not.toHaveBeenCalled()
})

test('fresh enrolled owner required, no ordinary session or owner identity mismatch', async () => {
  const missing = await fixture({ noGrant: true })
  expect((await missing.authorize()).status).toBe(403)
  expect(missing.upstream).not.toHaveBeenCalled()
  const wrong = await fixture({ wrongOwner: true })
  expect((await wrong.authorize()).status).toBe(403)
  expect(wrong.sage).not.toHaveBeenCalled()
  const stale = await fixture({ stale: true })
  expect((await stale.authorize()).status).toBe(403)
  expect(stale.sage).not.toHaveBeenCalled()
})

test('exact signed capability, explicit prepare and ready status permit review but do not bypass release', async () => {
  const f = await fixture()
  const auth = await f.authorize()
  expect(auth.status).toBe(200)
  expect(auth.headers.get('set-cookie')).toContain('HttpOnly')
  expect(auth.headers.get('set-cookie')).toContain('SameSite=Strict')
  expect(f.sage).not.toHaveBeenCalled()
  expect((await f.send(base + '/prepare', { requestId: other })).status).toBe(403)
  expect((await f.send(base + '/prepare', { requestId: attempt }, { cap: f.capability() + 'x' })).status).toBe(403)
  expect((await f.prepare()).status).toBe(202)
  expect((await f.release()).status).toBe(401)
  expect(f.evidence).not.toHaveBeenCalled()
  expect((await f.send(base + '/status/' + other)).status).toBe(403)
  f.ready()
  expect((await f.send(base + '/status/' + attempt)).status).toBe(200)
  const reviewResponse = await f.release()
  expect(reviewResponse.status).toBe(200)
  expect(f.evidence).toHaveBeenCalledTimes(1)
  expect(f.download).not.toHaveBeenCalled()
  const verify = await f.send(origin + '/api/v1/vault-approvals/verify', { review_id: review })
  expect(verify.status).toBe(403)
  expect(f.download).not.toHaveBeenCalled()
  expect(f.sage.mock.calls.filter(([request]) => request.method === 'POST')).toHaveLength(1)
  f.expire()
  expect((await f.release()).status).toBe(401)
  expect(f.evidence).toHaveBeenCalledTimes(1)
})

test('owner revocation and coalesced attempt bind capability to exact returned ID', async () => {
  const f = await fixture()
  expect((await f.authorize()).status).toBe(200)
  f.coalesce()
  const started = await f.prepare()
  expect(started.status).toBe(202)
  expect((await started.json() as { requestId?: unknown }).requestId).toBe(other)
  expect((await f.send(base + '/status/' + attempt)).status).toBe(403)
  f.ready()
  expect((await f.send(base + '/status/' + other)).status).toBe(200)
  f.revoke()
  expect((await f.release()).status).toBe(401)
  expect(f.evidence).not.toHaveBeenCalled()
  expect(f.download).not.toHaveBeenCalled()
})


test('revoked owner cannot dispatch an already authorised attempt; explicit SAGE disabled stops', async () => {
  const f = await fixture()
  expect((await f.authorize()).status).toBe(200)
  f.revoke()
  expect((await f.prepare()).status).toBe(403)
  expect(f.sage).not.toHaveBeenCalled()
  const disabled = await fixture()
  expect((await disabled.authorize()).status).toBe(200)
  disabled.sage.mockResolvedValueOnce(Response.json({ok:false,status:'wake_unconfigured'}, {status:503,headers:{'cache-control':'no-store'}}))
  expect((await disabled.prepare()).status).toBe(409)
  expect(disabled.sage).toHaveBeenCalledTimes(1)
})

test('selected warm owner release requires a fresh common SAGE demand permit before evidence',async()=>{
  const f=await fixture({receipts:true})
  expect((await f.authorize()).status).toBe(200)
  expect((await f.prepare()).status).toBe(202)
  f.ready()
  expect((await f.release()).status).toBe(200)
  expect(f.evidence).toHaveBeenCalledTimes(1)
  expect(f.sage.mock.calls.some(([request])=>request.url.endsWith('/demand')&&request.method==='POST')).toBe(true)
  f.denyDemand()
  expect((await f.release()).status).toBe(401)
  expect(f.evidence).toHaveBeenCalledTimes(1)
  expect(f.download).not.toHaveBeenCalled()
})

const entryBase = origin + '/api/v1/vault-enrollment/'
const navigationHeaders = {
  'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'same-origin',
  'cf-access-jwt-assertion': 'fixture.signed.assertion',
}
const accessHeaders = { 'cf-access-jwt-assertion': 'fixture.signed.assertion' }
const fixtureNonce = 'A'.repeat(43)
function handoffFixture(f: Awaited<ReturnType<typeof fixture>>) {
  let prestaged = false
  let claimed = false
  let verified = true
  let registered = false
  let sid = ''
  const response = (body: Record<string, unknown>, status = 200) => Response.json(body,
    { status, headers: { 'cache-control': 'no-store' } })
  const claim = vi.fn(async (r: Request) => {
    expect(r.headers.get('cf-access-jwt-assertion')).toBe(accessHeaders['cf-access-jwt-assertion'])
    expect(r.headers.get('cookie')).toBeNull()
    expect(r.redirect).toBe('error')
    expect(r.method).toBe('POST')
    const input = await r.json() as { context?: { owner?: string; origin?: string; session_id?: string } }
    if (!verified) return response({ status: 'denied' }, 403)
    if (r.url === 'https://vault-candidate-handoff.internal/v1/check-owner') {
      expect(input).toEqual({})
      return response({ status: 'owner-verified' })
    }
    expect(r.url).toBe('https://vault-candidate-handoff.internal/v1/claim-candidate')
    if (!prestaged || claimed) return response({ status: 'denied' }, 403)
    expect(input.context).toEqual({ owner: ownerID, origin, session_id: expect.any(String) })
    // Model the separately trusted private role, not a browser authorization action.
    claimed = true
    sid = input.context!.session_id!
    return response({ status: 'candidate-staged', enrollment_id: attempt })
  })
  const enrollment = vi.fn(async (r: Request) => {
    expect(r.method).toBe('POST')
    expect(r.headers.get('cf-access-jwt-assertion')).toBeNull()
    expect(r.headers.get('cookie')).toBeNull()
    const input = await r.json() as { context: { owner: string; origin: string; session_id: string }; id: string }
    if (!claimed || input.id !== attempt) return response({ status: 'denied' }, 403)
    expect(input.context).toEqual({ owner: ownerID, origin, session_id: sid })
    if (r.url === 'https://vault-enrollment.internal/v1/options') return response({
      challenge: fixtureNonce, rp: {id: 'hive.example', name: 'HIVE vault export'}, user: {id: fixtureNonce, name: 'Vault owner', displayName: ''},
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      timeout: 90000, attestation: 'none', pubKeyCredParams: [{type: 'public-key', alg: -7},{type:'public-key',alg:-257}],
    })
    if (r.url === 'https://vault-enrollment.internal/v1/register') {
      registered = true
      return response({ challenge: fixtureNonce, rpId: 'hive.example', userVerification: 'required', timeout: 60000,
        allowCredentials: [{type:'public-key',id:fixtureNonce}] })
    }
    expect(r.url).toBe('https://vault-enrollment.internal/v1/confirm-candidate')
    if (!registered) return response({ status: 'denied' }, 403)
    return response({ status: 'public-credential-proposed', fingerprint: 'c'.repeat(64) })
  })
  const legacy = vi.fn(() => response({status: 'denied'},403))
  Object.assign(f.env, {
    HIVE_VAULT_ENTRY_ORIGIN: origin, HIVE_VAULT_CANDIDATE_PAGE_ENABLED: 'true',
    HIVE_VAULT_CANDIDATE_HANDOFF_ENABLED: 'true', VAULT_CANDIDATE_OWNER_CLAIM: {fetch: claim},
    VAULT_CANDIDATE_GATEWAY: {fetch: enrollment}, VAULT_CANDIDATE_INVITATION_GATEWAY: {fetch: legacy},
    HIVE_VAULT_IDENTITY_PAGE_ENABLED: 'true', HIVE_VAULT_IDENTITY_PUBLIC_CLIENT_ID: 'fixture-identity-app',
    HIVE_VAULT_IDENTITY_CONTINUATION_SECRET: 'fixture-distinct-identity-continuation-secret',
    VAULT_IDENTITY_GATEWAY: {fetch: legacy}, VAULT_REVIEW_IDENTITY_INTAKE: {fetch: legacy},
    VAULT_REVIEW_OWNER_BINDING: {fetch: legacy},
  })
  return { claim, enrollment, legacy, prestage: () => { prestaged=true }, revokeAccess: () => { verified=false },
    page: () => f.send(origin + '/vault-enrollment', undefined, {headers: navigationHeaders}),
    post: (op: string, body: Record<string, unknown>) => f.send(entryBase + op, body, {headers: accessHeaders}) }
}

test('candidate-only bootstrap works without Vault readiness or demand, with independent Access and one-use prestage', async () => {
  const f = await fixture({ disabled: true, receipts:true })
  const h = handoffFixture(f)
  const page = await h.page()
  expect(page.status).toBe(200)
  expect(await page.text()).not.toContain('id="invite"')
  expect((await h.post('options', {})).status).toBe(403)
  expect(h.enrollment).not.toHaveBeenCalled()
  expect((await h.post('register', {id:attempt,response:{}})).status).toBe(403)
  h.prestage()
  const options = await h.post('options', {})
  expect(options.status).toBe(200)
  expect(await options.json()).toMatchObject({ enrollment_id: attempt, options: {authenticatorSelection:{userVerification:'required'}} })
  expect((await h.post('options', {})).status).toBe(403)
  const registered = await h.post('register', {id:attempt,response:{fixture:'registration'}})
  expect(registered.status).toBe(200)
  expect(await registered.json()).toMatchObject({options:{userVerification:'required'}})
  const final = await h.post('confirm-candidate', {id:attempt,response:{fixture:'signature'}})
  expect(final.status).toBe(200)
  expect(await final.json()).toEqual({status:'public-credential-proposed',fingerprint:'c'.repeat(64)})
  expect(final.headers.get('set-cookie')).toBeNull()
  expect(f.sage).not.toHaveBeenCalled()
  expect(f.evidence).not.toHaveBeenCalled()
  expect(f.download).not.toHaveBeenCalled()
  expect(h.legacy).not.toHaveBeenCalled()
})

test('candidate bootstrap denies absent/expired owner identity, Access, and arbitrary or noncanonical routes', async () => {
  for (const settings of [{noGrant:true},{stale:true},{wrongOwner:true}]) {
    const f = await fixture(settings)
    const h = handoffFixture(f)
    expect((await h.page()).status).toBe(401)
    expect(h.claim).not.toHaveBeenCalled()
    expect(f.sage).not.toHaveBeenCalled()
  }
  const f = await fixture()
  const h = handoffFixture(f)
  f.env.HIVE_VAULT_ENTRY_OWNER_ID = '987654'
  expect((await h.page()).status).toBe(401)
  expect(h.claim).not.toHaveBeenCalled()
  f.env.HIVE_VAULT_ENTRY_OWNER_ID = ownerID
  for (const flag of ['false', 'malformed']) {
    f.env.HIVE_VAULT_CANDIDATE_HANDOFF_ENABLED = flag
    expect((await h.page()).status).toBe(503)
  }
  f.env.HIVE_VAULT_CANDIDATE_HANDOFF_ENABLED = 'true'
  f.env.HIVE_VAULT_CANDIDATE_PAGE_ENABLED = 'false'
  expect((await h.page()).status).toBe(503)
  f.env.HIVE_VAULT_CANDIDATE_PAGE_ENABLED = 'true'
  const bound = f.env.VAULT_CANDIDATE_OWNER_CLAIM
  f.env.VAULT_CANDIDATE_OWNER_CLAIM = undefined
  expect((await h.page()).status).toBe(503)
  f.env.VAULT_CANDIDATE_OWNER_CLAIM = bound
  expect((await f.send(origin + '/vault-enrollment', undefined, {headers:navigationHeaders,anonymous:true})).status).toBe(401)
  expect((await f.send(origin + '/vault-enrollment', undefined, {headers:{...navigationHeaders,'cf-access-jwt-assertion':''}})).status).toBe(403)
  expect((await h.post('options?unexpected=1', {})).status).toBe(401)
  expect((await h.post('options', {invite:fixtureNonce})).status).toBe(403)
  for (const path of ['prestage','administrator','%6fptions','confirm-candidate/']) {
    expect((await h.post(path, {})).status).toBe(404)
  }
  expect((await f.send(entryBase + 'options', {}, {headers:{...accessHeaders,origin:'https://other.example'}})).status).toBe(401)
  expect(h.claim).not.toHaveBeenCalled()
  h.revokeAccess()
  expect((await h.page()).status).toBe(403)
  expect((await h.post('options', {})).status).toBe(403)
  expect(h.enrollment).not.toHaveBeenCalled()
  expect(f.sage).not.toHaveBeenCalled()
})

test('legacy invite, identity and file review maintain exact Vault readiness and demand gating', async () => {
  const f = await fixture({ receipts: true })
  const h = handoffFixture(f)
  expect((await f.send(origin+'/vault-identity', undefined, {headers:navigationHeaders})).status).toBe(503)
  // Valid identity configuration, still no runtime receipt; no candidate capability leaks.
  f.env.HIVE_VAULT_IDENTITY_PUBLIC_CLIENT_ID = 'fixture_identity_app'
  expect((await f.send(origin+'/vault-identity', undefined, {headers:navigationHeaders})).status).toBe(401)
  expect((await f.release()).status).toBe(401)
  expect((await f.send(origin+'/api/v1/vault-approvals/review',{review_id:review},{headers:accessHeaders})).status).toBe(401)
  expect(h.legacy).not.toHaveBeenCalled()
  expect(f.evidence).not.toHaveBeenCalled()
  f.env.HIVE_VAULT_CANDIDATE_HANDOFF_ENABLED = undefined
  expect((await h.page()).status).toBe(401)
  expect((await f.send(entryBase+'options',{invite:fixtureNonce})).status).toBe(401)
  expect(h.claim).not.toHaveBeenCalled()
  expect(f.sage).not.toHaveBeenCalled()
  expect((await f.authorize()).status).toBe(200)
  expect((await f.prepare()).status).toBe(202)
  f.ready()
  expect((await h.page()).status).toBe(200)
  expect(f.sage.mock.calls.some(([r]) => r.url.endsWith('/demand') && r.method==='POST')).toBe(true)
  f.denyDemand()
  expect((await h.page()).status).toBe(401)
  expect((await f.send(origin+'/vault-identity', undefined, {headers:navigationHeaders})).status).toBe(401)
  expect((await f.release()).status).toBe(401)
  expect(h.enrollment).not.toHaveBeenCalled()
})
