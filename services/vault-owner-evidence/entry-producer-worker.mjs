import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers'
import { CandidateOwnerHandoff, CandidateStaging, ReviewProducer } from './entry-producer.mjs'
import { ownerPolicy } from './owner-evidence.mjs'
import { verifiedLoginReview } from './login-review-producer.mjs'
import { candidateHumanAccess } from './candidate-owner-access.mjs'
import { atomic, deny, json, out, route } from './prerequisite-http.mjs'

const producer='https://vault-review-intake.internal'
const candidate='https://vault-candidate-staging.internal'
const handoff='https://vault-candidate-handoff.internal'
const handoffFlag='VAULT_CANDIDATE_HANDOFF_ENABLED'
const paths={
  prestage:'/v1/prestage-candidate',cancel:'/v1/cancel-candidate',check:'/v1/check-owner',claim:'/v1/claim-candidate',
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
// Only HIVE-UI's checked-login gateway receives this named binding.
export class VaultReviewLoginIntake extends WorkerEntrypoint {
  async fetch(r) {
    try {
      const e=this.env
      route(r,producer,['/v1/start-login-review'])
      if(e.VAULT_REVIEW_LOGIN_ENABLED!=='true'||!e.VAULT_PRODUCER_VERIFIED_CUSTODY||!e.VAULT_REVIEW_EVIDENCE_INTAKE||r.signal.aborted)return deny()
      const policy=ownerPolicy({VAULT_LOGIN_OWNER_EVIDENCE_ENABLED:'true',VAULT_OWNER_EVIDENCE_ENABLED:'true',
        VAULT_EVIDENCE_ORIGIN:e.VAULT_ENTRY_PRODUCER_ORIGIN,VAULT_EVIDENCE_INSTANCE:e.VAULT_ENTRY_PRODUCER_INSTANCE,
        VAULT_EVIDENCE_OWNER_ID:e.VAULT_ENTRY_PRODUCER_OWNER,VAULT_LOGIN_GATEWAY_KID:e.VAULT_LOGIN_GATEWAY_KID,
        VAULT_LOGIN_GATEWAY_PUBLIC_KEY_SPKI:e.VAULT_LOGIN_GATEWAY_PUBLIC_KEY_SPKI})
      const value=await verifiedLoginReview({policy,input:await json(r,2048),signal:r.signal,
        provenance:body=>call(e.VAULT_PRODUCER_VERIFIED_CUSTODY,'https://vault-provenance.internal/v1/verified-ciphertext-provenance',body,r.signal),
        stage:body=>call(e.VAULT_REVIEW_EVIDENCE_INTAKE,'https://vault-approval-evidence.internal/v1/stage-login',body,r.signal)})
      return out(200,value)
    }catch{return deny()}
  }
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
  fetch(r) { return this.env[handoffFlag]===undefined ? send(r,this.env,candidate,paths.candidateAuthorize,'VAULT_CANDIDATE_STAGING_ENABLED','candidate') : deny() }
}
export class VaultCandidateInvitationGateway extends WorkerEntrypoint {
  fetch(r) { return this.env[handoffFlag]===undefined ? send(r,this.env,candidate,paths.candidateRedeem,'VAULT_CANDIDATE_STAGING_ENABLED','candidate') : deny() }
}
// Deployment must bind this only to independently authenticated administration.
export class VaultCandidatePrestageAdmin extends WorkerEntrypoint {
  fetch(r) {
    try {
      const p=route(r,handoff,[paths.prestage,paths.cancel])
      if(r.headers.has('cf-access-jwt-assertion')||r.headers.has('authorization')) return deny()
      return send(r,this.env,handoff,p,handoffFlag,'candidate-owner-handoff')
    } catch { return deny() }
  }
}
// The gateway binds this role only. It cannot authorize/cancel a candidate.
export class VaultCandidateOwnerClaim extends WorkerEntrypoint {
  async fetch(r) {
    try {
      const p=route(r,handoff,[paths.check,paths.claim])
      if(!enabled(this.env,handoffFlag)||!this.env.VAULT_ENTRY_PRODUCER_STATE||
        r.headers.has('authorization')||!await candidateHumanAccess(r,this.env)||r.signal.aborted) return deny()
      if(p===paths.check) return Object.keys(await json(r,512)).length===0 ? out(200,{status:'owner-verified'}) : deny()
      // Verified assertion is deliberately not passed to storage or intake.
      const body=await json(r,512)
      if(r.signal.aborted) return deny()
      return await send(new Request(handoff+p,{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify(body),signal:r.signal,redirect:'error'}),this.env,handoff,p,handoffFlag,'candidate-owner-handoff')
    } catch { return deny() }
  }
}
async function call(binding,url,body,signal) {
  const result=await binding.fetch(new Request(url,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(body),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(3500)]):AbortSignal.timeout(4000),redirect:'error'}))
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
      const input=await json(r,host===handoff?512:undefined)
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
      } else if(host===handoff&&enabled(e,handoffFlag)&&e.VAULT_CANDIDATE_ROLE_INTAKE) {
        const p=route(r,host,[paths.prestage,paths.cancel,paths.claim])
        if(r.headers.has('cf-access-jwt-assertion')||r.headers.has('authorization')||r.signal.aborted) return deny()
        if(!/^[1-9][0-9]{0,11}$/.test(e.VAULT_CANDIDATE_HANDOFF_NOT_AFTER??'')) return deny()
        const core=new CandidateOwnerHandoff({config:{...config,authorizationId:e.VAULT_CANDIDATE_HANDOFF_AUTHORIZATION_ID,
          notAfter:Number(e.VAULT_CANDIDATE_HANDOFF_NOT_AFTER)},store,
          stageCandidate:(body,signal)=>call(e.VAULT_CANDIDATE_ROLE_INTAKE,'https://vault-enrollment.internal/v1/stage-candidate',body,signal),
        })
        if(p===paths.prestage) result=await core.prestage(input)
        else if(p===paths.cancel) result=await core.cancel(input)
        else result=await core.claim(input,r.signal)
      } else if(host===candidate&&e[handoffFlag]===undefined&&enabled(e,'VAULT_CANDIDATE_STAGING_ENABLED')&&e.VAULT_CANDIDATE_ROLE_INTAKE) {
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
