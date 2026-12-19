'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { discover, candidates, cliEnv, checkProvider, DISABLED, publicProvider } = require('../src/core/providers.cjs');
const { ENTRY, assetFor, trustedSender, CSP } = require('../src/host-policy.cjs');
test('Windows discovery recognises native EXEs, verified npm location, shims and missing tools without running a command', async () => {
  const seen=[];
  const rows=await discover({platform:'win32',arch:'x64',home:'C:\\Home',cwd:'C:\\Project',
    env:{Path:'.;C:\\Project;C:\\WorkBin;\\\\share\\bin;C:\\WorkBin',APPDATA:'C:\\Profile',LOCALAPPDATA:'C:\\Local'},
    find:async f=>{seen.push(f);return /vendor\\x86_64-pc-windows-msvc\\bin\\codex\.exe$|\\WorkBin\\claude\.cmd$|\\Local\\agy\\bin\\agy\.exe$/.test(f)?f:null;}});
  assert.deepEqual(rows.map(r=>[r.id,r.found,r.kind]),[['codex',true,'native'],['claude',true,'launcher'],['pi',false,null],['agy',true,'native'],['kimi',false,null],['zcode',false,null]]);
  assert(!seen.some(f=>f.startsWith('C:\\Project')||f.startsWith('\\\\')));
  assert(!JSON.stringify(rows.map(publicProvider)).includes('WorkBin')); assert(!('file' in publicProvider(rows[0])));
});
test('relative, network, duplicate and current search directories are not discovery sources',()=>{
  assert.deepEqual(candidates('pi',{PATH:'relative;.;C:\\Here;\\\\remote\\cmd;C:\\Tools;c:\\tools'},'win32','x64',null,'C:\\Here'),
    ['.exe','.cmd','.ps1','.bat'].map(x=>['C:\\Tools\\pi'+x,x==='.exe'?'native':'launcher']));
});
test('a Codex launcher alone is detected but is never executed', async()=>{
  const r=await discover({platform:'win32',env:{Path:'C:\\B'},home:null,find:async p=>p==='C:\\B\\codex.cmd'?p:null});
  assert.equal(r[0].kind,'launcher'); assert.equal(r[0].file,null);
  await assert.rejects(checkProvider(r[0],'.',()=>assert.fail('spawned a shim')), {code:'incompatible'});
  await assert.rejects(checkProvider({...r[1],found:true},'.',()=>assert.fail('ran a shim')),{code:'incompatible'});
});
test('managed native Codex outside PATH: one known installation, never guess among multiple opaque versions', async()=>{
  const entry=name=>({name,isDirectory:()=>true,isSymbolicLink:()=>false});
  let dirs=[entry('aabbccdd'),entry('not-an-install')];
  const opts={platform:'win32',env:{LOCALAPPDATA:'C:\\OnlyLocal'},home:null,
    find:async p=>/\\bin\\[a-f0-9]{8}\\codex\.exe$/i.test(p)?p:null,
    readDirs:async p=>{assert.equal(p,'C:\\OnlyLocal\\OpenAI\\Codex\\bin'); return dirs;}};
  assert.equal((await discover(opts))[0].kind,'native');
  dirs.push(entry('ffeeddcc'));assert.equal((await discover(opts))[0].found,false);
});
test('Windows provider discovery checks registered npm prefix and standard npm global directories, not private installs', async()=>{
  const node='C:\\Node\\node.exe', cli='node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js';
  const installed=new Set([node,'D:\\Global\\'+cli]);
  const opts={platform:'win32',arch:'x64',env:{PATH:'C:\\Node',NPM_CONFIG_PREFIX:'D:\\Global',APPDATA:'C:\\Profile'},home:'C:\\OtherUser',
    find:async f=>installed.has(f)?f:null};
  const pi=async env=>(await discover({...opts,env})).find(r=>r.id==='pi');
  assert.deepEqual((await pi(opts.env)).prefix,['D:\\Global\\'+cli]);
  const {NPM_CONFIG_PREFIX,...noPrefix}=opts.env;
  assert.equal((await pi(noPrefix)).found,false);
  installed.add('C:\\Profile\\npm\\'+cli);
  assert.deepEqual((await pi(noPrefix)).prefix,['C:\\Profile\\npm\\'+cli]);
});
test('Unix provider discovery includes npm packages from the standard global lib directory', async()=>{
  const pi='/opt/node/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js';
  const opts={platform:'linux',arch:'x64',env:{PATH:'/opt/node/bin'},home:'/home/other',
    find:async f=>[pi,'/opt/node/bin/node'].includes(f)?f:null};
  assert.deepEqual((await discover(opts)).find(r=>r.id==='pi').prefix,[pi]);
});
test('compatibility check does not conflate found, capable, or logged-in and returns no raw credentials',async()=>{
  const row={id:'codex',file:'C:\\bin\\codex.exe',found:true,adapter:'chat'};
  const calls=[];
  function run(_exe,args){const k=args.join(' '); calls.push(k);
    if(k==='features list')return {ok:true,out:[...DISABLED,'skip_host_skill_discovery'].map(x=>x+' stable true').join('\n')};
    if(k==='--version')return {ok:true,out:'codex-cli 0.153.4'};
    if(k==='login status')return {ok:true,out:'sensitive vendor status'};
    return {ok:true,out:'--ignore-user-config --json --skip-git-repo-check'};
  }
  assert.deepEqual(await checkProvider(row,'.',run),{id:'codex',ready:true,version:'0.153.4'});
  assert.equal(calls.length,5);
  await assert.rejects(checkProvider(row,'.',(exe,args)=>args[0]==='login'?{ok:false,out:'private'}:run(exe,args)),{code:'login'});
  await assert.rejects(checkProvider(row,'.',()=>({ok:true,out:'unrecognised'})),{code:'incompatible'});
  await assert.rejects(checkProvider({found:false},'.',()=>assert.fail('spawned missing')),{code:'missing'});
});
test('parent host credentials, flags, and CODEX_HOME are not passed to CLI processes',()=>{
  const e=cliEnv({PATH:'path',CODEX_HOME:'host-only',OPENAI_API_KEY:'secret',NODE_OPTIONS:'injected',OX_WORKERS_DIR:'legacy',ELECTRON_RUN_AS_NODE:'1'},'localhome');
  assert.equal(e.PATH,'path');assert(!Object.values(e).includes('host-only'));assert.equal(Object.keys(e).length,2);
});
test('protocol serves only enumerated local assets; privileged IPC only for this window + exact top document',()=>{
  const script=require('../renderer/assets.json').find(x=>x.endsWith('.js'));
  assert(script);assert(assetFor(ENTRY,'GET'));assert(assetFor('oxdesk://app/'+script,'GET'));
  for(const u of ['https://app/index.html','oxdesk://app.evil/index.html','oxdesk://user@app/index.html','file:///C:/private','oxdesk://app/..%2fprivate','oxdesk://app/other','oxdesk://app/shell.js?x'])
    assert.equal(assetFor(u,'GET'),null);
  assert.equal(assetFor(ENTRY,'POST'),null); assert.match(CSP,/connect-src 'none'/);
  const frame={url:ENTRY+'#providers'}, wc={mainFrame:frame,isDestroyed:()=>false};
  assert(trustedSender({sender:wc,senderFrame:frame},wc));
  assert(!trustedSender({sender:wc,senderFrame:{url:ENTRY}},wc));
  assert(!trustedSender({sender:{},senderFrame:frame},wc));
  frame.url='https://example.invalid';assert(!trustedSender({sender:wc,senderFrame:frame},wc));
});
