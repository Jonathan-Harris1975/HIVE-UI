import {
  boundedJson, browserIntent, canonical, decodeBase64Url, encodeBase64Url, exact,
  gatewayToSignerUrl, evidenceConsumeUrl, hex32, hex64, intentAction, jsonResult, nonce,
  numericOwner, pinnedWord, proofMaxSeconds, proofType, record, sec, sessionId, valid, validOrigin,
  type ApprovalBinding, type BrowserApprovalIntent, type JsonRecord,
} from './vault-approval-protocol'

export interface VaultSignerEnv {
  VAULT_BROWSER_SIGNING_ENABLED?: string
  VAULT_LOGIN_OWNER_SIGNING_ENABLED?: string
  VAULT_APPROVAL_UI_ORIGIN?: string
  VAULT_APPROVAL_GITHUB_OWNER_ID?: string
  VAULT_APPROVAL_GITHUB_APP_ID?: string
  VAULT_APPROVAL_GITHUB_APP_SECRET?: string
  VAULT_APPROVAL_FORBIDDEN_PR_APP_ID?: string
  VAULT_APPROVAL_INSTANCE?: string
  VAULT_APPROVAL_ISSUER?: string
  VAULT_APPROVAL_AUDIENCE?: string
  VAULT_APPROVAL_KID?: string
  VAULT_APPROVAL_SIGNING_KEY_PKCS8?: string
  VAULT_BROWSER_APPROVAL_EVIDENCE?: ApprovalBinding
}

type BoundIntent = BrowserApprovalIntent & { origin: string; session_id: string }

type Config = {
  origin: string; owner: string; appId: string; appSecret: string
  instance: string; issuer: string; audience: string; kid: string; signingKey: string
  evidence: ApprovalBinding
  loginOnly: boolean
}

const githubCredential = /^[A-Za-z0-9_]{12,256}$/
const githubOAuthToken = /^gho_[A-Za-z0-9]{24,250}$/
const evidenceKeys = [
  'challenge', 'confirmation', 'manifest_sha256', 'origin', 'session_id', 'approval_session_nonce',
  'issuer', 'owner_id', 'identity_at', 'authenticated_at', 'presented_at', 'instance', 'grant', 'object_id', 'sha256', 'size_bytes',
  'manifest_issued_at', 'manifest_expires_at', 'approval_oauth_token',
] as const

function config(env: VaultSignerEnv): Config | undefined {
  const {
    VAULT_APPROVAL_UI_ORIGIN: origin, VAULT_APPROVAL_GITHUB_OWNER_ID: owner,
    VAULT_APPROVAL_GITHUB_APP_ID: appId, VAULT_APPROVAL_GITHUB_APP_SECRET: appSecret,
    VAULT_APPROVAL_FORBIDDEN_PR_APP_ID: prAppId, VAULT_APPROVAL_INSTANCE: instance,
    VAULT_APPROVAL_ISSUER: issuer, VAULT_APPROVAL_AUDIENCE: audience, VAULT_APPROVAL_KID: kid,
    VAULT_APPROVAL_SIGNING_KEY_PKCS8: signingKey, VAULT_BROWSER_APPROVAL_EVIDENCE: evidence,
  } = env
  const loginOnly=env.VAULT_LOGIN_OWNER_SIGNING_ENABLED==='true'
  if (![undefined,'false','true'].includes(env.VAULT_LOGIN_OWNER_SIGNING_ENABLED))return
  if (env.VAULT_BROWSER_SIGNING_ENABLED !== 'true' || !evidence || !validOrigin(origin) || !valid(numericOwner, owner)
    || !loginOnly && (!valid(githubCredential, appId) || !valid(githubCredential, appSecret) || !valid(githubCredential, prAppId) || appId===prAppId)
    || !valid(hex32, instance) || !valid(pinnedWord, issuer) || !valid(pinnedWord, audience)
    || issuer === audience || !valid(/^[A-Za-z0-9_-]{8,80}$/, kid) || !valid(/^[A-Za-z0-9_-]{50,160}$/, signingKey)) return
  return { origin, owner, appId:appId??'', appSecret:appSecret??'', instance, issuer, audience, kid, signingKey, evidence, loginOnly }
}

function boundIntent(raw: unknown, expectedOrigin: string): BoundIntent | undefined {
  const data = record(raw)
  if (!data || !exact(data, ['challenge', 'confirmation', 'manifest_sha256', 'origin', 'session_id'])
    || data.origin !== expectedOrigin || !valid(sessionId, data.session_id)) return
  const intent = browserIntent({ challenge: data.challenge, confirmation: data.confirmation, manifest_sha256: data.manifest_sha256 })
  return intent && { ...intent, origin: expectedOrigin, session_id: data.session_id }
}

function boundEvidence(raw: unknown, input: BoundIntent, c: Config, now: number) {
  const data = record(raw)
  if (!data || !exact(data, c.loginOnly?evidenceKeys.filter(k=>k!=='approval_oauth_token'):evidenceKeys) || data.challenge !== input.challenge || data.confirmation !== intentAction
    || data.manifest_sha256 !== input.manifest_sha256 || data.origin !== input.origin || data.session_id !== input.session_id
    || data.issuer !== (c.loginOnly?'hive-ui-owner-login':'dedicated-vault-github-oauth') || data.owner_id !== c.owner || !nonce(data.approval_session_nonce)
    || data.approval_session_nonce === input.challenge || data.instance !== c.instance || !valid(hex32, data.grant)
    || !valid(hex32, data.object_id) || !valid(hex64, data.sha256) || !sec(data.size_bytes) || data.size_bytes > 34603008
    || !sec(data.identity_at) || !sec(data.authenticated_at) || !sec(data.presented_at) || !sec(data.manifest_issued_at) || !sec(data.manifest_expires_at)
    || data.identity_at > data.presented_at || data.presented_at > data.authenticated_at || data.authenticated_at > now
    || now - data.identity_at >= proofMaxSeconds || now - data.authenticated_at >= proofMaxSeconds || data.manifest_issued_at > data.presented_at
    || now >= data.manifest_expires_at || data.manifest_expires_at - data.manifest_issued_at > 600
    || !c.loginOnly&&!valid(githubOAuthToken, data.approval_oauth_token)) return
  return {
    authenticatedAt: data.authenticated_at, identityAt: data.identity_at, manifestExpiresAt: data.manifest_expires_at, token: typeof data.approval_oauth_token==='string'?data.approval_oauth_token:'',
    nonce: data.approval_session_nonce, instance: c.instance, grant: data.grant, object_id: data.object_id,
    sha256: data.sha256, size_bytes: data.size_bytes, manifest_sha256: input.manifest_sha256,
  }
}

