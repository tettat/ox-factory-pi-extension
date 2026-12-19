'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const os=require('node:os'),path=require('node:path'),fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const {BrowserAgent,extractPageSnapshot,detectHumanChallenge}=require('../src/workspace/browser-agent.cjs');
const {interactiveUrl,allowedUrl}=require('../src/workspace/browser.cjs');
const {openBusiness}=require('../src/service/business.cjs');

test('foreground public claims and confirmed background claims respect operator revocation',()=>{
  let url='https://example.com/benefits';
  const id='browser:'+randomUUID(),other='browser:'+randomUUID();
  const wc={isDestroyed:()=>false,getURL:()=>url,getTitle:()=> 'Benefit'};
  const v={webContents:wc,getBounds:()=>({width:800,height:600})};
  const browsers={visible:id,tabs:new Map([[id,v],[other,v]]),win:{isDestroyed:()=>false,isVisible:()=>true,isMinimized:()=>false}};
  const agent=new BrowserAgent({interactiveUrl});
  const bg=agent.claimPlan(browsers,other,allowedUrl);
  assert.equal(bg.requiresApproval,true);
  assert.throws(()=>agent.claim(browsers,other,allowedUrl),e=>e.code==='denied');
  assert.equal(agent.claim(browsers,other,allowedUrl,bg).granted,true);
  assert.equal(browsers.visible,id);
  assert.equal(agent.claimPlan(browsers,other,allowedUrl).requiresApproval,false);
  assert.equal(agent.claim(browsers,other,allowedUrl).granted,true);
  agent.revoke(other,wc,'',{pauseSelfClaim:true});
  assert.throws(()=>agent.claim(browsers,other,allowedUrl,bg),e=>e.code==='browserStaleRef');
  url='http://127.0.0.1:8080/';
  assert.throws(()=>agent.claim(browsers,id,allowedUrl));
  url='https://accounts.google.com/';
  assert.throws(()=>agent.claim(browsers,id,allowedUrl));
  url='https://example.com/benefits';
  assert.equal(agent.claim(browsers,id,allowedUrl).granted,true);
  assert.equal(agent.listGranted(browsers).items.length,1);
  url='https://example.org/next';
  assert.equal(agent.onNavigation(id,wc,url).revoked,true);
  assert.equal(agent.status(id).agentGranted,false);
  agent.claim(browsers,id,allowedUrl);
  agent.revoke(id,wc,'',{pauseSelfClaim:true});
  assert.throws(()=>agent.claim(browsers,id,allowedUrl));
  const plan=agent.claimPlan(browsers,id,allowedUrl);
  assert.equal(plan.requiresApproval,true);
  url='https://example.net/swapped';
  agent.onNavigation(id,wc,url);
  assert.throws(()=>agent.claim(browsers,id,allowedUrl,plan),e=>e.code==='browserStaleRef');
  assert.equal(agent.claim(browsers,id,allowedUrl,agent.claimPlan(browsers,id,allowedUrl)).granted,true);
});

test('browser claim waits for the phone approval reply before issuing the internal native claim',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ox-browser-claim-phone-'));
  const events=[],pending=[];
  const id='browser:'+randomUUID();
  const plan={origin:'https://example.com',epoch:2,requiresApproval:true};
  let biz;
  biz=openBusiness(dir,{isolated:true,onApprovalsChanged:list=>{pending.splice(0,pending.length,...list);},changed(ev){
    events.push(ev);
    if(ev.type==='native.command'){
      void biz.dispatch('native.approval',{requestId:ev.requestId,ok:true,value:ev.name==='browser.claimPrepare'?plan:{granted:true}});
    }
  }});
  try{
    await biz.dispatch('workspace.publish',{activeTabId:id,tabs:[{id,kind:'browser',title:'Test'}]});
    await assert.rejects(()=>biz.dispatch('agent.tools.call',{name:'browser.claimApproved',input:{id,plan}}),e=>e.code==='unsupported');
    const result=biz.dispatch('agent.tools.call',{name:'browser.claim',input:{id}});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(pending.length,1);
    assert.equal(pending[0].name,'browser.claimOnce');
    assert.equal(pending[0].detail,plan.origin);
    assert.equal(events.some(e=>e.name==='browser.claimApproved'),false);
    assert.equal((await biz.dispatch('approvals.reply',{requestId:pending[0].requestId,ok:true})).resolved,true);
    assert.deepEqual(await result,{granted:true});
    assert.deepEqual(events.find(e=>e.name==='browser.claimApproved').input,{id,plan});
  }finally{biz.close();fs.rmSync(dir,{recursive:true,force:true});}
});

