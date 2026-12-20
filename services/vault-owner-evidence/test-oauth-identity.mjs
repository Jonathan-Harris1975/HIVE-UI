import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { GithubVaultIdentity } from './oauth-identity.mjs'
const origin='https://vault.example.invalid',owner='314159',clientId='OVtestclient019'
const context={origin,owner,session_id:'4cc6282e-7f05-46ed-8eef-d5f985ec85ad'}
const config={origin,owner,clientId,enabled:true,clientSecret:'testsecret'.repeat(4),redirect:origin+'/vault-identity/callback'}
const token='gho_'+'X'.repeat(40)
function fixture(change={}) {
  let now=1000, row, holding
  const calls=[]
  const core=new GithubVaultIdentity({config,clock:()=>now,stateStore:{atomic(f){const v=f(row);row=v.next;return v.result}},
    tokenStore:{async stage(metadata,value,expires){holding={metadata,value,expires};return true},
      async take(metadata,current){
        if(!holding||holding.expires<=current||Object.entries(metadata).some(([k,v])=>holding.metadata[k]!==v)) return
        const {value}=holding;holding=undefined;return value
      }},
    fetcher:async (url,opts)=>{
      calls.push([url,opts])
      if(url.endsWith('/access_token')) return Response.json({access_token:token,token_type:'bearer',scope:change.scope??'read:user',refresh_token:'unused'})
      if(url.endsWith('/user')) return Response.json({id:change.user??Number(owner)})
      if(url.endsWith('/token')) return Response.json({user:{id:Number(owner)},app:{client_id:change.app??clientId},
        scopes:['read:user'],created_at:new Date((change.issued??now)*1000).toISOString()})
      return new Response(null,{status:404})
    }})
  return {core,calls,setTime:(s)=>{now=s}}
}
const code='abc1234682346'
test('S256 exchange and independent app/numeric account check yield scoped one-use identity-only record',async()=>{
  const f=fixture(), link=new URL(await f.core.start(context))
  assert.equal(link.origin,'https://github.com')
  assert.equal(link.searchParams.get('code_challenge_method'),'S256')
  const state=link.searchParams.get('state')
  const result=await f.core.complete({context,state,code})
  assert.deepEqual(Object.keys(result).sort(),['identity_at','identity_ref','owner_id','status'])
  assert.equal(result.status,'identity-corroborated-only')
  const [target,fetchOpts]=f.calls[0]
  assert.equal(target,'https://github.com/login/oauth/access_token')
  const verifier=fetchOpts.body.get('code_verifier')
  assert.equal(createHash('sha256').update(verifier).digest('base64url'),link.searchParams.get('code_challenge'))
  assert.ok(f.calls.every(([,opts])=>opts.redirect==='error'))
  assert.equal(fetchOpts.body.get('redirect_uri'),config.redirect)
  const {status,...identity}=result
  await assert.rejects(f.core.resolveExport({...identity,session_id:'incorrect-session-that-will-fail'}))
  assert.equal((await f.core.resolveExport({...identity,session_id:context.session_id})).approval_oauth_token,token)
  await assert.rejects(f.core.resolveExport({...identity,session_id:context.session_id}))
  await assert.rejects(f.core.complete({context,state,code}))
  assert.equal(f.calls.length,3)
})
test('already-authorized but old access token, different account/app and excessive scopes never corroborate',async()=>{
  for(const change of [{issued:960},{user:20},{app:'badOtherApp'},{scope:'read:user,repo'}]){
    const f=fixture(change),state=new URL(await f.core.start(context)).searchParams.get('state')
    await assert.rejects(f.core.complete({context,state,code}))
    await assert.rejects(f.core.complete({context,state,code}))
  }
})
test('wrong state/session and expired callback never call the provider',async()=>{
  const f=fixture(),state=new URL(await f.core.start(context)).searchParams.get('state')
  await assert.rejects(f.core.complete({context,state:'Z'.repeat(43),code}))
  await assert.rejects(f.core.complete({context:{...context,session_id:'incorrect-session-that-will-fail'},state,code}))
  f.setTime(1241)
  await assert.rejects(f.core.complete({context,state,code}))
  assert.equal(f.calls.length,0)
})
