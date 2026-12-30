// Fixed independent SAGE owner receipt authority. No file/credential forwarding.
const endpoint = 'https://sage.jonathan-harris.online/v1/egress/hive-vault/owner-custody/'
const ID = /^[a-f0-9]{32}$/
const SHA = /^[a-f0-9]{64}$/
const TOKEN = /^[A-Za-z0-9_-]{43,86}$/
const fields = ['version', 'service', 'lane', 'bootId', 'epochId', 'workId', 'deliveryId']
export const ownerCustodySelected = (env) => env.VAULT_OWNER_CUSTODY_ENABLED === 'true'
const exact = (v, names) => v && Object.getPrototypeOf(v) === Object.prototype &&
  Object.keys(v).length === names.length && names.every((k) => Object.hasOwn(v, k))
const match = (v, re) => typeof v === 'string' && re.test(v)
const require = (v) => { if (!v) throw Error('owner receipt denied') }
const canonical = (v) => JSON.stringify(Object.fromEntries(Object.keys(v).sort().map(k => [k,v[k]])))
export function validOwnerWork(v) {
  return exact(v, fields) && v.version === 1 && v.service === 'vault-crypto' &&
    (v.lane === 'owner-inbound' || v.lane === 'owner-outbound') &&
    [v.bootId,v.epochId,v.workId,v.deliveryId].every(id => match(id,ID))
}
function credential(env, action) {
  const name = action === 'finish' ? 'VAULT_OWNER_CUSTODY_FINISH_TOKEN' : 'VAULT_OWNER_CUSTODY_BIND_TOKEN'
  const token = env[name]
  require(ownerCustodySelected(env) && match(token,TOKEN) &&
    !Object.entries(env).some(([key,v]) => key !== name && /(?:_TOKEN|_BEARER|_SECRET|_API_KEY|_HMAC)$/.test(key) && v === token))
  return token
}
export function ownerCustodyAvailable(env, action) {
  try { credential(env,action); return true } catch { return false }
}
export async function ownerCustody(env, action, body, request=fetch) {
  const states = {verify:'admitted',bind:'bound',handoff:'handedoff',finish:'finished'}
  require(Object.hasOwn(states,action) && (action === 'finish' ?
    exact(body,['deliveryId','receiptId','receiptHash']) && match(body.deliveryId,ID) &&
    match(body.receiptId,ID) && match(body.receiptHash,SHA) : validOwnerWork(body)))
  const input = canonical(body)
  const signal = AbortSignal.timeout(4000)
  const reply = await request(new Request(endpoint+action,{method:'POST',redirect:'error',
    headers:{authorization:'Bearer '+credential(env,action),'content-type':'application/json'},
    body:input,signal}))
  const h = reply.headers, length = h.get('content-length')
  require(reply.status === 200 && h.get('content-type') === 'application/json' &&
    h.get('cache-control') === 'no-store' && /^[1-9][0-9]{0,3}$/.test(length??'') &&
    Number(length)<=1024 && !h.has('content-encoding') && !h.has('transfer-encoding') && !h.has('location'))
  const reader = reply.body?.getReader()
  require(reader)
  let raw = '', count = 0
  const decoder = new TextDecoder('utf-8',{fatal:true})
  try {
    for (;;) {
      const {done,value} = await reader.read()
      if (done) break
      count += value.byteLength
      require(count<=Number(length) && !signal.aborted)
      raw += decoder.decode(value,{stream:true})
    }
    raw += decoder.decode()
    require(count === Number(length) && !signal.aborted)
    const parsed = JSON.parse(raw)
    require(canonical(parsed)===raw && exact(parsed,[...Object.keys(body),'ok','state']) &&
      Object.entries(body).every(([k,v]) => parsed[k] === v) && parsed.ok === true && parsed.state === states[action])
    return true
  } finally { void reader.cancel().catch(()=>{}); reader.releaseLock() }
}
