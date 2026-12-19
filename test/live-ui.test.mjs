import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';
let JSDOM;
try { ({JSDOM} = await import('jsdom')); }
catch { try { ({JSDOM} = await import('../../projects/oneboard/node_modules/jsdom/lib/api.js')); } catch {} }

test('PC compact token labels use billions from 1,000,000,000', () => {
  const source=readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
  const start=source.indexOf('  function fmtNumber(');
  const fmt=vm.runInNewContext(source.slice(start,source.indexOf('  function fmtDurationMs(',start))+'\nfmtNumber');
  assert.equal(fmt(12_500),'12.5K');
  assert.equal(fmt(125_000_000),'125.00M');
  assert.equal(fmt(1_000_000_000),'1.00B');
  assert.equal(fmt(2_250_000_000),'2.25B');
});

test('live snapshots preserve input, focus, expanded state and stable message nodes', {skip: !JSDOM && 'Install jsdom to run DOM regression'}, () => {
const source=readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
const dom=new JSDOM('<main id="main"></main><div id="talkHistory-Codex"></div>');
const ctx=vm.createContext({document:dom.window.document,Node:dom.window.Node,console,STATE:{},$:s=>dom.window.document.querySelector(s),setTimeout,clearTimeout});
function section(from,to){return source.slice(source.indexOf(from),source.indexOf(to,source.indexOf(from)))}
vm.runInContext(section('  function el(', '  function loadingText(')+section('  const recentListScroll =', '  async function refreshOverviewSilently('),ctx);
vm.runInContext(`
const old=el('div',{},[el('textarea', {id:'draft'}),el('details',{open:true},[el('summary',{text:'A'})]),el('span',{text:'old'})]);
document.querySelector('#main').appendChild(old);
const input=document.querySelector('#draft'); input.value='用户草稿'; input.focus();
const next=el('div',{},[el('textarea',{id:'draft'}),el('details',{},[el('summary',{text:'B'})]),el('span',{text:'new'})]);
patchSnapshotNode(old,next);
globalThis.results={sameInput:input===document.querySelector('#draft'),draft:input.value,focused:document.activeElement===input,expanded:old.querySelector('details').open,text:old.querySelector('span').textContent};
const target=el('div'), snapshot=el('div',{},[el('span',{text:'first'}),el('span',{text:'second'})]);
patchSnapshotChildren(target,snapshot); globalThis.childCount=target.children.length;
`,ctx);
assert.deepEqual(JSON.parse(JSON.stringify(ctx.results)),{sameInput:true,draft:'用户草稿',focused:true,expanded:true,text:'new'});
assert.equal(ctx.childCount,2);
ctx.talkJobSortTime=x=>x.createdAt;ctx.talkRequestSortTime=x=>x.createdAt;ctx.shouldShowTalkRequest=()=>true;
vm.runInContext(`function renderTalkJobItem(worker,j){return el('li',{text:j.task+' '+j.status})} function renderTalkRequestItem(worker,r){return el('li',{text:r.message})}`,ctx);
vm.runInContext(section('  function talkHistoryState(', '  async function reloadTalkHistory('),ctx);
vm.runInContext(`
const jobs=[{id:'a',kind:'talk',createdAt:'1',task:'任务A',status:'running'},{id:'b',kind:'talk',createdAt:'2',task:'任务B',status:'done'}];
const state=talkHistoryState(document.querySelector('#talkHistory-Codex'));state.initialized=true;state.active=[jobs[0]];
state.items.set('job:b',{type:'job',id:'b',at:'2',job:jobs[1]});
renderTalkHistory('Codex');const list=document.querySelector('.talk-list'), before=[...list.children];
renderTalkHistory('Codex');globalThis.stable=before.every((n,i)=>n===list.children[i]);
jobs[1].status='failed';renderTalkHistory('Codex');globalThis.onlyChanged=before[0]===list.children[0]&&before[1]===list.children[1]&&list.children[1].textContent.includes('failed');
`,ctx);
assert.equal(ctx.stable,true);assert.equal(ctx.onlyChanged,true);
console.log('DOM regression passed: focus, draft, expanded details, text patch, initial append, stable history, targeted history update');


dom.window.close();
});

