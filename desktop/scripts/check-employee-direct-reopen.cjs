'use strict';
// Cold-start the released core twice with a disposable profile and fake endpoint.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomUUID,randomBytes}=require('node:crypto'),{createServer}=require('node:http'),{spawn}=require('node:child_process');
const {crc32,deflateSync}=require('node:zlib');
const {once}=require('node:events'),{setTimeout:wait}=require('node:timers/promises');
const channel=require('../src/service/channel.cjs'),vault=require('../src/service/profile-key.cjs');
const expectedBuild=require('../package.json').version;
const src=path.resolve(process.argv[2]||path.join(__dirname,'..'));
const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ox-core-check-')));
const profile=path.join(home,'OxFactoryDesktopPreview'),data=path.join(profile,'workspace-v1'),root=path.join(home,'factory','.pi','workers');
const secret=randomBytes(32).toString('hex'),worker='博基米';
const ops=new Set();let posts=0;
const http=createServer(async (req,res)=>{
  const reply=(code,body)=>{res.writeHead(code,{'content-type':'application/json'});res.end(JSON.stringify(body));};
  if(req.headers.authorization!=='Bearer '+secret)return reply(401,{});
  if(req.url==='/status')return reply(200,{worker,backend:'agy',model:'gemini-4-neon-xhigh',avatar:'/api/avatars/test.png',canSend:true});
  if(req.method==='POST'&&req.url==='/talk'){
    let text='';for await(const c of req)text+=c;
    ops.add(JSON.parse(text).operationId);posts++;
    return reply(202,{status:'accepted',jobId:'mock'});
  }
  if(req.url.startsWith('/receipt?')&&ops.has(new URL(req.url,'http://localhost').searchParams.get('operationId')))
    return reply(200,{status:'completed',jobId:'mock'});
  return reply(404,{});
});
async function session(){
  const exe=require('electron');
  const cp=spawn(exe,[src,'--factory-core-v1','--ox-test-home='+home],{cwd:home,windowsHide:true,stdio:'ignore'});
  try{
    let peer;
    for(let i=0;i<35&&!peer;i++){
      await wait(225);
      try{const key=channel.keyFor(profile,vault,'core',false);peer=await channel.connect({file:channel.address(profile,key),key});}catch{}
    }
    assert.ok(peer,'electron core did not start');
    try{
      const h=await peer.call('health');assert.equal(h.build,expectedBuild);assert.equal(h.employeeDirect,true);
      const page=await peer.call('library.list',{query:worker,limit:10});
      let e=page.items.find(x=>x.title===worker);assert.ok(e);
      for(let i=0;i<15&&!e.avatarUrl;i++){await wait(150);e=(await peer.call('library.list',{query:worker,limit:10})).items.find(x=>x.title===worker);}
      assert.match(e.avatarUrl,/\/[\w-]{64}$/);
      assert.ok(await peer.call('avatar',e.avatarUrl.split('/').at(-1)));
      assert.equal((await peer.call('library.status',{id:e.id})).canSend,true);
      const operationId=randomUUID();
      assert.equal((await peer.call('library.talk',{id:e.id,operationId,text:'workbench synthetic'})).status,'accepted');
      assert.equal((await peer.call('library.receipt',{id:e.id,operationId})).status,'completed');
      assert.equal((await peer.call('stopIdle')).stopped,true);
    }finally{peer.close();}
    const [code]=cp.exitCode===null?await Promise.race([once(cp,'exit'),wait(10000).then(()=>[-1])]):[cp.exitCode];
    assert.equal(code,0);
  } finally {if(cp.exitCode===null){const exited=once(cp,'exit');cp.kill();await Promise.race([exited,wait(3000)]);}}
}
function testPortrait(){
  const pack=(name,b)=>{
    const out=Buffer.alloc(b.length+12), tag=Buffer.from(name);
    out.writeUInt32BE(b.length);tag.copy(out,4);b.copy(out,8);
    out.writeUInt32BE(crc32(Buffer.concat([tag,b])),8+b.length);
    return out;
  };
  const header=Buffer.alloc(13);header.writeUInt32BE(64);header.writeUInt32BE(64,4);header[8]=8;header[9]=2;
  const raw=Buffer.alloc(64*(1+64*3),128);
  for(let y=0;y<64;y++)raw[y*(1+64*3)]=0;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),pack('IHDR',header),pack('IDAT',deflateSync(raw)),pack('IEND',Buffer.alloc(0))]);
}
(async()=>{
  await new Promise(r=>http.listen(0,'127.0.0.1',r));
  fs.mkdirSync(data,{recursive:true});fs.mkdirSync(path.join(root,'jobs'),{recursive:true});fs.mkdirSync(path.join(root,'avatars'),{recursive:true});
  fs.writeFileSync(path.join(root,'avatars','test.png'),testPortrait());
  fs.writeFileSync(path.join(root,'jobs','fixture.json'),JSON.stringify({id:'fixture',worker,kind:'talk',status:'done',backend:'agy',task:'合成数据',createdAt:new Date().toISOString()}));
  fs.writeFileSync(path.join(data,'factory-source.json'),JSON.stringify({root}));
  fs.writeFileSync(path.join(data,'employee-kernel.json'),JSON.stringify({version:1,root,worker,port:http.address().port,secret}));
  await session();await session();assert.equal(posts,2);
  console.log('PASS: '+expectedBuild+' core closed and relaunched twice; direct endpoint and portrait were retained, no production calls.');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{
  http.close();
  if(path.dirname(home)===fs.realpathSync(os.tmpdir())&&path.basename(home).startsWith('ox-core-check-'))
    fs.rmSync(home,{recursive:true,force:true,maxRetries:8,retryDelay:150});
});
