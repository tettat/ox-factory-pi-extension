'use strict';
const {DeskError,fail}=require('../core/errors.cjs');
const absent=e=>['ENOENT','ECONNREFUSED'].includes(e?.code),wait=n=>new Promise(r=>setTimeout(r,n));
function older(build,wanted){
  if(!wanted)return false;if(build==null)return true; // alpha.7 is the only version of the authenticated API without a build field.
  const parse=v=>typeof v==='string'&&/^(\d+)\.(\d+)\.(\d+)(?:-(?:alpha|accounts)\.(\d+))?$/.exec(v),a=parse(build),b=parse(wanted);
  if(!a||!b)return false;
  for(let i=1;i<=3;i++){const x=Number(a[i]),y=Number(b[i]);if(x!==y)return x<y;}
  return (a[4]===undefined?Infinity:Number(a[4])) < (b[4]===undefined?Infinity:Number(b[4]));
}
class CoreManager{
  constructor({connect,launch,expectedBuild=null,launchTimeoutMs=25000,onChange=()=>{},onAttach=()=>{},onDetach=()=>{}}){this.expectedBuild=expectedBuild;this.launchTimeoutMs=Math.max(1000,Number(launchTimeoutMs)||25000);this.open=connect;this.launch=launch;this.changed=onChange;this.attached=onAttach;this.detached=onDetach;this.peer=null;this.opening=null;this.transition=false;this.lastLaunch=0;this.closed=false;}
  async attach(){
    let peer,gone=false;peer=await this.open({onChange:v=>{if(this.peer===peer)this.changed(v);},onClose:()=>{gone=true;if(this.peer===peer){this.peer=null;try{this.detached();}catch{}}}});
    try{const h=await peer.call('health');if(h?.api!==1||typeof h.instance!=='string')fail('coreProtocol');
      this.remoteBuild=h.build||null;this.updatePending=older(h.build,this.expectedBuild);
    }catch(e){peer.close();throw e;}
    if(this.closed||gone){peer.close();fail('interrupted');}
    this.peer=peer;
    // An authenticated API-compatible core can serve basic requests immediately.
    // Optional workspace restoration must not turn an unsupported feature into
    // a failed connection, or make first paint wait for an RPC timeout.
    void Promise.resolve().then(()=>{if(this.peer===peer)return this.attached(peer);}).catch(()=>{});
    return peer;
  }
  async establish(allowLaunch){
    // Starting the UI never shuts down an otherwise compatible core. Builds
    // are diagnostics, not a handshake or permission to activate an upgrade.
    try{return await this.attach();}catch(e){if(!absent(e)||!allowLaunch)throw e;}
    if(this.closed)fail('interrupted');
    if(Date.now()-this.lastLaunch>=6000){this.lastLaunch=Date.now();await this.launch();}
    const end=Date.now()+this.launchTimeoutMs;
    do {await wait(125);if(this.closed)fail('interrupted');
      try{return await this.attach();}catch(e){if(!absent(e))throw e;}
    }while(Date.now()<end);
    fail('desktopCoreUnavailable');
  }
  ensure(allowLaunch=true){
    if(this.closed||this.transition)return Promise.reject(new DeskError('busy'));
    if(this.peer)return Promise.resolve(this.peer);
    if(this.opening && allowLaunch && !this.openingMayLaunch){
      return this.opening.catch(e=>{if(absent(e))return this.ensure(true);throw e;});
    }
    if(!this.opening){
      this.openingMayLaunch=allowLaunch;
      this.opening=this.establish(allowLaunch).finally(()=>{this.opening=null;});
    }
    return this.opening;
  }
  // Never replay a failed invocation, particularly send, talk, or receipt.
  async call(name,input){const p=await this.ensure();return p.call(name,input);}
  async status(){
    const empty={core:this.transition?'starting':'offline',nativeRunning:null,employeesRunning:null,employeesQueued:null,employeeService:'unknown',lanOrigin:null};
    if(this.transition)return empty;
    try{
      const peer=await this.ensure(false);
      let status;
      try{status=await peer.call('service.status');}
      catch(e){
        if(e.code!=='unsupported')throw e;
        const h=await peer.call('health');
        status={...empty,core:'online',nativeRunning:Number.isInteger(h?.nativeRunning)&&h.nativeRunning>=0?h.nativeRunning:null};
      }
      return {...status,coreBuild:this.remoteBuild,updatePending:!!this.updatePending};
    }catch(e){return {...empty,core:absent(e)||e.code==='desktopCoreUnavailable'?'offline':'unknown',coreError:e.code==='coreProtocol'?'coreProtocol':undefined};}
  }
  async start(){await (await this.ensure()).call('health');return {started:true};}
  async restart(){
    if(this.transition)fail('busy');
    const p=await this.ensure(false);if(this.transition)fail('busy');this.transition=true;
    try{
      await p.call('stopIdle');
      const end=Date.now()+8000;while(this.peer===p&&Date.now()<end)await wait(40);
      if(this.peer===p)fail('timedOut');
      this.lastLaunch=0;
      // Old process releases its workspace lock before disconnecting the pipe.
      const next=await this.establish(true);await next.call('health');return {started:true};
    }finally{this.transition=false;}
  }
  detach(){this.closed=true;this.peer?.close();this.peer=null;}
}
module.exports={CoreManager,older};
