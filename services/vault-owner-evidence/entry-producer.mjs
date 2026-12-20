const HEX = /^[a-f0-9]{32}$/
const DIGEST = /^[a-f0-9]{64}$/
const OWNER = /^[1-9][0-9]{0,15}$/
const SID = /^[A-Za-z0-9_-]{16,64}$/
const INVITE = /^[A-Za-z0-9_-]{43}$/
const MAX = 9 * 1024 * 1024
const reviewPurpose = 'vault-export-identity'
const enc = new TextEncoder()
const dec = new TextDecoder('utf-8', {fatal:true,ignoreBOM:true})
const manifestKeys = ['action','expires_at','grant','instance','issued_at','object_id','sha256','size_bytes','version']
function is(v,re) { return typeof v === 'string' && re.test(v) }
function demand(ok) { if(!ok) throw Error('vault intake denied') }
function exact(o,k) {
  return o && Object.getPrototypeOf(o) === Object.prototype && Object.keys(o).length === k.length
    && k.every(key=>Object.hasOwn(o,key))
}
function canon(o) { return JSON.stringify(Object.fromEntries(Object.entries(o).sort(([a],[b])=>a<b?-1:a>b?1:0))) }
function b64(bytes) { return btoa(String.fromCharCode(...bytes)).replace(/=+$/,'').replaceAll('+','-').replaceAll('/','_') }
function raw(value,max) {
  demand(is(value,/^[A-Za-z0-9_-]+$/) && value.length <= max)
  const bytes=Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),v=>v.charCodeAt(0))
  demand(b64(bytes)===value)
  return bytes
}
function invite() { return b64(crypto.getRandomValues(new Uint8Array(32))) }
async function sha(bytes) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))]
  .map(v=>v.toString(16).padStart(2,'0')).join('') }
function epoch(v) { return Number.isSafeInteger(v)&&v>0 }
function bytes(v) { return epoch(v)&&v<=MAX }
function manifest(rawManifest,instance,now) {
  const original=raw(rawManifest,4096), text=dec.decode(original)
  const m=JSON.parse(text)
  demand(original.length<=2048 && exact(m,manifestKeys) && canon(m)===text && m.version===1 && m.action==='export-ciphertext'
    && m.instance===instance && is(m.grant,HEX)&&is(m.object_id,HEX)&&is(m.sha256,DIGEST)&&bytes(m.size_bytes)
    && epoch(m.issued_at)&&epoch(m.expires_at)&&m.issued_at<=now&&now<m.expires_at&&m.expires_at-m.issued_at<=600)
  return {m,original}
}
function settings(config) {
  demand(config?.enabled === true && is(config.instance,HEX)&&is(config.owner,OWNER))
  const origin=new URL(config.origin)
  demand(origin.origin===config.origin&&origin.protocol==='https:'&&!origin.port&&/[.]/.test(origin.hostname))
  return config
}
function checkContext(c,cfg) {
  demand(exact(c,['owner','origin','session_id'])&&c.owner===cfg.owner&&c.origin===cfg.origin&&is(c.session_id,SID))
  return c.session_id
}

export class ReviewProducer {
  constructor({ config,store,provenance,stageEvidence,clock=()=>Math.floor(Date.now()/1000) }) {
    this.config=settings(config)
    demand(store?.atomic&&typeof provenance==='function'&&typeof stageEvidence==='function')
    Object.assign(this,{store,provenance,stageEvidence,clock})
  }
  async matching(m) {
    const result=await this.provenance({instance:m.instance,object_id:m.object_id})
    demand(exact(result,['instance','object_id','sha256','size_bytes','status']) &&
      result.status==='verified'&&result.instance===m.instance&&result.object_id===m.object_id&&
      result.sha256===m.sha256&&result.size_bytes===m.size_bytes)
  }
  async authorize(input) {
    demand(exact(input,['authorization_id','manifest_b64','owner','origin'])&&is(input.authorization_id,HEX)
      && input.origin===this.config.origin&&input.owner===this.config.owner)
    const at=this.clock()
    const {m}=manifest(input.manifest_b64,this.config.instance,at)
    // Private authorization is not itself proof of valid ciphertext custody.
    await this.matching(m)
    const token=invite(), hash=await sha(raw(token,43))
    const expires=Math.min(m.expires_at,at+240)
    return this.store.atomic((row)=>{
      const now=this.clock()
      demand((!row||row.purge<=now)&&now<expires)
      return {next:{status:'authorized',expires,purge:m.expires_at,hash,authorization_id:input.authorization_id,manifest_b64:input.manifest_b64},
        result:{status:'review-invited',invite:token,expires_at:expires}}
    })
  }
  async bind(input) {
    demand(exact(input,['context','invite'])&&is(input.invite,INVITE))
    const session=checkContext(input.context,this.config)
    const hash=await sha(raw(input.invite,43))
    return this.store.atomic((row)=>{
      const now=this.clock()
      demand(row?.status==='authorized'&&now<row.expires&&row.hash===hash)
      return {next:{status:'session-bound',session,expires:row.expires,purge:row.purge,
        authorization_id:row.authorization_id,manifest_b64:row.manifest_b64},result:{status:'review-bound'}}
    })
  }
  async intake(input) {
    demand(exact(input,['context','identity_at','identity_ref','purpose']) &&
      input.purpose===reviewPurpose&&is(input.identity_ref,HEX)&&epoch(input.identity_at))
    const session=checkContext(input.context,this.config)
    const leased=await this.store.atomic((row)=>{
      const now=this.clock()
      demand(row?.status==='session-bound'&&row.session===session&&now<row.expires&&input.identity_at<=now&&
        input.identity_at+30>now)
      return {next:{status:'consumed',expires:row.expires,purge:row.purge},result:row}
    })
    // Once consumed, uncertain responses are not automatically retried.
    const {m,original}=manifest(leased.manifest_b64,this.config.instance,this.clock())
    await this.matching(m)
    const r=await this.stageEvidence({manifest_b64:leased.manifest_b64,session_id:session,
      origin:this.config.origin,identity_ref:input.identity_ref,identity_at:input.identity_at,owner_id:this.config.owner})
    const now=this.clock()
    const hash=await sha(original)
    demand(exact(r,['review_id','object_id','sha256','size_bytes','manifest_sha256','expires_at'])&&is(r.review_id,INVITE)
      && r.object_id===m.object_id&&r.sha256===m.sha256&&r.size_bytes===m.size_bytes&&r.manifest_sha256===hash
      && epoch(r.expires_at)&&now<r.expires_at&&r.expires_at<=m.expires_at&&r.expires_at<=input.identity_at+90
      && now<leased.expires)
    demand(raw(r.review_id,43).length===32)
    return {status:'identity-received',review_id:r.review_id}
  }
}

