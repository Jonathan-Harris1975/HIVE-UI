import { openGitHubOwnerGrant, sealGitHubOwnerGrant, secureStringEqual, type SessionPayload } from './security'
export interface GithubOwnerVaultEnv {
  HIVE_GITHUB_OWNER_SAGE_ENABLED?: string
  HIVE_GITHUB_OWNER_GRANT_CUSTODY?: DurableObjectNamespace
  HIVE_GITHUB_OWNER_GRANT_CUSTODY_TOKEN?: string
  HIVE_SAGE_OWNER_DECISION?: Fetcher
  HIVE_GITHUB_OWNER_DECISION_CALLER_TOKEN?: string
  HIVE_GITHUB_OWNER_GRANT_TRANSPORT_SECRET?: string
  HIVE_GITHUB_OWNER_LOGIN?: string
  HIVE_ADMIN_TOKEN?: string
  HIVE_UI_ACCESS_KEY?: string
  HIVE_UI_SESSION_SECRET?: string
  HIVE_SAGE_INGRESS_TOKEN?: string
}
export const grantObjectName='hive-github-owner-grant-v1'
export const grantOrigin='https://hive-github-owner-grant.internal'
const entry='owner-grant-v1', tombstone='owner-grant-migration-v1', maxAge=30*86400000, tokenPattern=/^[A-Za-z0-9_-]{43,128}$/
const hex=/^[a-f0-9]{64}$/
type Row={sealed:string,scope_digest:string,expires_at:number}
export type OwnerContext={actor:string,session_digest:string,grant_digest:string,grant_expires_at:number}
export function ownerVaultSelected(env:GithubOwnerVaultEnv){return env.HIVE_GITHUB_OWNER_SAGE_ENABLED!==undefined
  &&env.HIVE_GITHUB_OWNER_SAGE_ENABLED!==''&&env.HIVE_GITHUB_OWNER_SAGE_ENABLED!=='false'}
export function ownerVaultConfigured(env:GithubOwnerVaultEnv){const a=env.HIVE_GITHUB_OWNER_GRANT_CUSTODY_TOKEN??'',
  b=env.HIVE_GITHUB_OWNER_DECISION_CALLER_TOKEN??'',t=env.HIVE_GITHUB_OWNER_GRANT_TRANSPORT_SECRET??'';
  return env.HIVE_GITHUB_OWNER_SAGE_ENABLED==='true'&&!!env.HIVE_GITHUB_OWNER_GRANT_CUSTODY&&!!env.HIVE_SAGE_OWNER_DECISION
  &&env.HIVE_GITHUB_OWNER_LOGIN==='Jonathan-Harris1975'&&tokenPattern.test(a)&&tokenPattern.test(b)
  &&tokenPattern.test(t)&&new Set([a,b,t]).size===3&&![env.HIVE_ADMIN_TOKEN,env.HIVE_UI_ACCESS_KEY,
  env.HIVE_UI_SESSION_SECRET,env.HIVE_SAGE_INGRESS_TOKEN].some(k=>k===a||k===b||k===t)}
const te=new TextEncoder()
async function hmac(key:string,value:string){const k=await crypto.subtle.importKey('raw',te.encode(key),
  {name:'HMAC',hash:'SHA-256'},false,['sign']);return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC',
  k,te.encode(value))),b=>b.toString(16).padStart(2,'0')).join('')}
function validRow(v:unknown):v is Row {if(!v||typeof v!=='object')return false;const r=v as Row;
  return Object.keys(v).length===3&&typeof r.sealed==='string'&&r.sealed.length>16&&r.sealed.length<=8192
  &&hex.test(r.scope_digest)&&Number.isSafeInteger(r.expires_at)&&r.expires_at>Date.now()&&r.expires_at<=Date.now()+maxAge}
