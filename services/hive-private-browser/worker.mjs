import {DurableObject,WorkerEntrypoint,WorkflowEntrypoint} from 'cloudflare:workers';
import {connect} from 'cloudflare:sockets';

const GATEWAY='https://browser-workspace.internal';
const CARRIER='http://hive-browser-link.test';
const MAX_SESSION_MS=300000;
const MAX_DAILY=8;
const MAX_FRAME=1536*1024;
const MAX_CHANNEL_BYTES=5242880;
const GITHUB=['github.com','github.githubassets.com','avatars.githubusercontent.com'];
const OP={status:'GET',open:'POST',frame:'GET',input:'POST',navigate:'POST',resize:'POST',excerpt:'POST','draft-field':'POST','draft-fill':'POST','agent-start':'POST','agent-observe':'POST','agent-follow':'POST','agent-stop':'POST','agent-search':'POST','agent-expand':'POST','agent-review-click':'POST','agent-approve-click':'POST','agent-resume-reviewed':'POST','agent-review-fill':'POST',close:'POST',revoke:'POST'};
import PAYLOAD from './github-runner.py';
import PUBLIC_DIALER_PROGRAM from './public-egress-proxy.py';
const PUBLIC_CARRIER='http://hive-public-relay.test';
const HEADERS={'cache-control':'no-store, max-age=0, no-transform','x-content-type-options':'nosniff'};
const reply=(status)=>new Response(null,{status,headers:HEADERS});
const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/.test(v);
const secret=()=>Array.from(crypto.getRandomValues(new Uint8Array(24)),v=>v.toString(16).padStart(2,'0')).join('');
async function digest(s){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,'0')).join('');}
const siteFor=(slot)=>slot<12?GITHUB[0]:slot<20?GITHUB[1]:GITHUB[2];
function operation(req){
 const u=new URL(req.url),op=u.pathname.slice(1);
 return u.origin===GATEWAY&&!u.search&&!u.hash&&Object.hasOwn(OP,op)&&req.method===OP[op]?op:null;
}
async function bytes(stream, limit){
 if(!stream)return new Uint8Array(0);
 let n=0;const list=[],r=stream.getReader();
 try{for(;;){const q=await r.read();if(q.done)break;n+=q.value.byteLength;
  if(n>limit||list.length>=2048){await r.cancel();return null;}list.push(q.value);
 }}finally{r.releaseLock();}
 const result=new Uint8Array(n);let i=0;for(const part of list){result.set(part,i);i+=part.byteLength;}return result;
}
export default {fetch(){return reply(404);}};
export class PrivateBrowserBinding extends WorkerEntrypoint{
 fetch(req){
  if(this.env.BROWSER_ENABLED!=='on'||!operation(req)||!hex(req.headers.get('x-hive-workspace-owner'),64))return reply(404);
  return this.env.BROWSER.getByName('owner-browser').fetch(req);
 }
}
export class GitHubTransport extends WorkerEntrypoint{
 async fetch(req){
  const u=new URL(req.url), id=req.headers.get('x-hive-relay-lease'), token=req.headers.get('x-hive-relay-token');
  const slotRaw=req.headers.get('x-hive-relay-slot'), seq=req.headers.get('x-hive-relay-seq');
  if(this.env.BROWSER_ENABLED!=='on'||u.origin!==CARRIER||u.pathname!=='/exchange'||u.search||
     req.method!=='POST'||!hex(id,48)||!hex(token,48)||!slotRaw||!/^(?:[0-9]|1[0-9]|2[0-3])$/.test(slotRaw)||
     !seq||!/^\d{1,4}$/.test(seq))return reply(404);
  const slot=Number(slotRaw), coord=this.env.RELAY_DIRECTORY.getByName('owner-browser');
  const end=await coord.check(id,token,slot);
  if(!end)return reply(404);
  return this.env.RELAY_PIPE.getByName(id+'-'+slot).exchange(req,siteFor(slot),end,Number(seq));
 }
}
export class RelayDirectory extends DurableObject{
 async install(id,token,expires){
  const key=await digest(token);
  const cur=await this.ctx.storage.get('active');
  if(cur&&cur.expires>Date.now())return false;
  await this.ctx.storage.put('active',{id,key,expires,taken:0});
  await this.ctx.storage.setAlarm(expires);
  return true;
 }
 async check(id,token,slot){
  const key=await digest(token);
  return this.ctx.storage.transaction(async t=>{
   const d=await t.get('active');
   if(!d||d.id!==id||d.key!==key||d.expires<=Date.now())return null;
   const slots=d.taken|(1<<slot);
   if(slots!==d.taken)await t.put('active',{...d,taken:slots});
   return d.expires;
  });
 }
 async remove(id){
  return this.ctx.storage.transaction(async t=>{
   const d=await t.get('active');
   if(!d||d.id!==id)return [];
   await t.delete('active');
   return Array.from({length:24},(_,i)=>i).filter(i=>d.taken&(1<<i));
  });
 }
 async alarm(){
  const d=await this.ctx.storage.get('active');
  if(d&&d.expires<=Date.now())await this.ctx.storage.delete('active');
 }
}
export class RelayPipe extends DurableObject{
 connection;writer;reader;received=0;sent=0;queue=[];sequence=0;busy=false;finished=false;
 async stop(){
  this.finished=true;this.queue=[];
  try{if(this.reader)await this.reader.cancel();}catch{}
  try{if(this.connection)await this.connection.close();}catch{}
  await this.ctx.storage.deleteAlarm();
 }
 alarm(){return this.stop();}
 async open(host,end){
  // The named intercept already authenticated this slot. This check also confines
  // the socket if the private RPC contract is ever misconfigured.
  if(!GITHUB.includes(host)||await this.ctx.storage.get('spent'))throw new Error('connection unavailable');
  await this.ctx.storage.put('spent',true);
  await this.ctx.storage.setAlarm(end);
  const c=connect({hostname:host,port:443},{secureTransport:'off',allowHalfOpen:true});
  this.connection=c;c.closed.catch(()=>{});
  await Promise.race([c.opened,wait(4500).then(()=>{throw new Error('deadline');})]);
  this.writer=c.writable.getWriter();
  this.reader=c.readable.getReader();
  this.ctx.waitUntil((async()=>{
   try{
    while(!this.finished&&Date.now()<end){
     const q=await this.reader.read();if(q.done)break;
     this.received+=q.value.byteLength;
     if(this.received>MAX_CHANNEL_BYTES||this.queue.length>=256){await this.stop();return;}
     for(let i=0;i<q.value.byteLength;i+=8192)this.queue.push(q.value.slice(i,i+8192));
    }
   }catch{this.finished=true;}
  })());
 }
 async exchange(request,host,end,seq){
  if(this.finished||this.busy||seq!==this.sequence||seq>4096||end<=Date.now())return reply(409);
  this.busy=true;
  try{
   const b=await bytes(request.body,8193);
   if(!b?.length||(b[0]!==0&&b[0]!==1)||(b[0]===0&&b.length!==1))return reply(400);
   if(!this.connection)await this.open(host,end);
   if(b.length>1){this.sent+=b.length-1;if(this.sent>MAX_CHANNEL_BYTES){await this.stop();return reply(413);}await this.writer.write(b.subarray(1));}
   if(!this.queue.length)await wait(65);
   this.sequence++;
   return new Response(this.queue.shift()??null,{headers:{...HEADERS,'content-type':'application/octet-stream'}});
  }catch{await this.stop();return reply(502);}finally{this.busy=false;}
 }
}
export class PublicDialerIngress extends WorkerEntrypoint {
 fetch(request){
   const url=new URL(request.url);
   if(this.env.BROWSER_PUBLIC_HTTPS!=='on'||request.method!=='POST'||url.origin!==PUBLIC_CARRIER||url.search||
      !['/exchange','/close'].includes(url.pathname))return reply(404);
   return this.env.PUBLIC_DIALER.getByName('owner-browser').exchange(request);
 }
}
export class PublicDialerBox extends DurableObject{
 preparing=false;
 // The browser startup can outlast an idle Durable Object instance. Keep
 // only a digest of the per-session token and its original deadline durably;
 // never persist the credential itself or extend its lifetime on recovery.
 constructor(ctx,env){
   super(ctx,env);
   void ctx.blockConcurrencyWhile(async()=>{
     const state=await ctx.storage.get('public-relay-lease');
     const c=ctx.container;
     if(!state){if(c?.running)await this.stop();return;}
     if(state.revoked||state.deadline<=Date.now()||!c?.running){await this.stop();return;}
     await c.setInactivityTimeout(MAX_SESSION_MS);
   });
 }
 async prepare(token,deadline){
   if(this.env.BROWSER_PUBLIC_HTTPS!=='on'||!hex(token,48)||this.preparing||deadline<=Date.now()||deadline>Date.now()+MAX_SESSION_MS)return false;
   const c=this.ctx.container;
   if(!c?.images.base||c.running)return false;
   this.preparing=true;
   try {
   if(await c.inspect()!==null||await this.ctx.storage.get('public-relay-lease'))return false;
   await this.ctx.storage.put('public-relay-lease',{digest:await digest(token),deadline});
   await this.ctx.storage.setAlarm(deadline);
   if(deadline<=Date.now()+3000)return false;
   c.start({image:c.images.base,instance:'basic',enableInternet:true,
      entrypoint:['/usr/bin/timeout','-k','2',String(Math.max(1,Math.floor((deadline-Date.now())/1000)-3)),'/usr/bin/python3','-c',PUBLIC_DIALER_PROGRAM],env:{HIVE_DIALER_TOKEN:token}});
   // Do not stop the dialer while Chromium is still starting or the
   // user is reading a page. The absolute alarm and process timeout cap it.
   await c.setInactivityTimeout(MAX_SESSION_MS);
   const port=c.getTcpPort(3129);
   for(let i=0;i<25;i++){
     try{const r=await port.fetch('http://container/ready',{signal:AbortSignal.timeout(600),redirect:'manual'});await r.body?.cancel();if(r.status===204)return true;}catch{}
     await wait(400);
   }
   return false;
   } finally { this.preparing=false; }
 }
 async exchange(request){
   const token=request.headers.get('x-hive-relay-token');
   if(this.env.BROWSER_PUBLIC_HTTPS!=='on'||!hex(token,48))return reply(404);
   const state=await this.ctx.storage.get('public-relay-lease');
   if(!state||state.revoked||state.deadline<=Date.now()||state.digest!==await digest(token))return reply(404);
   const conn=request.headers.get('x-relay-connection'),host=request.headers.get('x-relay-host'),seq=request.headers.get('x-relay-sequence');
   if(!conn||!/^[a-f0-9]{32}$/.test(conn)||!host||!/^[a-z0-9.-]{1,253}$/.test(host)||!seq||!/^\d{1,5}$/.test(seq))return reply(400);
   const c=this.ctx.container;
   if(!c?.running)return reply(503);
   const frame=await bytes(request.body,8193);
   if(!frame?.length)return reply(400);
   const latest=await this.ctx.storage.get('public-relay-lease');
   if(latest?.digest!==state.digest||latest.revoked||latest.deadline!==state.deadline||latest.deadline<=Date.now())return reply(404);
   const path=new URL(request.url).pathname;
   const headers={'content-type':'application/octet-stream','x-dialer-key':token,
     'x-relay-connection':conn,'x-relay-host':host,'x-relay-sequence':seq};
   try{
     const r=await c.getTcpPort(3129).fetch('http://container'+path,{method:'POST',headers,body:frame,redirect:'manual',signal:AbortSignal.timeout(4800)});
     if(r.status!==200){await r.body?.cancel();return reply(r.status===204?204:[400,403,404,409,413].includes(r.status)?r.status:502);}
     const got=await bytes(r.body,8192);
     if(!got)return reply(502);
     return new Response(got,{headers:{'content-type':'application/octet-stream','cache-control':'no-store'}});
   }catch{return reply(502);}
 }
 async stop(){
   // Revoke before destruction, but retain the cleanup obligation until
   // the container is confirmed gone. A failed teardown must not allow
   // another lease or remove its alarm.
   const state=await this.ctx.storage.get('public-relay-lease');
   if(state&&!state.revoked)await this.ctx.storage.put('public-relay-lease',{...state,revoked:true});
   const c=this.ctx.container;
   if(c?.running)await c.destroy();
   const result=!c||await c.inspect()===null;
   if(result){
     await this.ctx.storage.delete('public-relay-lease');
     await this.ctx.storage.deleteAlarm();
   }
   return result;
 }
 async alarm(){if(!await this.stop())throw new Error('relay teardown unconfirmed');}
}

