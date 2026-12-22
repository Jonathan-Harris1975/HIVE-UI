import {DurableObject,WorkerEntrypoint,WorkflowEntrypoint} from 'cloudflare:workers';
import {connect} from 'cloudflare:sockets';
const HOST='hive-browser-link.test';
const WORKFLOW='hive-github-chromium-network';
const INSTANCE='github-chromium-private-v3';
import IMAGE_PROGRAM from './chromium-github-check.py';
const deny=(status=404)=>new Response(null,{status});
const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
const name='chrome-multi-egress';
const LIMIT=262144;
export default {fetch(){return deny();}};
export class EgressIntercept extends WorkerEntrypoint {
  fetch(req){
    const u=new URL(req.url);
    if(u.protocol!=='http:'||u.hostname!==HOST||u.port||u.pathname!=='/exchange'||u.search||req.method!=='POST')return deny();
    const slot=req.headers.get('x-hive-relay-slot');
    if(slot===null||!/^[0-3]$/.test(slot))return deny();
    return this.env.PROOF_RELAY.getByName(name+'-'+slot).exchange(req);
  }
}
export class GitHubProofRelay extends DurableObject {
  token='';expiry=0;connection;writer;reader;readable=[];received=0;written=0;next=0;busy=false;completed=false;
  async prepare(token) {
    if(this.env.EGRESS_TEST!=='on'||this.token||!(/^[a-f0-9]{48}$/.test(token))||await this.ctx.storage.get('used'))return false;
    await this.ctx.storage.put('used',true);
    this.token=token;
    this.expiry=Date.now()+44000;
    await this.ctx.storage.setAlarm(this.expiry);
    return true;
  }
  async alarm(){await this.stop();}
  async stop(){
    this.completed=true;this.token='';this.readable=[];
    try{if(this.reader)await this.reader.cancel();}catch{}
    try{if(this.connection)await this.connection.close();}catch{}
    await this.ctx.storage.deleteAlarm();
  }
  async open(){
    if(this.connection)return;
    const c=connect({hostname:'github.com',port:443},{secureTransport:'off',allowHalfOpen:true});
    this.connection=c;c.closed.catch(()=>{});
    await Promise.race([c.opened,wait(4000).then(()=>{throw new Error('deadline');})]);
    this.reader=c.readable.getReader();
    this.writer=c.writable.getWriter();
    this.ctx.waitUntil((async()=>{
      try{
        while(!this.completed&&Date.now()<this.expiry){
          const a=await this.reader.read();
          if(a.done)break;
          this.received+=a.value.byteLength;
          if(this.received>LIMIT){this.completed=true;break;}
          for(let i=0;i<a.value.byteLength;i+=8192)this.readable.push(a.value.slice(i,i+8192));
        }
      }catch{this.completed=true;}
    })());
  }
  async exchange(req){
    if(this.env.EGRESS_TEST!=='on'||!this.token||this.token!==req.headers.get('x-hive-relay-token')||Date.now()>=this.expiry)return deny();
    const seq=req.headers.get('x-hive-relay-seq');
    if(this.completed||this.busy||seq!==String(this.next)||this.next>=128)return deny(409);
    const length=req.headers.get('content-length');
    if(!length||!/^\d{1,4}$/.test(length)||Number(length)<1||Number(length)>8193)return deny(400);
    this.busy=true;
    try{
      const data=new Uint8Array(await req.arrayBuffer());
      if(data.length!==Number(length)|| (data[0]!==0&&data[0]!==1) || (data[0]===0&&data.length!==1))return deny(400);
      await this.open();
      if(data.byteLength>1){
        this.written+=data.byteLength-1;
        if(this.written>LIMIT)return deny(413);
        await this.writer.write(data.subarray(1));
      }
      if(this.readable.length===0)await wait(55);
      const out=this.readable.shift();
      ++this.next;
      return new Response(out??null,{headers:{'cache-control':'no-store','content-type':'application/octet-stream'}});
    }catch{return deny(502);}finally{this.busy=false;}
  }
}
export class InterceptProbeBox extends DurableObject {
  async alarm() {const c=this.ctx.container;if(c?.running)await c.destroy();}
  async once(){
    const c=this.ctx.container;
    if(this.env.EGRESS_TEST!=='on'||!c?.images.base||c.running||await this.ctx.storage.get('used'))return {outcome:'disabled-or-used'};
    await this.ctx.storage.put('used',true);
    await this.ctx.storage.setAlarm(Date.now()+65000);
    const relays=Array.from({length:4},(_,i)=>this.env.PROOF_RELAY.getByName(name+'-'+i));
    let outcome='broker-prepare-unverified',stopped=false;
    try{
      const token=Array.from(crypto.getRandomValues(new Uint8Array(24)),n=>n.toString(16).padStart(2,'0')).join('');
      const prepared=await Promise.all(relays.map(relay=>relay.prepare(token)));
      if(!prepared.every(Boolean))throw new Error('prepare');
      outcome='intercept-setup-unverified';
      await c.interceptOutboundHttp(HOST,this.ctx.exports.EgressIntercept);
      c.start({image:c.images.base,instance:'standard-1',enableInternet:false,
        entrypoint:['/usr/bin/timeout','-k','3','56','/usr/bin/python3','-c',IMAGE_PROGRAM],
        env:{HIVE_RELAY_TEST_TOKEN:token}});
      await c.setInactivityTimeout(43000);
      outcome='intercept-proof-pending';
      const p=c.getTcpPort(3101);
      for(let i=0;i<60;i++){
       try{
         const r=await p.fetch('http://container/proof',{signal:AbortSignal.timeout(700),redirect:'manual'});
         const [phase,transport,direct]=(await r.text()).split(':');
         if(phase==='github-form-and-site-denial-verified'&&direct==='direct-blocked'){outcome='github-sign-in-page-rendered-and-denied-site-blocked';break;}
         if(direct==='unexpected-direct'){outcome='unexpected-direct';break;}
         if(['unexpected-uid','devtools-startup-unverified','unapproved-site-denial-unverified','github-navigation-unverified','github-render-unverified','github-browser-cert-unverified','github-browser-tunnel-unverified','github-browser-connection-closed','github-browser-connection-reset','github-browser-timed-out','github-browser-navigation-error'].includes(phase)){outcome=phase;break;}
         if(/^relay-status-(400|403|404|409|413|502|503)$/.test(transport)){outcome=transport;break;}
         if(transport==='relay-client-error'){outcome=transport;break;}
       }catch{}
       await wait(450);
      }
    }catch{}finally{
     await Promise.allSettled(relays.map(relay=>relay.stop()));
     try{if(c.running)await c.destroy();stopped=await c.inspect()===null;if(stopped)await this.ctx.storage.deleteAlarm();}catch{}
    }
    return {outcome,stopped};
  }
}
export class PrivateInterceptCheck extends WorkflowEntrypoint {
  run(event,step){
    if(this.env.EGRESS_TEST!=='on'||event.workflowName!==WORKFLOW||event.instanceId!==INSTANCE||event.schedule||
       (event.payload!=null&&(typeof event.payload!=='object'||Array.isArray(event.payload)||Object.keys(event.payload).length)))return {outcome:'disabled-or-invalid'};
    return step.do('Check TLS remains private through restricted transport',{timeout:'2 minutes',retries:{limit:0,delay:'1 second'}},
      ()=>this.env.PROOF_BOX.getByName('multi-browser').once());
  }
}
