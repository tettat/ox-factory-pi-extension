'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const U=require('../src/core/employee-unread.cjs'),{Library,sourceInfo}=require('../src/core/library.cjs');
const {EmployeeBridge}=require('../src/core/employee-bridge.cjs'),{openBusiness}=require('../src/service/business.cjs');
const T1='2026-02-01T10:00:00.000Z',T2='2026-02-01T11:00:00.000Z',T3='2026-02-01T12:00:00.000Z';
const M1=Date.parse(T1),M2=Date.parse(T2),M3=Date.parse(T3);

function fixture(t){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'oxdesk-emp-unread-')),closers=[];
  const source=name=>{
    const r=path.join(tmp,name,'.pi','workers');
    fs.mkdirSync(path.join(r,'jobs'),{recursive:true});
    fs.mkdirSync(path.join(r,'sessions'),{recursive:true});
    fs.mkdirSync(path.join(r,'events'),{recursive:true});
    return r;
  };
  const writeJob=(r,j)=>fs.writeFileSync(path.join(r,'jobs',j.id+'.json'),JSON.stringify({
    id:'job_1',kind:'talk',worker:'甲',status:'done',createdAt:T1,finishedAt:T2,model:'gpt-5.4',
    task:'问题甲',fullOutput:'**回答甲**\n公开正文',...j
  }));
  t.after(()=>{
    while(closers.length)try{closers.pop()();}catch{}
    if(path.dirname(tmp)===path.resolve(os.tmpdir())&&path.basename(tmp).startsWith('oxdesk-emp-unread-'))fs.rmSync(tmp,{recursive:true,force:true,maxRetries:8});
  });
  return {tmp,source,writeJob,track:h=>{closers.push(()=>h.close());return h;}};
}

test('unit projection: follows humanUnreadCount and attention, suppresses mute and collapse, normalizes timestamps',()=>{
  assert.deepEqual(U.fromRoster({name:'甲',humanUnreadCount:3,lastUnreadAt:T2,unreadCount:99,unreadMessages:50}),{humanUnreadCount:3,lastUnreadAt:M2});
  assert.deepEqual(U.fromRoster({name:'甲',attention:{humanUnreadCount:2,lastUnreadAt:T1,mode:'normal'}}),{humanUnreadCount:2,lastUnreadAt:M1});
  assert.deepEqual(U.fromRoster({name:'甲',attention:{count:4,updatedAt:T3}}),{humanUnreadCount:4,lastUnreadAt:M3});
  assert.deepEqual(U.fromRoster({name:'甲',humanUnreadCount:1,lastUnreadAt:null}),{humanUnreadCount:1,lastUnreadAt:null});
  assert.deepEqual(U.fromRoster({name:'甲',unreadCount:9,unreadMessages:9,finishedUnreadJobs:4}),{humanUnreadCount:0,lastUnreadAt:null});
  for(const muted of [
    {name:'甲',humanUnreadCount:5,lastUnreadAt:T2,attention:'mute'},
    {name:'甲',humanUnreadCount:5,lastUnreadAt:T2,attention:'collapse'},
    {name:'甲',humanUnreadCount:5,lastUnreadAt:T2,attention:'auto',effectiveAttention:'mute'},
    {name:'甲',humanUnreadCount:5,lastUnreadAt:T2,attention:{mode:'mute',humanUnreadCount:5}},
    {name:'甲',humanUnreadCount:5,lastUnreadAt:T2,attention:{level:'collapsed',count:5}},
    {name:'甲',humanUnreadCount:5,lastUnreadAt:T2,mute:true},
    {name:'甲',humanUnreadCount:5,lastUnreadAt:T2,collapsed:true},
    {name:'甲',humanUnreadCount:5,lastUnreadAt:T2,attention:{notify:false,humanUnreadCount:5}}
  ]){
    assert.deepEqual(U.fromRoster(muted),{humanUnreadCount:0,lastUnreadAt:null});
  }
});