test('extractPageSnapshot extracts headings, text, numbered controls, and masks password fields',()=>{
  const nodes=[
    {nodeId:'1',ignored:false,role:{value:'RootWebArea'},name:{value:'测试页'}},
    {nodeId:'2',parentId:'1',ignored:false,role:{value:'heading'},name:{value:'资料检索'},properties:[{name:'level',value:{value:1}}]},
    {nodeId:'3',parentId:'2',ignored:false,role:{value:'StaticText'},name:{value:'资料检索'}},
    {nodeId:'4',parentId:'1',ignored:false,role:{value:'searchbox'},name:{value:'搜索词'},value:{value:'蓝莓'},backendDOMNodeId:101},
    {nodeId:'5',parentId:'1',ignored:false,role:{value:'button'},name:{value:'查询'},backendDOMNodeId:102},
    {nodeId:'6',parentId:'1',ignored:false,role:{value:'textbox'},name:{value:'密码'},value:{value:'super-secret-123'},backendDOMNodeId:103,properties:[{name:'inputType',value:{value:'password'}}]},
    {nodeId:'7',parentId:'1',ignored:true,role:{value:'button'},name:{value:'隐藏按钮'},backendDOMNodeId:104},
    {nodeId:'8',parentId:'1',ignored:false,role:{value:'StaticText'},name:{value:'结果：蓝莓'}}
  ];
  const snap=extractPageSnapshot(nodes);
  assert(snap.text.includes('# 资料检索'));
  assert(snap.text.includes('结果：蓝莓'));
  assert(!snap.text.includes('super-secret-123'));
  assert.equal(snap.controls.length,3);
  assert.deepEqual(snap.controls[0],{ref:'c1',role:'searchbox',name:'搜索词',value:'蓝莓'});
  assert.deepEqual(snap.controls[1],{ref:'c2',role:'button',name:'查询'});
  assert.equal(snap.controls[2].ref,'c3');
  assert.equal(snap.controls[2].role,'password');
  assert.equal(snap.controls[2].sensitive,true);
  assert.equal(snap.controls[2].value,undefined,'password value must never be exposed');
  assert.equal(snap.refMap.get('c3').isPassword,true);
});

test('detectHumanChallenge flags captcha, anti-bot, and password login honestly',()=>{
  assert.equal(detectHumanChallenge({title:'本地搜索夹具',url:'http://127.0.0.1:8080/',text:'资料检索',controls:[{ref:'c1',role:'searchbox',name:'搜索词'}]}).needsHuman,false);
  assert.equal(detectHumanChallenge({title:'Just a moment...',url:'https://example.com/cdn-cgi/challenge',text:'Verify you are human'}).needsHuman,true);
  assert.equal(detectHumanChallenge({title:'登录',url:'https://example.com/login',text:'请完成人机验证'}).needsHuman,true);
  assert.equal(detectHumanChallenge({title:'登录',url:'https://example.com/login',text:'',controls:[{ref:'c1',role:'password',name:'密码',sensitive:true}]}).needsHuman,true);
});

test('an unpainted background guest reports a frame error, not an instruction to switch to the tab',async()=>{
  const {captureFrame}=require('../src/workspace/background-tab-surface.cjs');
  await assert.rejects(()=>captureFrame({capturePage:async()=>({isEmpty:()=>true})}),e=>e.code==='browserFrameUnavailable');
});

