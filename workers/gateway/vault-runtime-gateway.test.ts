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
