import test from 'node:test'
import assert from 'node:assert/strict'
import { OAuthTokenHolder } from './oauth-token-holder.mjs'
const context = {identity_ref:'a'.repeat(32),identity_at:1000,owner_id:'314159',session_id:'SignedHIVESessionReference'}
const token='gho_'+'S'.repeat(40)
async function fixture() {
  const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt'])
  let row, now=1000
  const database={atomic(fn){const r=fn(row);row=r.next;return r.result}}
  const args={enabled:true,key,database,clock:()=>now}
  return {service:new OAuthTokenHolder(args),args,now:(v)=>{now=v},row:()=>row}
}
test('one unextractable AES key, exact context and once-only plaintext release',async()=>{
  const f=await fixture()
  assert.equal(await f.service.stage(context,token,1090),true)
  assert.equal(JSON.stringify(f.row()).includes(token),false)
  assert.equal(await f.service.take({...context,session_id:'WrongSignedSessionContext'},1000),undefined)
  assert.equal(await new OAuthTokenHolder(f.args).take(context,1000),token)
  assert.equal(await f.service.take(context,1000),undefined)
  assert.equal(await f.service.stage(context,token,1090),false)
  assert.deepEqual(f.row(),{expires:1090})
})
test('tampering burns the exact slot; expiration purges it; missing key or feature never starts',async()=>{
  const f=await fixture()
  assert.throws(()=>new OAuthTokenHolder({...f.args,enabled:false}))
  assert.throws(()=>new OAuthTokenHolder({...f.args,key:undefined}))
  assert.equal(await f.service.stage(context,token,1090),true)
  new Uint8Array(f.row().sealed)[0]^=1
  await assert.rejects(f.service.take(context,1000))
  assert.equal(await f.service.take(context,1000),undefined)
  f.now(1090);await f.service.purgeExpired();assert.equal(f.row(),undefined)
})
test('missing durable alarm burns the holder record immediately',async()=>{
  const f=await fixture()
  assert.equal(await f.service.stage(context,token,1090),true)
  await f.service.cancelUnscheduled({...context,session_id:'WrongSignedSessionRef'})
  assert.ok(f.row().sealed)
  await f.service.cancelUnscheduled(context)
  assert.deepEqual(f.row(),{expires:1090})
  assert.equal(await f.service.take(context,1000),undefined)
})
