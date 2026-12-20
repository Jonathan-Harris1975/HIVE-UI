import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
registerHooks({resolve(specifier,context,nextResolve) {
  if (specifier === 'cloudflare:workers') return {shortCircuit:true,
    url:'data:text/javascript,'+encodeURIComponent('class Fixture { constructor(ctx, env) { this.ctx=ctx; this.env=env } } export {Fixture as DurableObject, Fixture as WorkerEntrypoint}') }
  return nextResolve(specifier,context)
}})
const core=await import('./prerequisites-worker.mjs')
const holder=await import('./oauth-holder-worker.mjs')
const POST=(host,path,body='{}',headers={})=>new Request('https://'+host+path,{
  method:'POST',headers:{'content-type':'application/json',...headers},body
})
test('no HTTP default, disabled roles and wrong roles cannot reach private state', async()=>{
  const writes=[]
  const proxy={ getByName(n) { return { fetch(r){writes.push([n,new URL(r.url).pathname]);return new Response('ok');} } }}
  const env={VAULT_PREREQUISITES_INSTANCE:'test',VAULT_IDENTITY_ENABLED:'true',VAULT_CANDIDATES_ENABLED:'true',
    VAULT_IDENTITY_LIFECYCLE:proxy,VAULT_CANDIDATES:proxy}
  const idHost='vault-identity.internal', enHost='vault-enrollment.internal'
  const resolver=new core.VaultIdentityResolver({},env)
  const gateway=new core.VaultIdentityGateway({},env)
  const enrol=new core.VaultCandidateGateway({},env)
  const intake=new core.VaultCandidateIntake({},env)
  const admin=new core.VaultCandidateAdminRead({},env)
  assert.equal((await core.default.fetch(POST(idHost,'/v1/resolve-export'))).status,403)
  assert.equal((await holder.default.fetch(POST('vault-oauth-holder.internal','/v1/take'))).status,403)
  assert.equal((await gateway.fetch(POST(idHost,'/v1/resolve-export'))).status,403)
  assert.equal((await resolver.fetch(POST(idHost,'/v1/code-return'))).status,403)
  assert.equal((await enrol.fetch(POST(enHost,'/v1/stage-candidate'))).status,403)
  assert.equal((await intake.fetch(POST(enHost,'/v1/confirm-candidate'))).status,403)
  assert.equal((await enrol.fetch(POST(enHost,'/v1/candidate-by-fingerprint'))).status,403)
  assert.equal((await admin.fetch(POST(enHost,'/v1/confirm-candidate'))).status,403)
  assert.equal((await admin.fetch(POST(enHost,'/v1/activate'))).status,403)
  assert.equal((await gateway.fetch(POST(idHost,'/v1/code-options','{}',{origin:'https://anything.invalid'}))).status,403)
  assert.equal((await new core.VaultIdentityResolver({},{...env,VAULT_IDENTITY_ENABLED:'false'}).fetch(POST(idHost,'/v1/resolve-export'))).status,403)
  assert.equal(writes.length,0)
  assert.equal((await resolver.fetch(POST(idHost,'/v1/resolve-export'))).status,200)
  assert.equal((await intake.fetch(POST(enHost,'/v1/stage-candidate'))).status,200)
  assert.equal((await admin.fetch(POST(enHost,'/v1/candidate-by-fingerprint'))).status,200)
  assert.deepEqual(writes,[['test','/v1/resolve-export'],['test','/v1/stage-candidate'],['test','/v1/candidate-by-fingerprint']])
})
test('separate identity-holder uses native request, exact authenticated ciphertext descriptor, alarms and one-use storage',async()=>{
  let row, expiry=0
  const storage={get(){return row},setAlarm(at){expiry=at},async transaction(fn){
    return fn({get:()=>row,put:(_,data)=>{row=data},delete:()=>{row=undefined}}) }}
  const env={VAULT_OAUTH_HOLDER_ENABLED:'true',VAULT_PREREQUISITES_INSTANCE:'test',
    VAULT_OAUTH_HOLDER_AES_KEY:Buffer.alloc(32,3).toString('base64url')}
  const backend=new holder.VaultTokenStore({storage},env)
  const bridge=new holder.VaultIdentityHolder({},{...env,VAULT_TOKEN_STORE:{getByName(){return backend}}})
  const host='vault-oauth-holder.internal', now=Math.floor(Date.now()/1000)
  const d={identity_ref:'a'.repeat(32),identity_at:now,owner_id:'111111',session_id:'ExactTestSignedSession'}
  const token='gho_'+'Z'.repeat(40), expires=now+90
  const staged=await bridge.fetch(POST(host,'/v1/stage',JSON.stringify({d,token,expires})))
  assert.equal(staged.status,200)
  assert.equal(expiry,expires*1000)
  assert.equal(JSON.stringify(row).includes(token),false)
  assert.equal((await bridge.fetch(POST(host,'/v1/take', JSON.stringify({d:{...d,session_id:'WrongTestSignedSession'},time:now})))).status,403)
  assert.equal((await bridge.fetch(POST(host,'/v1/take','{"d":1,"d":2}'))).status,403)
  const reply=await bridge.fetch(POST(host,'/v1/take',JSON.stringify({d,time:now})))
  assert.equal(reply.headers.get('cache-control'),'no-store')
  assert.deepEqual(await reply.json(),{token})
  assert.equal((await bridge.fetch(POST(host,'/v1/take',JSON.stringify({d,time:now})))).status,403)
})
