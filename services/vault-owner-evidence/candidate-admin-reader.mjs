import { WorkflowEntrypoint } from 'cloudflare:workers'
import { readConfirmedCandidate, denyHttp } from './candidate-admin-read-core.mjs'
export class VaultConfirmedCandidateReader extends WorkflowEntrypoint {
  run(event,step){return readConfirmedCandidate(this.env,event,step)}
}
export default {fetch:denyHttp}
