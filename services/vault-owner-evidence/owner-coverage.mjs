// An exact, reviewed legacy-closed evidence baseline, never a generic enable flag.
// Only the existing private named history binding can propose this marker.
const KEY='owner-coverage-v1'
const fields=['version','baselineId','evidenceHash','ownerPathsClosed','workerCount','deploymentCount','coverageSince','ownerEvidenceVersion','relayVersion','selectedSourceSha']
const extended=['inventoryHash','deploymentEvidenceHash']
const signed=['coverageSigningKid','coverageSignature']
const digest=/^[a-f0-9]{64}$/
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const match=(v,re)=>typeof v==='string'&&re.test(v)
const canonical=v=>JSON.stringify(Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])))
export function validCoverage(v, now=Date.now()) {
  if(!v||Object.getPrototypeOf(v)!==Object.prototype||![1,2,3].includes(v.version))return false
  const versionFields={
    1:fields,
    2:[...fields,...extended],
    3:[...fields,...extended,...signed],
  }
  const selected=versionFields[v.version]
  return Object.keys(v).length===selected.length&&
    selected.every(k=>Object.hasOwn(v,k))&&match(v.baselineId,/^[a-f0-9]{32}$/)&&
    match(v.evidenceHash,/^[a-f0-9]{64}$/)&&v.ownerPathsClosed===true&&
    (v.version===1 ? v.workerCount===10&&v.deploymentCount===19 :
      v.workerCount===14&&Number.isSafeInteger(v.deploymentCount)&&v.deploymentCount>=23&&v.deploymentCount<=3584
      &&match(v.inventoryHash,digest)&&match(v.deploymentEvidenceHash,digest))&&
    match(v.coverageSince,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)&&Number.isFinite(Date.parse(v.coverageSince))&&
    new Date(v.coverageSince).toISOString()===v.coverageSince&&Date.parse(v.coverageSince)<=now&&
    match(v.ownerEvidenceVersion,UUID)&&match(v.relayVersion,UUID)&&v.ownerEvidenceVersion!==v.relayVersion&&
    match(v.selectedSourceSha,/^[a-f0-9]{40}$/)&&
    (v.version!==3||match(v.coverageSigningKid,/^[A-Za-z0-9_-]{8,80}$/)&&match(v.coverageSignature,/^[A-Za-z0-9_-]{86}$/))
}
export function matchesCoverageVersion(env, v, role) {
  return Boolean(validCoverage(v)&&(env.VAULT_OWNER_COVERAGE_SIGNING_KID===undefined||v.version===3)&&['evidence','relay'].includes(role)&&env.VAULT_OWNER_CUSTODY_ENABLED==='true'&&
    env.VAULT_OWNER_CUSTODY_SOURCE_SHA===v.selectedSourceSha&&
    env.CF_VERSION_METADATA?.id===v[role==='evidence'?'ownerEvidenceVersion':'relayVersion']&&
    (v.version===1 ||
      (v.version===2?env.VAULT_OWNER_CUSTODY_BASELINE_HASH===v.evidenceHash:
        env.VAULT_OWNER_COVERAGE_SIGNING_KID===v.coverageSigningKid&&match(env.VAULT_OWNER_COVERAGE_PUBLIC_KEY_SPKI,/^[A-Za-z0-9_-]{59}$/))&&
      env.VAULT_OWNER_CUSTODY_INVENTORY_HASH===v.inventoryHash&&
      env.VAULT_OWNER_CUSTODY_DEPLOYMENT_EVIDENCE_HASH===v.deploymentEvidenceHash&&
      env.VAULT_OWNER_CUSTODY_DEPLOYMENT_COUNT===String(v.deploymentCount)))
}
async function verifyCoverageSignature(env,v) {
  if(v.version!==3)return true
  try {
    const decode=s=>{
      const bytes=Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0))
      if(btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')!==s)throw Error('coverage denied')
      return bytes
    }
    const {coverageSignature,...payload}=v
    const key=await crypto.subtle.importKey('spki',decode(env.VAULT_OWNER_COVERAGE_PUBLIC_KEY_SPKI),'Ed25519',false,['verify'])
    return await crypto.subtle.verify('Ed25519',key,decode(coverageSignature),new TextEncoder().encode('sage-vault-owner-coverage/v3\n'+canonical(payload)))
  } catch {return false}
}
export async function readCoverage(storage,env,role) {
  const v=await storage.get(KEY)
  return matchesCoverageVersion(env,v,role)&&await verifyCoverageSignature(env,v)?v:null
}
export async function recordCoverage(storage,env,role,v) {
  if(!matchesCoverageVersion(env,v,role)||!await verifyCoverageSignature(env,v)) throw Error('coverage denied')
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
