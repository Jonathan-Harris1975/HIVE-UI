import { WorkerEntrypoint } from 'cloudflare:workers'
import { relay, noPublicRoute } from './relay.mjs'

export class VaultOwnerDownloadGateway extends WorkerEntrypoint {
  fetch(request) { return relay(request, this.env) }
}

export default { fetch: noPublicRoute }