test('BrowserAgent allows background grants and enforces stale ref invalidation, password refusal, and handoff',async()=>{
  let curUrl='http://127.0.0.1:8080/';
  let detached=0;
  const fakeWc={
    isDestroyed:()=>false,
    getURL:()=>curUrl,
    getTitle:()=>'夹具页',
    debugger:{
      attached:false,
      isAttached(){return this.attached;},
      attach(){this.attached=true;},
      detach(){if(this.attached){this.attached=false;detached++;}},
      async sendCommand(cmd,params){
        if(cmd==='Accessibility.getFullAXTree')return {nodes:[
          {nodeId:'1',ignored:false,role:{value:'heading'},name:{value:'资料检索'},properties:[{name:'level',value:{value:1}}]},
          {nodeId:'2',ignored:false,role:{value:'searchbox'},name:{value:'搜索词'},backendDOMNodeId:11},
          {nodeId:'3',ignored:false,role:{value:'textbox'},name:{value:'密码'},backendDOMNodeId:12,properties:[{name:'inputType',value:{value:'password'}}]}
        ]};
        if(cmd==='Page.getLayoutMetrics')return {cssLayoutViewport:{pageX:0,pageY:0,clientWidth:700,clientHeight:420},cssContentSize:{width:700,height:1000}};
        if(cmd==='DOM.getBoxModel')return {model:{content:[10,10,110,10,110,40,10,40]}};
        if(cmd==='Runtime.evaluate'){
          if(String(params?.expression).includes('throw'))return {exceptionDetails:{text:'Boom',exception:{description:'Error: Boom'}}};
          if(String(params?.expression).includes('window.localStorage'))return {result:{type:'object',value:{localStorage:{save:'{"count":3}'},sessionStorage:{tab:'1'}}}};
          return {result:{type:'object',value:{answer:42}}};
        }
        return {};
      }
    }
  };
  const tabId='browser:'+randomUUID();
  const otherTabId='browser:'+randomUUID();
  const fakeBrowsers={
    win:{isDestroyed:()=>false,isVisible:()=>true,isMinimized:()=>false},
    visible:tabId,
    tabs:new Map([[tabId,{webContents:fakeWc,getBounds:()=>({x:0,y:40,width:700,height:420})}]]),
    send:()=>{}
  };
  const agent=new BrowserAgent({interactiveUrl});

  // Ungranted tab must be rejected
  await assert.rejects(()=>agent.snapshot(fakeBrowsers,{id:tabId}),e=>e.code==='browserNotGranted');
  await assert.rejects(()=>agent.snapshot(fakeBrowsers,{id:otherTabId}),e=>e.code==='browserNotGranted');

  // Grant tabId on http://127.0.0.1:8080
  const g=agent.grant(tabId,fakeWc);
  assert.equal(g.granted,true);assert.equal(g.origin,'http://127.0.0.1:8080');
  assert.equal(agent.listGranted(fakeBrowsers).items.length,1);

  // A grant follows the guest when its tab is hidden.
  fakeBrowsers.visible=otherTabId;
  assert.equal((await agent.snapshot(fakeBrowsers,{id:tabId})).id,tabId);
  fakeBrowsers.visible=tabId;

  // Snapshot succeeds and produces c1 (searchbox) & c2 (password)
  const snap=await agent.snapshot(fakeBrowsers,{id:tabId});
  assert.equal(snap.controls.length,2);
  assert.equal(snap.needsHuman,true);

  // Typing into password box is refused honestly
  await assert.rejects(()=>agent.type(fakeBrowsers,{id:tabId,ref:'c2',text:'secret'}),e=>e.code==='browserHumanRequired');

  // browser.eval and browser.storage succeed on granted tab (even when not visible) and report JS errors cleanly
  fakeBrowsers.visible=otherTabId;
  const evOk=await agent.eval(fakeBrowsers,{id:tabId,expression:'({answer:42})'});
  assert.equal(evOk.ok,true);assert.deepEqual(evOk.value,{answer:42});
  const evErr=await agent.eval(fakeBrowsers,{id:tabId,expression:'throw new Error("Boom")'});
  assert.equal(evErr.ok,false);assert.ok(evErr.error.includes('Boom'));
  const st=await agent.storage(fakeBrowsers,{id:tabId,area:'both'});
  assert.equal(st.localStorage.save,'{"count":3}');assert.equal(st.sessionStorage.tab,'1');
  await assert.rejects(()=>agent.eval(fakeBrowsers,{id:otherTabId,expression:'1+1'}),e=>e.code==='browserNotGranted');
  await assert.rejects(()=>agent.storage(fakeBrowsers,{id:otherTabId}),e=>e.code==='browserNotGranted');
  fakeBrowsers.visible=tabId;

  // Same-origin navigation preserves grant but invalidates old control refs
  curUrl='http://127.0.0.1:8080/page2';
  const navRes=agent.onNavigation(tabId,fakeWc,curUrl);
  assert.equal(navRes.revoked,false);
  await assert.rejects(()=>agent.click(fakeBrowsers,{id:tabId,ref:'c1'}),e=>e.code==='browserStaleRef');

  // Cross-origin navigation on an authorized tab preserves the tab grant, updates origin, and invalidates stale refs
  curUrl='http://127.0.0.1:9090/other';
  const crossRes=agent.onNavigation(tabId,fakeWc,curUrl);
  assert.equal(crossRes.revoked,false);
  assert.equal(agent.status(tabId).agentGranted,true);
  assert.equal(agent.status(tabId).agentOrigin,'http://127.0.0.1:9090');
  await assert.rejects(()=>agent.click(fakeBrowsers,{id:tabId,ref:'c1'}),e=>e.code==='browserStaleRef');

  // Explicit revoke revokes grant & detaches debugger
  agent.revoke(tabId,fakeWc);
  assert.equal(detached,1);
  await assert.rejects(()=>agent.snapshot(fakeBrowsers,{id:tabId}),e=>e.code==='browserNotGranted');

  // Re-grant & handoff back to user
  curUrl='http://127.0.0.1:8080/';
  agent.grant(tabId,fakeWc);
  const handoff=agent.handoff(fakeBrowsers,{id:tabId,reason:'需要人机验证'});
  assert.equal(handoff.handedOff,true);
  assert.equal(agent.status(tabId).agentGranted,false);
  assert.equal(agent.status(tabId).agentHandoffReason,'需要人机验证');
});