async function callVault(env:GithubOwnerVaultEnv,action:string,body:object){if(!ownerVaultConfigured(env))throw new Error('owner grant unavailable');
  const ns=env.HIVE_GITHUB_OWNER_GRANT_CUSTODY!;const response=await ns.get(ns.idFromName(grantObjectName)).fetch(grantOrigin+'/'+action,
  {method:'POST',headers:{authorization:'Bearer '+env.HIVE_GITHUB_OWNER_GRANT_CUSTODY_TOKEN,'content-type':'application/json'},
  body:JSON.stringify(body),redirect:'manual',signal:AbortSignal.timeout(3000)});if(response.status!==200)throw new Error('owner grant unavailable');
  return response.json()}
function live(session:SessionPayload){const now=Math.floor(Date.now()/1000);return session.exp>now&&session.idle_exp>now}
export async function storeOwnerGrant(env:GithubOwnerVaultEnv,scope:string,session:SessionPayload,
  token:string,migration=false){if(!live(session)||!scope||!token)throw new Error('owner grant unavailable');
  const scope_digest=await hmac(env.HIVE_GITHUB_OWNER_GRANT_CUSTODY_TOKEN!,scope);const row:Row={sealed:await sealGitHubOwnerGrant(token,
  scope),scope_digest,expires_at:Date.now()+maxAge};const receipt=await callVault(env,migration?'migrate':'put',
  row) as {ok?:unknown};if(receipt?.ok!==true)throw new Error('owner grant unavailable')}
export async function readOwnerGrant(env:GithubOwnerVaultEnv,scope:string,session:SessionPayload){if(!live(session)
  ||!scope)return null;const scope_digest=await hmac(env.HIVE_GITHUB_OWNER_GRANT_CUSTODY_TOKEN!,
  scope);const result=await callVault(env,'read',{scope_digest}) as {row?:unknown};if(!result?.row)return null;
  if(!validRow(result.row)||result.row.scope_digest!==scope_digest)throw new Error('owner grant unavailable');
  const token=await openGitHubOwnerGrant(result.row.sealed,scope);if(!token)return null;const key=env.HIVE_GITHUB_OWNER_DECISION_CALLER_TOKEN!;
  const context:OwnerContext={actor:env.HIVE_GITHUB_OWNER_LOGIN!,session_digest:await hmac(key,'hive-owner-session-v1:'+session.sid),
  grant_digest:await hmac(key,'hive-owner-grant-v1:'+token),grant_expires_at:Math.min(result.row.expires_at,
  session.exp*1000,session.idle_exp*1000)};return{token,context}}
export async function ownerGrantMigrationAllowed(env:GithubOwnerVaultEnv,scope:string,session:SessionPayload){if(!live(session)
  ||!scope)return false;const r=await callVault(env,'migration-status',{scope_digest:await hmac(env.HIVE_GITHUB_OWNER_GRANT_CUSTODY_TOKEN!,
  scope)}) as {allowed?:unknown};return r?.allowed===true}
export async function revokeOwnerGrant(env:GithubOwnerVaultEnv,scope:string,session:SessionPayload){if(!live(session)
  ||!scope)throw new Error('owner grant unavailable');const r=await callVault(env,'delete',{scope_digest:await hmac(env.HIVE_GITHUB_OWNER_GRANT_CUSTODY_TOKEN!,
  scope)}) as {ok?:unknown};if(r?.ok!==true)throw new Error('owner grant unavailable')}
