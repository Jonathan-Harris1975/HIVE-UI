import {
  boundedJson, browserIntent, canonical, exact, gatewayToSignerUrl, hex64, jsonResult,
  record, sec, sessionId, valid, validOrigin, type ApprovalBinding,
} from './vault-approval-protocol'

export interface VaultApprovalGatewayEnv {
  HIVE_VAULT_BROWSER_APPROVAL_ENABLED?: string
  HIVE_VAULT_APPROVAL_UI_ORIGIN?: string
  VAULT_BROWSER_APPROVAL_SIGNER?: ApprovalBinding
}

export interface CheckedGatewaySession {
  sid: string
  iat: number
  exp: number
  idle_exp: number
  browser_fixture_operator?: true
}

const browserPath = '/api/v1/vault-approvals/issue'
const recentUiSessionSeconds = 300

export async function issueVaultApproval(
  request: Request, env: VaultApprovalGatewayEnv, session: CheckedGatewaySession | null,
  now = Math.floor(Date.now() / 1000),
): Promise<Response> {
  const origin = env.HIVE_VAULT_APPROVAL_UI_ORIGIN
  if (env.HIVE_VAULT_BROWSER_APPROVAL_ENABLED !== 'true' || !env.VAULT_BROWSER_APPROVAL_SIGNER
    || !validOrigin(origin)) return jsonResult(503, { ok: false, code: 'vault_approval_unavailable' })
  const url = new URL(request.url)
  const mode = request.headers.get('sec-fetch-mode')
  if (request.method !== 'POST' || url.origin !== origin || url.pathname !== browserPath || url.search
    || request.headers.get('origin') !== origin || request.headers.get('sec-fetch-site') !== 'same-origin'
    || (mode !== 'cors' && mode !== 'same-origin') || request.headers.get('sec-fetch-dest') !== 'empty') {
    return jsonResult(403, { ok: false, code: 'vault_approval_denied' })
  }
  // The caller supplies a successfully verified HIVE cookie session, not
  // parsed browser data. This gate still does not establish owner identity.
  if (!session || !valid(sessionId, session.sid) || !sec(session.iat) || session.iat > now
    || now - session.iat > recentUiSessionSeconds || !sec(session.exp) || session.exp <= now
    || !sec(session.idle_exp) || session.idle_exp <= now) return jsonResult(401, { ok: false, code: 'vault_session_required' })

  let input
  try { input = browserIntent(await boundedJson(request, 1024)) } catch { /* static denial below */ }
  if (!input) return jsonResult(400, { ok: false, code: 'vault_approval_invalid' })
  try {
    const response = await env.VAULT_BROWSER_APPROVAL_SIGNER.fetch(new Request(gatewayToSignerUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: canonical({ ...input, origin, session_id: session.sid }),
      signal: AbortSignal.timeout(12_000),
    }))
    if (response.status !== 201) throw new Error('approval unavailable')
    const reply = record(await boundedJson(response, 3072))
    const proof = reply?.approval_proof
    if (!reply || !exact(reply, ['approval_proof', 'manifest_sha256'])
      || !valid(hex64, reply.manifest_sha256) || reply.manifest_sha256 !== input.manifest_sha256
      || !valid(/^[A-Za-z0-9_-]{1,400}\.[A-Za-z0-9_-]{1,1800}\.[A-Za-z0-9_-]{86}$/, proof)) {
      throw new Error('approval unavailable')
    }
    return jsonResult(201, { approval_proof: proof, manifest_sha256: input.manifest_sha256 })
  } catch {
    return jsonResult(403, { ok: false, code: 'vault_approval_denied' })
  }
}
