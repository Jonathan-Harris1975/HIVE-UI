import assert from 'node:assert/strict';import test from 'node:test';import {register} from 'node:module';import {createHash} from 'node:crypto';
const shim='data:text/javascript,'+encodeURIComponent('export class WorkflowEntrypoint {}')
register('data:text/javascript,'+encodeURIComponent(`export function resolve(s,c,next){if(s==='cloudflare:workers')return {url:${JSON.stringify(shim)},shortCircuit:true};return next(s,c)}`),import.meta.url)
const {default:entry,readConfirmedCandidate}=await import('./candidate-admin-reader.mjs')
const now=Math.floor(Date.now()/1000),id='a'.repeat(32),instance='b'.repeat(32),owner='123',origin='https://hive.jonathan-harris.online'
const c={origin,rp_id:'hive.jonathan-harris.online',instance,owner,id:'fixture',public_key:'public',user_handle:'handle',counter:1}
const fingerprint=createHash('sha256').update(JSON.stringify(c,Object.keys(c).sort())).digest('hex')
const receipt={status:'public-credential-candidate',fingerprint,candidate:c,proposed_at:now-10,expires_at:now+590}
function fixture(result=receipt){
 let calls=0,steps=0;const env={VAULT_ADMIN_READER_ENABLED:'true',VAULT_ADMIN_READER_FINGERPRINT:fingerprint,VAULT_ADMIN_READER_INSTANCE_ID:id,VAULT_ADMIN_READER_NOT_AFTER:String(now+120),VAULT_ADMIN_READER_VAULT_INSTANCE:instance,VAULT_ADMIN_READER_OWNER:owner,VAULT_ADMIN_READER_ORIGIN:origin,VAULT_ADMIN_CANDIDATE_READ:{fetch:async req=>{calls++;assert.equal(req.url,'https://vault-enrollment.internal/v1/candidate-by-fingerprint');assert.equal(req.redirect,'manual');assert.deepEqual(await req.json(),{fingerprint});return Response.json(result,{headers:{'cache-control':'no-store'}})}}};const event={instanceId:'candidate-read-'+id,payload:{fingerprint}},step={do:async(n,opts,fn)=>{steps++;assert.equal(opts.retries.limit,0);return fn()}};return {env,event,step,state:()=>({calls,steps})}
}
test('closed by default; exact externally confirmed fingerprint and immutable workflow instance ID only',async()=>{
 assert.equal(entry.fetch().status,404)
 for(const change of ['off','wrong_id','wrong_fingerprint','extra','expired']){
  const f=fixture();switch(change){case'off':f.env.VAULT_ADMIN_READER_ENABLED='false';break;case'wrong_id':f.event.instanceId='other';break;case'wrong_fingerprint':f.event.payload.fingerprint='0'.repeat(64);break;case'extra':f.event.payload.extra='bad';break;case'expired':f.env.VAULT_ADMIN_READER_NOT_AFTER=String(now-1);break}
  assert.deepEqual(await readConfirmedCandidate(f.env,f.event,f.step,()=>now),{status:'denied'});assert.deepEqual(f.state(),{calls:0,steps:0});
 }
 const f=fixture();assert.deepEqual(await readConfirmedCandidate(f.env,f.event,f.step,()=>now),receipt);assert.deepEqual(f.state(),{calls:1,steps:1})
})
test('altered owner, public key, instance, expired or extra response fields denied',async()=>{
 for(const result of [{...receipt,candidate:{...c,owner:'456'}},{...receipt,candidate:{...c,public_key:'changed'}},{...receipt,candidate:{...c,instance:'0'.repeat(32)}},{...receipt,expires_at:now-1},{...receipt,secret:'unexpected'}]){const f=fixture(result);assert.deepEqual(await readConfirmedCandidate(f.env,f.event,f.step,()=>now),{status:'denied'});assert.equal(f.state().calls,1)}
})
