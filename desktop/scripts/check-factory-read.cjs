'use strict';
// Explicit opt-in diagnostic. No model, POST, identity values or conversation text printed.
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {Library,sourceAt}=require('../src/core/library.cjs'),{EmployeeBridge,localRequest}=require('../src/core/employee-bridge.cjs');
(async()=>{
  const root=await sourceAt(process.argv[2]);const dir=await fs.mkdtemp(path.join(os.tmpdir(),'oxdesk-readonly-'));
  try{
    const b=new EmployeeBridge({db:null},{request:(route,body)=>{if(body!==undefined||!['/api/health','/api/workers'].includes(route))throw Error('non-read route');return localRequest(route);}});
    const l=new Library(dir,{roots:[root],roster:r=>b.roster(r)}),start=Date.now(),v=await l.list({limit:100});
    const e=v.items[0]?await l.employee(v.items[0].id):null,ms=Date.now()-start;
    const st=e?await b.status(root,e):null,hist=e?await l.get({id:e.id,limit:2}):null;
    console.log(JSON.stringify({sourceConnected:v.source.connected,employeesInFirstPage:v.items.length,more:!!v.next,loadMs:ms,samplePublicMessages:hist?.messages.length??0,loopbackVerified:st?.online??false,originalCanReceive:st?.canSend??false,posts:0}));
  }finally{await fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:150});}
})().catch(e=>{console.error('Read-only validation unavailable:',e.code||'invalid source');process.exitCode=1;});