test('background updates pin a visible history row and do not double-correct native anchoring', {skip: !JSDOM}, () => {
  const source=readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
  const dom=new JSDOM('<main id="main"><ul id="list"><li data-live-key="off"></li><li data-live-key="reading"></li><li data-live-key="next"></li></ul></main>');
  const ctx=vm.createContext({document:dom.window.document});
  const start=source.indexOf('  function inlineReadingAnchor(');
  vm.runInContext(source.slice(start,source.indexOf('  function patchSnapshotNode(',start)),ctx);
  vm.runInContext(`
    const root=document.documentElement,list=document.querySelector('#list');
    Object.defineProperty(document,'scrollingElement',{value:root});
    Object.defineProperty(root,'clientHeight',{value:600});
    root.scrollTop=400;
    const rect=(top,height)=>({top,bottom:top+height,height});
    root.getBoundingClientRect=()=>rect(-root.scrollTop,2000);
    let off=54, reading=420, next=530;
    const [a,b,c]=list.children;
    a.getBoundingClientRect=()=>rect(off-root.scrollTop,48);
    b.getBoundingClientRect=()=>rect(reading-root.scrollTop,110);
    c.getBoundingClientRect=()=>rect(next-root.scrollTop,110);
    const results=[];
    preserveSnapshotScroll(list,()=>{off=150;});results.push(root.scrollTop);
    preserveSnapshotScroll(list,()=>{reading+=40;next+=40;});results.push(root.scrollTop);
    preserveSnapshotScroll(list,()=>{reading+=30;next+=30;root.scrollTop+=30;});results.push(root.scrollTop);
    preserveSnapshotScroll(list,()=>{b.remove();next-=110;});results.push(root.scrollTop);
    globalThis.results=results;
  `,ctx);
  assert.deepEqual(Array.from(ctx.results),[400,440,470,360]);
  dom.window.close();
});

test('expanded history anchors the visible paragraph rather than its offscreen row', {skip: !JSDOM}, () => {
  const source=readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
  const dom=new JSDOM('<main id="main"><li data-live-key="long"><section data-inline-job><article class="public-feed__message"><p id="early"></p><p id="reading"></p><p id="next"></p></article></section></li></main>');
  const ctx=vm.createContext({document:dom.window.document});
  const start=source.indexOf('  function inlineReadingAnchor(');
  vm.runInContext(source.slice(start,source.indexOf('  function patchSnapshotNode(',start)),ctx);
  vm.runInContext(`
    const root=document.documentElement, panel=document.querySelector('section'), row=document.querySelector('li');
    Object.defineProperty(document,'scrollingElement',{value:root});
    Object.defineProperty(root,'clientHeight',{value:600});
    root.scrollTop=500;
    let growth=0;
    const box=(node,y,h)=>{node.getBoundingClientRect=()=>{const top=y()-root.scrollTop,height=h();return {top,bottom:top+height,height};};};
    box(row,()=>100,()=>1000+growth);
    box(panel,()=>150,()=>950+growth);
    box(panel.querySelector('article'),()=>150,()=>950+growth);
    box(panel.querySelector('#early'),()=>150,()=>320+growth);
    box(panel.querySelector('#reading'),()=>470+growth,()=>210);
    box(panel.querySelector('#next'),()=>680+growth,()=>420);
    const positions=[];
    preserveSnapshotScroll(panel,()=>{growth+=80;}); positions.push(root.scrollTop);
    preserveSnapshotScroll(panel,()=>{growth+=24;root.scrollTop+=24;}); positions.push(root.scrollTop);
    preserveSnapshotScroll(panel,()=>{}); positions.push(root.scrollTop);
    globalThis.positions=positions;
  `,ctx);
  assert.deepEqual(Array.from(ctx.positions),[580,604,604]);
  dom.window.close();
});

