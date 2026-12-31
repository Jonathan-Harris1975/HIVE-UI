// The authenticated HIVE gateway is the only issuer. Key never enters browser.
import { canonical, encodeBase64Url, decodeBase64Url, hex32, hex64, nonce, numericOwner, valid, validOrigin, sessionId, type JsonRecord } from './vault-approval-protocol'
import type { CheckedGatewaySession } from './vault-approval-gateway'
export interface VaultLoginIntentEnv {
  HIVE_VAULT_LOGIN_OWNER_ENABLED?:string
  VAULT_LOGIN_GATEWAY_KID?:string
  VAULT_LOGIN_GATEWAY_SIGNING_KEY_PKCS8?:string
  HIVE_VAULT_ENTRY_OWNER_ID?:string
  VAULT_LOGIN_INSTANCE?:string
  HIVE_VAULT_APPROVAL_UI_ORIGIN?:string
}
const enc=new TextEncoder()
export function loginIntentConfigured(e:VaultLoginIntentEnv){
  return e.HIVE_VAULT_LOGIN_OWNER_ENABLED==='true'&&valid(/^[A-Za-z0-9_-]{8,80}$/,e.VAULT_LOGIN_GATEWAY_KID)
    &&valid(/^[A-Za-z0-9_-]{50,160}$/,e.VAULT_LOGIN_GATEWAY_SIGNING_KEY_PKCS8)
    &&valid(numericOwner,e.HIVE_VAULT_ENTRY_OWNER_ID)&&valid(hex32,e.VAULT_LOGIN_INSTANCE)&&validOrigin(e.HIVE_VAULT_APPROVAL_UI_ORIGIN)
}
export async function loginIntent(e:VaultLoginIntentEnv,s:CheckedGatewaySession,action:'stage-export'|'approve-export',target:JsonRecord,now=Math.floor(Date.now()/1000)){
  if(!loginIntentConfigured(e)||s.browser_fixture_operator!==true||!valid(sessionId,s.sid)||s.iat>now||now>=s.iat+300||now>=s.exp||now>=s.idle_exp)throw Error('denied')
  if(action==='stage-export'?!valid(hex32,target.object_id):!nonce(target.review_id)||!valid(hex64,target.manifest_sha256))throw Error('denied')
  const exp=Math.min(now+30,s.iat+300,s.exp,s.idle_exp)
  const claims={action,origin:e.HIVE_VAULT_APPROVAL_UI_ORIGIN,owner_id:e.HIVE_VAULT_ENTRY_OWNER_ID,instance:e.VAULT_LOGIN_INSTANCE,
    session_id:s.sid,login_at:s.iat,iat:now,exp,nonce:encodeBase64Url(crypto.getRandomValues(new Uint8Array(32))),
    ...(action==='stage-export'?{object_id:target.object_id}:{review_id:target.review_id,manifest_sha256:target.manifest_sha256})}
  const key=await crypto.subtle.importKey('pkcs8',decodeBase64Url(e.VAULT_LOGIN_GATEWAY_SIGNING_KEY_PKCS8!,160),'Ed25519',false,['sign'])
  const data=encodeBase64Url(enc.encode(canonical({alg:'EdDSA',kid:e.VAULT_LOGIN_GATEWAY_KID,typ:'hive-vault-login-intent+jwt'})))+'.'+encodeBase64Url(enc.encode(canonical(claims)))
  const sig=await crypto.subtle.sign('Ed25519',key,enc.encode(data))
  if(Math.floor(Date.now()/1000)>=exp)throw Error('denied')
  return data+'.'+encodeBase64Url(new Uint8Array(sig))
}
