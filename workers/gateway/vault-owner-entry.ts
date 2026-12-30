import { boundedJson, canonical, exact, hex32, hex64, jsonResult, nonce, numericOwner, record, sec,
  sessionId, valid, validOrigin, type ApprovalBinding, type JsonRecord } from './vault-approval-protocol'
import type { CheckedGatewaySession } from './vault-approval-gateway'

export interface VaultOwnerEntryEnv {
  HIVE_VAULT_ENTRY_ORIGIN?: string
  HIVE_VAULT_ENTRY_OWNER_ID?: string
  HIVE_VAULT_CANDIDATE_PAGE_ENABLED?: string
  HIVE_VAULT_CANDIDATE_HANDOFF_ENABLED?: string
  VAULT_CANDIDATE_OWNER_CLAIM?: ApprovalBinding
  HIVE_VAULT_IDENTITY_PAGE_ENABLED?: string
  HIVE_VAULT_IDENTITY_PUBLIC_CLIENT_ID?: string
  VAULT_CANDIDATE_GATEWAY?: ApprovalBinding
  VAULT_CANDIDATE_INVITATION_GATEWAY?: ApprovalBinding
  VAULT_REVIEW_OWNER_BINDING?: ApprovalBinding
  VAULT_IDENTITY_GATEWAY?: ApprovalBinding
  VAULT_REVIEW_IDENTITY_INTAKE?: ApprovalBinding
}
export interface VaultContinuation {
  secret: string
  read(req: Request, name: string): string | null | undefined
  seal(value: string, secret: string, purpose: string): Promise<string>
  open(value: string | null | undefined, secret: string, purpose: string): Promise<string | null>
  equal(a: string, b: string): Promise<boolean> | boolean
}

const candidatePage = '/vault-enrollment'
const identityPage = '/vault-identity'
const callback = '/vault-identity/callback'
const cleanReturn = '/vault-identity/return'
const candidatePrefix = '/api/v1/vault-enrollment/'
const identityPrefix = '/api/v1/vault-identity/'
const codePattern = /^[A-Za-z0-9]{12,256}$/
const clientIdPattern = /^[A-Za-z0-9_]{8,128}$/
const cookieName = '__Host-hive_vault_identity_v1'
const labels = new Map<string, string>([
  [candidatePage,'candidate'], [identityPage,'identity'], [callback,'callback'], [cleanReturn,'identity-return'],
  [candidatePrefix+'options','options'], [candidatePrefix+'register','register'], [candidatePrefix+'confirm-candidate','confirm-candidate'],
  [identityPrefix+'start','start'],[identityPrefix+'finish','finish'],
])

// Reserve paths even when disabled, malformed, or encoded. Never proxy a
// candidate/OAuth operation through ordinary HIVE login, PR auth or Chat.
export function ownerEntryReserved(path: string) {
  const decoded = path.replace(/%2f/ig, '/')
  let clean = decoded
  try { clean = decodeURIComponent(decoded) } catch { /* still reserve known namespace */ }
  return /^\/(?:api\/v1\/)?vault-(?:enrollment|identity)(?:[/%]|$)/i.test(clean.replace(/\/{2,}/g, '/'))
    || /^\/(?:api\/v1\/)?vault-(?:enrollment|identity)(?:[/%]|$)/i.test(decoded)
}
function config(env: VaultOwnerEntryEnv, kind: 'candidate' | 'identity', continuity?: VaultContinuation) {
  if (!validOrigin(env.HIVE_VAULT_ENTRY_ORIGIN) || !valid(numericOwner,env.HIVE_VAULT_ENTRY_OWNER_ID)) return false
  if (kind === 'candidate') return env.HIVE_VAULT_CANDIDATE_PAGE_ENABLED === 'true' && !!env.VAULT_CANDIDATE_GATEWAY
    && (env.HIVE_VAULT_CANDIDATE_HANDOFF_ENABLED === 'true'
      ? !!env.VAULT_CANDIDATE_OWNER_CLAIM
      : env.HIVE_VAULT_CANDIDATE_HANDOFF_ENABLED === undefined && !!env.VAULT_CANDIDATE_INVITATION_GATEWAY)
  return env.HIVE_VAULT_IDENTITY_PAGE_ENABLED === 'true' && !!env.VAULT_IDENTITY_GATEWAY && !!env.VAULT_REVIEW_IDENTITY_INTAKE
    && !!env.VAULT_REVIEW_OWNER_BINDING && valid(clientIdPattern,env.HIVE_VAULT_IDENTITY_PUBLIC_CLIENT_ID) && !!continuity && continuity.secret.length >= 32
}
// Only these four canonical methods in explicit no-bearer mode may bootstrap
// the owner candidate before the Vault pair has an installed public credential.
// The entry handler still independently validates Access, context and one-use
// prestage at claim. No review, identity callback or legacy invite uses this.
function isCandidateApiOp(op: string | undefined, r: Request, origin: string): boolean {
  return !!op && ['options','register','confirm-candidate'].includes(op) && freshClick(r, origin)
}
export function candidateHandoffRequest(r: Request, env: VaultOwnerEntryEnv): boolean {
  const u = new URL(r.url)
  const op = labels.get(u.pathname)
  return env.HIVE_VAULT_CANDIDATE_HANDOFF_ENABLED === 'true' && config(env, 'candidate')
    && u.origin === env.HIVE_VAULT_ENTRY_ORIGIN && !u.search && !u.hash
    && (op === 'candidate'
      ? normalNav(r)
      : isCandidateApiOp(op, r, u.origin))
}