test('unchanged history refresh leaves the live DOM untouched; only manual loading shows progress', {skip: !JSDOM}, async () => {
  const source=readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
  const dom=new JSDOM('<main id="main"><div id="talkHistory-Codex"></div></main>');
  const calls=[];
  const ctx=vm.createContext({document:dom.window.document,Node:dom.window.Node,URLSearchParams,
    api:url=>new Promise(resolve=>calls.push({url,resolve})),refreshPublicFeeds:()=>{},apiDetailMessage:(_d,text)=>text});
  const section=(from,to)=>source.slice(source.indexOf(from),source.indexOf(to,source.indexOf(from)));
  vm.runInContext(section('  function el(', '  function loadingText(')+section('  const recentListScroll =', '  async function refreshOverviewSilently(')+
    section('  function talkHistoryState(', '  async function stopTalkJobFromList(')+`
    function renderTalkJobItem(_worker,job){return el('li',{text:job.task});}
    const box=document.querySelector('#talkHistory-Codex'), state=talkHistoryState(box);
    const page={items:[{type:'job',id:'test',at:'1',job:{id:'test',task:'消息'}}],active:[],hiddenSteerCount:2,hasMore:true,nextCursor:'older'};
    state.initialized=true;state.hasMore=true;state.nextCursor='older';state.hiddenSteerCount=2;state.items.set('job:test', page.items[0]);
    renderTalkHistory('Codex');
  `,ctx);
  const box=dom.window.document.querySelector('#talkHistory-Codex');
  const delivered=[];
  const observer=new dom.window.MutationObserver(records=>delivered.push(...records));
  observer.observe(box,{attributes:true,childList:true,subtree:true,characterData:true});
  const countMutations=()=>delivered.length+observer.takeRecords().length;
  const more=box.querySelector('.talk-history-more');
  const update=vm.runInContext("reloadTalkHistory('Codex',{background:true})",ctx);
  assert.equal(more.disabled,false);
  assert.equal(countMutations(),0);
  calls.shift().resolve({ok:true,data:vm.runInContext('page',ctx)});
  await update;
  assert.equal(countMutations(),0);
  const silentFailure=vm.runInContext("reloadTalkHistory('Codex',{background:true})",ctx);
  calls.shift().resolve({ok:false});
  await silentFailure;
  assert.equal(countMutations(),0);
  const background=vm.runInContext("reloadTalkHistory('Codex',{background:true})",ctx);
  const old=calls.shift();
  const manual=vm.runInContext("reloadTalkHistory('Codex',{more:true})",ctx);
  const recent=calls.shift();
  assert.match(recent.url,/cursor=older/);
  assert.equal(more.disabled,true);
  old.resolve({ok:true,data:{items:[],hasMore:false}});
  await background;
  assert.equal(more.disabled,true);
  recent.resolve({ok:true,data:{items:[{type:'job',id:'older',at:'0',job:{id:'older',task:'早期消息'}}],hasMore:false}});
  await manual;
  assert.equal(more.disabled,false);
  assert.match(box.textContent,/早期消息/);
  observer.disconnect();
  dom.window.close();
});

