import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { generateKeyPair, SignJWT } from 'jose'
import { CandidateOwnerHandoff } from './entry-producer.mjs'
import { candidateHumanAccess } from './candidate-owner-access.mjs'

const issuer='https://owner-fixture.cloudflareaccess.com', aud='a'.repeat(64)
const sub='b53d858e-78d2-4045-bcbc-feb6dce0b4ca'
const clockBase=10_000, check=new URL('https://vault-candidate-handoff.internal/v1/check-owner')
const keys=await generateKeyPair('RS256'), impostor=await generateKeyPair('RS256')
const env={VAULT_CANDIDATE_ACCESS_ISSUER:issuer,VAULT_CANDIDATE_ACCESS_AUDIENCE:aud,VAULT_CANDIDATE_ACCESS_OWNER_SUB:sub}
async function signed(overrides={}, signer=keys.privateKey) {
  return new SignJWT({iss:issuer,aud:[aud],sub,type:'app',iat:clockBase-5,exp:clockBase+100,...overrides})
    .setProtectedHeader({alg:'RS256'}).sign(signer)
}
async function request(overrides,signer) {
  return new Request(check,{headers:{'cf-access-jwt-assertion':await signed(overrides,signer)}})
}
test('actual signed user JWT accepted; other principals, keys, audiences and lifetimes denied', async()=>{
  assert.equal(await candidateHumanAccess(await request(),env,clockBase,keys.publicKey),true)
  for(const p of [{sub:'other'}, {sub:'',common_name:'service.access'},
    {type:'org'},{aud:[aud,'other']},{aud:'other'},{iss:'https://other.cloudflareaccess.com'},
    {exp:clockBase},{iat:clockBase+1},{exp:clockBase+1000},{nbf:clockBase+1}]) {
    assert.equal(await candidateHumanAccess(await request(p),env,clockBase,keys.publicKey),false)
  }
  assert.equal(await candidateHumanAccess(await request({},impostor.privateKey),env,clockBase,keys.publicKey),false)
  assert.equal(await candidateHumanAccess(new Request(check,{headers:{'cf-access-authenticated-user-email':'owner@example.invalid'}}),env,clockBase,keys.publicKey),false)
  assert.equal(await candidateHumanAccess(await request(),{},clockBase,keys.publicKey),false)
})
const authorizationId='a'.repeat(32), owner='314159', origin='https://hive.example.invalid'
const adm={authorization_id:authorizationId,origin,owner}
const ctx={context:{owner,origin,session_id:'p-e3P60a8yz4_1e348YzRb-LgBKp1a'}}
function fixture(stage) {
  let row, serial=Promise.resolve(), at=clockBase, staged=0
  const core=new CandidateOwnerHandoff({
    config:{enabled:true,instance:'b'.repeat(32),origin,owner,authorizationId,notAfter:clockBase+200},
    store:{atomic(fn) {
      const work=serial.then(()=>{ const v=fn(row);row=v.next;return v.result })
      serial=work.catch(()=>{})
      return work
    }},
    clock:()=>at,
    stageCandidate:async(c,s)=>{staged++;assert.deepEqual(c,ctx.context);return stage?stage(c,s):{enrollment_id:'c'.repeat(32)}},
  })
  return {core,advance:(n)=>{at+=n},row:()=>row,staged:()=>staged}
}
test('admin is required, controls have disjoint inputs, and one parallel claimant reaches intake',async()=>{
  const f=fixture()
  await assert.rejects(f.core.claim(ctx))
  await assert.rejects(f.core.prestage(ctx))
  await assert.rejects(f.core.prestage({...adm,authorization_id:'e'.repeat(32)}))
  assert.deepEqual(await f.core.prestage(adm),{status:'candidate-ready'})
  await assert.rejects(f.core.prestage(adm))
  await assert.rejects(f.core.claim({...ctx,invite:'a'.repeat(43)}))
  const result=await Promise.allSettled([f.core.claim(ctx),f.core.claim(ctx)])
  assert.equal(result.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(f.staged(),1)
  assert.deepEqual(f.row(),{id:authorizationId,state:'consumed',expires:clockBase+200})
  f.advance(201)
  await assert.rejects(f.core.prestage(adm))
  await assert.rejects(f.core.claim(ctx))
})
test('expired, cancelled, aborted and ambiguous claims never re-arm a slot',async()=>{
  const expired=fixture()
  await expired.core.prestage(adm)
  expired.advance(200)
  await assert.rejects(expired.core.claim(ctx))
  assert.equal(expired.staged(),0)
  const cancelled=fixture()
  await cancelled.core.cancel(adm)
  await assert.rejects(cancelled.core.prestage(adm))
  await assert.rejects(cancelled.core.claim(ctx))
  const before=fixture()
  await before.core.prestage(adm)
  await assert.rejects(before.core.claim(ctx,AbortSignal.abort()))
  assert.equal(before.staged(),0)
  const after=fixture(()=>{throw Error('unknown outcome')})
  await after.core.prestage(adm)
  await assert.rejects(after.core.claim(ctx))
  await assert.rejects(after.core.claim(ctx))
  assert.equal(after.staged(),1)
  let signalStage
  const entered=new Promise(r=>{signalStage=r})
  let resolve
  const response=new Promise(r=>{resolve=r})
  const inFlight=fixture(()=>{signalStage();return response})
  await inFlight.core.prestage(adm)
  const claim=inFlight.core.claim(ctx)
  await entered
  await inFlight.core.cancel(adm)
  resolve({enrollment_id:'c'.repeat(32)})
  await assert.rejects(claim)
  await assert.rejects(inFlight.core.claim(ctx))
  assert.equal(inFlight.staged(),1)
})
test('named caller roles and default-deny entry survive in deployable source',()=>{
  const src=readFileSync(new URL('./entry-producer-worker.mjs',import.meta.url),'utf8')
  assert.match(src,/VaultCandidatePrestageAdmin[\s\S]*?route\(r,handoff,\[paths.prestage,paths.cancel\]\)/)
  assert.match(src,/VaultCandidateOwnerClaim[\s\S]*?route\(r,handoff,\[paths.check,paths.claim\]\)/)
  assert.match(src,/body:JSON.stringify\(body\),signal:r.signal,redirect:'error'/)
  assert.match(src,/export default \{fetch:\(\)=>deny\(\)\}/)
})
