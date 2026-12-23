import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Test the actual Worker class with an offline Cloudflare lifecycle double.
// No network, user content, real token, or production resources are used.
const worker = await readFile(new URL('./worker.mjs', import.meta.url), 'utf8');
const source = worker
  .replace("import {DurableObject,WorkerEntrypoint,WorkflowEntrypoint} from 'cloudflare:workers';",
    'class DurableObject { constructor(ctx,env){this.ctx=ctx;this.env=env;} } class WorkerEntrypoint {} class WorkflowEntrypoint {}')
  .replace("import {connect} from 'cloudflare:sockets';", 'const connect=()=>{throw Error("no sockets");};')
  .replace("import PAYLOAD from './github-runner.py';", 'const PAYLOAD="synthetic browser";')
  .replace("import PUBLIC_DIALER_PROGRAM from './public-egress-proxy.py';", 'const PUBLIC_DIALER_PROGRAM="synthetic relay";');
const { PublicDialerBox, BrowserLease } = await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const env={BROWSER_PUBLIC_HTTPS:'on'};
const sampleToken='ab'.repeat(24);

function fixture() {
  const state=new Map(),calls=[];
  const storage={
    get:async key=>state.get(key),
    put:async(key,value)=>state.set(key,value),
    delete:async key=>state.delete(key),
    setAlarm:async when=>{calls.push(['alarm',when]);},
    deleteAlarm:async()=>{calls.push(['alarm-removed']);}
  };
  const container={
    images:{base:'test-image'},running:false,
    inspect:async()=>container.running?{}:null,
    start(opts){container.running=true;calls.push(['start',opts]);},
    destroy:async()=>{container.running=false;calls.push(['destroy']);},
    setInactivityTimeout:async ms=>{calls.push(['idle',ms]);},
    getTcpPort:()=>({fetch:async(url,options)=>{
      calls.push(['fetch',url,options]);
      return url.endsWith('/ready')?new Response(null,{status:204}):new Response(new Uint8Array([20,30]),{status:200});
    }})
  };
  let pending=Promise.resolve();
  const ctx={storage,container,blockConcurrencyWhile(fn){pending=fn();return pending;}};
  return {state,calls,storage,container,ctx,settle:()=>pending};
}
function exchange(token=sampleToken, path='/exchange') {
  return new Request('http://hive-public-relay.test'+path,{method:'POST',headers:{
    'x-hive-relay-token':token,'x-relay-connection':'cd'.repeat(16),'x-relay-host':'www.example.com','x-relay-sequence':'0',
  },body:new Uint8Array([1,2,3])});
}

test('cold start keeps deadline and digest only; fresh object instance can relay',async()=>{
  const f=fixture(),deadline=Date.now()+120000;
  let box=new PublicDialerBox(f.ctx,env);
  await f.settle();
  assert.equal(await box.prepare(sampleToken,deadline),true);
  const lease=f.state.get('public-relay-lease');
  assert.equal(lease.deadline,deadline);
  assert.match(lease.digest,/^[a-f0-9]{64}$/);
  assert.notEqual(lease.digest,sampleToken);
  assert.equal(JSON.stringify([...f.state]).includes(sampleToken),false);
  assert.equal(f.calls.find(x=>x[0]==='start')[1].enableInternet,true);
  assert.ok(Number(f.calls.find(x=>x[0]==='start')[1].entrypoint[3])<=120);
  box=new PublicDialerBox(f.ctx,env);
  await f.settle();
  assert.equal((await box.exchange(exchange())).status,200);
  assert.equal(f.calls.at(-1)[2].headers['x-dialer-key'],sampleToken);
  assert.deepEqual(f.calls.filter(x=>x[0]==='idle').map(x=>x[1]),[300000,300000]);
  assert.equal(f.calls.filter(x=>x[0]==='alarm').length,1);
});
test('no raw token forwarding for mismatched, missing, expired or revoked leases',async()=>{
  const f=fixture(),box=new PublicDialerBox(f.ctx,env);
  await f.settle();
  assert.equal(await box.prepare(sampleToken,Date.now()+120000),true);
  const baseline=f.calls.length;
  assert.equal((await box.exchange(exchange('ef'.repeat(24)))).status,404);
  assert.equal((await box.exchange(exchange(''))).status,404);
  const lease=f.state.get('public-relay-lease');
  f.state.set('public-relay-lease',{...lease,deadline:Date.now()-1});
  assert.equal((await box.exchange(exchange())).status,404);
  assert.equal(f.calls.length,baseline);
  assert.equal(await box.stop(),true);
  assert.equal(f.state.has('public-relay-lease'),false);
  assert.equal((await box.exchange(exchange())).status,404);
  assert.equal(f.container.running,false);
});
test('expired running instance after object revival is destroyed',async()=>{
  const f=fixture();f.container.running=true;
  f.state.set('public-relay-lease',{digest:'ab'.repeat(32),deadline:Date.now()-1});
  new PublicDialerBox(f.ctx,env);
  await f.settle();
  assert.equal(f.container.running,false);
  assert.equal(f.state.has('public-relay-lease'),false);
});
test('second preparation cannot replace active token or extend budgeted session',async()=>{
  const f=fixture(),box=new PublicDialerBox(f.ctx,env);
  await f.settle();
  const limit=Date.now()+120000;
  assert.equal(await box.prepare(sampleToken,limit),true);
  assert.equal(await box.prepare('ef'.repeat(24),limit+10000),false);
  assert.equal(await box.prepare('ef'.repeat(24),Date.now()+360000),false);
  assert.equal(f.state.get('public-relay-lease').deadline,limit);
});