test('registry exposes browser operation tools, validates inputs, blocks plugins, and never exposes agent grant',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ox-browser-reg-'));
  const biz=openBusiness(dir,{isolated:true});
  try{
    const cat=await biz.dispatch('tools.list',{});
    const names=cat.tools.map(t=>t.name);
    for(const tool of ['browser.granted','browser.snapshot','browser.click','browser.type','browser.scroll','browser.screenshot','browser.eval','browser.storage','browser.handoff']){
      assert.ok(names.includes(tool),'missing tool '+tool);
    }
    assert.ok(!names.includes('browser.grant'),'employees must never have a self-grant tool');
    await assert.rejects(()=>biz.dispatch('agent.tools.call',{name:'browser.grant',input:{}}),e=>e.code==='unsupported');
    await assert.rejects(()=>biz.dispatch('agent.tools.call',{name:'browser.click',input:{id:'browser:'+randomUUID(),ref:'bad-ref'}}),e=>e.code==='invalid');
    await assert.rejects(()=>biz.dispatch('agent.tools.call',{name:'browser.type',input:{id:'browser:'+randomUUID(),ref:'c1',text:123}}),e=>e.code==='invalid');
    await assert.rejects(()=>biz.dispatch('agent.tools.call',{name:'browser.scroll',input:{id:'browser:'+randomUUID(),to:'sideways'}}),e=>e.code==='invalid');
    await assert.rejects(()=>biz.dispatch('agent.tools.call',{name:'browser.eval',input:{id:'browser:'+randomUUID(),expression:'   '}}),e=>e.code==='invalid');
    await assert.rejects(()=>biz.dispatch('agent.tools.call',{name:'browser.storage',input:{id:'browser:'+randomUUID(),area:'cookies'}}),e=>e.code==='invalid');
  }finally{
    biz.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
});
