import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers'
import { GithubVaultIdentity } from './oauth-identity.mjs'
import { VaultEnrollment } from './enrollment.mjs'
import { atomic, deny, json, out, route } from './prerequisite-http.mjs'

const enHost='https://vault-enrollment.internal'
const idHost='https://vault-identity.internal'
const holderHost='https://vault-oauth-holder.internal'
const intake=['/v1/stage-candidate']
const enrol=['/v1/options','/v1/register','/v1/confirm-candidate']
const admin=['/v1/candidate-by-fingerprint']
const idBrowser=['/v1/code-options','/v1/code-return']
const idRuntime=['/v1/resolve-export']
const instance = /^[a-z0-9-]{1,63}$/
const valid = (flag, name) => flag === 'true' && typeof name === 'string' && instance.test(name)
async function role(request, env, host, paths, binding, flag) {
  try {
    route(request,host,paths)
    if (!valid(env[flag],env.VAULT_PREREQUISITES_INSTANCE) || !env[binding]) return deny()
    return await env[binding].getByName(env.VAULT_PREREQUISITES_INSTANCE).fetch(request)
  } catch { return deny() }
}
export class VaultCandidateIntake extends WorkerEntrypoint {
  fetch(r) { return role(r,this.env,enHost,intake,'VAULT_CANDIDATES','VAULT_CANDIDATES_ENABLED') }
}
export class VaultCandidateGateway extends WorkerEntrypoint {
  fetch(r) { return role(r,this.env,enHost,enrol,'VAULT_CANDIDATES','VAULT_CANDIDATES_ENABLED') }
}
export class VaultCandidateAdminRead extends WorkerEntrypoint {
  fetch(r) { return role(r,this.env,enHost,admin,'VAULT_CANDIDATES','VAULT_CANDIDATES_ENABLED') }
}
export class VaultIdentityGateway extends WorkerEntrypoint {
  fetch(r) { return role(r,this.env,idHost,idBrowser,'VAULT_IDENTITY_LIFECYCLE','VAULT_IDENTITY_ENABLED') }
}
export class VaultIdentityResolver extends WorkerEntrypoint {
  fetch(r) { return role(r,this.env,idHost,idRuntime,'VAULT_IDENTITY_LIFECYCLE','VAULT_IDENTITY_ENABLED') }
}
export class VaultCandidates extends DurableObject {
  async fetch(r) {
    try {
      const e=this.env
      const path=route(r,enHost,[...intake,...enrol,...admin])
      if (!valid(e.VAULT_CANDIDATES_ENABLED,e.VAULT_PREREQUISITES_INSTANCE)) return deny()
      const op=new VaultEnrollment({ policy:{ enabled:true,owner:e.VAULT_PREREQUISITES_OWNER,
        origin:e.VAULT_PREREQUISITES_ORIGIN,rpId:e.VAULT_CANDIDATES_RPID,instance:e.VAULT_PREREQUISITES_INSTANCE },
        store:atomic(this.ctx.storage) })
      const input=await json(r)
      if (path === intake[0]) return out(200,{ enrollment_id: await op.stage(input) })
      if (path === enrol[0]) return out(200,await op.begin(input))
      if (path === enrol[1]) return out(200,await op.register(input))
      if (path === admin[0]) return out(200,await op.readCandidate(input))
      if (path === enrol[2]) {
        const shown=await op.confirmCandidate(input)
        try {
          const candidate=await this.ctx.storage.get('single')
          if (candidate?.fingerprint !== shown.fingerprint) return deny()
          await this.ctx.storage.setAlarm(candidate.expires * 1000)
        } catch {
          await op.abortUnscheduledCandidate(shown.fingerprint)
          return deny()
        }
        return out(200,shown)
      }
      return deny()
    } catch { return deny() }
  }
  async alarm() {
    const row=await this.ctx.storage.get('single')
    if (!row) return
    if (Math.floor(Date.now()/1000) < row.expires) {
      await this.ctx.storage.setAlarm(row.expires * 1000)
      return
    }
    await this.ctx.storage.transaction(async(tx)=>{
      const current=await tx.get('single')
      if (current?.expires <= Math.floor(Date.now()/1000)) await tx.delete('single')
    })
  }
}
function lookup(holder, path, input) {
  return holder.fetch(new Request(holderHost + path, { method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify(input),
    signal:AbortSignal.timeout(3500),redirect:'error' })).then(async (value) => {
    if (value.status !== 200 || value.headers.get('cache-control') !== 'no-store') throw Error('denied')
    return json(value)
  })
}
export class VaultIdentityLifecycle extends DurableObject {
  async fetch(r) {
    try {
      const e=this.env
      const path=route(r,idHost,[...idBrowser,...idRuntime])
      if (!valid(e.VAULT_IDENTITY_ENABLED,e.VAULT_PREREQUISITES_INSTANCE) || !e.VAULT_OAUTH_HOLDER) return deny()
      const holder=e.VAULT_OAUTH_HOLDER
      const core=new GithubVaultIdentity({ config:{ enabled:true,origin:e.VAULT_PREREQUISITES_ORIGIN,
        owner:e.VAULT_PREREQUISITES_OWNER,redirect:e.VAULT_IDENTITY_REDIRECT_URI,
        clientId:e.VAULT_IDENTITY_GITHUB_CLIENT_ID,clientSecret:e.VAULT_IDENTITY_GITHUB_CLIENT_SECRET },
        stateStore:atomic(this.ctx.storage),
        tokenStore:{
          stage(d, token, expires) { return lookup(holder,'/v1/stage',{ d,token,expires }).then((v)=>v.status === 'staged') },
          take(d, time) { return lookup(holder,'/v1/take',{ d,time }).then((v)=>v.token) },
        } })
      const input=await json(r)
      if (path === idBrowser[0]) return out(200,{ authorization_url:await core.start(input) })
      if (path === idBrowser[1]) return out(200,await core.complete(input))
      if (path === idRuntime[0]) return out(200,await core.resolveExport(input))
      return deny()
    } catch { return deny() }
  }
}
export default { fetch:()=>deny() }
