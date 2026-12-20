import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { CandidateStaging,ReviewProducer } from './entry-producer.mjs'
const owner='314159',instance='1'.repeat(32),origin='https://hive.example.invalid'
const context={ owner,origin,session_id:'e8d5cc2c-136b-44e3-9896-900e740a0adc' }
const config={enabled:true,owner,instance,origin}
const sort=(v)=>JSON.stringify(Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0)))
const m={action:'export-ciphertext',expires_at:1560,grant:'2'.repeat(32),instance,issued_at:980,
  object_id:'3'.repeat(32),sha256:'f'.repeat(64),size_bytes:9*1024*1024,version:1}
const original=sort(m),manifest_b64=Buffer.from(original).toString('base64url')
const manifest_sha256=createHash('sha256').update(original).digest('hex')
const exactIntention={owner,origin,manifest_b64,authorization_id:'9'.repeat(32)}
const invitationAuthorization={owner,origin,authorization_id:'a'.repeat(32)}
const corroborated={context,identity_ref:'4'.repeat(32),identity_at:1000,purpose:'vault-export-identity'}
const review_id=Buffer.alloc(32,42).toString('base64url')
function state(){
  let row,one=Promise.resolve()
  return {inspect:()=>row,atomic(fn){const next=one.then(()=>{
    const v=fn(structuredClone(row));row=structuredClone(v.next);return v.result
  });one=next.catch(()=>{});return next}}
}
function fixture(overrides={}){
  const reviewStore=state(),candidateStore=state(),provider=[],evidence=[],candidateStages=[]
  let time=1000
  const provenance=async(input)=>{
    provider.push(input)
    return {instance:m.instance,object_id:m.object_id,sha256:m.sha256,size_bytes:m.size_bytes,status:'verified',...overrides.provenance}
  }
  const stageEvidence=async(input)=>{
    evidence.push(input)
    return {review_id,object_id:m.object_id,sha256:m.sha256,size_bytes:m.size_bytes,manifest_sha256,expires_at:1090,...overrides.evidence}
  }
  const stageCandidate=async(input)=>{
    candidateStages.push(input)
    return {enrollment_id:'8'.repeat(32),...overrides.candidate}
  }
  const review=()=>new ReviewProducer({config,store:reviewStore,clock:()=>time,provenance,stageEvidence})
  const candidates=()=>new CandidateStaging({config,store:candidateStore,clock:()=>time,stageCandidate})
  return {review,candidates,provider,evidence,candidateStages,reviewStore,candidateStore,clock:(a)=>{time=a}}
}
test('exact preauthorized invitation attaches one fresh identity to verified custody and original manifest',async()=>{
  const f=fixture(),p=f.review()
  await assert.rejects(p.intake(corroborated))
  const invited=await p.authorize(exactIntention)
  assert.doesNotMatch(JSON.stringify(f.reviewStore.inspect()),new RegExp(invited.invite))
  assert.deepEqual(await p.bind({context,invite:invited.invite}),{status:'review-bound'})
  const lease=await Promise.allSettled([p.intake(corroborated),f.review().intake(corroborated)])
  assert.equal(lease.filter(x=>x.status==='fulfilled').length,1)
  assert.deepEqual(lease.find(x=>x.status==='fulfilled').value,{status:'identity-received',review_id})
  assert.deepEqual(f.provider,[{instance,object_id:m.object_id},{instance,object_id:m.object_id}])
  assert.deepEqual(f.evidence,[{manifest_b64,session_id:context.session_id,origin,identity_ref:corroborated.identity_ref,
    identity_at:1000,owner_id:owner}])
  await assert.rejects(p.authorize(exactIntention))
  f.clock(1250)
  await assert.rejects(p.authorize(exactIntention))
})
test('wrong session/custody, expired invite and forged returned review are refused without fallback',async()=>{
  const wrong=fixture({provenance:{sha256:'0'.repeat(64)}})
  await assert.rejects(wrong.review().authorize(exactIntention));assert.deepEqual(wrong.evidence,[])
  const f=fixture({evidence:{size_bytes:3000}}),p=f.review(),{invite}=await p.authorize(exactIntention)
  await assert.rejects(p.bind({context:{...context,owner:'123'},invite}))
  await assert.rejects(p.bind({context,invite:Buffer.alloc(32,1).toString('base64url')}))
  await p.bind({context,invite})
  await assert.rejects(p.intake({...corroborated,context:{...context,session_id:'incorrect-session-for-approved-review'}}))
  await assert.rejects(p.intake({...corroborated,identity_at:980-40}))
  await assert.rejects(p.intake(corroborated))
  await assert.rejects(p.intake(corroborated))
  assert.equal(f.evidence.length,1)
  const stale=fixture()
  const created=await stale.review().authorize(exactIntention);stale.clock(created.expires_at)
  await assert.rejects(stale.review().bind({context,invite:created.invite}))
})
test('no unsigned caller typed manifest/provenance, and exact original bytes or instance cannot drift',async()=>{
  const f=fixture()
  for (const change of [
    {sha256:'x'.repeat(64)},{size_bytes:9*1024*1024+1},{instance:'0'.repeat(32)},{action:'decrypt'},
    {expires_at:1601},
  ]) await assert.rejects(f.review().authorize({...exactIntention,manifest_b64:Buffer.from(sort({...m,...change})).toString('base64url')}))
  await assert.rejects(f.review().authorize({...exactIntention,provenance:{status:'verified'}}))
  await assert.rejects(f.review().authorize({...exactIntention,manifest_b64:Buffer.from(' '+original).toString('base64url')}))
  assert.deepEqual(f.provider,[])
})
test('candidate invite is short single use and only stages exact signed HIVE session',async()=>{
  const f=fixture(),c=f.candidates()
  const issued=await c.authorize(invitationAuthorization)
  assert.doesNotMatch(JSON.stringify(f.candidateStore.inspect()),new RegExp(issued.invite))
  await assert.rejects(c.redeem({context:{...context,origin:'https://other.invalid'},invite:issued.invite}))
  const inputs={context,invite:issued.invite}
  const pair=await Promise.allSettled([c.redeem(inputs),f.candidates().redeem(inputs)])
  assert.ok(pair.some(x=>x.status==='fulfilled'&&x.value.enrollment_id==='8'.repeat(32)))
  assert.equal(pair.filter(x=>x.status==='fulfilled').length,1)
  assert.deepEqual(f.candidateStages,[context])
  assert.deepEqual(Object.keys(pair.find(x=>x.status==='fulfilled').value).sort(),['enrollment_id','status'])
  await assert.rejects(c.redeem(inputs))
  f.clock(1241)
  await assert.rejects(c.authorize(invitationAuthorization))
})
test('route-less worker exposes each named role one path only and no default HTTP handler',async()=>{
  registerHooks({resolve(specifier,context,next){
    if(specifier==='cloudflare:workers')return {shortCircuit:true,url:'data:text/javascript,'+
      encodeURIComponent('class X{constructor(ctx,env){this.ctx=ctx;this.env=env}}export {X as DurableObject,X as WorkerEntrypoint}')}
    return next(specifier,context)
  }})
  const w=await import('./entry-producer-worker.mjs')
  const calls=[]
  const e={VAULT_ENTRY_PRODUCER_INSTANCE:instance,VAULT_REVIEW_PRODUCER_ENABLED:'true',
    VAULT_CANDIDATE_STAGING_ENABLED:'true',VAULT_ENTRY_PRODUCER_STATE:{
      getByName(n){return {fetch(r){calls.push([n,new URL(r.url).pathname]);return new Response('ok')}}}
    }}
  const r=(host,path)=>new Request('https://'+host+path,{method:'POST',body:'{}',headers:{'content-type':'application/json'}})
  const rp='vault-review-intake.internal',cs='vault-candidate-staging.internal'
  assert.equal((await w.default.fetch(r(rp,'/v1/corroborated-vault-identity'))).status,403)
  assert.equal((await new w.VaultReviewIdentityIntake({},e).fetch(r(rp,'/v1/authorize-exact-review'))).status,403)
  assert.equal((await new w.VaultReviewOwnerBinding({},e).fetch(r(rp,'/v1/corroborated-vault-identity'))).status,403)
  assert.equal((await new w.VaultCandidateInvitationGateway({},e).fetch(r(cs,'/v1/authorize-candidate-invitation'))).status,403)
  assert.equal(calls.length,0)
  assert.equal((await new w.VaultReviewIntentAdmin({},e).fetch(r(rp,'/v1/authorize-exact-review'))).status,200)
  assert.equal((await new w.VaultCandidateInvitationGateway({},e).fetch(r(cs,'/v1/redeem-candidate-invitation'))).status,200)
  assert.deepEqual(calls,[[instance+':review','/v1/authorize-exact-review'],[instance+':candidate','/v1/redeem-candidate-invitation']])
  calls.length=0
  const handoff='vault-candidate-handoff.internal'
  const prestage=r(handoff,'/v1/prestage-candidate'), claim=r(handoff,'/v1/claim-candidate')
  assert.equal((await new w.VaultCandidatePrestageAdmin({},e).fetch(prestage)).status,403)
  const on={...e,VAULT_CANDIDATE_HANDOFF_ENABLED:'true'}
  assert.equal((await new w.VaultCandidateOwnerClaim({},on).fetch(prestage)).status,403)
  assert.equal((await new w.VaultCandidateOwnerClaim({},on).fetch(claim)).status,403)
  assert.equal((await new w.VaultCandidatePrestageAdmin({},on).fetch(claim)).status,403)
  assert.equal((await new w.VaultCandidateInvitationGateway({},on).fetch(r(cs,'/v1/redeem-candidate-invitation'))).status,403)
  assert.equal((await new w.VaultCandidateInvitationAdmin({},on).fetch(r(cs,'/v1/authorize-candidate-invitation'))).status,403)
  assert.equal((await w.default.fetch(prestage)).status,403)
  assert.equal((await new w.VaultCandidatePrestageAdmin({},on).fetch(prestage)).status,200)
  assert.deepEqual(calls,[[instance+':candidate-owner-handoff','/v1/prestage-candidate']])
})
