// This state stays in the existing private SQLite Durable Object namespace.
// No extra cookies, browser storage, owner credentials or file data.
import { boundedJson, canonical, exact, hex32, jsonResult, record, valid } from './vault-approval-protocol'
import type { SessionPayload } from './security'
export const vaultLoginStateOrigin = 'https://hive-vault-login-state.internal'
const hashPattern=/^[0-9a-f]{64}$/
const prefix='vault-login-owner-v1:'
type Op='authorize'|'claim'|'settle'|'read'
type State={id:string; effectiveId:string; phase:'authorized'|'claimed'|'settled'; expires:number}
export interface VaultLoginStateEnv {
  HIVE_VAULT_LOGIN_OWNER_ENABLED?: string
  HIVE_SESSION_CUSTODY_ENABLED?: string
  HIVE_POWER_CUSTODY_ENABLED?: string
  LOGIN_RATE_LIMITER?: DurableObjectNamespace
}
const deny=()=>jsonResult(403,{ok:false})
export function selectedLoginOwner(env: VaultLoginStateEnv) {
  return env.HIVE_VAULT_LOGIN_OWNER_ENABLED==='true'
}
export function loginOwnerSession(env: VaultLoginStateEnv, session:SessionPayload|null, now=Math.floor(Date.now()/1000)):session is SessionPayload {
  return selectedLoginOwner(env)&&env.HIVE_SESSION_CUSTODY_ENABLED==='true'&&env.HIVE_POWER_CUSTODY_ENABLED==='true'
    &&!!env.LOGIN_RATE_LIMITER&&!!session&&session.browser_fixture_operator===true
    &&session.iat<=now&&now<session.iat+300&&now<session.exp&&now<session.idle_exp
}
async function sidHash(sid:string) {
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(prefix+sid))
  return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')
}
export async function loginState(env:VaultLoginStateEnv,session:SessionPayload,op:Op,id?:string,effectiveId?:string):Promise<State|null> {
  if(!loginOwnerSession(env,session))return null
  try {
    const hash=await sidHash(session.sid), ns=env.LOGIN_RATE_LIMITER!
    const expires=Math.min(session.iat+300,session.exp,session.idle_exp)
    const input={hash,expires,...(id?{id}:{}),...(effectiveId?{effectiveId}:{})}
    const response=await ns.get(ns.idFromName(prefix+hash)).fetch(new Request(vaultLoginStateOrigin+'/'+op,{
      method:'POST',headers:{'content-type':'application/json'},body:canonical(input),redirect:'manual',signal:AbortSignal.timeout(3000)
    }))
    if(response.status!==200||response.headers.has('location')||response.headers.get('cache-control')!=='no-store, max-age=0')return null
    const v=record(await boundedJson(response,512))
    if(!v||!exact(v,['id','effectiveId','phase','expires'])||!valid(hex32,v.id)||!valid(hex32,v.effectiveId)
      ||!['authorized','claimed','settled'].includes(String(v.phase))||typeof v.expires!=='number'||v.expires>expires||v.expires<=Math.floor(Date.now()/1000))return null
    return v as State
  }catch{return null}
}
// Fixed role paths and exact object ID prevent collisions with login/session custody.
export async function vaultLoginStateObject(request:Request, state:DurableObjectState,env:VaultLoginStateEnv):Promise<Response>{
  try {
    const url=new URL(request.url),op=url.pathname.slice(1) as Op,ns=env.LOGIN_RATE_LIMITER
    if(!selectedLoginOwner(env)||env.HIVE_SESSION_CUSTODY_ENABLED!=='true'||env.HIVE_POWER_CUSTODY_ENABLED!=='true'||!ns
      ||url.origin!==vaultLoginStateOrigin||url.search||request.method!=='POST'||!['authorize','claim','settle','read'].includes(op))return deny()
    const input=record(await boundedJson(request,512))
    const fields=['hash','expires',...(op==='read'?[]:['id']),...(op==='settle'?['effectiveId']:[])]
    if(!input||!exact(input,fields)||!valid(hashPattern,input.hash)||String(state.id)!==String(ns.idFromName(prefix+input.hash))
      ||op!=='read'&&!valid(hex32,input.id)||op==='settle'&&!valid(hex32,input.effectiveId)
      ||typeof input.expires!=='number'||!Number.isSafeInteger(input.expires))return deny()
    const expiry=input.expires as number
    const result=await state.storage.transaction(async txn=>{
      const now=Math.floor(Date.now()/1000)
      if(expiry<=now||expiry>now+300)return null
      const row=await txn.get<State>('vault-login-preparation-v1')
      if(op==='authorize') {
        // Never replace/restart an existing session attempt, even after uncertainty.
        if(row)return null
        const next:State={id:input.id as string,effectiveId:input.id as string,phase:'authorized',expires:expiry}
        await txn.put('vault-login-preparation-v1',next);return next
      }
      if(!row||row.expires<=now||row.expires>expiry)return null
      if(op==='read')return row
      if(op==='claim'&&row.phase==='authorized'&&row.id===input.id) {
        const next:State={...row,phase:'claimed'};await txn.put('vault-login-preparation-v1',next);return next
      }
      if(op==='settle'&&row.phase==='claimed'&&row.id===input.id) {
        const next:State={...row,phase:'settled',effectiveId:input.effectiveId as string}
        await txn.put('vault-login-preparation-v1',next);return next
      }
      return null
    })
    if(!result)return deny()
    // Only opaque, expired session attempt state; alarm clears this dedicated object.
    if(op==='authorize')await state.storage.setAlarm(result.expires*1000+300_000)
    return jsonResult(200,result)
  }catch{return deny()}
}