test('preload and desktop-shell wire library.refreshUnread and library.markRead only to trusted operator IPC',()=>{
  const preload=fs.readFileSync(path.join(__dirname,'..','src','preload.cjs'),'utf8');
  const shell=fs.readFileSync(path.join(__dirname,'..','src','desktop-shell.cjs'),'utf8');
  assert.match(preload,/refreshUnread:call\('library\.refreshUnread'\)/);
  assert.match(preload,/markRead:call\('library\.markRead'\)/);
  assert.match(shell,/'library\.refreshUnread','library\.markRead'/);
});

test('dual windows/duplicates, failure retains unread, phone clear on refreshUnread, and explicit worker-only POST',async t=>{
  const f=fixture(t),a=f.source('a');
  f.writeJob(a,{id:'job_jia',worker:'甲',model:'claude-sonnet-4-6',fullOutput:'甲的回复'});
  f.writeJob(a,{id:'job_yi',worker:'乙',model:'gpt-5.4',fullOutput:'乙的回复'});
  f.writeJob(a,{id:'job_local',worker:'离职历史',model:'gpt-4.1',fullOutput:'仅历史记录'});
  fs.writeFileSync(path.join(a,'sessions','离职历史.jsonl'),'history-only');

  let now=100000,failPost=false,workers=[
    {name:'甲',displayName:'甲员工',backend:'claude',model:'claude-opus-4-6',humanUnreadCount:2,lastUnreadAt:T2,
      lastInteractionAt:T2,lastTalkReply:{jobId:'job_jia',status:'done',updatedAt:T2,contentPreview:'甲的回复'}},
    {name:'乙',displayName:'乙员工',backend:'codex',model:'gpt-5.4',humanUnreadCount:3,lastUnreadAt:T3,
      lastInteractionAt:T3,lastTalkReply:{jobId:'job_yi',status:'done',updatedAt:T3,contentPreview:'乙的回复'}}
  ];
  const calls=[],events=[];
  const host=f.track(openBusiness(path.join(f.tmp,'desk'),{
    isolated:true,now:()=>now,unreadMinMs:1000,changed:e=>events.push(e),
    listener:async()=>a,
    request:async(url,body)=>{
      calls.push({method:body?'POST':'GET',url,body});
      if(url==='/api/health')return {code:200,value:{service:'ox-factory-web-dashboard',features:{workerTalkRequests:true}}};
      if(url==='/api/workers'){
        await new Promise(r=>setTimeout(r,8));
        return {code:200,value:{workers}};
      }
      if(url==='/api/workers/'+encodeURIComponent('甲')+'/read'){
        await new Promise(r=>setTimeout(r,8));
        assert.deepEqual(body,{from:'desktop'});
        if(failPost)return {code:500,value:{ok:false,error:'server busy'}};
        workers=workers.map(w=>w.name==='甲'?{...w,humanUnreadCount:0,lastUnreadAt:null}:w);
        return {code:200,value:{ok:true,worker:'甲',count:2}};
      }
      throw new Error('unexpected route: '+url);
    }
  }));

  const src=await host.dispatch('library.choose',a);
  const page=await host.dispatch('library.list',{});
  const jia=page.items.find(x=>x.title==='甲员工'),yi=page.items.find(x=>x.title==='乙员工'),localOnly=page.items.find(x=>x.title==='离职历史');
  assert.equal(jia.humanUnreadCount,2);assert.equal(jia.lastUnreadAt,M2);
  assert.equal(jia.lastMessagePreview,'甲的回复');assert.equal(jia.model,'claude-opus-4-6');assert.equal(jia.modelSource,'configured');
  assert.equal(yi.humanUnreadCount,3);assert.equal(yi.lastUnreadAt,M3);
  assert.equal(localOnly.humanUnreadCount,0);assert.equal(localOnly.lastUnreadAt,null);

  const detailJia=(await host.dispatch('library.get',{id:jia.id})).session;
  assert.equal(detailJia.humanUnreadCount,2);assert.equal(detailJia.lastUnreadAt,M2);
  assert.equal(detailJia.model,'claude-opus-4-6');assert.equal(detailJia.modelSource,'configured');

  // 1. Failure does not blind-clear local unread state.
  failPost=true;
  const failedAck=await host.dispatch('library.markRead',{sourceId:src.sourceId,id:jia.id,lastUnreadAt:M2});
  assert.deepEqual(failedAck,{applied:false});
  assert.equal((await host.dispatch('library.get',{id:jia.id})).session.humanUnreadCount,2);
  assert.equal((await host.dispatch('library.list',{query:'甲'})).items[0].humanUnreadCount,2);

  // 2. Dual-window concurrent markRead coalesces into one POST; subsequent duplicate returns applied:false without POST.
  failPost=false;
  const postsBefore=calls.filter(c=>c.method==='POST').length;
  const [ack1,ack2]=await Promise.all([
    host.dispatch('library.markRead',{sourceId:src.sourceId,id:jia.id,lastUnreadAt:M2}),
    host.dispatch('library.markRead',{sourceId:src.sourceId,id:jia.id,lastUnreadAt:M2})
  ]);
  assert.deepEqual(ack1,{applied:true});assert.deepEqual(ack2,{applied:true});
  assert.equal(calls.filter(c=>c.method==='POST').length,postsBefore+1);
  const ackDup=await host.dispatch('library.markRead',{sourceId:src.sourceId,id:jia.id,lastUnreadAt:M2});
  assert.deepEqual(ackDup,{applied:false});
  assert.equal(calls.filter(c=>c.method==='POST').length,postsBefore+1);

  // Only '甲' was marked read; '乙' is untouched, and no /messages/read endpoint was ever called.
  const afterMark=await host.dispatch('library.list',{});
  assert.equal(afterMark.items.find(x=>x.id===jia.id).humanUnreadCount,0);
  assert.equal(afterMark.items.find(x=>x.id===jia.id).lastUnreadAt,null);
  assert.equal((await host.dispatch('library.get',{id:jia.id})).session.humanUnreadCount,0);
  assert.equal((await host.dispatch('library.get',{id:jia.id})).session.lastUnreadAt,null);
  assert.equal(afterMark.items.find(x=>x.id===yi.id).humanUnreadCount,3);
  assert.equal(afterMark.items.find(x=>x.id===yi.id).lastUnreadAt,M3);
  assert(!calls.some(c=>c.url.includes('/messages/')));
  assert(!calls.some(c=>c.url.includes(encodeURIComponent('乙'))));

  // History-only / non-roster worker cannot be POSTed to markRead.
  assert.deepEqual(await host.dispatch('library.markRead',{sourceId:src.sourceId,id:localOnly.id,lastUnreadAt:M1}),{applied:false});
  assert.equal(calls.filter(c=>c.method==='POST').length,postsBefore+1);

  // 3. Phone clears '乙' on server -> dual-window refreshUnread coalesces & rate-limits to one GET /api/workers and wakes directoryChanged.
  workers=workers.map(w=>w.name==='乙'?{...w,humanUnreadCount:0,lastUnreadAt:null}:w);
  const workerGetsBefore=calls.filter(c=>c.url==='/api/workers').length;
  const dirEventsBefore=events.filter(e=>e.type==='library.directoryChanged').length;
  const [ref1,ref2]=await Promise.all([
    host.dispatch('library.refreshUnread',{}),
    host.dispatch('library.refreshUnread',{})
  ]);
  assert.equal(ref1.refreshed,true);assert.equal(ref2.refreshed,true);
  assert.equal(calls.filter(c=>c.url==='/api/workers').length,workerGetsBefore+1);
  assert(events.filter(e=>e.type==='library.directoryChanged').length>dirEventsBefore);

  // Immediate repeat refreshUnread within rate-limit window makes no extra HTTP request.
  now+=200;
  const throttled=await host.dispatch('library.refreshUnread',{});
  assert.equal(throttled.refreshed,false);
  assert.equal(calls.filter(c=>c.url==='/api/workers').length,workerGetsBefore+1);

  const afterPhone=(await host.dispatch('library.list',{query:'乙'})).items[0];
  assert.equal(afterPhone.humanUnreadCount,0);assert.equal(afterPhone.lastUnreadAt,null);
  assert.equal((await host.dispatch('library.get',{id:yi.id})).session.humanUnreadCount,0);
  // Stale desktop markRead after phone clear does not POST.
  assert.deepEqual(await host.dispatch('library.markRead',{sourceId:src.sourceId,id:yi.id,lastUnreadAt:M3}),{applied:false});
  assert.equal(calls.filter(c=>c.method==='POST').length,postsBefore+1);
});

