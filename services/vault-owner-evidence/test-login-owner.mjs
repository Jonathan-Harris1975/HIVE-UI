import test from 'node:test'
import assert from 'node:assert/strict'
import { canonical,base64url,ownerPolicy,OwnerEvidence } from './owner-evidence.mjs'
import { verifiedLoginReview } from './login-review-producer.mjs'
const enc=new TextEncoder(),id='a'.repeat(32),obj='b'.repeat(32),digest='c'.repeat(64),owner='123456',origin='https://hive.example',sid='d'.repeat(32),kid='fixture-login-key'
const now=Math.floor(Date.now()/1000)
const keys=await crypto.subtle.generateKey('Ed25519',true,['sign','verify'])
const publicKey=base64url(new Uint8Array(await crypto.subtle.exportKey('spki',keys.publicKey)))
const env={VAULT_OWNER_EVIDENCE_ENABLED:'true',VAULT_LOGIN_OWNER_EVIDENCE_ENABLED:'true',VAULT_EVIDENCE_ORIGIN:origin,VAULT_EVIDENCE_OWNER_ID:owner,VAULT_EVIDENCE_INSTANCE:id,VAULT_LOGIN_GATEWAY_KID:kid,VAULT_LOGIN_GATEWAY_PUBLIC_KEY_SPKI:publicKey}
const policy=ownerPolicy(env)
async function assertion(action,data,overrides={},key=keys.privateKey){
  const token={action,origin,owner_id:owner,instance:id,session_id:sid,login_at:now-15,iat:now,exp:now+30,nonce:base64url(crypto.getRandomValues(new Uint8Array(32))),...data,...overrides}
  const input=base64url(enc.encode(canonical({alg:'EdDSA',kid,typ:'hive-vault-login-intent+jwt'})))+'.'+base64url(enc.encode(canonical(token)))
  return input+'.'+base64url(new Uint8Array(await crypto.subtle.sign('Ed25519',key,enc.encode(input))))
}
function fixture(){
  let state,chain=Promise.resolve(),clock=now
  let reads=0
  const core=new OwnerEvidence({policy,clock:()=>clock,db:{atomic:change=>{
    const result=chain.then(async()=>{const x=await change(structuredClone(state));state=x.after;return x.result})
    chain=result.then(()=>{},()=>{});return result
  }},oauth:()=>{throw Error('OAuth forbidden')},webauthn:{generateAuthenticationOptions(){throw Error('device auth forbidden')},verifyAuthenticationResponse(){throw Error('device auth forbidden')}}})
  const stage=token=>verifiedLoginReview({policy,input:{assertion:token},clock:()=>clock,provenance:async()=>{reads++;return {instance:id,object_id:obj,sha256:digest,size_bytes:129,status:'verified'}},stage:x=>{assert.equal(JSON.stringify(x),canonical(x));return core.stageLogin(x)}})
  return {core,stage,reads:()=>reads,clock:n=>clock=n}
}
test('normal login only creates exact metadata review, requires explicit signed confirmation, consumes once, no OAuth or WebAuthn',async()=>{
  const f=fixture(),start=await assertion('stage-export',{object_id:obj})
  const r=await f.stage(start)
  await assert.rejects(f.stage(start))
  const context={review_id:r.review_id,origin,session_id:sid}
  const intent={...context,manifest_sha256:r.manifest_sha256,confirmation:'approve-exact-ciphertext'}
  const confirm=await assertion('approve-export',{review_id:r.review_id,manifest_sha256:r.manifest_sha256})
  await assert.rejects(f.core.verifyLogin({...intent,assertion:confirm}))
  await f.core.review(context)
  const results=await Promise.allSettled([f.core.verifyLogin({...intent,assertion:confirm}),f.core.verifyLogin({...intent,assertion:confirm})])
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1)
  const {review_id,...fields}=intent
  const consumed=await f.core.consume({challenge:review_id,...fields})
  assert.equal(consumed.issuer,'hive-ui-owner-login');assert.equal(consumed.sha256,digest);assert.equal(consumed.size_bytes,129)
  assert.equal(Object.hasOwn(consumed,'approval_oauth_token'),false)
  await assert.rejects(f.core.consume({challenge:review_id,...fields}))
})
test('forged, expired, wrong instance/session or manifest revokes selection; no provenance read for invalid start',async()=>{
  const f=fixture(),bad=await crypto.subtle.generateKey('Ed25519',true,['sign','verify'])
  for(const overrides of [{owner_id:'9999'},{instance:'0'.repeat(32)},{exp:now-1},{login_at:now-301},{action:'approve-export'}])
    await assert.rejects(f.stage(await assertion('stage-export',{object_id:obj},overrides)))
  await assert.rejects(f.stage(await assertion('stage-export',{object_id:obj},{},bad.privateKey)))
  assert.equal(f.reads(),0)
  const r=await f.stage(await assertion('stage-export',{object_id:obj}))
  const context={review_id:r.review_id,origin,session_id:sid}
  await f.core.review(context)
  const input={...context,manifest_sha256:r.manifest_sha256,confirmation:'approve-exact-ciphertext'}
  for(const overrides of [{session_id:'e'.repeat(32)},{manifest_sha256:'0'.repeat(64)},{login_at:now-16},{exp:now-1}])
    await assert.rejects(f.core.verifyLogin({...input,assertion:await assertion('approve-export',{review_id:r.review_id,manifest_sha256:r.manifest_sha256},overrides)}))
  await assert.rejects(f.core.options(input))
  f.clock(now+31)
  await assert.rejects(f.core.verifyLogin({...input,assertion:await assertion('approve-export',{review_id:r.review_id,manifest_sha256:r.manifest_sha256})}))
})
test('explicit closed flag and malformed public pin fail closed',()=>{
  assert.equal(ownerPolicy({...env,VAULT_OWNER_EVIDENCE_ENABLED:'false'}),null)
  assert.equal(ownerPolicy({...env,VAULT_LOGIN_GATEWAY_PUBLIC_KEY_SPKI:'bad'}),null)
  assert.equal(ownerPolicy({...env,VAULT_LOGIN_OWNER_EVIDENCE_ENABLED:'false'}),null)
})
