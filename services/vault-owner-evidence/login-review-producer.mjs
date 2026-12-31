import { canonical, base64url, exact } from './owner-evidence.mjs'
import { verifyLoginIntent } from './login-intent.mjs'
const enc=new TextEncoder()
const match=(v,r)=>typeof v==='string'&&r.test(v)
const hex32=/^[a-f0-9]{32}$/,hex64=/^[a-f0-9]{64}$/
const check=v=>{if(!v)throw Error('denied')}
export async function verifiedLoginReview({policy,input,signal,provenance,stage,clock=()=>Math.floor(Date.now()/1000)}){
  check(policy?.loginOnly===true&&exact(input,['assertion'])&&!signal?.aborted)
  const claim=await verifyLoginIntent(input.assertion,policy,'stage-export',clock())
  check(!signal?.aborted&&clock()<claim.exp)
  const source=await provenance({instance:policy.instance,object_id:claim.object_id})
  check(exact(source,['instance','object_id','sha256','size_bytes','status'])&&source.status==='verified'&&source.instance===policy.instance&&source.object_id===claim.object_id&&match(source.sha256,hex64)&&Number.isSafeInteger(source.size_bytes)&&source.size_bytes>0&&source.size_bytes<=9*1024*1024)
  const now=clock()
  check(now<claim.exp&&!signal?.aborted)
  const grant=[...crypto.getRandomValues(new Uint8Array(16))].map(b=>b.toString(16).padStart(2,'0')).join('')
  const manifest={action:'export-ciphertext',expires_at:Math.min(claim.login_at+300,now+90),grant,instance:policy.instance,issued_at:now,object_id:source.object_id,sha256:source.sha256,size_bytes:source.size_bytes,version:1}
  const raw=enc.encode(canonical(manifest))
  // The evidence HTTP entrypoint requires canonical key ordering; preserve it across the named binding.
  const result=await stage({assertion:input.assertion,manifest_b64:base64url(raw)})
  const sha=[...new Uint8Array(await crypto.subtle.digest('SHA-256',raw))].map(b=>b.toString(16).padStart(2,'0')).join('')
  check(!signal?.aborted&&clock()<claim.exp&&exact(result,['review_id','object_id','sha256','size_bytes','manifest_sha256','expires_at'])
    &&match(result.review_id,/^[A-Za-z0-9_-]{43}$/)&&match(result.object_id,hex32)&&result.object_id===manifest.object_id&&result.sha256===manifest.sha256&&result.size_bytes===manifest.size_bytes&&result.manifest_sha256===sha&&Number.isSafeInteger(result.expires_at)&&result.expires_at>clock()&&result.expires_at<=manifest.expires_at)
  return result
}