test('stale watermarks (before and during in-flight markRead) never blind-clear newer unread items',async t=>{
  const f=fixture(t),a=f.source('a');
  f.writeJob(a,{id:'job_1',worker:'甲'});
  let now=200000,workers=[{name:'甲',backend:'codex',humanUnreadCount:1,lastUnreadAt:T1}],posts=0,releasePost;
  const host=f.track(openBusiness(path.join(f.tmp,'desk-watermark'),{
    isolated:true,now:()=>now,unreadMinMs:500,
    listener:async()=>a,
    request:async(url,body)=>{
      if(url==='/api/health')return {code:200,value:{service:'ox-factory-web-dashboard',features:{workerTalkRequests:true}}};
      if(url==='/api/workers')return {code:200,value:{workers}};
      if(url==='/api/workers/'+encodeURIComponent('甲')+'/read'){
        posts++;assert.deepEqual(body,{from:'desktop'});
        if(releasePost)await new Promise(r=>{releasePost=r;});
        return {code:200,value:{ok:true,worker:'甲',count:1}};
      }
      throw new Error('unexpected route: '+url);
    }
  }));

  const src=await host.dispatch('library.choose',a);
  const id=(await host.dispatch('library.list',{})).items[0].id;

  // Refresh brings a newer watermark M2 > M1 before the operator's old M1 markRead is sent.
  workers=[{name:'甲',backend:'codex',humanUnreadCount:2,lastUnreadAt:T2}];
  await host.dispatch('library.refreshUnread',{});
  assert.equal((await host.dispatch('library.get',{id})).session.lastUnreadAt,M2);

  // Old watermark M1 and unknown watermark M3 are rejected without POSTing or clearing M2.
  assert.deepEqual(await host.dispatch('library.markRead',{sourceId:src.sourceId,id,lastUnreadAt:M1}),{applied:false});
  assert.deepEqual(await host.dispatch('library.markRead',{sourceId:src.sourceId,id,lastUnreadAt:M3}),{applied:false});
  assert.deepEqual(await host.dispatch('library.markRead',{sourceId:src.sourceId,id,lastUnreadAt:null}),{applied:false});
  assert.equal(posts,0);
  assert.equal((await host.dispatch('library.get',{id})).session.humanUnreadCount,2);

  // If a newer watermark M3 arrives via refreshUnread while markRead(M2) is in flight, completion of M2 must not clear M3.
  releasePost=true;
  const inFlight=host.dispatch('library.markRead',{sourceId:src.sourceId,id,lastUnreadAt:M2});
  while(typeof releasePost!=='function')await new Promise(r=>setTimeout(r,5));
  now+=1000;
  workers=[{name:'甲',backend:'codex',humanUnreadCount:1,lastUnreadAt:T3}];
  await host.dispatch('library.refreshUnread',{});
  releasePost();
  assert.deepEqual(await inFlight,{applied:false});
  assert.equal(posts,1);
  assert.equal((await host.dispatch('library.get',{id})).session.humanUnreadCount,1);
  assert.equal((await host.dispatch('library.get',{id})).session.lastUnreadAt,M3);

  // Calling markRead with the current watermark M3 succeeds and clears to 0.
  releasePost=null;
  assert.deepEqual(await host.dispatch('library.markRead',{sourceId:src.sourceId,id,lastUnreadAt:M3}),{applied:true});
  assert.equal(posts,2);
  assert.equal((await host.dispatch('library.get',{id})).session.humanUnreadCount,0);
  assert.equal((await host.dispatch('library.get',{id})).session.lastUnreadAt,null);
});