/** Existing migrated SQLite class, exact dedicated object identity and host; no browser access. */
export async function ownerGrantObject(request:Request,state:DurableObjectState,env:GithubOwnerVaultEnv){const u=new URL(request.url),
  ns=env.HIVE_GITHUB_OWNER_GRANT_CUSTODY;if(!ownerVaultConfigured(env)||!ns||state.id.toString()!==ns.idFromName(grantObjectName).toString()
  ||u.origin!==grantOrigin||u.search||u.hash||request.method!=='POST'||!await secureStringEqual(request.headers.get('authorization')??'',
  'Bearer '+env.HIVE_GITHUB_OWNER_GRANT_CUSTODY_TOKEN))return new Response(null,{status:404});try{const raw=await request.text();
  if(raw.length>10000)return new Response(null,{status:400});const v=JSON.parse(raw);if((u.pathname==='/put'
  ||u.pathname==='/migrate')&&validRow(v)){const ok=await state.storage.transaction(async tx=>{if(u.pathname==='/migrate'
  &&await tx.get(tombstone))return false;await tx.put(entry,v);await tx.put(tombstone,true);return true});
  return Response.json({ok})}if(!v||Object.keys(v).length!==1||!hex.test(v.scope_digest))return new Response(null,
  {status:400});if(u.pathname==='/migration-status')return Response.json({allowed:!(await state.storage.get(tombstone))});
  if(u.pathname==='/read'){const r=await state.storage.get<Row>(entry);return Response.json({row:validRow(r)
  &&r.scope_digest===v.scope_digest?r:null})}if(u.pathname==='/delete'){await state.storage.transaction(async tx=>{const r=await tx.get<Row>(entry);
  if(r?.scope_digest===v.scope_digest)await tx.delete(entry);await tx.put(tombstone,true)});return Response.json({ok:true})}return new Response(null,
  {status:404})}catch{return new Response(null,{status:503})}}
async function sealForSage(secret:string,claim:unknown,context:OwnerContext,token:string){const key=await crypto.subtle.importKey('raw',
  await crypto.subtle.digest('SHA-256',te.encode('hive-owner-decision-transport-v1:'+secret)),{name:'AES-GCM'},
  false,['encrypt']);const iv=crypto.getRandomValues(new Uint8Array(12));const cipher=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',
  iv,additionalData:te.encode(JSON.stringify([claim,context]))},key,te.encode(token)));return btoa(String.fromCharCode(...iv,
  ...cipher))}
export async function submitOwnerDecision(env:GithubOwnerVaultEnv,claim:unknown,grant:{token:string,
  context:OwnerContext}){if(!ownerVaultConfigured(env)||grant.context.grant_expires_at<=Date.now())throw new Error('owner decision unavailable');
  const owner_grant_envelope=await sealForSage(env.HIVE_GITHUB_OWNER_GRANT_TRANSPORT_SECRET!,claim,
  grant.context,grant.token);return env.HIVE_SAGE_OWNER_DECISION!.fetch('https://hive-owner.sage.binding.internal/decision',
  {method:'POST',headers:{authorization:'Bearer '+env.HIVE_GITHUB_OWNER_DECISION_CALLER_TOKEN,'content-type':'application/json'},
  body:JSON.stringify({claim,context:grant.context,owner_grant_envelope}),redirect:'manual',signal:AbortSignal.timeout(90000)})}

export async function claimMatchesDecision(claim:unknown,decision:Record<string,unknown>){if(!claim
  ||typeof claim!=='object'||Array.isArray(claim))return false;const x=claim as Record<string,unknown>;
  const keys=['repository','number','head_sha','base_sha','policy_version','snapshot_id','decision',
  'note_sha256','idempotency_key','claim_token'];if(Object.keys(x).length!==keys.length||!keys.every(k=>Object.hasOwn(x,
  k))||typeof decision.note!=='string'||typeof x.claim_token!=='string'||!/^[0-9a-f]{32}$/.test(x.claim_token))return false;
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',te.encode(decision.note.trim()))),
  b=>b.toString(16).padStart(2,'0')).join('');return x.repository===decision.repository&&x.number===decision.number
  &&x.head_sha===decision.expected_head_sha&&x.base_sha===decision.expected_base_sha&&x.policy_version===decision.expected_policy_version
  &&x.snapshot_id===decision.review_snapshot_id&&x.decision===decision.decision&&x.idempotency_key===decision.idempotency_key
  &&x.note_sha256===hash}