async function githubOwner(c: Config, token: string, identityAt: number, fetcher: typeof fetch): Promise<boolean> {
  // GitHub checks that this issued access token actually belongs to the
  // independently configured vault approval OAuth application. The old PR
  // token and, for example, a legitimate same-login wrong-app grant must fail.
  const response = await fetcher(`https://api.github.com/applications/${c.appId}/token`, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'authorization': `Basic ${btoa(`${c.appId}:${c.appSecret}`)}`,
      'accept': 'application/vnd.github+json',
      'accept-encoding': 'identity',
      'content-type': 'application/json',
      'user-agent': 'HIVE-Vault-Approval',
      'x-github-api-version': '2022-11-28',
    },
    body: JSON.stringify({ access_token: token }),
    signal: AbortSignal.timeout(4000),
  })
  if (response.status !== 200) return false
  const checked = record(await boundedJson(response, 16_384, false))
  const user = record(checked?.user)
  const app = record(checked?.app)
  const createdAt = checked?.created_at
  const providerUtc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/
  if (!valid(providerUtc, createdAt)) return false
  const issued = Math.floor(Date.parse(createdAt) / 1000)
  // Corroborate the broker's fresh step-up with GitHub's token issue time,
  // not a remembered token or a locally supplied "last used" timestamp.
  if (!sec(issued) || issued > identityAt || identityAt - issued > 30) return false
  return app?.client_id === c.appId && sec(user?.id) && String(user.id) === c.owner
    && Array.isArray(checked?.scopes) && checked.scopes.every((scope: unknown) => scope === 'read:user')
}

const textEncoder = new TextEncoder()

async function sign(claims: JsonRecord, c: Config): Promise<string> {
  const key = await crypto.subtle.importKey('pkcs8', decodeBase64Url(c.signingKey, 160), 'Ed25519', false, ['sign'])
  const header = encodeBase64Url(textEncoder.encode(canonical({ alg: 'EdDSA', kid: c.kid, typ: proofType })))
  const payload = encodeBase64Url(textEncoder.encode(canonical(claims)))
  const signingInput = `${header}.${payload}`
  const signature = await crypto.subtle.sign('Ed25519', key, textEncoder.encode(signingInput))
  return `${signingInput}.${encodeBase64Url(new Uint8Array(signature))}`
}

export async function issueInPrivateSigner(
  request: Request, env: VaultSignerEnv, fetcher: typeof fetch = fetch,
  clock: () => number = () => Math.floor(Date.now() / 1000),
): Promise<Response> {
  const c = config(env)
  if (!c || request.url !== gatewayToSignerUrl || request.method !== 'POST') {
    return jsonResult(503, { ok: false, code: 'vault_approval_unavailable' })
  }
  try {
    const input = boundIntent(await boundedJson(request, 1024), c.origin)
    if (!input) throw new Error('approval denied')
    // ONLY an isolated, authenticated evidence binding can look up and
    // atomically consume a prior, explicitly displayed per-file challenge.
    // The request supplies no identity, token, expiry, or file descriptor.
    const response = await c.evidence.fetch(new Request(evidenceConsumeUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: canonical(input),
      signal: AbortSignal.timeout(4000),
    }))
    if (response.status !== 200) throw new Error('approval denied')
    const sourceRecord = await boundedJson(response, 4096)
    const proof = boundEvidence(sourceRecord, input, c, clock())
    if (!proof || !c.loginOnly&&!(await githubOwner(c, proof.token, proof.identityAt, fetcher))) throw new Error('approval denied')

    const iat = clock()
    const exact = boundEvidence(sourceRecord, input, c, iat)
    if (!exact) throw new Error('approval denied')
    const exp = Math.min(iat + proofMaxSeconds, exact.manifestExpiresAt, exact.authenticatedAt + proofMaxSeconds, exact.identityAt + proofMaxSeconds)
    if (exp <= iat) throw new Error('approval denied')
    const approval = await sign({
      iss: c.issuer, aud: c.audience, sub: c.owner, iat, nbf: iat, exp, nonce: exact.nonce,
      instance: exact.instance, grant: exact.grant, object_id: exact.object_id, sha256: exact.sha256,
      size_bytes: exact.size_bytes, manifest_sha256: exact.manifest_sha256, action: 'export-ciphertext',
    }, c)
    const finished = clock()
    if (finished < iat || finished >= exp) throw new Error('approval denied')
    return jsonResult(201, { approval_proof: approval, manifest_sha256: input.manifest_sha256 })
  } catch {
    return jsonResult(403, { ok: false, code: 'vault_approval_denied' })
  }
}

// For a dedicated no-route Worker invoked by the HIVE-UI service binding only.
// No signer key, provider app secret or evidence binding in the gateway.
export default { fetch: (request: Request, env: VaultSignerEnv) => issueInPrivateSigner(request, env) }