test('public feed retains old speech and steer, stable nodes and reader position', {skip: !JSDOM}, () => {
  const source=readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
  const dom=new JSDOM('<main></main>');
  const ctx=vm.createContext({document:dom.window.document,Node:dom.window.Node,console,setInterval:()=>0});
  const section=(from,to)=>source.slice(source.indexOf(from),source.indexOf(to,source.indexOf(from)));
  vm.runInContext(section('  function el(', '  function loadingText(')+section('  const recentListScroll =', '  async function refreshOverviewSilently('),ctx);
  ctx.fmtTime=x=>x||'';
  vm.runInContext("function mdNode(text){return el('div',{text})}",ctx);
  vm.runInContext(section('  function splitAssistantDisplay(', '  function apiCostText('),ctx);
  vm.runInContext(section('  const publicFeedCache =', '  function renderTalkJobItem('),ctx);
  vm.runInContext(`
    const feed=publicFeedNode('a'); document.querySelector('main').appendChild(feed);
    const blocks=[{type:'text',text:'先检查代码',time:'1'},
      {type:'steer',text:'不要重启',time:'2',queuedJobId:'sent'},
      {type:'steer',text:'尚未发送的下一条',time:'3',queuedJobId:'queued'}];
    publicSteerStates.set('sent',{value:steerView({status:'running',steerDelivery:'sent'})});
    publicSteerStates.set('queued',{value:steerView({status:'queued',steerDelivery:'sent'})});
    paintPublicFeed(feed,{blocks});
    const body=feed.querySelector('.public-feed__body'), old=body.firstChild;
    Object.defineProperty(body,'scrollHeight',{value:1000});Object.defineProperty(body,'clientHeight',{value:100});body.scrollTop=100;
    blocks.push({type:'text',text:'收到，继续',time:'3'});paintPublicFeed(feed,{blocks});
    globalThis.result={speech:body.textContent,stable:old===body.firstChild,top:body.scrollTop,notification:!feed.querySelector('.public-feed__latest').hidden};
    patchSnapshotNode(feed,publicFeedNode('a'));globalThis.retained=body.textContent.includes('不要重启');
  `,ctx);
  assert.ok(ctx.result.speech.includes('先检查代码')&&ctx.result.speech.includes('不要重启')&&ctx.result.speech.includes('收到，继续'));
  assert.ok(ctx.result.speech.includes('插话已发送，待确认'));
  assert.ok(!ctx.result.speech.includes('尚未发送的下一条'));
  assert.equal(ctx.result.stable,true);assert.equal(ctx.result.top,100);assert.equal(ctx.result.notification,true);assert.equal(ctx.retained,true);
  dom.window.close();
});

test('keyed reorder and new rows cannot steal focus, selection or scrolled position', {skip:!JSDOM}, () => {
  const source=readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
  const dom=new JSDOM('<main id="main"></main>');
  const ctx=vm.createContext({document:dom.window.document,Node:dom.window.Node,console});
  const section=(from,to)=>source.slice(source.indexOf(from),source.indexOf(to,source.indexOf(from)));
  vm.runInContext(section('  function el(', '  function loadingText(')+section('  const recentListScroll =', '  async function refreshOverviewSilently('),ctx);
  vm.runInContext(`
    const target=document.querySelector('main');
    function row(id,text){return el('article',{data:{liveKey:id}},[el('button',{text}),el('textarea',{id:'draft-'+id})]);}
    target.append(row('a','A'),row('b','B'));
    const a=target.firstChild, b=target.lastChild, input=b.querySelector('textarea');input.value='未发送草稿';input.focus();input.setSelectionRange(2,4);target.scrollTop=120;
    const next=()=>el('div',{},[row('b','B updated'),row('new','New'),row('a','A updated')]);patchSnapshotChildren(target,next());
    globalThis.addedDuringFocus=Boolean(target.querySelector('[data-live-key="new"]'));
    globalThis.focusResult={same:input===document.querySelector('#draft-b'),focused:document.activeElement===input,draft:input.value,start:input.selectionStart,end:input.selectionEnd,scroll:target.scrollTop,updated:b.querySelector('button').textContent};
    input.blur();
    const range=document.createRange();const text=a.querySelector('button').firstChild;range.selectNodeContents(text);document.defaultView.getSelection().addRange(range);
    patchSnapshotChildren(target,el('div',{},[row('b','B again'),row('a','A new text'),row('new','New')]));
    globalThis.selected=document.defaultView.getSelection().toString();
    document.defaultView.getSelection().removeAllRanges();patchSnapshotChildren(target,next());
    globalThis.finalOrder=[...target.children].map(n=>n.dataset.liveKey);
  `,ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.focusResult)),{same:true,focused:true,draft:'未发送草稿',start:2,end:4,scroll:120,updated:'B updated'});
  assert.equal(ctx.addedDuringFocus,true);
  assert.equal(ctx.selected,'A updated');assert.deepEqual(Array.from(ctx.finalOrder),['b','new','a']);
  dom.window.close();
});
