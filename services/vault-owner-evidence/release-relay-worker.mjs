import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers'
import { deny, durableDispatch, ownerFetch, policy, RelayState, runtimeFetch } from './release-relay.mjs'

export class VaultOutboundOwnerDownload extends WorkerEntrypoint {
  fetch(request) { return ownerFetch(request, this.env) }
}

export class VaultReleaseRelayState extends DurableObject {
  #relay

  fetch(request) {
    try {
      const { instance } = policy(this.env)
      this.#relay ??= new RelayState({
        instance,
        sockets: () => this.ctx.getWebSockets(),
        open: (attachment) => {
          const { 0: client, 1: server } = new WebSocketPair()
          this.ctx.acceptWebSocket(server)
          server.serializeAttachment(attachment)
          return new Response(null, { status: 101, webSocket: client })
        },
        admit: (id, expiry, now) => durableDispatch(this.ctx.storage, id, expiry, now),
      })
      return this.#relay.fetch(request)
    } catch { return deny() }
  }

  webSocketMessage(socket) {
    this.#relay?.clear(socket)
    socket.close(1008, 'closed')
  }

  webSocketClose(socket) { this.#relay?.clear(socket) }
  webSocketError(socket) { this.#relay?.clear(socket) }
}

export default { fetch: (request, env) => runtimeFetch(request, env) }