test('valid lease with stopped container is cleaned on revival before another lease', async()=>{
  const f=fixture(),deadline=Date.now()+120000;
  f.state.set('public-relay-lease',{digest:'ab'.repeat(32),deadline});
  const revived=new PublicDialerBox(f.ctx,env);
  await f.settle();
  assert.equal(f.state.has('public-relay-lease'),false);
  assert.ok(f.calls.some(x=>x[0]==='alarm-removed'));
  assert.equal(await revived.prepare(sampleToken,Date.now()+120000),true);
});
test('unconfirmed teardown revokes access but retains the cleanup obligation', async()=>{
  const f=fixture();
  const box=new PublicDialerBox(f.ctx,env);
  await f.settle();
  assert.equal(await box.prepare(sampleToken,Date.now()+120000),true);
  f.container.inspect=async()=>({state:'stopping'});
  assert.equal(await box.stop(),false);
  assert.equal(f.state.get('public-relay-lease').revoked,true);
  assert.equal((await box.exchange(exchange())).status,404);
  assert.equal(await box.prepare('ef'.repeat(24),Date.now()+120000),false);
  assert.equal(f.calls.some(x=>x[0]==='alarm-removed'),false);
  await assert.rejects(()=>box.alarm(),/teardown unconfirmed/);
  f.container.inspect=async()=>null;
  const revived=new PublicDialerBox(f.ctx,env);
  await f.settle();
  assert.equal(f.state.has('public-relay-lease'),false);
  assert.equal(await revived.prepare(sampleToken,Date.now()+120000),true);
});

test('reviewed handoff resumes within original lease but late approval cannot replay or avoid teardown',async()=>{
 let active={owner:'aa'.repeat(32),lease:'bb'.repeat(24),deadline:Date.now()+120000};
 const calls=[];
 const storage={sql:{exec(query){
  if(query.startsWith('SELECT owner'))return {toArray:()=>active?[active]:[]};
  if(query.startsWith('SELECT 1 FROM browser_revoked'))return {toArray:()=>[]};
  if(query.startsWith('DELETE FROM browser_active')){active=null;calls.push('active-removed');}
  return {toArray:()=>[]};
 }},deleteAlarm:async()=>{calls.push('alarm-removed');}};
 const container={running:true,images:{base:'test-image'},inspect:async()=>container.running?{}:null,
  setInactivityTimeout:async()=>{},destroy:async()=>{container.running=false;calls.push('browser-destroyed');},
  getTcpPort:()=>({fetch:async(url)=>{calls.push(url);return new Response(null,{status:204});}})};
 let ready;
 const ctx={storage,container,blockConcurrencyWhile(fn){ready=fn();return ready;}};
 const env={BROWSER_ENABLED:'on',BROWSER_PUBLIC_HTTPS:'on',BROWSER_AGENT_ENABLED:'on',
  RELAY_DIRECTORY:{getByName:()=>({remove:async()=>[]})},
  PUBLIC_DIALER:{getByName:()=>({stop:async()=>{calls.push('dialer-destroyed');return true;}})}};
 const lease=new BrowserLease(ctx,env);await ready;
 const request=(path,body)=>new Request('https://browser-workspace.internal/'+path,{method:'POST',
  headers:{'x-hive-workspace-owner':'aa'.repeat(32),'x-hive-workspace-expires':String(Math.floor(Date.now()/1000)+300),'content-type':'application/json'},
  body:JSON.stringify(body)});
 const original=active.deadline;
 assert.equal((await lease.fetch(request('agent-resume-reviewed',{}))).status,204);
 assert.equal(active.deadline,original);
 assert.ok(calls.includes('http://container/agent-resume-reviewed'));
 // Simulate the original deadline passing while the owner is reviewing.
 active.deadline=Date.now()-1;
 assert.equal((await lease.fetch(request('agent-approve-click',{ticket:'cc'.repeat(24)}))).status,404);
 assert.equal(active,null);assert.equal(container.running,false);
 assert.ok(calls.includes('dialer-destroyed'));assert.ok(calls.includes('browser-destroyed'));
 assert.equal((await lease.fetch(request('agent-resume-reviewed',{}))).status,404);
 assert.ok(!calls.includes('http://container/agent-approve-click'));
});