export class BrowserLease extends DurableObject{
 tail=Promise.resolve();
 constructor(ctx,env){
  super(ctx,env);
  ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS browser_active
    (slot INTEGER PRIMARY KEY CHECK(slot=1), owner TEXT, lease TEXT, deadline INTEGER);
    CREATE TABLE IF NOT EXISTS browser_revoked (owner TEXT PRIMARY KEY, until_ms INTEGER);
    CREATE TABLE IF NOT EXISTS browser_budget (day TEXT PRIMARY KEY, used INTEGER NOT NULL);`);
  void ctx.blockConcurrencyWhile(async()=>{
   const active=this.active();
   if(!active){if(ctx.container?.running)await this.stop();return;}
   if(active.deadline<=Date.now()){await this.stop();return;}
   const c=ctx.container;
   if(!c?.running){await this.stop();return;}
   await c.setInactivityTimeout(MAX_SESSION_MS);
  });
 }
 serial(fn){const r=this.tail.then(fn);this.tail=r.catch(()=>{});return r;}
 fetch(req){return this.serial(()=>this.manage(req));}
 alarm(){return this.serial(async()=>{
   const current=this.active();
   if(current&&current.deadline>Date.now()){await this.ctx.storage.setAlarm(current.deadline);return;}
   await this.stop();
 });}
 stage='broker-not-started';relayStage='not-contacted';
 diagnostic(){return [this.stage,this.relayStage];}
 active(){return this.ctx.storage.sql.exec('SELECT owner,lease,deadline FROM browser_active WHERE slot=1').toArray()[0];}
 async stop(){
  const session=this.active(),c=this.ctx.container;
  let dialerStopped=true;
  if(session){
    const used=await this.env.RELAY_DIRECTORY.getByName('owner-browser').remove(session.lease);
    const dialer=this.env.PUBLIC_DIALER?.getByName('owner-browser');
    const cleanup=await Promise.allSettled([...used.map(slot=>this.env.RELAY_PIPE.getByName(session.lease+'-'+slot).stop()),...(dialer?[dialer.stop()]:[])]);
    if(dialer) {const d=cleanup.at(-1);dialerStopped=d?.status==='fulfilled'&&d.value===true;}
  }
  if(c?.running)await c.destroy();
  if(!dialerStopped||(c&&await c.inspect()!==null))throw new Error('teardown unconfirmed');
  this.ctx.storage.sql.exec('DELETE FROM browser_active WHERE slot=1');
  await this.ctx.storage.deleteAlarm();
 }
 async manage(req){
  if(this.env.BROWSER_ENABLED!=='on')return reply(404);
  const op=operation(req),owner=req.headers.get('x-hive-workspace-owner'),exp=req.headers.get('x-hive-workspace-expires');
  if(!op||!hex(owner,64)||!exp||!/^\d{10}$/.test(exp))return reply(404);
  const now=Date.now(), expires=Number(exp)*1000;
  if(expires<=now)return reply(404);
  let active=this.active(); const c=this.ctx.container;
  this.ctx.storage.sql.exec('DELETE FROM browser_revoked WHERE until_ms<=?',now);
  try{
   if(op==='revoke'){
    this.ctx.storage.sql.exec('INSERT INTO browser_revoked VALUES (?,?) ON CONFLICT(owner) DO UPDATE SET until_ms=MAX(until_ms,excluded.until_ms)',owner,expires);
    if(active?.owner===owner)await this.stop();
    return reply(204);
   }
   if(this.ctx.storage.sql.exec('SELECT 1 FROM browser_revoked WHERE owner=?',owner).toArray().length)return reply(404);
   if(active&&active.deadline<=now){await this.stop();active=undefined;}
   const publicHttps=this.env.BROWSER_PUBLIC_HTTPS==='on'&&!!this.env.PUBLIC_DIALER;
   if(op==='status'){
    const scope=publicHttps?{'x-hive-browser-scope':'public-https','x-hive-browser-viewport':'dynamic-v1','x-hive-browser-excerpt':'review-v1','x-hive-browser-actions':'approve-v1',...(this.env.BROWSER_AGENT_ENABLED==='on'?{'x-hive-browser-agent':'public-task-v1'}:{})}:{'x-hive-browser-scope':'github-only'};
    return c?.images.base?new Response(null,{status:204,headers:{...HEADERS,...scope}}):reply(503);
   }
   if(op==='close'){if(!active||active.owner!==owner)return reply(404);await this.stop();return reply(204);}
   if(op==='open'){
    if(!c?.images.base)return reply(503);
    if(active)return reply(active.owner===owner&&c.running?204:409);
    if(c.running||await c.inspect()!==null)return reply(409);
    const deadline=Math.min(expires,now+MAX_SESSION_MS),lease=secret(),token=secret();
    const day=new Date(now).toISOString().slice(0,10);
    this.ctx.storage.sql.exec('DELETE FROM browser_budget WHERE day<>?',day);
    const ch=this.ctx.storage.sql.exec('INSERT INTO browser_budget VALUES (?,1) ON CONFLICT(day) DO UPDATE SET used=used+1 WHERE used<? RETURNING used',day,MAX_DAILY).toArray();
    if(ch.length!==1)return reply(409);
    this.ctx.storage.sql.exec('INSERT INTO browser_active VALUES (1,?,?,?)',owner,lease,deadline);
    await this.ctx.storage.setAlarm(deadline);
    this.stage='relay-install';
    try{
     if(publicHttps){
      if(!await this.env.PUBLIC_DIALER.getByName('owner-browser').prepare(token,deadline))throw new Error('relay unavailable');
      this.stage='intercept-registration';
      await c.interceptOutboundHttp('hive-public-relay.test',this.ctx.exports.PublicDialerIngress);
     }else{
      if(!await this.env.RELAY_DIRECTORY.getByName('owner-browser').install(lease,token,deadline))throw new Error('relay unavailable');
      this.stage='intercept-registration';
      await c.interceptOutboundHttp('hive-browser-link.test',this.ctx.exports.GitHubTransport);
     }
     this.stage='runtime-startup';
     if(deadline<=Date.now()+4000)throw new Error('lease expired');
     c.start({image:c.images.base,instance:'standard-1',enableInternet:false,
          entrypoint:['/usr/bin/timeout','-k','3',String(Math.max(1,Math.floor((deadline-Date.now())/1000)-4)),'/usr/bin/python3','-c',PAYLOAD],
          env:{HIVE_BROWSER_RELAY_TOKEN:token,HIVE_BROWSER_RELAY_LEASE:lease,HIVE_BROWSER_PUBLIC_HTTPS:publicHttps?'on':'off'}});
     await c.setInactivityTimeout(MAX_SESSION_MS);
     const readyUntil=Math.min(Date.now()+(publicHttps?27000:30000),deadline);
     const port=c.getTcpPort(3001);
     while(c.running&&Date.now()<readyUntil){
      try{const a=await port.fetch('http://container/ready',{redirect:'manual',signal:AbortSignal.timeout(650)});await a.body?.cancel();if(a.status===204){this.stage='ready';return reply(204);}const stage=a.headers.get('x-browser-stage');if(['browser-native-start','devtools-pipe','renderer-sandbox','deny-downloads','deny-file-chooser','github-navigation','github-form','github-cert-error','github-reset','github-closed','github-tunnel-error','github-timeout','github-browser-error'].includes(stage)||/^net::ERR_[A-Z0-9_]{1,48}$/.test(stage??''))this.stage=stage;const relay=a.headers.get('x-relay-stage');if(['not-contacted','connect-accepted','upstream-bytes','relay-io-error'].includes(relay)||/^relay-http-\d{3}$/.test(relay??''))this.relayStage=relay;if(a.status===409)break;}catch{}
      await wait(390);
     }
    }catch{}
    await this.stop();return reply(503);
   }
   if(!active||active.owner!==owner||!c?.running)return reply(404);
   const port=c.getTcpPort(3001);
   if(op.startsWith('agent-')){
    if(!publicHttps||this.env.BROWSER_AGENT_ENABLED!=='on'||req.headers.get('content-type')!=='application/json')return reply(404);
    const body=await bytes(req.body,1024);if(!body?.length)return reply(400);
    const r=await port.fetch('http://container/'+op,{method:'POST',body,headers:{'content-type':'application/json'},
      redirect:'manual',signal:AbortSignal.timeout(['agent-start','agent-follow','agent-search'].includes(op)?12500:7000)});
    if(!['agent-observe','agent-review-click','agent-review-fill'].includes(op)){await r.body?.cancel();return reply([204,400].includes(r.status)?r.status:503);}
    if(r.status!==200||r.headers.get('content-type')!=='application/json'){await r.body?.cancel();return reply(r.status===400?400:503);}
    const data=await bytes(r.body,8192);
    return data?new Response(data,{headers:{...HEADERS,'content-type':'application/json'}}):reply(503);
   }
   if(op==='excerpt'||op==='draft-field'||op==='draft-fill'){
    if(!publicHttps||req.headers.get('content-type')!=='application/json')return reply(404);
    const body=await bytes(req.body,1024);if(!body?.length)return reply(400);
    const r=await port.fetch('http://container/'+op,{method:'POST',body,headers:{'content-type':'application/json'},
     redirect:'manual',signal:AbortSignal.timeout(4200)});
    if(op==='draft-fill'){await r.body?.cancel();return reply([204,400].includes(r.status)?r.status:503);}
    if(r.status!==200||r.headers.get('content-type')!=='application/json'){await r.body?.cancel();return reply(r.status===400?400:503);}
    const data=await bytes(r.body,4096);
    return data?new Response(data,{headers:{...HEADERS,'content-type':'application/json'}}):reply(503);
   }
   if(op==='resize'&&!publicHttps)return reply(404);
   if(op==='input'||op==='navigate'||op==='resize'){
    if(req.headers.get('content-type')!=='application/json')return reply(400);
    const b=await bytes(req.body,1024);if(!b?.length)return reply(400);
    const r=await port.fetch('http://container/'+op,{method:'POST',headers:{'content-type':'application/json'},body:b,redirect:'manual',signal:AbortSignal.timeout(op==='navigate'?12500:op==='resize'?7600:2900)});
    const stage=r.headers.get('x-relay-stage');
    await r.body?.cancel();
    if(op==='navigate'&&r.status===400&&(stage==='relay-io-error'||stage==='relay-http-404'||/^relay-http-5[0-9]{2}$/.test(stage??''))){
      // Fixed, content-free failure classes only; no URL, TLS bytes or page data.
      this.relayStage=stage;
      return new Response(null,{status:502,headers:{...HEADERS,'x-hive-browser-relay-failure':stage}});
    }
    if(r.status===204||r.status===400)return reply(r.status);
    await this.stop();return reply(502);
   }
   if(op==='frame'){
    const r=await port.fetch('http://container/frame',{redirect:'manual',signal:AbortSignal.timeout(7600)});
    if(r.status===502||r.status===503){await r.body?.cancel();return reply(503);}
    if(r.status!==200||r.headers.get('content-type')!=='image/png'){await r.body?.cancel();await this.stop();return reply(502);}
    const frame=await bytes(r.body,MAX_FRAME);
    if(!frame||![137,80,78,71,13,10,26,10].every((v,i)=>frame[i]===v)){await this.stop();return reply(502);}
    return new Response(frame,{headers:{...HEADERS,'content-type':'image/png'}});
   }
  }catch{return reply(503);}
  return reply(404);
 }
}
export class GitHubRuntimeSmoke extends WorkflowEntrypoint{
 async run(event,step){
  if(this.env.BROWSER_RELEASE_TEST!=='on'||this.env.BROWSER_ENABLED!=='on'||event.workflowName!=='hive-browser-github-runtime-transport'||event.instanceId!=='signed-browser-candidate-v6'||event.schedule||
     (event.payload!=null&&(typeof event.payload!=='object'||Array.isArray(event.payload)||Object.keys(event.payload).length)))return {outcome:'disabled-or-invalid'};
  return step.do('Verify real GitHub page through candidate owner broker',{timeout:'2 minutes',retries:{limit:0,delay:'1 second'}},async()=>{
   const s=this.env.BROWSER.getByName('owner-browser'),owner=secret()+secret().slice(0,16),other=secret()+secret().slice(0,16);
   const expire=String(Math.floor(Date.now()/1000)+180);
   const call=(op,id=owner)=>s.fetch(new Request(GATEWAY+'/'+op,{method:OP[op],headers:{'x-hive-workspace-owner':id,'x-hive-workspace-expires':expire}}));
   let open=0,frame=0,second=0,stopped=false,revoked=false;
   try{
    open=(await call('open')).status;
    if(open===204){
      const a=await call('frame');frame=a.status;await a.body?.cancel();
      const b=await call('frame',other);second=b.status;await b.body?.cancel();
    }
   }finally{
    stopped=(await call('revoke')).status===204;
    revoked=(await call('open')).status===404;
   }
   return {outcome:open===204&&frame===200&&second===404&&stopped&&revoked?'github-owner-runtime-verified':'github-owner-runtime-unverified',open,frame,second,stopped,revoked,stage:await s.diagnostic()};
  });
 }
}
