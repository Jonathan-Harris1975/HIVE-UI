import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers'
import { deny, durableDispatch, durableRelayHandoff, relayHistory, ownerFetch, policy, RelayState, runtimeFetch } from './release-relay.mjs'
import { ownerCustody } from './owner-custody.mjs'
import { readCoverage, recordCoverage, readCoverageRequest, canonicalCoverage } from './owner-coverage.mjs'
const result=value=>new Response(canonicalCoverage(value),{status:200,headers:{'content-type':'application/json','cache-control':'no-store'}})

export class VaultOutboundOwnerDownload extends WorkerEntrypoint {
  fetch(request) { return ownerFetch(request, this.env) }
}

export class VaultRelayHistory extends WorkerEntrypoint {
  fetch(request) {
    try {
      const c=policy(this.env)
      if(!c.receipts)return deny()
      const state=this.env.VAULT_RELEASE_RELAY_STATE.getByName(c.instance)
      if(request.method==='POST'&&request.url==='https://vault-release-relay-history.internal/v1/coverage')
        return state.fetch(new Request('https://vault-release-relay-do.internal/coverage',request))
      if(request.method!=='GET'||request.url!=='https://vault-release-relay-history.internal/v1/status'||request.body)return deny()
      return this.env.VAULT_RELEASE_RELAY_STATE.getByName(c.instance).fetch(new Request(
        'https://vault-release-relay-do.internal/history',{method:'GET',redirect:'error'}))
    } catch { return deny() }
  }
}

export class VaultReleaseRelayState extends DurableObject {
  #relay

  async fetch(request) {
    try {
      const { instance, receipts } = policy(this.env)
      if(receipts&&request.method==='POST'&&request.url==='https://vault-release-relay-do.internal/coverage')
        return result(await recordCoverage(this.ctx.storage,this.env,'relay',await readCoverageRequest(request)))
      const coverage=receipts?await readCoverage(this.ctx.storage,this.env,'relay'):null
      const history=receipts&&request.method==='GET'&&request.url==='https://vault-release-relay-do.internal/history'&&!request.body
      if(receipts&&!history&&!coverage)return deny()
      this.#relay ??= new RelayState({
        instance, receipts, authority: (action,work) => ownerCustody(this.env,action,work),
        sockets: () => this.ctx.getWebSockets(),
        open: (attachment) => {
          const { 0: client, 1: server } = new WebSocketPair()
          this.ctx.acceptWebSocket(server)
          server.serializeAttachment(attachment)
          return new Response(null, { status: 101, webSocket: client })
        },
        admit: (id, expiry, now, work) => durableDispatch(this.ctx.storage, id, expiry, now, work??null),
        handedOff:(work,now)=>durableRelayHandoff(this.ctx.storage,work,now),
        historyRead:()=>relayHistory(this.ctx.storage),
      })
      const response=await this.#relay.fetch(request)
      return history&&response.status===200?result({...await response.json(),coverage}):response
    } catch { return deny() }
  }

  async webSocketMessage(socket,message) {
    if (!this.#relay || (this.env.VAULT_OWNER_CUSTODY_ENABLED==='true'&&!await readCoverage(this.ctx.storage,this.env,'relay'))) { socket.close(1008,'closed'); return }
    await this.#relay.message(socket,message)
  }

  webSocketClose(socket) { this.#relay?.clear(socket) }
  webSocketError(socket) { this.#relay?.clear(socket) }
}

export default { fetch: (request, env) => runtimeFetch(request, env) }