function active(s: CheckedGatewaySession | null, now: number): s is CheckedGatewaySession {
  return !!s && valid(sessionId,s.sid) && sec(s.iat) && s.iat <= now && s.iat + 300 > now
    && sec(s.exp) && s.exp > now && sec(s.idle_exp) && s.idle_exp > now
}
function freshClick(r: Request, origin: string) {
  const mode = r.headers.get('sec-fetch-mode')
  return r.method === 'POST' && r.headers.get('origin') === origin &&
    r.headers.get('sec-fetch-site') === 'same-origin' && r.headers.get('sec-fetch-dest') === 'empty'
    && (mode === 'same-origin' || mode === 'cors')
}
function normalNav(r: Request) {
  return r.method === 'GET' && r.headers.get('sec-fetch-mode') === 'navigate'
    && r.headers.get('sec-fetch-dest') === 'document' &&
    ['same-origin','none','cross-site'].includes(r.headers.get('sec-fetch-site') ?? '')
}
async function privateJson(binding: ApprovalBinding, url: string, body: JsonRecord, max = 16_384, ownerRequest?: Request, assertion?: string): Promise<JsonRecord> {
  const r = await binding.fetch(new Request(url,{
    method:'POST', headers:{'content-type':'application/json',
      ...(assertion ? {'cf-access-jwt-assertion':assertion} : {})},body:canonical(body),
    signal:ownerRequest ? AbortSignal.any([ownerRequest.signal,AbortSignal.timeout(4_000)]) : AbortSignal.timeout(10_000),redirect:'error',
  }))
  if (r.status !== 200 || r.headers.get('cache-control') !== 'no-store') throw Error('denied')
  const value = record(await boundedJson(r,max,false))
  if (!value) throw Error('denied')
  return value
}
function cookie(value: string, age: number) {
  if (!/^[A-Za-z0-9._-]{0,4096}$/.test(value)) throw Error('denied')
  return `${cookieName}=${value}; Path=/; Max-Age=${age}; Secure; HttpOnly; SameSite=Lax`
}
function withCookie(r: Response, value: string, age: number) {
  const h = new Headers(r.headers)
  h.set('set-cookie',cookie(value,age))
  h.set('referrer-policy','no-referrer')
  return new Response(r.body,{ status:r.status,headers:h })
}
function redirectClean(origin: string, value: string, age: number) {
  return withCookie(new Response(null,{ status:303,headers:{
    location:origin+cleanReturn,'cache-control':'no-store',
    'content-security-policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  }}),value,age)
}
const safeText = (r: JsonRecord, key: string, rule: RegExp) => valid(rule,r[key])

function creationOptions(r: JsonRecord, url: URL) {
  const rp=record(r.rp), user=record(r.user), settings=record(r.authenticatorSelection)
  if (!nonce(r.challenge) || rp?.id !== url.hostname || rp?.name !== 'HIVE vault export'
    || !nonce(user?.id) || user?.name !== 'Vault owner' || user?.displayName !== '' ||
    settings?.userVerification !== 'required' || settings.residentKey !== 'required' ||
    r.attestation !== 'none' || r.timeout !== 90_000 || !Array.isArray(r.pubKeyCredParams) ||
    r.pubKeyCredParams.length !== 2 || r.pubKeyCredParams.some((v,i) => {
      const k=record(v); return !k || !exact(k,['alg','type']) || k.type !== 'public-key' || k.alg !== [-7,-257][i]
    })) throw Error('denied')
  // Project only the options necessary on the owner device.
  return { challenge:r.challenge,rp:{id:rp.id,name:rp.name},
    user:{id:user.id,name:user.name,displayName:'Vault owner'},
    authenticatorSelection:{residentKey:'required',userVerification:'required',requireResidentKey:true},attestation:r.attestation,
    timeout:r.timeout,pubKeyCredParams:r.pubKeyCredParams }
}
function assertionOptions(r: JsonRecord, url: URL) {
  if (!nonce(r.challenge) || r.rpId !== url.hostname || r.userVerification !== 'required' || r.timeout !== 60_000 ||
    !Array.isArray(r.allowCredentials) || r.allowCredentials.length !== 1) throw Error('denied')
  const key=record(r.allowCredentials[0])
  if (!key || !valid(/^[A-Za-z0-9_-]{16,1400}$/,key.id) || key.type !== 'public-key') throw Error('denied')
  return { challenge:r.challenge,rpId:r.rpId,userVerification:r.userVerification,timeout:r.timeout,
    allowCredentials:[{ type:'public-key',id:key.id }] }
}
function authorizeURL(value: unknown, origin: string, clientId: string) {
  if (typeof value !== 'string' || value.length > 2048) throw Error('denied')
  const target=new URL(value)
  if (target.origin !== 'https://github.com' || target.pathname !== '/login/oauth/authorize' || target.hash ||
    target.username || target.password || target.searchParams.size !== 6) throw Error('denied')
  const p=Object.fromEntries(target.searchParams.entries())
  if (!exact(p,['client_id','redirect_uri','scope','state','code_challenge','code_challenge_method']) ||
    p.client_id !== clientId || p.redirect_uri !== origin+callback || p.scope !== 'read:user' ||
    !nonce(p.state) || !nonce(p.code_challenge) || p.code_challenge_method !== 'S256') throw Error('denied')
  return { url:target.href,state:p.state }
}

export async function vaultOwnerEntry(
  r: Request, env: VaultOwnerEntryEnv, session: CheckedGatewaySession | null, continuity: VaultContinuation | undefined,
  now=Math.floor(Date.now()/1000),
): Promise<Response> {
  const u=new URL(r.url), op=labels.get(u.pathname)
  if (!op) return jsonResult(404,{status:'denied'})
  const candidate = ['candidate','options','register','confirm-candidate'].includes(op)
  const origin = env.HIVE_VAULT_ENTRY_ORIGIN ?? ''
  const owner = env.HIVE_VAULT_ENTRY_OWNER_ID ?? ''
  if (u.origin !== origin || u.hash || !config(env,candidate?'candidate':'identity',continuity)) return jsonResult(503,{status:'unavailable'})
  if (op === 'callback') {
    // HIVE's Strict owner cookie is unavailable during the cross-site
    // top-level return. The Lax state cookie proves continuity, not identity.
    if (!continuity || !normalNav(r) || r.headers.get('sec-fetch-site') !== 'cross-site' ||
      u.search.length > 700 || u.searchParams.size !== 2 || !u.searchParams.has('state') || !u.searchParams.has('code')) return redirectClean(origin,'',0)
    try {
      const incoming=u.searchParams.get('state'), code=u.searchParams.get('code')
      const stateCookie=continuity.read(r,cookieName)
      if (!nonce(incoming) || !valid(codePattern,code) || !stateCookie || !stateCookie.startsWith('s.') ||
        !(await continuity.equal(stateCookie,'s.'+incoming))) return redirectClean(origin,'',0)
      const sealed=await continuity.seal(JSON.stringify({ code,state:incoming,received:now }),continuity.secret,'HIVE-vault-identity-callback-v1')
      return redirectClean(origin,'c.'+sealed,60)
    } catch { return redirectClean(origin,'',0) }
  }
  if (op === 'identity-return') {
    // The Strict auth cookie may also be absent during the redirect chain.
    // Show only a static private-purpose continuation page. The actual
    // exchange is a distinct same-origin signed POST from the settled page.
    if (u.search || !normalNav(r)) return jsonResult(403,{status:'denied'})
    const resumed = !!continuity?.read(r,cookieName)?.startsWith('c.')
    return page('identity',resumed)
  }
  if (u.search || !active(session,now)) return jsonResult(401,{status:'signed_session_required'})
  const navigation=op === 'candidate' || op === 'identity'
  if (navigation ? !normalNav(r) : !freshClick(r,origin)) return jsonResult(403,{status:'denied'})
  const handoff=candidate && env.HIVE_VAULT_CANDIDATE_HANDOFF_ENABLED === 'true'
  const claim=env.VAULT_CANDIDATE_OWNER_CLAIM
  const assertion=handoff ? r.headers.get('cf-access-jwt-assertion') ?? '' : ''
  const candidateHandoffHost='https://vault-candidate-handoff.internal'
  try {
    if (handoff) {
      if (!claim || !/^[A-Za-z0-9_-]{1,1200}\.[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{1,1200}$/.test(assertion)
        || r.signal.aborted) throw Error('denied')
      if (op !== 'options') {
        const checked=await privateJson(claim,candidateHandoffHost+'/v1/check-owner',{},512,r,assertion)
        if (!exact(checked,['status']) || checked.status !== 'owner-verified' || r.signal.aborted) throw Error('denied')
      }
    }
  } catch { return jsonResult(403,{status:'denied'}) }
  if (navigation) return page(op,false,handoff)
  const context={ owner,origin,session_id:session.sid }
  try {
    const body=record(await boundedJson(r,18_432))
    if (!body) throw Error('denied')
    if (candidate) {
      const binding=env.VAULT_CANDIDATE_GATEWAY, receptionist=env.VAULT_CANDIDATE_INVITATION_GATEWAY
      if (!binding) throw Error('denied')
      if (op === 'options') {
        let staged: JsonRecord
        if (handoff) {
          if (!claim || !exact(body,[]) || r.signal.aborted) throw Error('denied')
          staged=await privateJson(claim,candidateHandoffHost+'/v1/claim-candidate',{ context },1500,r,assertion)
          if (r.signal.aborted) throw Error('denied')
        } else {
          if (!receptionist || !exact(body,['invite']) || !nonce(body.invite)) throw Error('denied')
          staged=await privateJson(receptionist,'https://vault-candidate-staging.internal/v1/redeem-candidate-invitation',
            { context,invite:body.invite },1500)
        }
        if (!exact(staged,['status','enrollment_id']) || staged.status !== 'candidate-staged' || !valid(hex32,staged.enrollment_id)) throw Error('denied')
        const options=await privateJson(binding,'https://vault-enrollment.internal/v1/options',{ context,id:staged.enrollment_id },16_384,handoff?r:undefined)
        return jsonResult(200,{ enrollment_id:staged.enrollment_id,options:creationOptions(options,u) })
      }
      if (!exact(body,['id','response']) || !valid(hex32,body.id) || !record(body.response)) throw Error('denied')
      const output=await privateJson(binding,`https://vault-enrollment.internal/v1/${op}`,{ ...body,context },16_384,handoff?r:undefined)
      if (op === 'register') return jsonResult(200,{ options:assertionOptions(output,u) })
      if (!exact(output,['status','fingerprint']) || output.status !== 'public-credential-proposed' || !valid(hex64,output.fingerprint)) throw Error('denied')
      return jsonResult(200,{ status:'public-credential-proposed',fingerprint:output.fingerprint })
    }
    const id=env.VAULT_IDENTITY_GATEWAY, intake=env.VAULT_REVIEW_IDENTITY_INTAKE
    if (!continuity || !id || !intake || !env.VAULT_REVIEW_OWNER_BINDING) throw Error('denied')
    if (op === 'start') {
      if (!exact(body,['action','invite']) || body.action !== 'start-vault-identity' || !nonce(body.invite) ||
        !valid(clientIdPattern,env.HIVE_VAULT_IDENTITY_PUBLIC_CLIENT_ID)) throw Error('denied')
      const pending=await privateJson(env.VAULT_REVIEW_OWNER_BINDING,'https://vault-review-intake.internal/v1/bind-exact-review',
        { context,invite:body.invite },1500)
      if (!exact(pending,['status']) || pending.status !== 'review-bound') throw Error('denied')
      const start=await privateJson(id,'https://vault-identity.internal/v1/code-options',context,2600)
      if (!exact(start,['authorization_url'])) throw Error('denied')
      const target=authorizeURL(start.authorization_url,origin,env.HIVE_VAULT_IDENTITY_PUBLIC_CLIENT_ID)
      return withCookie(jsonResult(200,{ authorization_url:target.url }),'s.'+target.state,240)
    }
    if (op !== 'finish' || !exact(body,['action']) || body.action !== 'finish-vault-identity') throw Error('denied')
    const sealed=continuity.read(r,cookieName)
    if (!sealed?.startsWith('c.')) throw Error('denied')
    const value=record(JSON.parse(await continuity.open(sealed.slice(2),continuity.secret,'HIVE-vault-identity-callback-v1') ?? 'null'))
    if (!value || !exact(value,['code','state','received']) || !safeText(value,'code',codePattern) || !nonce(value.state)
      || !sec(value.received) || value.received > now || value.received + 60 <= now) throw Error('denied')
    const identity=await privateJson(id,'https://vault-identity.internal/v1/code-return',{ context,code:value.code,state:value.state },1500)
    if (!exact(identity,['status','identity_at','identity_ref','owner_id']) || identity.status !== 'identity-corroborated-only'
      || !sec(identity.identity_at) || identity.identity_at > now+10 || identity.identity_at < now-20
      || !valid(hex32,identity.identity_ref) || identity.owner_id !== owner) throw Error('denied')
    const reviewed=await privateJson(intake,'https://vault-review-intake.internal/v1/corroborated-vault-identity',{
      context,identity_ref:identity.identity_ref,identity_at:identity.identity_at,purpose:'vault-export-identity',
    },1500)
    if (!exact(reviewed,['status','review_id']) || reviewed.status !== 'identity-received' || !nonce(reviewed.review_id)) throw Error('denied')
    return withCookie(jsonResult(200,{status:'identity-corroborated-only',review_id:reviewed.review_id}),'',0)
  } catch {
    const denied=jsonResult(403,{status:'denied'})
    return op === 'finish' ? withCookie(denied,'',0) : denied
  }
}

function page(op: string, resumed: boolean, handoff=false) {
  const nonceScript=crypto.randomUUID().replaceAll('-','')
  const isCandidate=op === 'candidate'
  const title=isCandidate?'Propose a vault export passkey':'Verify GitHub identity for the vault'
  const content=isCandidate?candidateHtml(handoff):resumed?identityFinishHtml:identityStartHtml
  const script=isCandidate?candidateScript(handoff):identityScript
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>
<body><main><h1>${title}</h1>${content}</main><script nonce="${nonceScript}">${script}</script></body></html>`,{headers:{
    'content-type':'text/html; charset=utf-8','cache-control':'no-store, max-age=0','referrer-policy':'no-referrer',
    'x-frame-options':'DENY','x-content-type-options':'nosniff','cross-origin-resource-policy':'same-origin',
    'permissions-policy':isCandidate?'publickey-credentials-create=(self), publickey-credentials-get=(self)':'publickey-credentials-create=(), publickey-credentials-get=()',
    'content-security-policy':`default-src 'none'; script-src 'nonce-${nonceScript}'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
  }})
}
const candidateHtml=(handoff: boolean)=>`<p>Use your own device. This does not change your HIVE login or activate a key.</p>
<p id="status" role="status">${handoff?'Prepare the request your trusted vault administrator opened.':'Enter the one-time invitation from your trusted vault administrator.'}</p>
${handoff?'':'<label for="invite">Candidate invitation</label><input id="invite" type="password" autocomplete="off" maxlength="43" spellcheck="false">'}
<button id="prepare" disabled>Prepare passkey</button><button id="create" hidden>Create passkey</button>
<button id="prove" hidden>Verify the new passkey</button><p id="match" hidden>Confirm only this fingerprint to your trusted vault administrator:
<code id="fingerprint"></code></p>`
const identityStartHtml=`<p>GitHub confirms which account this is. It cannot approve any file.</p>
<label for="invite">Exact review invitation</label><input id="invite" type="password" autocomplete="off" maxlength="43" spellcheck="false">
<button id="identity" data-action="start">Continue to GitHub</button><p id="status" role="status"></p>`
const identityFinishHtml=`<p>GitHub returned. This has not approved any file.</p><button id="identity" data-action="finish">Confirm account</button>
<p id="status" role="status">Finish in the same signed HIVE session used to start.</p><p><a id="review" hidden>Review the exact file</a></p>`
const bridgeScript=`const e=(id)=>document.getElementById(id);
async function post(path,body){
 const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},credentials:'same-origin',cache:'no-store',redirect:'error',
  body:JSON.stringify(Object.fromEntries(Object.entries(body).sort(([a],[b])=>a<b?-1:a>b?1:0)))});
 if(!r.ok)throw Error('denied');return r.json()}`
const candidateScript=(handoff: boolean)=>bridgeScript+`
if(navigator.credentials&&globalThis.PublicKeyCredential&&
 typeof PublicKeyCredential.parseCreationOptionsFromJSON==='function'&&typeof PublicKeyCredential.parseRequestOptionsFromJSON==='function'){
 e('prepare').disabled=false;
}
let creation,proof,ref;
const done=(text)=>{e('status').textContent=text};
const fail=()=>{creation=null;proof=null;e('prepare').disabled=true;e('create').hidden=true;e('prove').hidden=true;
 done('Could not verify this candidate. Ask the trusted vault administrator to start a fresh request.')};
e('prepare').onclick=async()=>{e('prepare').disabled=true;try{
 ${handoff?`const staged=await post('/api/v1/vault-enrollment/options',{});`:`const invite=e('invite').value.trim();e('invite').value='';
 if(!/^[A-Za-z0-9_-]{43}$/.test(invite))throw Error('denied');
 const staged=await post('/api/v1/vault-enrollment/options',{invite});`} ref=staged.enrollment_id;
 if(!/^[a-f0-9]{32}$/.test(ref))throw Error('denied');
 creation=PublicKeyCredential.parseCreationOptionsFromJSON(staged.options);
 e('create').hidden=false;done('Create a new passkey using your device prompt.');
}catch{fail()}};
e('create').onclick=async()=>{e('create').hidden=true;try{
 const credential=await navigator.credentials.create({publicKey:creation}); creation=null;
 if(!credential||typeof credential.toJSON!=='function')throw Error('denied');
 proof=PublicKeyCredential.parseRequestOptionsFromJSON((await post('/api/v1/vault-enrollment/register',{id:ref,response:credential.toJSON()})).options);
 e('prove').hidden=false;done('Verify the new passkey using a second device prompt.');
}catch{fail()}};
e('prove').onclick=async()=>{e('prove').hidden=true;try{
 const credential=await navigator.credentials.get({publicKey:proof});proof=null;
 if(!credential||typeof credential.toJSON!=='function')throw Error('denied');
 const result=await post('/api/v1/vault-enrollment/confirm-candidate',{id:ref,response:credential.toJSON()});
 if(result.status!=='public-credential-proposed'||!/^[a-f0-9]{64}$/.test(result.fingerprint))throw Error('denied');
 e('fingerprint').textContent=result.fingerprint;e('match').hidden=false;
 done('Candidate proposed. No passkey is active until your trusted vault administrator installs the matching fingerprint.');
}catch{fail()}};
addEventListener('pagehide',()=>{creation=null;proof=null;ref=null;${handoff?'':"e('invite').value='';"}});
`
const identityScript=bridgeScript+`
const button=e('identity'),status=e('status');
button.onclick=async()=>{button.disabled=true;try {
 const action=button.dataset.action;
 if(action==='start'){
  const invitation=e('invite'); const invite=invitation.value.trim(); invitation.value='';
  if(!/^[A-Za-z0-9_-]{43}$/.test(invite))throw Error('denied');
  const begun=await post('/api/v1/vault-identity/start',{action:'start-vault-identity',invite});
  const go=new URL(begun.authorization_url);
  if(go.origin!=='https://github.com'||go.pathname!=='/login/oauth/authorize')throw Error('denied');
  location.assign(go.href);return;
 }
 const result=await post('/api/v1/vault-identity/finish',{action:'finish-vault-identity'});
 if(result.status!=='identity-corroborated-only'||!/^[A-Za-z0-9_-]{43}$/.test(result.review_id))throw Error('denied');
 const review=e('review'); review.href='/vault-approval#'+result.review_id; review.hidden=false;
 status.textContent='GitHub identity confirmed. No file has been approved.';
}catch{ status.textContent='Could not confirm identity. Return to the vault and start a fresh request.' }};
`
