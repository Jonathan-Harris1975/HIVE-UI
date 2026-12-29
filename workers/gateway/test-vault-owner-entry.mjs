import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import test from 'node:test'

registerHooks({ resolve(specifier, context, next) {
  return next(specifier === './vault-approval-protocol' ? specifier+'.ts' : specifier, context)
}})
const { ownerEntryReserved, vaultOwnerEntry } = await import('./vault-owner-entry.ts')
const { readCookie, encryptGitHubOwnerToken, decryptGitHubOwnerToken, secureStringEqual } = await import('./security.ts')
const { canonical } = await import('./vault-approval-protocol.ts')
const origin='https://hive.example.invalid',host='hive.example.invalid',owner='314159',client='vaultAppFixture01'
const now=9999, id='a'.repeat(32), fingerprint='b'.repeat(64), ref='e'.repeat(32)
const random=(n)=>Buffer.alloc(32,n).toString('base64url')
const state=random(42), challenge=random(22), invitation=random(13), review_id=random(8), authCode='FakeCodeFixture12345'
const sid='f3d8e2f7-ca62-4dd9-9611-eea29818593f'
const session={sid,iat:now-15,exp:now+400,idle_exp:now+240}
const continuity={secret:'independent-synthetic-vault-continuation-fixture',
  read:readCookie,seal:encryptGitHubOwnerToken,open:decryptGitHubOwnerToken,equal:secureStringEqual}
