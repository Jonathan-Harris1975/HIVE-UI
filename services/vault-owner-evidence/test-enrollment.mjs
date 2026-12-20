import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { isoCBOR } from '@simplewebauthn/server/helpers'
import { VaultEnrollment } from './enrollment.mjs'

const origin = 'https://vault.example.invalid'
const rpId = 'vault.example.invalid'
const owner = '12345'
const policy = { owner, origin, rpId, enabled:true, instance:'test' }
const context = { origin, owner, session_id: 'W'.repeat(43) }
const hash = (input) => createHash('sha256').update(input).digest()
const b64 = (input) => Buffer.from(input).toString('base64url')
function fixture() {
  let data, event = Promise.resolve(), now = 1000
  const store = { atomic(fn) { const next = event.then(() => {
    const result = fn(structuredClone(data))
    data = structuredClone(result.next)
    return result.result
  }); event = next.catch(() => {}); return next } }
  const opts = { policy, store, clock: () => now }
  const core = new VaultEnrollment(opts)
  const { publicKey, privateKey } = generateKeyPairSync('ec',{namedCurve:'prime256v1'})
  const { x,y } = publicKey.export({format:'jwk'})
  const cose = isoCBOR.encode(new Map([[1,2],[3,-7],[-1,1],[-2,new Uint8Array(Buffer.from(x,'base64url'))],[-3,new Uint8Array(Buffer.from(y,'base64url'))]]))
  const cid = Buffer.alloc(32,42)
  const id = b64(cid)
  function response(options, phase, tweaks = {}) {
    const { verified = true, webOrigin = origin, webRp = rpId, crossOrigin = false, wrongKey = false } = tweaks
    const data = JSON.stringify({ type: 'webauthn.' + phase, challenge:options.challenge,origin:webOrigin,crossOrigin })
    const prefix = Buffer.concat([hash(webRp),Buffer.from([(phase === 'create' ? 64 : 0) | (verified ? 4 : 0) | 1,0,0,0,phase === 'create' ? 0 : 1])])
    const base = { id,rawId:id,type:'public-key',clientExtensionResults:{} }
    if (phase === 'create') {
      const authData = Buffer.concat([prefix, Buffer.alloc(16), Buffer.from([0,cid.length]),cid,cose])
      return { ...base, response: { clientDataJSON:b64(data), attestationObject:b64(isoCBOR.encode(
        new Map([['fmt','none'],['authData',new Uint8Array(authData)],['attStmt',new Map()]]))) } }
    }
    const signer = wrongKey ? generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey : privateKey
    return { ...base, response: { clientDataJSON:b64(data), authenticatorData:b64(prefix), userHandle:options.handle,
      signature:b64(sign('SHA256',Buffer.concat([prefix,hash(data)]),signer)) } }
  }
  async function ready() {
    const id = await core.stage(context)
    const reg = await core.begin({id,context})
    const a = await core.register({id,context,response:response(reg,'create')})
    return { id, options: { ...a, handle:reg.user.id } }
  }
  return { core, response, ready, opts, setClock:(v)=>{now=v} }
}
test('real WebAuthn registration AND user-verified possession produce only a public fingerprint',async () => {
  const f=fixture(), {id, options}=await f.ready()
  assert.equal(options.userVerification,'required')
  const result=await f.core.confirmCandidate({id,context,response:f.response(options,'get')})
  assert.equal(result.status,'public-credential-proposed')
  assert.match(result.fingerprint,/^[0-9a-f]{64}$/)
  assert.deepEqual(Object.keys(result).sort(),['fingerprint','status'])
  await assert.rejects(f.core.readCandidate({fingerprint:'c'.repeat(64)}))
  await assert.rejects(f.core.readCandidate({fingerprint:result.fingerprint, status:'activate'}))
  const read = await f.core.readCandidate({fingerprint:result.fingerprint})
  assert.equal(read.candidate.public_key.length > 30,true)
  assert.equal(read.candidate.counter,1)
  assert.equal(read.candidate.owner,owner)
  assert.equal(read.status,'public-credential-candidate')
  f.setClock(read.expires_at)
  await assert.rejects(f.core.readCandidate({fingerprint:result.fingerprint}))
  await assert.rejects(new VaultEnrollment(f.opts).confirmCandidate({id,context,response:f.response(options,'get')}))
})
test('missing session/stage, wrong owner or cross-origin denies',async () => {
  const f=fixture(), id=await f.core.stage(context)
  await assert.rejects(f.core.begin({id,context:{...context,session_id:'V'.repeat(43)}}))
  await assert.rejects(f.core.begin({id:'a'.repeat(32),context}))
  await assert.rejects(f.core.stage({...context,owner:'1'}))
  const reg=await f.core.begin({id,context})
  await assert.rejects(f.core.register({id,context,response:f.response(reg,'create',{crossOrigin:true})}))
})
test('forged possession, wrong RP or valid signature without UV never proposes',async () => {
  for (const change of [{wrongKey:true},{verified:false},{webRp:'other.example.invalid'}]) {
    const f=fixture(), {id, options}=await f.ready()
    await assert.rejects(f.core.confirmCandidate({id,context,response:f.response(options,'get',change)}))
    await assert.rejects(f.core.confirmCandidate({id,context,response:f.response(options,'get')}))
  }
})
test('a valid candidate expired while user paused stays refused without refresh',async () => {
  const f=fixture(), {id,options}=await f.ready(); f.setClock(1061)
  await assert.rejects(f.core.confirmCandidate({id,context,response:f.response(options,'get')}))
  assert.throws(() => new VaultEnrollment({ ...f.opts, policy:{...policy,enabled:false} }))
})
