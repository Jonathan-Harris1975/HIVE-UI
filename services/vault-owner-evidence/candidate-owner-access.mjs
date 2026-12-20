import { createRemoteJWKSet, jwtVerify } from 'jose'

const issuerPattern = /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/
const audiencePattern = /^[a-f0-9]{64}$/
const subjectPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const assertionPattern = /^[A-Za-z0-9_-]{1,1200}\.[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{1,1200}$/
let cache
function knownKeys(issuer) {
  if (cache?.issuer !== issuer) cache = { issuer,
    keySet:createRemoteJWKSet(new URL('/cdn-cgi/access/certs',issuer),{timeoutDuration:2000,cooldownDuration:5000}) }
  return cache.keySet
}
export async function candidateHumanAccess(request, env, now=Math.floor(Date.now()/1000), keySet) {
  try {
    const {VAULT_CANDIDATE_ACCESS_ISSUER:issuer,VAULT_CANDIDATE_ACCESS_AUDIENCE:audience,
      VAULT_CANDIDATE_ACCESS_OWNER_SUB:subject}=env
    const assertion=request.headers.get('cf-access-jwt-assertion')
    if (![issuer,audience,subject].every(v=>typeof v==='string')||
      !issuerPattern.test(issuer)||!audiencePattern.test(audience)||!subjectPattern.test(subject)||
      typeof assertion!=='string'||!assertionPattern.test(assertion)||request.signal.aborted) return false
    const {payload}=await jwtVerify(assertion,keySet??knownKeys(issuer),{
      issuer,audience,algorithms:['RS256'],requiredClaims:['sub','iat','exp','type'],currentDate:new Date(now*1000),
    })
    return !request.signal.aborted&&payload.type==='app'&&payload.sub===subject&&payload.common_name===undefined
      && Array.isArray(payload.aud)&&payload.aud.length===1&&payload.aud[0]===audience
      && Number.isSafeInteger(payload.iat)&&payload.iat>0&&payload.iat<=now
      && Number.isSafeInteger(payload.exp)&&payload.exp>now
      && Number.isSafeInteger(payload.exp-payload.iat)&&payload.exp-payload.iat<=900
  } catch { return false }
}