const providerLink='https://github.com/login/oauth/authorize?'+new URLSearchParams({
  client_id:client,redirect_uri:origin+'/vault-identity/callback',scope:'read:user',state,
  code_challenge:challenge,code_challenge_method:'S256'
})
function out(value) { return Response.json(value,{headers:{'cache-control':'no-store'}}) }
function nav(path,site='same-origin',cookie='') {
  return new Request(origin+path,{headers:{'sec-fetch-mode':'navigate','sec-fetch-dest':'document','sec-fetch-site':site,
    ...(cookie?{cookie}:{})}})
}
function click(path,body,headers={}) {
  return new Request(origin+path,{method:'POST',body:canonical(body),headers:{
    origin,'content-type':'application/json','sec-fetch-mode':'cors','sec-fetch-dest':'empty','sec-fetch-site':'same-origin',...headers
  }})
}
function cookie(r) {
  const value=r.headers.get('set-cookie')
  assert.match(value,/^__Host-hive_vault_identity_v1=/)
  assert.match(value,/Path=\/; Max-Age=\d+; Secure; HttpOnly; SameSite=Lax/)
  return value.split(';')[0]
}
function settings(change={}) {
  const calls=[]
  let exchanged=false
  const cfg={
    HIVE_VAULT_ENTRY_ORIGIN:origin,HIVE_VAULT_ENTRY_OWNER_ID:owner,HIVE_VAULT_CANDIDATE_PAGE_ENABLED:'true',
    HIVE_VAULT_IDENTITY_PAGE_ENABLED:'true',HIVE_VAULT_IDENTITY_PUBLIC_CLIENT_ID:client,
    VAULT_CANDIDATE_INVITATION_GATEWAY:{async fetch(r){
      assert.equal(r.url,'https://vault-candidate-staging.internal/v1/redeem-candidate-invitation')
      const v=await r.json()
      calls.push(['/v1/redeem-candidate-invitation',v])
      assert.deepEqual(v,{context:{owner,origin,session_id:sid},invite:invitation})
      return out({status:'candidate-staged',enrollment_id:id})
    }},
    VAULT_REVIEW_OWNER_BINDING:{async fetch(r){
      assert.equal(r.url,'https://vault-review-intake.internal/v1/bind-exact-review')
      const v=await r.json()
      calls.push(['/v1/bind-exact-review',v])
      assert.deepEqual(v,{context:{owner,origin,session_id:sid},invite:invitation})
      return out({status:'review-bound'})
    }},
    VAULT_CANDIDATE_GATEWAY:{async fetch(r){
      assert.equal(new URL(r.url).origin,'https://vault-enrollment.internal')
      assert.equal(r.headers.get('cookie'),null)
      const data=await r.json()
      calls.push([new URL(r.url).pathname,data])
      assert.deepEqual(data.context,{owner,origin,session_id:sid})
      if (r.url.endsWith('/options')) return out({
        challenge,rp:{id:host,name:'HIVE vault export'},user:{id:random(16),name:'Vault owner',displayName:''},
        attestation:'none',timeout:90000,pubKeyCredParams:[{type:'public-key',alg:-7},{type:'public-key',alg:-257}],
        authenticatorSelection:{residentKey:'required',userVerification:'required',requireResidentKey:true},
      })
      if (r.url.endsWith('/register')) return out({challenge:random(21),rpId:host,userVerification:'required',
        allowCredentials:[{type:'public-key',id:random(23)}],timeout:60000})
      return out(change.candidate??{status:'public-credential-proposed',fingerprint})
    }},
    VAULT_IDENTITY_GATEWAY:{async fetch(r){
      const data=await r.json()
      calls.push([new URL(r.url).pathname,data])
      if(r.url.endsWith('/code-options')) return out({authorization_url:change.provider??providerLink})
      if(exchanged||data.context.session_id!==sid||data.code!==authCode||data.state!==state) return new Response(null,{status:403})
      exchanged=true
      return out({status:'identity-corroborated-only',identity_at:now,identity_ref:ref,owner_id:owner})
    }},
    VAULT_REVIEW_IDENTITY_INTAKE:{async fetch(r){
      assert.equal(r.url,'https://vault-review-intake.internal/v1/corroborated-vault-identity')
      const data=await r.json()
      calls.push(['/v1/corroborated-vault-identity',data])
      assert.deepEqual(data,{context:{owner,origin,session_id:sid},identity_at:now,identity_ref:ref,purpose:'vault-export-identity'})
      return out({status:'identity-received',review_id})
    }},
  }
  return {cfg,calls,entry:(req,active=session)=>vaultOwnerEntry(req,cfg,active,continuity,now)}
}
test('the protected entry route is reserved above the generic API and context comes from signed owner session',async()=>{
  for(const route of ['/vault-enrollment','/vault-identity/callback','/api/v1/vault-enrollment/options',
    '/api//v1//vault-enrollment/no-such', '/api/v1/VaUlT-idenTity/no-such','/api/v1/%76ault-identity%2Ffinish','/vault-identity/%zz']) assert.ok(ownerEntryReserved(route))
  for(const route of ['/api/auth/github/callback','/api/v1/chat','/vault-approval']) assert.equal(ownerEntryReserved(route),false)
  const source=readFileSync(new URL('./index.ts',import.meta.url),'utf8')
  assert.ok(source.indexOf('if (ownerEntryReserved')<source.lastIndexOf("if (url.pathname === '/api'"))
  assert.match(source,/authorizedVaultReadySession\(request, env, session, secret, vaultGrantReader/); assert.match(source,/vaultOwnerEntry\(request, env, owner, continuation\)/)
  const f=settings()
  f.cfg.HIVE_VAULT_CANDIDATE_PAGE_ENABLED='false'
  assert.equal((await f.entry(nav('/vault-enrollment'))).status,503)
  f.cfg.HIVE_VAULT_CANDIDATE_PAGE_ENABLED='true'
  assert.equal((await f.entry(nav('/vault-enrollment'),null)).status,401)
  assert.equal((await f.entry(click('/api/v1/vault-enrollment/options',{invite:invitation},{origin:'https://another.invalid'}))).status,403)
  assert.equal((await f.entry(click('/api/v1/vault-enrollment/options',{invite:invitation,owner:'314159'}))).status,403)
  assert.equal((await f.entry(click('/api/v1/vault-enrollment/admin-read',{id}))).status,404)
  assert.deepEqual(f.calls,[])
})
test('candidate start, registration and proof render only the bounded owner fingerprint',async()=>{
  const f=settings()
  const page=await f.entry(nav('/vault-enrollment'))
  assert.match(page.headers.get('content-security-policy'),/default-src 'none'; script-src 'nonce-/)
  assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/)
  assert.equal(page.headers.get('referrer-policy'),'no-referrer')
  const html=await page.text()
  assert.match(html,/Verify the new passkey/)
  assert.doesNotMatch(html,/storage|https:\/\//)
  const result=await f.entry(click('/api/v1/vault-enrollment/options',{invite:invitation}))
  assert.equal(result.status,200)
  assert.equal((await result.json()).options.authenticatorSelection.userVerification,'required')
  const proof=await f.entry(click('/api/v1/vault-enrollment/register',{id,response:{fixture:'registration'}}))
  assert.equal(proof.status,200)
  assert.equal((await proof.json()).options.userVerification,'required')
  const final=await f.entry(click('/api/v1/vault-enrollment/confirm-candidate',{id,response:{fixture:'signature'}}))
  assert.deepEqual(await final.json(),{status:'public-credential-proposed',fingerprint})
  assert.deepEqual(f.calls.map(([p])=>p),['/v1/redeem-candidate-invitation','/v1/options','/v1/register','/v1/confirm-candidate'])
})
test('actual candidate page script requires explicit separate clicks and displays only a matching server fingerprint',async()=>{
  const f=settings()
  const html=await (await f.entry(nav('/vault-enrollment'))).text()
  const script=html.match(/<script nonce="[^"]+">([\s\S]+)<\/script>/)[1]
  const ids=['prepare','create','prove','status','match','fingerprint','invite']
  const nodes=Object.fromEntries(ids.map(name=>[name,{hidden:true,disabled:true,textContent:''}]))
  const seen=[], calls=[]
  nodes.invite.value=invitation
  const fake={document:{getElementById:n=>nodes[n]},location:{hash:'',pathname:'/vault-enrollment'},
    addEventListener(){},
    navigator:{credentials:{async create(){seen.push('create');return {toJSON:()=>({fixture:'registration'})}},
      async get(){seen.push('get');return {toJSON:()=>({fixture:'signature'})}}}},
    PublicKeyCredential:{parseCreationOptionsFromJSON:(x)=>x,parseRequestOptionsFromJSON:(x)=>x},
    fetch:async (path,options)=>{ calls.push(path);return f.entry(new Request(origin+path,{...options,headers:{
      ...options.headers,origin,'sec-fetch-site':'same-origin','sec-fetch-mode':'cors','sec-fetch-dest':'empty'
    }})) }
  }
  vm.runInNewContext(script,fake)
  assert.equal(nodes.invite.value,invitation)
  assert.equal(nodes.prepare.disabled,false)
  assert.deepEqual(seen,[])
  await nodes.prepare.onclick()
  assert.equal(nodes.invite.value,'')
  assert.deepEqual(seen,[])
  await nodes.create.onclick()
  assert.deepEqual(seen,['create'])
  await nodes.prove.onclick()
  assert.deepEqual(seen,['create','get'])
  assert.equal(nodes.fingerprint.textContent,fingerprint)
  assert.equal(nodes.match.hidden,false)
  assert.equal(calls.length,3)
})
test('a full cross-site OAuth round trip verifies identity only, with encrypted callback and unshared evidence',async()=>{
  const f=settings()
  const begin=await f.entry(click('/api/v1/vault-identity/start',{action:'start-vault-identity',invite:invitation}))
  const initial=cookie(begin)
  assert.deepEqual(await begin.json(),{authorization_url:providerLink})
  const back=await f.entry(nav('/vault-identity/callback?'+new URLSearchParams({code:authCode,state}),'cross-site',initial),null)
  assert.equal(back.status,303)
  assert.equal(back.headers.get('location'),origin+'/vault-identity/return')
  const sealed=cookie(back)
  assert.doesNotMatch(sealed,new RegExp(authCode+'|'+state))
  assert.equal(back.headers.get('referrer-policy'),'no-referrer')
  assert.deepEqual(f.calls.map(([k])=>k),['/v1/bind-exact-review','/v1/code-options'])
  const html=await (await f.entry(nav('/vault-identity/return','cross-site',sealed),null)).text()
  assert.match(html,/has not approved any file/)
  assert.doesNotMatch(html,new RegExp(ref+'|'+authCode+'|'+state))
  const submit=()=>click('/api/v1/vault-identity/finish',{action:'finish-vault-identity'},{cookie:sealed})
  assert.equal((await f.entry(submit(),null)).status,401)
  const finish=await f.entry(submit())
  assert.equal(finish.status,200)
  assert.deepEqual(await finish.json(),{status:'identity-corroborated-only',review_id})
  assert.match(finish.headers.get('set-cookie'),/Max-Age=0/)
  assert.equal((await f.entry(submit())).status,403)
  assert.equal(f.calls.filter(([name])=>name==='/v1/corroborated-vault-identity').length,1)
})
test('wrong callback state, duplicate parameters and wrong OAuth redirect refused before exchange', async()=>{
  const f=settings()
  const start=await f.entry(click('/api/v1/vault-identity/start',{action:'start-vault-identity',invite:invitation}))
  const initial=cookie(start)
  for(const suffix of ['?code='+authCode+'&state='+random(31),
    '?code='+authCode+'&code='+authCode+'&state='+state,'?error=access_denied&state='+state]) {
    const denied=await f.entry(nav('/vault-identity/callback'+suffix,'cross-site',initial),null)
    assert.equal(denied.headers.get('location'),origin+'/vault-identity/return')
    assert.match(denied.headers.get('set-cookie'),/Max-Age=0/)
  }
  assert.equal(f.calls.length,2)
  assert.equal((await settings({provider:providerLink.replace('https://github.com','https://other.example.invalid')})
    .entry(click('/api/v1/vault-identity/start',{action:'start-vault-identity',invite:invitation}))).status,403)
})
test('expired callback and unexpected candidate fields fail closed',async()=>{
  const f=settings({candidate:{status:'public-credential-proposed',fingerprint,public_key:'never-in-browser'}})
  const c=await f.entry(click('/api/v1/vault-enrollment/confirm-candidate',{id,response:{fixture:'signature'}}))
  assert.equal(c.status,403)
  const start=await f.entry(click('/api/v1/vault-identity/start',{action:'start-vault-identity',invite:invitation}))
  const callbackReq=nav('/vault-identity/callback?'+new URLSearchParams({code:authCode,state}),'cross-site',cookie(start))
  const sealed=cookie(await f.entry(callbackReq,null))
  const req=click('/api/v1/vault-identity/finish',{action:'finish-vault-identity'},{cookie:sealed})
  assert.equal((await vaultOwnerEntry(req,f.cfg,session,continuity,now+61)).status,403)
  assert.equal(f.calls.some(([path])=>path==='/v1/code-return'),false)
})

test('candidate-only handoff: independently necessary HIVE session, Access and exact same-origin route',async()=>{
  const f=settings()
  const assertion='a.b.c', head={'cf-access-jwt-assertion':assertion}
  const ctx={owner,origin,session_id:sid}
  const claimCalls=[]
  f.cfg.HIVE_VAULT_CANDIDATE_HANDOFF_ENABLED='true'
  f.cfg.VAULT_CANDIDATE_INVITATION_GATEWAY={fetch(){assert.fail('no legacy fallback')}}
  const claimPath='/api/v1/vault-enrollment/options'
  const testPage=()=>new Request(origin+'/vault-enrollment',{headers:{...head,
    'sec-fetch-mode':'navigate','sec-fetch-dest':'document','sec-fetch-site':'same-origin'}})
  assert.equal((await f.entry(testPage())).status,503)
  f.cfg.VAULT_CANDIDATE_OWNER_CLAIM={async fetch(r){
    assert.equal(r.headers.get('cf-access-jwt-assertion'),assertion)
    assert.equal(r.headers.get('cookie'),null)
    assert.equal(r.redirect,'error')
    const path=new URL(r.url).pathname
    claimCalls.push(path)
    if(path==='/v1/check-owner') {
      assert.deepEqual(await r.json(),{})
      return out({status:'owner-verified'})
    }
    assert.equal(path,'/v1/claim-candidate')
    assert.deepEqual(await r.json(),{context:ctx})
    return out({status:'candidate-staged',enrollment_id:id})
  }}
  assert.equal((await f.entry(testPage(),null)).status,401)
  assert.equal((await f.entry(testPage(),{...session,iat:now-300})).status,401)
  assert.equal((await f.entry(nav('/vault-enrollment'))).status,403)
  assert.equal((await f.entry(click(claimPath+'?anything',{},head))).status,401)
  assert.equal((await f.entry(click(claimPath,{}, {...head,origin:'https://evil.invalid'}))).status,403)
  assert.equal((await f.entry(click('/api/v1/vault-enrollment/prestage',{},head))).status,404)
  assert.equal((await f.entry(click(claimPath,{invite:random(5)},head))).status,403)
  assert.equal((await f.entry(click(claimPath,{}, {...head,'Cf-Access-Jwt-Assertion':'bad,dupe'}))).status,403)
  assert.deepEqual(claimCalls,[])
  const page=await f.entry(testPage())
  assert.equal(page.status,200)
  const html=await page.text()
  assert.doesNotMatch(html,/id="invite"|a\.b\.c|session_id/)
  const script=html.match(/<script nonce="[^"]+">([\s\S]+)<\/script>/)[1]
  const nodes=Object.fromEntries(['prepare','create','prove','status','match','fingerprint']
    .map(name=>[name,{hidden:true,disabled:true,textContent:''}]))
  const seen=[]
  const fetches=[]
  vm.runInNewContext(script,{
    document:{getElementById:n=>nodes[n]},addEventListener(){},
    navigator:{credentials:{async create(p){assert.equal(p.publicKey.authenticatorSelection.userVerification,'required')
      seen.push('create');return {toJSON:()=>({fixture:'registration'})}},
      async get(p){assert.equal(p.publicKey.userVerification,'required');seen.push('get');return {toJSON:()=>({fixture:'signature'})}}}},
    PublicKeyCredential:{parseCreationOptionsFromJSON:(x)=>x,parseRequestOptionsFromJSON:(x)=>x},
    fetch:async (path,options)=>{assert.equal(options.redirect,'error');fetches.push([path,JSON.parse(options.body)])
      return f.entry(click(path,JSON.parse(options.body),head))}
  })
  assert.equal(nodes.prepare.disabled,false)
  assert.deepEqual(seen,[])
  await nodes.prepare.onclick()
  assert.deepEqual(seen,[])
  assert.deepEqual(fetches[0],[claimPath,{}])
  await nodes.create.onclick()
  assert.deepEqual(seen,['create'])
  await nodes.prove.onclick()
  assert.deepEqual(seen,['create','get'])
  assert.equal(nodes.fingerprint.textContent,fingerprint)
  assert.equal(nodes.match.hidden,false)
  assert.equal(fetches.length,3)
  claimCalls.splice(1)
  const options=await f.entry(click(claimPath,{},head))
  assert.equal(options.status,200)
  assert.equal((await options.json()).options.authenticatorSelection.userVerification,'required')
  assert.equal((await f.entry(click('/api/v1/vault-enrollment/register',{id,response:{}},head))).status,200)
  assert.equal((await f.entry(click('/api/v1/vault-enrollment/confirm-candidate',{id,response:{}},head))).status,200)
  assert.deepEqual(claimCalls,['/v1/check-owner','/v1/claim-candidate','/v1/check-owner','/v1/check-owner'])
  const src=readFileSync(new URL('./vault-owner-entry.ts',import.meta.url),'utf8')
  assert.match(src,/navigator\.credentials\.create/)
  assert.match(src,/navigator\.credentials\.get/)
  f.cfg.VAULT_CANDIDATE_OWNER_CLAIM={fetch(){return new Response(null,{status:303,headers:{location:'https://evil.invalid'}})}}
  assert.equal((await f.entry(click(claimPath,{},head))).status,403)
  const controller=new AbortController()
  controller.abort()
  assert.equal((await f.entry(new Request(click(claimPath,{},head),{signal:controller.signal}))).status,403)
})