test('same-name employees across sources and late responses never cross-contaminate',async t=>{
  const f=fixture(t),a=f.source('a'),b=f.source('b');
  f.writeJob(a,{id:'job_a',worker:'同名',fullOutput:'A源回复'});
  f.writeJob(b,{id:'job_b',worker:'同名',fullOutput:'B源回复'});
  let activeRoot=a,unlockLateA,lateAEntered,posts=[];
  const gateA=new Promise(r=>{unlockLateA=r;}),enteredA=new Promise(r=>{lateAEntered=r;});

  const host=f.track(openBusiness(path.join(f.tmp,'desk-sources'),{
    isolated:true,unreadMinMs:0,
    listener:async()=>activeRoot,
    request:async(url,body)=>{
      if(url==='/api/health')return {code:200,value:{service:'ox-factory-web-dashboard',features:{workerTalkRequests:true}}};
      if(url==='/api/workers'){
        if(activeRoot===a&&lateAEntered){const fn=lateAEntered;lateAEntered=null;fn();return gateA;}
        return {code:200,value:{workers:[
          activeRoot===a
            ?{name:'同名',backend:'codex',humanUnreadCount:5,lastUnreadAt:T1}
            :{name:'同名',backend:'claude',humanUnreadCount:1,lastUnreadAt:T2}
        ]}};
      }
      if(body){posts.push({root:activeRoot,url,body});return {code:200,value:{ok:true,worker:'同名'}};}
      throw new Error('unexpected: '+url);
    }
  }));

  const srcA=await host.dispatch('library.choose',a);
  const refreshA=host.dispatch('library.refreshUnread',{});
  await enteredA;

  // Switch to source B before source A's /api/workers resolves.
  activeRoot=b;
  const srcB=await host.dispatch('library.choose',b);
  assert.notEqual(srcA.sourceId,srcB.sourceId);
  const listB=await host.dispatch('library.list',{});
  const empB=listB.items[0];
  assert.equal(empB.humanUnreadCount,1);assert.equal(empB.lastUnreadAt,M2);

  // Late response from A resolves now and must not leak into B.
  unlockLateA({code:200,value:{workers:[{name:'同名',backend:'codex',humanUnreadCount:9,lastUnreadAt:T3}]}});
  await refreshA;
  const afterLate=(await host.dispatch('library.list',{})).items[0];
  assert.equal(afterLate.id,empB.id);
  assert.equal(afterLate.humanUnreadCount,1);assert.equal(afterLate.lastUnreadAt,M2);

  // Old sourceId or old employee id from A cannot mark B read.
  const idA=require('node:crypto').createHash('sha256').update(
    require('node:crypto').createHash('sha256').update(
      process.platform==='win32'?path.resolve(a).toLowerCase():path.resolve(a)
    ).digest('hex')+'\0同名'
  ).digest('hex');
  assert.notEqual(idA,empB.id);
  assert.deepEqual(await host.dispatch('library.markRead',{sourceId:srcA.sourceId,id:empB.id,lastUnreadAt:M2}),{applied:false});
  assert.deepEqual(await host.dispatch('library.markRead',{sourceId:srcB.sourceId,id:idA,lastUnreadAt:M2}),{applied:false});
  assert.equal(posts.length,0);
  assert.equal((await host.dispatch('library.get',{id:empB.id})).session.humanUnreadCount,1);
});

