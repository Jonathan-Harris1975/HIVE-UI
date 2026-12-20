import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers'
import { CandidateStaging, ReviewProducer } from './entry-producer.mjs'
import { atomic, deny, json, out, route } from './prerequisite-http.mjs'

const producer='https://vault-review-intake.internal'
const candidate='https://vault-candidate-staging.internal'
const paths={
  reviewAuthorize:'/v1/authorize-exact-review',reviewBind:'/v1/bind-exact-review',reviewIntake:'/v1/corroborated-vault-identity',
  candidateAuthorize:'/v1/authorize-candidate-invitation',candidateRedeem:'/v1/redeem-candidate-invitation',
}
const instance=/^[a-f0-9]{32}$/
function enabled(env,flag) {
  return env[flag]==='true'&&instance.test(env.VAULT_ENTRY_PRODUCER_INSTANCE ?? '')
}
async function send(request,env,host,path,flag,name) {
  try {
    route(request,host,[path])
    if(!enabled(env,flag)||!env.VAULT_ENTRY_PRODUCER_STATE)return deny()
    return await env.VAULT_ENTRY_PRODUCER_STATE.getByName(env.VAULT_ENTRY_PRODUCER_INSTANCE+':'+name).fetch(request)
  } catch { return deny() }
}
export class VaultReviewIntentAdmin extends WorkerEntrypoint {
  fetch(r) { return send(r,this.env,producer,paths.reviewAuthorize,'VAULT_REVIEW_PRODUCER_ENABLED','review') }
}
export class VaultReviewOwnerBinding extends WorkerEntrypoint {
  fetch(r) { return send(r,this.env,producer,paths.reviewBind,'VAULT_REVIEW_PRODUCER_ENABLED','review') }
}
export class VaultReviewIdentityIntake extends WorkerEntrypoint {
  fetch(r) { return send(r,this.env,producer,paths.reviewIntake,'VAULT_REVIEW_PRODUCER_ENABLED','review') }
}
export class VaultCandidateInvitationAdmin extends WorkerEntrypoint {
  fetch(r) { return send(r,this.env,candidate,paths.candidateAuthorize,'VAULT_CANDIDATE_STAGING_ENABLED','candidate') }
}
export class VaultCandidateInvitationGateway extends WorkerEntrypoint {
  fetch(r) { return send(r,this.env,candidate,paths.candidateRedeem,'VAULT_CANDIDATE_STAGING_ENABLED','candidate') }
}
async function call(binding,url,body) {
  const result=await binding.fetch(new Request(url,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(body),signal:AbortSignal.timeout(4000),redirect:'error'}))
  if(result.status!==200||result.headers.get('cache-control')!=='no-store') throw Error('denied')
  return json(result)
}
export class VaultEntryProducerState extends DurableObject {
  async fetch(r) {
    try {
      const e=this.env,host=new URL(r.url).origin
      const config={enabled:true,instance:e.VAULT_ENTRY_PRODUCER_INSTANCE,owner:e.VAULT_ENTRY_PRODUCER_OWNER,
        origin:e.VAULT_ENTRY_PRODUCER_ORIGIN}
      const store=atomic(this.ctx.storage)
      const input=await json(r)
      let result
      if(host===producer&&enabled(e,'VAULT_REVIEW_PRODUCER_ENABLED')&&e.VAULT_PRODUCER_VERIFIED_CUSTODY&&e.VAULT_REVIEW_EVIDENCE_INTAKE) {
        const p=route(r,host,[paths.reviewAuthorize,paths.reviewBind,paths.reviewIntake])
        const core=new ReviewProducer({config,store,
          provenance:(body)=>call(e.VAULT_PRODUCER_VERIFIED_CUSTODY,'https://vault-provenance.internal/v1/verified-ciphertext-provenance',body),
          stageEvidence:(body)=>call(e.VAULT_REVIEW_EVIDENCE_INTAKE,'https://vault-approval-evidence.internal/v1/stage',body),
        })
        if(p===paths.reviewAuthorize) result=await core.authorize(input)
        else if(p===paths.reviewBind) result=await core.bind(input)
        else result=await core.intake(input)
      } else if(host===candidate&&enabled(e,'VAULT_CANDIDATE_STAGING_ENABLED')&&e.VAULT_CANDIDATE_ROLE_INTAKE) {
        const p=route(r,host,[paths.candidateAuthorize,paths.candidateRedeem])
        const core=new CandidateStaging({config,store,
          stageCandidate:(body)=>call(e.VAULT_CANDIDATE_ROLE_INTAKE,'https://vault-enrollment.internal/v1/stage-candidate',body),
        })
        result=p===paths.candidateAuthorize?await core.authorize(input):await core.redeem(input)
      } else return deny()
      const state=await this.ctx.storage.get('single')
      if(state?.purge) await this.ctx.storage.setAlarm(state.purge*1000)
      return out(200,result)
    } catch { return deny() }
  }
  async alarm() {
    const state=await this.ctx.storage.get('single')
    if(state?.purge*1000>Date.now()) return this.ctx.storage.setAlarm(state.purge*1000)
    return this.ctx.storage.transaction(async(tx)=>{
      const current=await tx.get('single')
      if(current?.purge*1000<=Date.now())await tx.delete('single')
    })
  }
}
export default {fetch:()=>deny()}
