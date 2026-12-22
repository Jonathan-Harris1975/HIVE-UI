import { DurableObject, WorkerEntrypoint, WorkflowEntrypoint } from 'cloudflare:workers';
const LIVE='https://browser-workspace.internal';
const FIXTURE='hive-browser-broker-private-check';
const INSTANCE='hive-browser-broker-test-v1';
const MAX_MS=90000;
const MAX_FRAME=1536*1024;
import RUNTIME from './chromium-runner.py';
const MANAGE={status:'GET',open:'POST',frame:'GET',input:'POST',close:'POST',revoke:'POST'};
const NO_STORE={'cache-control':'no-store, max-age=0, no-transform','x-content-type-options':'nosniff'};
const respond=(status)=>new Response(null,{status,headers:NO_STORE});
const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
const ownerValid=(s)=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
function operation(req) {
 const url=new URL(req.url);
 const op=url.pathname.slice(1);
 return url.origin===LIVE&&!url.search&&!url.hash&&Object.hasOwn(MANAGE,op)&&MANAGE[op]===req.method ? op : null;
}
async function limited(stream, max) {
 if(!stream) return new Uint8Array(0);
 const r=stream.getReader(); let len=0; const chunks=[];
 try {
   for(;;){
     const f=await r.read();
     if(f.done) break;
     len+=f.value.byteLength;
     if(len>max||chunks.length>=2048){await r.cancel(); return null;}
     chunks.push(f.value);
   }
 } finally{r.releaseLock();}
 const out=new Uint8Array(len);let offset=0;
 for(const chunk of chunks){out.set(chunk,offset); offset+=chunk.byteLength;}
 return out;
}
export default {fetch:()=>respond(404)};
export class OfflineBrowserBinding extends WorkerEntrypoint {
 fetch(req) {
  if(this.env.BROWSER_FIXTURE!=='on'||!operation(req)||!ownerValid(req.headers.get('x-hive-workspace-owner'))) return respond(404);
  return this.env.BROWSER_BROKER.getByName('one-offline-browser-v1').fetch(req);
 }
}
export class OfflineBrowserBroker extends DurableObject {
 tail=Promise.resolve();
 constructor(ctx,env) {
  super(ctx,env);
  ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS revoked (owner TEXT PRIMARY KEY, until_ms INTEGER);
    CREATE TABLE IF NOT EXISTS active (slot INTEGER PRIMARY KEY CHECK(slot=1), owner TEXT NOT NULL, deadline INTEGER NOT NULL)`);
 }
 serial(action) {
  const call=this.tail.then(action);
  this.tail=call.catch(()=>{});
  return call;
 }
 fetch(req) { return this.serial(()=>this.manage(req)); }
 alarm() { return this.serial(async()=>{
   const current=this.current();
   if(current && current.deadline>Date.now()){await this.ctx.storage.setAlarm(current.deadline);return;}
   await this.stop();
 }); }
 current() { return this.ctx.storage.sql.exec('SELECT owner,deadline FROM active WHERE slot=1').toArray()[0]; }
 async stop() {
  const c=this.ctx.container;
  if(c?.running) await c.destroy();
  if(c && await c.inspect()!==null) throw new Error('teardown-unconfirmed');
  this.ctx.storage.sql.exec('DELETE FROM active WHERE slot=1');
  await this.ctx.storage.deleteAlarm();
 }
 async manage(req) {
  if(this.env.BROWSER_FIXTURE!=='on') return respond(404);
  const op=operation(req), owner=req.headers.get('x-hive-workspace-owner'), raw=req.headers.get('x-hive-workspace-expires');
  if(!op||!ownerValid(owner)||!raw||!/^\d{10}$/.test(raw)) return respond(404);
  const now=Date.now(), expires=Number(raw)*1000;
  if(expires<=now||expires>now+86400000) return respond(404);
  this.ctx.storage.sql.exec('DELETE FROM revoked WHERE until_ms<=?',now);
  const revoked=this.ctx.storage.sql.exec('SELECT 1 FROM revoked WHERE owner=?',owner).toArray().length!==0;
  const c=this.ctx.container;
  let current=this.current();
  try {
   if(op==='revoke') {
    this.ctx.storage.sql.exec('INSERT INTO revoked VALUES (?,?) ON CONFLICT(owner) DO UPDATE SET until_ms=MAX(until_ms,excluded.until_ms)',owner,expires);
    if(current?.owner===owner) await this.stop();
    return respond(204);
   }
   if(revoked) return respond(404);
   if(current&&current.deadline<=now){await this.stop();current=undefined;}
   if(op==='status') return c?.images.base? respond(204):respond(503);
   if(op==='close') {
    if(current?.owner!==owner) return respond(404);
    await this.stop();
    return respond(204);
   }
   if(op==='open') {
    if(!c?.images.base) return respond(503);
    if(current) return respond(current.owner===owner&&c.running?204:409);
    if(c.running||await c.inspect()!==null) return respond(409);
    const deadline=Math.min(expires,now+MAX_MS);
    this.ctx.storage.sql.exec('INSERT INTO active VALUES (1,?,?)',owner,deadline);
    await this.ctx.storage.setAlarm(deadline);
    c.start({image:c.images.base,instance:'standard-1',enableInternet:false,entrypoint:['/usr/bin/timeout','-k','3','82','/usr/bin/python3','-c',RUNTIME]});
    await c.setInactivityTimeout(35000);
    const port=c.getTcpPort(3001);
    for(let attempts=0;attempts<24&&Date.now()<deadline;attempts++) {
     if(!c.running) break;
     try {
       const seen=await port.fetch('http://container/ready',{redirect:'manual',signal:AbortSignal.timeout(500)});
       await seen.body?.cancel();
       if(seen.status===204) return respond(204);
     } catch {}
     await wait(450);
    }
    await this.stop();
    return respond(503);
   }
   if(!current||current.owner!==owner||!c?.running) return respond(404);
   if(op==='input'){
     if(req.headers.get('content-type')!=='application/json') return respond(400);
     const bytes=await limited(req.body,1024);
     if(!bytes?.length) return respond(400);
     const reply=await c.getTcpPort(3001).fetch('http://container/input',{method:'POST',headers:{'content-type':'application/json'},body:bytes,redirect:'manual',signal:AbortSignal.timeout(3000)});
     await reply.body?.cancel();
     if(reply.status===204) return respond(204);
     if(reply.status===400) return respond(400);
     await this.stop();return respond(502);
   }
   if(op==='frame'){
    const reply=await c.getTcpPort(3001).fetch('http://container/frame',{redirect:'manual',signal:AbortSignal.timeout(3000)});
    if(reply.status!==200||reply.headers.get('content-type')!=='image/png'){
      await reply.body?.cancel();await this.stop();return respond(502);
    }
    const png=await limited(reply.body,MAX_FRAME);
    if(!png||![137,80,78,71,13,10,26,10].every((v,i)=>png[i]===v)) {
      await this.stop();return respond(502);
    }
    return new Response(png,{headers:{...NO_STORE,'content-type':'image/png'}});
   }
  } catch { return respond(503); }
  return respond(404);
 }
}
export class OfflineBrowserSmoke extends WorkflowEntrypoint {
 async run(event,step) {
   if(this.env.BROWSER_FIXTURE!=='on'||event.workflowName!==FIXTURE||event.instanceId!==INSTANCE||event.schedule||
      (event.payload!=null&&(typeof event.payload!=='object'||Array.isArray(event.payload)||Object.keys(event.payload).length))) return {outcome:'disabled-or-invalid'};
   return step.do('Verify one offline browser and revoke it',{retries:{limit:0,delay:'1 second'},timeout:'2 minutes'},async()=>{
    const stub=this.env.BROWSER_BROKER.getByName('one-offline-browser-v1');
    const owner='a'.repeat(64), other='b'.repeat(64);
    const exp=String(Math.floor(Date.now()/1000)+180);
    const call=(op,id=owner,body)=>stub.fetch(new Request(LIVE+'/'+op,{method:MANAGE[op],headers:{'x-hive-workspace-owner':id,'x-hive-workspace-expires':exp,...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined}));
    let outcome='offline-broker-unverified',stopped=false,revoked=false;
    try {
     if((await call('open',owner,{})).status!==204) return {outcome:'open-failed',stopped:(await call('revoke',owner,{})).status===204};
     if((await call('frame',other)).status!==404 || (await call('open',other,{})).status!==409) throw new Error('wrong-owner');
     const before=await call('frame');
     if(before.status!==200) throw new Error('frame');
     const bytes=new Uint8Array(await before.arrayBuffer());
     if((await call('input',owner,{kind:'click',x:149,y:18})).status!==204 ||
        (await call('input',owner,{kind:'text',text:'SYNTHETIC-913'})).status!==204 ||
        (await call('input',owner,{kind:'click',x:310,y:18})).status!==204) throw new Error('input');
     const after=await call('frame');
     if(after.status!==200) throw new Error('frame');
     const changes=new Uint8Array(await after.arrayBuffer());
     if(bytes.length===changes.length&&bytes.every((value,i)=>value===changes[i])) throw new Error('unchanged');
     outcome='broker-private-frame-and-input-verified';
    } catch(error) {outcome=error.message==='wrong-owner'?'owner-isolation-unverified':error.message==='unchanged'?'frame-change-unverified':outcome;}
    finally {
     stopped=(await call('revoke',owner,{})).status===204;
     revoked=(await call('open',owner,{})).status===404&&(await call('frame')).status===404;
    }
    return {outcome,stopped,revoked};
   });
 }
}