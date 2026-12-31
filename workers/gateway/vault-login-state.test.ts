import { expect, test, vi } from 'vitest'
import gateway from './index'
import { createSessionToken,sessionCookie } from './security'
import { canonical } from './vault-approval-protocol'
import { vaultLoginStateObject, vaultLoginStateOrigin } from './vault-login-state'
const origin='https://hive.example'
const secret='test-only-hive-login-secret'
const attempt='a'.repeat(32),coalesced='b'.repeat(32)
function namespace(env:Record<string,unknown>) {
  const rows=new Map<string,unknown>()
  const states=new Map<string,DurableObjectState>()
  let chain=Promise.resolve()
  const ns={
    idFromName:(name:string)=>({toString:()=>name}),
    get:(id:{toString:()=>string})=>{
      const key=id.toString()
      if(!states.has(key)){
        const storage={
          transaction:async (fn:(tx:unknown)=>Promise<unknown>)=>{
            const work=chain.then(()=>fn({get:async(k:string)=>rows.get(key+':'+k),put:async(k:string,v:unknown)=>{rows.set(key+':'+k,structuredClone(v))}}))
            chain=work.then(()=>{},()=>{});return work
          },setAlarm:async()=>{}
        }
        states.set(key,{id,storage} as unknown as DurableObjectState)
      }
      return {fetch:async(r:Request|string,init?:RequestInit)=>{
        const req=r instanceof Request?r:new Request(r,init)
        if(new URL(req.url).origin===vaultLoginStateOrigin)return vaultLoginStateObject(req,states.get(key)!,env)
        if(req.url==='https://hive-session-custody.internal/check')return Response.json({ok:true,scope:'ui-session-only',provider_pause_safe:false},{headers:{'cache-control':'no-store'}})
        throw Error('unexpected private path')
      }}
    }
  };return ns
}
async function fixture({legacy=false,stale=false,notCustodied=false}={}) {
  const clock=Math.floor(Date.now()/1000)
  const s=await createSessionToken(secret,3600,1800,false,false,stale?clock-301:clock,!legacy)
  const cookie=sessionCookie(s.token,3600).split(';')[0]
  let wake='starting',fail=false
  const sage=vi.fn(async(r:Request)=>{
    if(r.method==='POST'&&fail)throw Error('uncertain provider')
    const state=wake
    return Response.json({ok:state==='ready',state,requestId:coalesced,observedAt:new Date().toISOString(),reason:state==='ready'?'vault-pair-ready':'vault-provider-starting'},
      {status:state==='ready'?200:202,headers:{'cache-control':'no-store'}})
  })
  const env:Record<string,unknown>={HIVE_UI_SESSION_SECRET:secret,HIVE_VAULT_LOGIN_OWNER_ENABLED:'true',HIVE_VAULT_WAKE_ENABLED:'true',
    HIVE_VAULT_ENTRY_OWNER_ID:'123456',HIVE_SESSION_CUSTODY_ENABLED:'true',HIVE_POWER_CUSTODY_ENABLED:'true',
    HIVE_SESSION_CUSTODY_TOKEN:'c'.repeat(43),HIVE_SAGE_INGRESS:{fetch:()=>{}},
    HIVE_VAULT_WAKE_INGRESS_TOKEN:'z'.repeat(43),HIVE_VAULT_WAKE_OWNER_TOKEN:'w'.repeat(43),VAULT_SAGE_WAKE:{fetch:sage}}
  const ns=namespace(env);env.LOGIN_RATE_LIMITER=ns
  env.HIVE_SESSION_CUSTODY=notCustodied?undefined:ns
  const send=(p:string,body?:Record<string,unknown>,override:HeadersInit={})=>{
    const headers=new Headers({origin,'sec-fetch-site':'same-origin','sec-fetch-mode':'cors','sec-fetch-dest':'empty',cookie,...(body?{'content-type':'application/json'}:{})})
    new Headers(override).forEach((v,k)=>headers.set(k,v))
    return gateway.fetch(new Request(origin+'/api/v1/vault-runtime/'+p,{method:body?'POST':'GET',headers,...(body?{body:canonical(body)}:{})}),env as unknown as Parameters<typeof gateway.fetch>[1])
  }
  return {env,send,sage,ready:()=>{wake='ready'},fail:()=>{fail=true}}
}
test('fresh actual HIVE login only, same-origin, one private attempt and no extra device cookie',async()=>{
  const f=await fixture()
  const available=await f.send('availability');expect(await available.json()).toEqual({ok:true,state:'available',authorization:'hive-login'})
  expect((await f.send('prepare',{requestId:attempt})).status).toBe(409)
  expect((await f.send('authorize',{action:'authorize-vault-prepare',requestId:attempt},{origin:'https://other.example'})).status).toBe(403)
  const a=await f.send('authorize',{action:'authorize-vault-prepare',requestId:attempt})
  expect(a.status).toBe(200);expect(a.headers.get('set-cookie')).toBeNull()
  expect(f.sage).not.toHaveBeenCalled()
  expect((await f.send('authorize',{action:'authorize-vault-prepare',requestId:coalesced})).status).toBe(409)
  const concurrent=await Promise.all([f.send('prepare',{requestId:attempt}),f.send('prepare',{requestId:attempt})])
  expect(concurrent.map(x=>x.status).sort()).toEqual([202,409])
  expect(concurrent.every(x=>!x.headers.has('set-cookie'))).toBe(true)
  expect(f.sage).toHaveBeenCalledTimes(1)
  expect((await f.send('status/'+attempt)).status).toBe(403)
  f.ready();expect((await f.send('status/'+coalesced)).status).toBe(200)
  expect(f.sage.mock.calls.filter(([r])=>r.method==='POST')).toHaveLength(1)
})
test('missing current login custody, old session, legacy role and signed-out requests are denied',async()=>{
  for(const opts of [{legacy:true},{stale:true},{notCustodied:true}]) {
    const f=await fixture(opts)
    expect((await f.send('authorize',{action:'authorize-vault-prepare',requestId:attempt})).status).toBeGreaterThanOrEqual(400)
    expect(f.sage).not.toHaveBeenCalled()
  }
  const f=await fixture()
  expect((await f.send('authorize',{action:'authorize-vault-prepare',requestId:attempt},{cookie:''})).status).toBe(401)
})
test('uncertain provider response retains exact claim, never sends another mutation',async()=>{
  const f=await fixture()
  expect((await f.send('authorize',{action:'authorize-vault-prepare',requestId:attempt})).status).toBe(200)
  f.fail()
  expect((await f.send('prepare',{requestId:attempt})).status).toBe(503)
  expect((await f.send('prepare',{requestId:attempt})).status).toBe(409)
  expect((await f.send('authorize',{action:'authorize-vault-prepare',requestId:coalesced})).status).toBe(409)
  expect(f.sage).toHaveBeenCalledTimes(1)
})
