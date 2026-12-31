import { WorkflowEntrypoint } from 'cloudflare:workers'
const HEX=/^[a-f0-9]{64}$/
const ID=/^[a-f0-9]{32}$/
const PUB=/^[A-Za-z0-9_-]{1,2048}$/
const enc=new TextEncoder()
const now=()=>Math.floor(Date.now()/1000)
const exact=(o,keys)=>o&&Object.getPrototypeOf(o)===Object.prototype&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k))
const denied=()=>({status:'denied'})
const candidateKeys=['origin','rp_id','instance','owner','id','public_key','user_handle','counter']
const receiptKeys=['status','fingerprint','candidate','proposed_at','expires_at']
const canonical=o=>JSON.stringify(Object.fromEntries(Object.entries(o).sort(([a],[b])=>a<b?-1:a>b?1:0)))
const digest=async o=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(canonical(o))))].map(v=>v.toString(16).padStart(2,'0')).join('')
function allowed(env,event,at) {
  return env?.VAULT_ADMIN_READER_ENABLED==='true'&&HEX.test(env.VAULT_ADMIN_READER_FINGERPRINT??'')&&ID.test(env.VAULT_ADMIN_READER_INSTANCE_ID??'')
    &&event?.instanceId==='candidate-read-'+env.VAULT_ADMIN_READER_INSTANCE_ID&&exact(event.payload,['fingerprint'])
    &&event.payload.fingerprint===env.VAULT_ADMIN_READER_FINGERPRINT
    &&/^[1-9][0-9]{0,11}$/.test(env.VAULT_ADMIN_READER_NOT_AFTER??'')
    &&at<Number(env.VAULT_ADMIN_READER_NOT_AFTER)&&Number(env.VAULT_ADMIN_READER_NOT_AFTER)-at<=240
    &&ID.test(env.VAULT_ADMIN_READER_VAULT_INSTANCE??'')&&/^[1-9][0-9]{0,15}$/.test(env.VAULT_ADMIN_READER_OWNER??'')
    &&env.VAULT_ADMIN_READER_ORIGIN==='https://hive.jonathan-harris.online'&&env.VAULT_ADMIN_CANDIDATE_READ
}
export async function readConfirmedCandidate(env,event,step,clock=now) {
  if(!allowed(env,event,clock()))return denied()
  return step.do('read-confirmed-public-candidate',{retries:{limit:0,delay:'1 second'},timeout:'10 seconds'},async()=>{
    if(!allowed(env,event,clock()))return denied()
    try{
      const r=await env.VAULT_ADMIN_CANDIDATE_READ.fetch(new Request('https://vault-enrollment.internal/v1/candidate-by-fingerprint',{
        method:'POST',redirect:'manual',headers:{'content-type':'application/json'},body:JSON.stringify({fingerprint:event.payload.fingerprint}),signal:AbortSignal.timeout(4000)
      }))
      if(r.status!==200||r.headers.get('cache-control')!=='no-store'||!r.body)return denied()
      const reader=r.body.getReader();let data='',count=0;const decoder=new TextDecoder('utf-8',{fatal:true})
      try{for(;;){const {done,value}=await reader.read();if(done)break;if(!(value instanceof Uint8Array)||(count+=value.byteLength)>7000)return denied();data+=decoder.decode(value,{stream:true})} data+=decoder.decode()}finally{try{void reader.cancel().catch(()=>{})}catch{}reader.releaseLock()}
      const value=JSON.parse(data),c=value?.candidate,at=clock();
      if(!allowed(env,event,at)||!exact(value,receiptKeys)||value.status!=='public-credential-candidate'||value.fingerprint!==event.payload.fingerprint
        ||!Number.isSafeInteger(value.proposed_at)||!Number.isSafeInteger(value.expires_at)||value.proposed_at>at||at>=value.expires_at||value.expires_at!==value.proposed_at+600
        ||!exact(c,candidateKeys)||c.origin!==env.VAULT_ADMIN_READER_ORIGIN||c.rp_id!==new URL(c.origin).hostname||c.instance!==env.VAULT_ADMIN_READER_VAULT_INSTANCE||c.owner!==env.VAULT_ADMIN_READER_OWNER
        ||!PUB.test(c.id)||!PUB.test(c.public_key)||!PUB.test(c.user_handle)||!Number.isSafeInteger(c.counter)||c.counter<0||await digest(c)!==value.fingerprint)return denied()
      // Public pin only, already explicitly confirmed out of band. No
      // installation/authorization endpoint. Delete exact Workflow instance
      // after verified pin installation or expiry, even if unused.
      return value
    }catch{return {status:'uncertain-hold'}}
  })
}
export class VaultConfirmedCandidateReader extends WorkflowEntrypoint {
  run(event,step){return readConfirmedCandidate(this.env,event,step)}
}
export default {fetch:()=>new Response('Not found',{status:404,headers:{'cache-control':'no-store'}})}