test('mute, collapse, and factory disconnect suppress reminders without losing offline history or blind-clearing on failed POST',async t=>{
  const f=fixture(t),a=f.source('a');
  f.writeJob(a,{id:'job_1',worker:'甲',fullOutput:'本地历史仍在'});
  f.writeJob(a,{id:'job_2',worker:'乙',fullOutput:'折叠员工历史'});
  let now=300000,online=true,workers=[
    {name:'甲',backend:'codex',humanUnreadCount:3,lastUnreadAt:T2,attention:'normal'},
    {name:'乙',backend:'codex',humanUnreadCount:4,lastUnreadAt:T3,attention:'collapse'}
  ];
  const events=[];
  const host=f.track(openBusiness(path.join(f.tmp,'desk-mute-offline'),{
    isolated:true,now:()=>now,unreadMinMs:500,changed:e=>events.push(e),
    listener:async()=>online?a:null,
    request:async url=>{
      if(!online)throw new Error('disconnected');
      if(url==='/api/health')return {code:200,value:{service:'ox-factory-web-dashboard',features:{workerTalkRequests:true}}};
      if(url==='/api/workers')return {code:200,value:{workers}};
      throw new Error('unexpected: '+url);
    }
  }));

  const src=await host.dispatch('library.choose',a);
  const first=await host.dispatch('library.list',{});
  const jia=first.items.find(x=>x.title==='甲'),yi=first.items.find(x=>x.title==='乙');
  assert.equal(jia.humanUnreadCount,3);assert.equal(jia.lastUnreadAt,M2);
  // Collapsed employee produces 0 reminder.
  assert.equal(yi.humanUnreadCount,0);assert.equal(yi.lastUnreadAt,null);

  // Switch '甲' to mute -> refreshUnread clears reminder to 0/null.
  workers=[
    {name:'甲',backend:'codex',humanUnreadCount:3,lastUnreadAt:T2,attention:{mode:'mute'}},
    {name:'乙',backend:'codex',humanUnreadCount:2,lastUnreadAt:T3,attention:'normal'}
  ];
  await host.dispatch('library.refreshUnread',{});
  const second=await host.dispatch('library.list',{});
  assert.equal(second.items.find(x=>x.id===jia.id).humanUnreadCount,0);
  assert.equal(second.items.find(x=>x.id===jia.id).lastUnreadAt,null);
  assert.equal(second.items.find(x=>x.id===yi.id).humanUnreadCount,2);
  assert.equal(second.items.find(x=>x.id===yi.id).lastUnreadAt,M3);

  // Disconnect before refresh: markRead refuses without POST and without blind-clearing.
  online=false;
  assert.deepEqual(await host.dispatch('library.markRead',{sourceId:src.sourceId,id:yi.id,lastUnreadAt:M3}),{applied:false});
  assert.equal((await host.dispatch('library.get',{id:yi.id})).session.humanUnreadCount,2);

  // Foreground refreshUnread after disconnect clears stale unread reminder while preserving offline directory & history.
  now+=1000;
  await host.dispatch('library.refreshUnread',{});
  const offlineList=await host.dispatch('library.list',{});
  assert.equal(offlineList.items.length,2);
  assert.equal(offlineList.items.find(x=>x.id===yi.id).humanUnreadCount,0);
  assert.equal(offlineList.items.find(x=>x.id===yi.id).lastUnreadAt,null);
  const offlineDetail=await host.dispatch('library.get',{id:jia.id});
  assert.equal(offlineDetail.session.humanUnreadCount,0);
  assert.equal(offlineDetail.messages.at(-1).text,'本地历史仍在');
});

