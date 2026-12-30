// An exact, reviewed legacy-closed evidence baseline, never a generic enable flag.
// Only the existing private named history binding can propose this marker.
const KEY='owner-coverage-v1'
const fields=['version','baselineId','evidenceHash','ownerPathsClosed','workerCount','deploymentCount','coverageSince','ownerEvidenceVersion','relayVersion','selectedSourceSha']
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const match=(v,re)=>typeof v==='string'&&re.test(v)
const canonical=v=>JSON.stringify(Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])))
export function validCoverage(v, now=Date.now()) {
  return v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===fields.length&&
    fields.every(k=>Object.hasOwn(v,k))&&v.version===1&&match(v.baselineId,/^[a-f0-9]{32}$/)&&
    match(v.evidenceHash,/^[a-f0-9]{64}$/)&&v.ownerPathsClosed===true&&v.workerCount===10&&v.deploymentCount===19&&
    match(v.coverageSince,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)&&Number.isFinite(Date.parse(v.coverageSince))&&
    new Date(v.coverageSince).toISOString()===v.coverageSince&&Date.parse(v.coverageSince)<=now&&
    match(v.ownerEvidenceVersion,UUID)&&match(v.relayVersion,UUID)&&v.ownerEvidenceVersion!==v.relayVersion&&
    match(v.selectedSourceSha,/^[a-f0-9]{40}$/)
}
export function matchesCoverageVersion(env, v, role) {
  return Boolean(validCoverage(v)&&['evidence','relay'].includes(role)&&env.VAULT_OWNER_CUSTODY_ENABLED==='true'&&
    env.VAULT_OWNER_CUSTODY_SOURCE_SHA===v.selectedSourceSha&&
    env.CF_VERSION_METADATA?.id===v[role==='evidence'?'ownerEvidenceVersion':'relayVersion'])
}
export async function readCoverage(storage,env,role) {
  const v=await storage.get(KEY)
  return matchesCoverageVersion(env,v,role)?v:null
}
export async function recordCoverage(storage,env,role,v) {
  if(!matchesCoverageVersion(env,v,role)) throw Error('coverage denied')
  return storage.transaction(async tx=>{
    const before=await tx.get(KEY)
    // Equality is the only allowed re-read. Never overwrite a historical baseline.
    if(before!==undefined&&(!validCoverage(before)||canonical(before)!==canonical(v))) throw Error('coverage denied')
    if(before===undefined) await tx.put(KEY,v)
    return {...v,covered:true}
  })
}
export function sameCoverage(a,b) { return Boolean(validCoverage(a)&&validCoverage(b)&&canonical(a)===canonical(b)) }
export function coverageAck(v,proposal) {
  if(!v||v.covered!==true) return false
  const {covered,...marker}=v
  return sameCoverage(marker,proposal)
}
export async function readCoverageRequest(req) {
  if(req.method!=='POST'||req.headers.get('content-type')!=='application/json'||
    req.headers.has('content-encoding')||req.headers.has('transfer-encoding')) throw Error('coverage denied')
  const n=req.headers.get('content-length')
  if(n&&(!/^[1-9][0-9]{0,3}$/.test(n)||Number(n)>1024)) throw Error('coverage denied')
  const r=req.body?.getReader()
  if(!r) throw Error('coverage denied')
  const chunks=new Uint8Array(1024)
  let count=0,timer
  try {
    const expire=new Promise((_,reject)=>{ timer=setTimeout(()=>reject(Error('coverage denied')),3500) })
    for (;;) {
      const {value,done}=await Promise.race([r.read(),expire])
      if(done)break
      if(count+value.byteLength>1024)throw Error('coverage denied')
      chunks.set(value,count);count+=value.byteLength
    }
    if(!count||(n&&Number(n)!==count))throw Error('coverage denied')
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(chunks.subarray(0,count)),v=JSON.parse(raw)
    if(!validCoverage(v)||canonical(v)!==raw)throw Error('coverage denied')
    return v
  } finally { clearTimeout(timer);void r.cancel().catch(()=>{});r.releaseLock() }
}
export const canonicalCoverage=canonical
