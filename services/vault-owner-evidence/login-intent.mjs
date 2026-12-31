// Verify the exact short-lived server assertion independently of the producer.
// No cookie, password, hardware credential, private key or OAuth token.
import { canonical, exact, decode } from './owner-evidence.mjs'
const hex32=/^[0-9a-f]{32}$/,hex64=/^[0-9a-f]{64}$/,sid=/^[A-Za-z0-9_-]{16,64}$/,opaque=/^[A-Za-z0-9_-]{43}$/
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true})
const check=v=>{if(!v)throw Error('denied')}
const epoch=v=>Number.isSafeInteger(v)&&v>0
const match=(v,r)=>typeof v==='string'&&r.test(v)
export async function verifyLoginIntent(token,policy,action,now){
  check(policy?.loginOnly===true&&match(token,/^[A-Za-z0-9_-]{1,400}\.[A-Za-z0-9_-]{1,1500}\.[A-Za-z0-9_-]{86}$/))
  const [h,p,s]=token.split('.'),head=decoder.decode(decode(h,400)),payload=decoder.decode(decode(p,1500))
  const header=JSON.parse(head),v=JSON.parse(payload)
  check(canonical(header)===head&&exact(header,['alg','kid','typ'])&&header.alg==='EdDSA'&&header.kid===policy.loginKid&&header.typ==='hive-vault-login-intent+jwt')
  const fields=['action','origin','owner_id','instance','session_id','login_at','iat','exp','nonce',...(action==='stage-export'?['object_id']:['review_id','manifest_sha256'])]
  check(['stage-export','approve-export'].includes(action)&&canonical(v)===payload&&exact(v,fields)&&v.action===action&&v.origin===policy.origin&&v.owner_id===policy.owner&&v.instance===policy.instance&&match(v.session_id,sid)
    &&epoch(v.login_at)&&epoch(v.iat)&&epoch(v.exp)&&v.login_at<=v.iat&&v.iat<=now&&now<v.exp&&v.exp<=v.iat+30&&v.exp<=v.login_at+300&&match(v.nonce,opaque)&&decode(v.nonce,43).length===32)
  check(action==='stage-export'?match(v.object_id,hex32):match(v.review_id,opaque)&&decode(v.review_id,43).length===32&&match(v.manifest_sha256,hex64))
  const key=await crypto.subtle.importKey('spki',decode(policy.loginPublicKey,160),'Ed25519',false,['verify'])
  check(await crypto.subtle.verify('Ed25519',key,decode(s,86),encoder.encode(h+'.'+p)))
  return v
}