test('background reads, get, search, live, and tools never auto-ack or leak unread data to disk or metadata tools',async t=>{
  const f=fixture(t),a=f.source('a');
  const eventFile=path.join(a,'events','job_live.jsonl');
  fs.writeFileSync(eventFile,JSON.stringify({type:'text',time:T2,text:'流式内容'})+'\n');
  f.writeJob(a,{id:'job_live',worker:'甲',status:'running',finishedAt:null,fullOutput:'',eventFile});

  const calls=[];
  const deskDir=path.join(f.tmp,'desk-privacy');
  const host=f.track(openBusiness(deskDir,{
    isolated:true,
    listener:async()=>a,
    request:async(url,body)=>{
      calls.push({method:body?'POST':'GET',url});
      if(url==='/api/health')return {code:200,value:{service:'ox-factory-web-dashboard',features:{workerTalkRequests:true}}};
      if(url==='/api/workers')return {code:200,value:{workers:[{name:'甲',backend:'codex',humanUnreadCount:4,lastUnreadAt:T2}]}};
      if(url.startsWith('/api/jobs/job_live?conversation=1'))return {code:200,value:{id:'job_live',status:'running',nextOffset:1,blocks:[{id:'b1',type:'text',time:T2,text:'流式内容'}]}};
      throw new Error('unexpected route: '+url);
    }
  }));

  await host.dispatch('library.choose',a);
  const opList=await host.dispatch('library.list',{query:'甲'});
  const id=opList.items[0].id;
  assert.equal(opList.items[0].humanUnreadCount,4);assert.equal(opList.items[0].lastUnreadAt,M2);

  // Reading history, live stream, status, and tools must not send any POST or clear unread state.
  await host.dispatch('library.get',{id});
  await host.dispatch('library.live',{id,jobs:['job_live']});
  await host.dispatch('library.status',{id});
  const toolList=await host.dispatch('tools.call',{name:'employees.list',input:{query:'甲'}});
  await host.dispatch('tools.call',{name:'employees.history',input:{id}});
  await host.dispatch('tools.call',{name:'employees.status',input:{id}});

  assert.equal(calls.filter(c=>c.method==='POST').length,0);
  assert(!Object.hasOwn(toolList.items[0],'humanUnreadCount'));
  assert(!Object.hasOwn(toolList.items[0],'lastUnreadAt'));
  await assert.rejects(host.dispatch('tools.call',{name:'library.markRead',input:{sourceId:opList.source.sourceId,id,lastUnreadAt:M2}}),{code:'unsupported'});

  // Unread remains intact after all read/search/live/tool operations.
  const stillUnread=(await host.dispatch('library.list',{query:'甲'})).items[0];
  assert.equal(stillUnread.humanUnreadCount,4);assert.equal(stillUnread.lastUnreadAt,M2);
  assert.equal((await host.dispatch('library.get',{id})).session.humanUnreadCount,4);

  // Disk employee-directory-v1.json never stores humanUnreadCount or lastUnreadAt.
  await new Promise(r=>setTimeout(r,30));
  const disk=fs.readFileSync(path.join(deskDir,'employee-directory-v1.json'),'utf8');
  assert(!disk.includes('humanUnreadCount'));
  assert(!disk.includes('lastUnreadAt'));
});

