import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers'
import { OAuthTokenHolder } from './oauth-token-holder.mjs'
import { atomic, b64urlDecode, deny, json, out, route } from './prerequisite-http.mjs'
const host='https://vault-oauth-holder.internal'
const paths=['/v1/stage','/v1/take']
function ready(env) {
  return env.VAULT_OAUTH_HOLDER_ENABLED === 'true' && /^[a-z0-9-]{1,63}$/.test(env.VAULT_PREREQUISITES_INSTANCE ?? '')
}
export class VaultIdentityHolder extends WorkerEntrypoint {
  async fetch(r) {
    try {
      route(r,host,paths)
      return ready(this.env) && this.env.VAULT_TOKEN_STORE ?
        await this.env.VAULT_TOKEN_STORE.getByName(this.env.VAULT_PREREQUISITES_INSTANCE).fetch(r) : deny()
    } catch { return deny() }
  }
}
export class VaultTokenStore extends DurableObject {
  async fetch(r) {
    try {
      const path=route(r,host,paths)
      if (!ready(this.env)) return deny()
      const secret=b64urlDecode(this.env.VAULT_OAUTH_HOLDER_AES_KEY)
      const key=await crypto.subtle.importKey('raw',secret,{ name:'AES-GCM' },false,['encrypt','decrypt'])
      secret.fill(0)
      const service=new OAuthTokenHolder({ enabled:true,key,database:atomic(this.ctx.storage) })
      const value=await json(r)
      if (path === paths[0]) {
        if (!(await service.stage(value.d,value.token,value.expires))) return deny()
        // If expiry scheduling is uncertain, do not confirm a usable token.
        try { await this.ctx.storage.setAlarm(value.expires * 1000) }
        catch {
          await service.cancelUnscheduled(value.d)
          return deny()
        }
        return out(200,{ status:'staged' })
      }
      const token=await service.take(value.d,value.time)
      return token ? out(200,{token}) : deny()
    } catch { return deny() }
  }
  async alarm() {
    const state=await this.ctx.storage.get('single')
    if (!state) return
    if (Math.floor(Date.now()/1000) < state.expires) await this.ctx.storage.setAlarm(state.expires * 1000)
    else await this.ctx.storage.transaction(async (tx)=> {
      const current=await tx.get('single')
      if (current?.expires <= Math.floor(Date.now()/1000)) await tx.delete('single')
    })
  }
}
export default { fetch:()=>deny() }