export class CandidateStaging {
  constructor({config,store,stageCandidate,clock=()=>Math.floor(Date.now()/1000)}) {
    this.config=settings(config)
    demand(store?.atomic&&typeof stageCandidate==='function')
    Object.assign(this,{store,stageCandidate,clock})
  }
  async authorize(input) {
    demand(exact(input,['authorization_id','origin','owner'])&&is(input.authorization_id,HEX)&&
      input.origin===this.config.origin&&input.owner===this.config.owner)
    const token=invite(),hash=await sha(raw(token,43))
    return this.store.atomic((row)=>{
      const at=this.clock(),expires=at+240
      demand(!row||row.purge<=at||row.expires<=at&&row.authorization_id!==input.authorization_id)
      return {next:{status:'candidate-invited',hash,expires,purge:at+600,authorization_id:input.authorization_id},
        result:{status:'candidate-invited',invite:token,expires_at:expires}}
    })
  }
  async redeem(input) {
    demand(exact(input,['context','invite'])&&is(input.invite,INVITE))
    checkContext(input.context,this.config)
    const hash=await sha(raw(input.invite,43))
    const expires=await this.store.atomic((row)=>{
      const now=this.clock()
      demand(row?.status==='candidate-invited'&&row.hash===hash&&now<row.expires)
      return {next:{status:'consumed',expires:row.expires,purge:row.purge,authorization_id:row.authorization_id},result:row.expires}
    })
    const r=await this.stageCandidate(input.context)
    demand(this.clock()<expires&&exact(r,['enrollment_id'])&&is(r.enrollment_id,HEX))
    return {status:'candidate-staged',enrollment_id:r.enrollment_id}
  }
}

// One slot per instance. This does not mint an invitation. Storage never
// receives an Access assertion, HIVE session, WebAuthn body or credential.
export class CandidateOwnerHandoff {
  constructor({config,store,stageCandidate,clock=()=>Math.floor(Date.now()/1000)}) {
    this.config=settings(config)
    demand(is(config.authorizationId,HEX)&&epoch(config.notAfter)&&store?.atomic&&typeof stageCandidate==='function')
    Object.assign(this,{store,stageCandidate,clock})
  }
  adminInput(input) {
    demand(exact(input,['authorization_id','origin','owner'])&&input.authorization_id===this.config.authorizationId
      && input.origin===this.config.origin&&input.owner===this.config.owner)
  }
  async prestage(input) {
    this.adminInput(input)
    return this.store.atomic((row)=>{
      const at=this.clock(), expires=this.config.notAfter
      demand(at<expires&&expires-at<=240)
      demand(!row||row.expires<=at&&row.expires<expires&&row.id!==input.authorization_id)
      return {next:{state:'ready',id:input.authorization_id,expires},result:{status:'candidate-ready'}}
    })
  }
  async cancel(input) {
    this.adminInput(input)
    return this.store.atomic((row)=>{
      // Cancellation before operator start is also terminal for this approval.
      const at=this.clock(), expires=this.config.notAfter
      demand((!row||row.id===input.authorization_id||row.expires<=at&&row.expires<expires)
        && at<expires&&expires-at<=240)
      return {next:{state:'cancelled',id:input.authorization_id,expires},result:{status:'candidate-cancelled'}}
    })
  }
  async claim(input, signal) {
    demand(exact(input,['context']))
    checkContext(input.context,this.config)
    const expires=await this.store.atomic((row)=>{
      const at=this.clock()
      demand(!signal?.aborted&&row?.state==='ready'&&row.id===this.config.authorizationId&&row.expires===this.config.notAfter&&at<row.expires)
      return {next:{...row,state:'consumed'},result:row.expires}
    })
    // Unknown/aborted replies must not re-arm the slot or restage intake.
    demand(!signal?.aborted&&this.clock()<expires)
    const r=await this.stageCandidate(input.context,signal)
    demand(!signal?.aborted&&this.clock()<expires&&exact(r,['enrollment_id'])&&is(r.enrollment_id,HEX))
    // Re-check cancellation without re-arming or returning stored context.
    await this.store.atomic((row)=>{
      demand(!signal?.aborted&&row?.state==='consumed'&&row.id===this.config.authorizationId&&this.clock()<expires)
      return {next:row}
    })
    return {status:'candidate-staged',enrollment_id:r.enrollment_id}
  }
}