test('refreshUnread does not scan local job history or emit on no-op, and markRead validates input strictly',async t=>{
  const f=fixture(t),a=f.source('a');
  f.writeJob(a,{id:'job_1',worker:'甲',fullOutput:'初始历史'});
  let now=500000;
  const events=[],calls=[];
  const host=f.track(openBusiness(path.join(f.tmp,'desk-noop'),{
    isolated:true,now:()=>now,unreadMinMs:500,changed:e=>events.push(e),
    listener:async()=>a,
    request:async url=>{
      calls.push(url);
      if(url==='/api/health')return {code:200,value:{service:'ox-factory-web-dashboard',features:{workerTalkRequests:true}}};
      if(url==='/api/workers')return {code:200,value:{workers:[{name:'甲',backend:'codex',humanUnreadCount:1,lastUnreadAt:T1}]}};
      throw new Error('unexpected: '+url);
    }
  }));
  const src=await host.dispatch('library.choose',a);
  const first=await host.dispatch('library.list',{});
  const id=first.items[0].id;
  await new Promise(r=>setTimeout(r,30));
  const beforeEvents=events.filter(e=>e.type==='library.directoryChanged').length;

  // Write a job-only worker on disk; refreshUnread must only check /api/workers and not scan jobs/ or fire no-op event.
  f.writeJob(a,{id:'job_disk_only',worker:'仅磁盘新作业',fullOutput:'不该由refreshUnread扫描'});
  const noop=await host.dispatch('library.refreshUnread',{});
  assert.equal(noop.refreshed,true);
  assert.equal(noop.changed,false);
  assert.equal(events.filter(e=>e.type==='library.directoryChanged').length,beforeEvents);

  // Input validation rejects malformed payloads.
  await assert.rejects(host.dispatch('library.refreshUnread',{extra:1}),{code:'invalid'});
  await assert.rejects(host.dispatch('library.markRead',{sourceId:'bad',id,lastUnreadAt:M1}),{code:'invalid'});
  await assert.rejects(host.dispatch('library.markRead',{sourceId:src.sourceId,id:'bad',lastUnreadAt:M1}),{code:'invalid'});
  await assert.rejects(host.dispatch('library.markRead',{sourceId:src.sourceId,id,lastUnreadAt:0}),{code:'invalid'});
  await assert.rejects(host.dispatch('library.markRead',{sourceId:src.sourceId,id,lastUnreadAt:'not-a-time'}),{code:'invalid'});
  await assert.rejects(host.dispatch('library.markRead',{sourceId:src.sourceId,id,lastUnreadAt:M1,extra:true}),{code:'invalid'});
});
