'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {randomUUID}=require('node:crypto');
const {loginSite,showLoginOptions,rememberSite}=require('../src/workspace/login-compat.cjs');
const {Browsers}=require('../src/workspace/browser.cjs');

function fixture(){
  const id='browser:'+randomUUID();
  const wc=Object.assign(new EventEmitter(),{
    getURL:()=> 'https://accounts.google.com/notice?continue=https://other.example.org/path#omitted',
    isLoadingMainFrame:()=>false,isDestroyed:()=>false
  });
  const view={webContents:wc},host={tabs:new Map([[id,view]]),visible:id,win:{isDestroyed:()=>false}};
  const input={id,action:'loginOptions',expectedOrigin:'https://accounts.google.com',platformAvailable:false};
  const requests=[],dialogs=[];
  const ui={chrome:'fixture-chrome',windows:true,prompt:async(win,opts)=>{
    assert.equal(win,host.win);dialogs.push(opts);return {response:opts.cancelId};
  },launch:async(exe,url)=>requests.push([exe,url]),open:async url=>requests.push(['system',url])};
  const run=choice=>{
    const mock=choice===undefined?ui:{...ui,prompt:async(win,opts)=>{
      await ui.prompt(win,opts);
      const index=opts.buttons.indexOf(choice);assert.notEqual(index,-1);return {response:index};
    }};
    return showLoginOptions(host,input,mock);
  };
  return {view,wc,host,ui,input,requests,dialogs,run};
}

test('only ordinary public HTTPS sites, never credentials, private targets or protocols',()=>{
  for(const url of ['ftp://a.example.org','https://u:p@a.example.org/','https://@example.org/','https://localhost/',
    'http://example.org/','https://127.0.0.1','https://example.org:8080/','https://host.lan','https://foo..example.org',
    'file:///tmp','ms-settings:signinoptions','https://x.org\n','oxplugin://page/','about:blank','https://x.org\\bad'])
    assert.equal(loginSite(url),null,url);
  assert.equal(loginSite('https://EXAMPLE.org:443/signin?tracking=omit#more'),'https://example.org');
});

test('cancel by default, capability is not a claim that a matching passkey exists',async()=>{
  const {run,requests,dialogs,input,wc}=fixture();
  assert.equal((await run()).opened,'none');
  assert.equal(dialogs[0].defaultId,dialogs[0].cancelId);
  assert.match(dialogs[0].detail,/暂未检测到/);
  input.platformAvailable=true;
  await run();
  assert.match(dialogs[1].detail,/匹配的通行密钥/);
  delete input.platformAvailable;
  await run();
  assert.doesNotMatch(dialogs[2].detail,/暂未检测到/);
  assert.equal(wc.listenerCount('did-start-navigation'),0);
  assert.deepEqual(requests,[]);
});

test('redirect keeps same-view origin only; Google choice starts fresh; never leaks params or paths',async()=>{
  const {run,view,wc,requests,dialogs}=fixture();
  rememberSite(view,'https://console.cloud.google.com/project-id?event=unrelated',true);
  rememberSite(view,wc.getURL());
  assert.equal((await run('打开来源站点')).opened,'external');
  await run('只打开 Google');
  assert.deepEqual(requests,[
    ['fixture-chrome','https://console.cloud.google.com/'],['fixture-chrome','https://accounts.google.com/']
  ]);
  assert.doesNotMatch(JSON.stringify(dialogs),/other\.example|omitted|project-id|continue=|unrelated|\/notice/);
  const other=fixture();await other.run();
  assert.doesNotMatch(other.dialogs[0].detail,/console\.cloud/);
  rememberSite(view,wc.getURL(),true);
  await run();
  assert.doesNotMatch(dialogs.at(-1).detail,/console\.cloud/);
});

test('safe system-browser fallback, no redirect guessing and no Windows button elsewhere',async()=>{
  const {input,ui,wc,run,requests,dialogs,view}=fixture();
  ui.chrome=null;ui.windows=false;
  rememberSite(view,'https://start.example.org/home',true);
  wc.getURL=()=> 'https://accounts.google.com.example.org/callback?old=value';
  input.expectedOrigin='https://accounts.google.com.example.org';
  await run('用默认浏览器打开');
  assert.deepEqual(requests,[['system','https://accounts.google.com.example.org/']]);
  assert.doesNotMatch(JSON.stringify(dialogs),/Windows|start\.example|callback|old=value|只打开 Google/);
});

test('Windows choices open settings only, never enroll or launch sign-in without user action',async()=>{
  const {run,requests}=fixture();
  assert.equal((await run('Windows 登录选项')).opened,'settings');
  assert.deepEqual(requests,[['system','ms-settings:signinoptions']]);
});

test('navigation, same URL refresh, new WebContents, tab switch or new source invalidate old choice',async()=>{
  for(const change of [
    f=>f.wc.emit('did-start-navigation',{isMainFrame:true}),
    f=>f.wc.emit('did-start-navigation',{},f.wc.getURL(),false,true),
    f=>{f.wc.getURL=()=> 'https://different.example.org/'},
    f=>{f.host.visible=null},
    f=>{f.wc.isLoadingMainFrame=()=>true},
    f=>{f.host.tabs.set(f.input.id,{...f.view})},
    f=>{f.view.webContents={}},
    f=>{f.host.win.isDestroyed=()=>true},
    f=>{rememberSite(f.view,'https://changed.example.org/')}
  ]){
    const f=fixture();
    f.ui.prompt=async()=>{change(f);return {response:0}};
    await assert.rejects(f.run(),{code:'loginPageChanged'});
    assert.deepEqual(f.requests,[]);
    assert.equal(f.wc.listenerCount('did-start-navigation'),0);
  }
});

test('concurrent attempts do not duplicate a launch; errors never fall through to an alternate browser',async()=>{
  const f=fixture();
  let finish;
  f.ui.prompt=()=>new Promise(resolve=>{finish=resolve});
  const one=f.run();
  await assert.rejects(f.run(),{code:'loginBusy'});
  finish({response:0});
  await one;
  assert.equal(f.requests.length,1);
  f.ui.prompt=async()=>({response:0});
  f.ui.launch=async()=>{throw Error('launch failed')};
  await assert.rejects(f.run(),{code:'nativeOpenFailed'});
  assert.equal(f.requests.length,1);
});

test('no action route for employees, no caller-defined launch, no background or local tab',async()=>{
  const f=fixture();
  await assert.rejects(showLoginOptions(f.host,{...f.input,url:'https://example.org/'},f.ui),{code:'invalid'});
  assert.throws(()=>Browsers.prototype.action.call(f.host,f.input),{code:'invalid'});
  f.host.visible=null;
  await assert.rejects(f.run(),{code:'loginPageChanged'});
  f.host.visible=f.input.id;
  f.view.localOrigin='https://localhost';
  await assert.rejects(f.run(),{code:'loginPageChanged'});
  assert.equal(f.dialogs.length,0);
});
