import { layoutPeople, conversationRadius, conversationCount } from './people-layout.js';
const colors = ['#658780', '#bd8c63', '#7f87a5', '#a4818b', '#9a9d6e'];
const status = { busy: '工作中', working: '工作中', idle: '空闲', error: '异常', vacation: '休假', stale: '待接管' };
const make = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; if (text != null) el.textContent = text; return el; };
export function mountPeopleCanvas(host) {
  const shell = make('div', 'people-atlas'), canvas = make('canvas'), tooltip = make('div', 'people-popover');
  canvas.tabIndex = 0; canvas.setAttribute('aria-label', '员工组织关系图。拖动画布、滚轮缩放；使用人员列表访问键盘可操作的员工链接。');
  tooltip.hidden = true; tooltip.setAttribute('role', 'region'); tooltip.setAttribute('aria-label', '员工详情');
  const bar = make('div', 'people-map-controls'), full = make('button', '', '全屏'), zoomIn = make('button', '', '+'), zoomOut = make('button', '', '−'), fitButton = make('button', '', '适应画布');
  for (const b of [zoomIn, zoomOut, fitButton, full]) { b.type = 'button'; bar.append(b); }
  zoomIn.setAttribute('aria-label','放大组织图'); zoomOut.setAttribute('aria-label','缩小组织图');
  const hint = make('span', 'people-map-hint', '拖拽平移 · 滚轮缩放 · 悬停详情 · 点击节点固定 · 卡片姓名进入对话');
  const legend = make('div', 'people-map-legend');
  legend.append(make('span', 'people-live-dot'), make('span', '', '工作中'), make('span', 'people-log-key', '○ ◯'), make('span', '', '圆面积 ∝ log(1 + 对话记录数)，保留最小可见面积'));
  const metricProgress=make('span','people-metric-progress','轮次读取中…');legend.append(metricProgress);
  shell.append(canvas, bar, hint, legend, tooltip); host.append(shell);
  const ctx = canvas.getContext('2d');
  if (!ctx) { shell.replaceChildren(make('p','','当前浏览器不支持 Canvas，请切换人员列表。')); return { update(){}, stop(){}, progress(){return '';} }; }
  let layout = layoutPeople([]), nodeMap = new Map(), workers = [], query = '', selected = null, over = null, pin = false;
  let camera = { x: 0, y: 0, scale: 1 }, width = 1, height = 1, disposed = false, raf = 0, drag = null, requestVersion = 0;
  const avatars = new Map(), turns = new Map(), controllers = new Set();
  const storageKey = 'ox-factory:people-conversations:v1:' + location.origin;
  try { const cache = JSON.parse(sessionStorage.getItem(storageKey) || '{}'); for (const [id, item] of Object.entries(cache)) if (Date.now() - item.at < 300000) turns.set(id,item); } catch {}
  let metricMaximum=1;
  const maxTurns = () => metricMaximum;
  const radius = n => conversationRadius(turns.get(n.id)?.count, maxTurns());
  const matches = n => !query || [n.id,n.worker.displayName,n.worker.model,n.worker.thinking,n.worker.responsibility].filter(Boolean).join(' ').toLocaleLowerCase().includes(query);
  const screen = n => ({ x: n.x * camera.scale + camera.x, y: n.y * camera.scale + camera.y });
  function schedule() { if (!disposed && !raf) raf = requestAnimationFrame(() => { raf = 0; draw(); }); }
  function fit() { camera.scale = Math.max(.12, Math.min(1.3, (width - 60) / layout.width, (height - 95) / layout.height)); camera.x = (width - layout.width * camera.scale) / 2; camera.y = 36 + (height - 80 - layout.height * camera.scale) / 2; schedule(); }
  function resize() { const box = shell.getBoundingClientRect(); width = Math.max(1, box.width); height = Math.max(1, box.height); const dpr = Math.min(2, window.devicePixelRatio || 1); canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr); ctx.setTransform(dpr,0,0,dpr,0,0); fit(); }
  function draw() {
    ctx.clearRect(0,0,width,height);
    // Draw only on invalidation. There is no perpetual animation or physics loop.
    ctx.fillStyle = '#f6f4ef'; ctx.fillRect(0,0,width,height);
    ctx.fillStyle = '#ddd9cf';
    for(let x=((camera.x%28)+28)%28;x<width;x+=28) for(let y=((camera.y%28)+28)%28;y<height;y+=28) {ctx.beginPath();ctx.arc(x,y,.65,0,7);ctx.fill();}
    ctx.save(); ctx.translate(camera.x,camera.y);ctx.scale(camera.scale,camera.scale);
    for (const g of layout.groups) {
      ctx.fillStyle=colors[g.color]+'0b';ctx.strokeStyle=colors[g.color]+'35';ctx.lineWidth=1/camera.scale;
      ctx.beginPath();ctx.arc(g.x,g.y,g.radius,0,Math.PI*2);ctx.fill();ctx.stroke();
    }
    for(const e of layout.edges) {
      const a=nodeMap.get(e.from), b=nodeMap.get(e.to); if(!a||!b)continue;
      const related=selected&&(selected.id===a.id||selected.id===b.id);
      ctx.globalAlpha=(query&&!matches(a)&&!matches(b)) ? .15 : 1;ctx.strokeStyle=related?colors[a.group%5]:'#c8cec6';ctx.lineWidth=(related?2:1)/camera.scale;
      ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.quadraticCurveTo((a.x+b.x)/2+25,(a.y+b.y)/2-25,b.x,b.y);ctx.stroke();
    }
    ctx.globalAlpha=1;
    for(const n of layout.nodes) {
      const r=radius(n), active=selected?.id===n.id, color=n.group>=0?colors[n.group%5]:'#90958b';
      ctx.globalAlpha=matches(n)?1:.17;
      if(active){ctx.fillStyle=color+'22';ctx.beginPath();ctx.arc(n.x,n.y,r+13/camera.scale,0,7);ctx.fill();}
      ctx.shadowColor='#333d3520';ctx.shadowBlur=active?18:6;ctx.shadowOffsetY=3;
      ctx.fillStyle=turns.has(n.id)?'#fffdfa':'#e9e7e0';ctx.strokeStyle=color;ctx.lineWidth=(active?2.5:1.5)/camera.scale;
      ctx.beginPath();ctx.arc(n.x,n.y,r,0,7);ctx.fill();ctx.stroke();ctx.shadowBlur=0;ctx.shadowOffsetY=0;
      const img=avatars.get(n.id);
      if(img?.complete&&img.naturalWidth){ctx.save();ctx.beginPath();ctx.arc(n.x,n.y,Math.max(1,r-2/camera.scale),0,7);ctx.clip();ctx.drawImage(img,n.x-r,n.y-r,r*2,r*2);ctx.restore();}
      else {ctx.fillStyle=color;ctx.font=`600 ${Math.min(r*.8,18/camera.scale)}px system-ui`;ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText((n.worker.displayName||n.id).slice(0,1),n.x,n.y);}
      if(['busy','working'].includes(n.worker.status)){ctx.fillStyle='#649789';ctx.strokeStyle='#fffdfa';ctx.lineWidth=2/camera.scale;ctx.beginPath();ctx.arc(n.x+r*.75,n.y+r*.7,4/camera.scale,0,7);ctx.fill();ctx.stroke();}
    }
    ctx.restore();ctx.globalAlpha=1;ctx.textAlign='center';ctx.textBaseline='top';
    // Screen-space labels remain readable even when the full graph is fitted.
    for(const g of layout.groups){const p=screen({x:g.x,y:g.y-g.radius});ctx.fillStyle=colors[g.color];ctx.font='600 13px system-ui';ctx.fillText(g.name+' · '+g.size+'人',p.x,p.y-22);}
    if(layout.solo.count){const p=screen(layout.solo);ctx.fillStyle='#787b70';ctx.font='600 13px system-ui';ctx.textAlign='left';ctx.fillText('独立成员 / '+layout.solo.count,p.x,p.y);ctx.textAlign='center';}
    for(const n of layout.nodes) {
      if(camera.scale<.22&&!matches(n)&&selected?.id!==n.id)continue;
      ctx.globalAlpha=matches(n)?1:.2;const p=screen(n),r=radius(n)*camera.scale;
      if(p.x<-80||p.x>width+80||p.y<-80||p.y>height+80)continue;
      ctx.font=(selected?.id===n.id?'600 ':'')+'12px system-ui';ctx.fillStyle='#383e39';const fullName=n.worker.displayName||n.id;const label=n.group>=0&&n.parent&&fullName.includes('-')?fullName.slice(fullName.lastIndexOf('-')+1):fullName;ctx.fillText(label.length>5?label.slice(0,4)+'…':label,p.x,p.y+r+7);
    }
    ctx.globalAlpha=1;
  }
  function hit(x,y){return [...layout.nodes].reverse().find(n=>{const p=screen(n);return Math.hypot(x-p.x,y-p.y)<=Math.max(12,radius(n)*camera.scale)+4;});}
  function show(n,x,y){
    if(!n){tooltip.hidden=true;return;}
    const w=n.worker, metric=turns.get(n.id), name=make('a','people-popover-name',w.displayName||n.id);name.href='#/workers/'+encodeURIComponent(n.id);
    tooltip.replaceChildren(name,make('div','people-popover-model',(w.model||w.backend||'默认模型')+':'+(w.thinking||'默认')),
      make('p','',`${status[w.status]||w.status||'未知'} · ${w.manager?'负责人 '+(nodeMap.get(w.manager)?.worker.displayName||w.manager):'未登记员工负责人'}`),
      make('p','',`${w.backend||'默认后端'} · 直属 ${n.children.length} 人 · ${{follow:'关注',mute:'不提醒',collapse:'已折叠'}[w.effectiveAttention]||'默认关注'}`),
      make('div','people-popover-stat',metric?`${metric.incomplete?'至少 ':''}${metric.count.toLocaleString()} 轮对话记录`:'会话轮次：'+(w.remote?'远端暂不支持':'尚未取得')),
      make('p','people-popover-note', '口径：用户对话历史条目，含进行中及排队，不含已确认插话；不是模型内部工具轮次。'),
      make('p','people-popover-projects',w.responsibility||'暂未登记项目职责'));
    if(n.issue)tooltip.append(make('p','people-warning',n.issue));
    const close=make('button','people-popover-close','×');close.type='button';close.setAttribute('aria-label','关闭员工详情');close.onclick=()=>{pin=false;over=null;selected=null;tooltip.hidden=true;schedule();};tooltip.append(close);
    tooltip.hidden=false;tooltip.style.left=Math.max(8,Math.min(width-310,x+20))+'px';tooltip.style.top=Math.max(8,Math.min(height-tooltip.offsetHeight-48,y+18))+'px';
  }
  function zoom(mult,x=width/2,y=height/2){const old=camera.scale;camera.scale=Math.max(.13,Math.min(3,old*mult));camera.x=x-(x-camera.x)*camera.scale/old;camera.y=y-(y-camera.y)*camera.scale/old;tooltip.hidden=true;pin=false;schedule();}
  full.onclick=async()=>{try{if(document.fullscreenElement===shell)await document.exitFullscreen();else await shell.requestFullscreen();}catch{hint.textContent='浏览器未允许全屏，可用 + 放大并拖拽查看';}};
  zoomIn.onclick=()=>zoom(1.25);zoomOut.onclick=()=>zoom(.8);fitButton.onclick=()=>{pin=false;tooltip.hidden=true;fit();};
  const coords=e=>{const r=canvas.getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top};};
  canvas.addEventListener('wheel',e=>{e.preventDefault();const p=coords(e);zoom(Math.exp(-Math.max(-150,Math.min(150,e.deltaY))*.002),p.x,p.y);},{passive:false});
  canvas.addEventListener('pointerdown',e=>{if(e.button!==0)return;const p=coords(e);drag={...p,startX:p.x,startY:p.y,moved:false,id:e.pointerId};canvas.setPointerCapture(e.pointerId);});
  canvas.addEventListener('pointermove',e=>{const p=coords(e);if(drag){if(drag.id!==e.pointerId)return;if(Math.hypot(p.x-drag.startX,p.y-drag.startY)>4)drag.moved=true;if(drag.moved){camera.x+=p.x-drag.x;camera.y+=p.y-drag.y;tooltip.hidden=true;pin=false;schedule();}drag.x=p.x;drag.y=p.y;return;}if(pin)return;const next=hit(p.x,p.y);if(next?.id!==over?.id){over=next;selected=over;canvas.style.cursor=over?'pointer':'grab';show(over,p.x,p.y);schedule();}});
  canvas.addEventListener('pointerup',e=>{if(!drag||drag.id!==e.pointerId)return;const p=coords(e), moved=drag.moved;drag=null;if(!moved){selected=hit(p.x,p.y);pin=Boolean(selected);show(selected,p.x,p.y);schedule();}});
  canvas.addEventListener('pointercancel',()=>{drag=null;});canvas.addEventListener('pointerleave',e=>{if(tooltip.contains(e.relatedTarget))return;if(!pin&&!drag){over=null;selected=null;tooltip.hidden=true;schedule();}});
  tooltip.addEventListener('pointerleave',e=>{if(e.relatedTarget===canvas)return;if(!pin){selected=null;tooltip.hidden=true;schedule();}});
  canvas.addEventListener('keydown',e=>{if(e.key==='Escape'){pin=false;tooltip.hidden=true;selected=null;schedule();}if(e.key==='+'||e.key==='=')zoom(1.2);if(e.key==='-')zoom(.8);if(e.key==='0')fit();});
  const observer=new ResizeObserver(()=>resize());observer.observe(shell);
  const maxRecorded=()=>Math.max(1,...layout.nodes.map(n=>turns.get(n.id)?.count||0));
  function progress(){const count=layout.nodes.filter(n=>turns.has(n.id)).length;metricProgress.textContent=`轮次已取得 ${count}/${layout.nodes.length}`;}
  async function loadCounts(version){
    const pending=workers.filter(w=>!w.remote&&!turns.has(w.name||w.id));
    // Two bounded requests, session-local five-minute cache; never fetch logs,
    // mark conversations read or call any model/backend management operation.
    await Promise.all(Array.from({length:Math.min(2,pending.length)},async()=>{
      while(pending.length&&!disposed&&version===requestVersion){
        const w=pending.shift(),id=w.name||w.id, controller=new AbortController();controllers.add(controller);const timer=setTimeout(()=>controller.abort(),12000);
        try{const r=await fetch('/api/workers/'+encodeURIComponent(id)+'/talk-history?limit=1',{signal:controller.signal});if(!r.ok)throw Error('HTTP '+r.status);const metric=conversationCount(await r.json());if(metric&&!disposed&&version===requestVersion){turns.set(id,{...metric,at:Date.now()});metricMaximum=maxRecorded();progress();schedule();}}
        catch{/* Unknown remains unknown, not a fabricated zero. */}finally{clearTimeout(timer);controllers.delete(controller);}
        await new Promise(r=>setTimeout(r,80));
      }
    }));
    try{sessionStorage.setItem(storageKey,JSON.stringify(Object.fromEntries(turns)));}catch{}
  }
  return {
    update(forest,nextWorkers,{refreshCounts=false}={}){if(disposed)return;for(const c of controllers)c.abort();workers=nextWorkers;if(refreshCounts)for(const w of workers)turns.delete(w.name||w.id);layout=layoutPeople(forest.roots);nodeMap=new Map(layout.nodes.map(n=>[n.id,n]));for(const [key,item] of turns)if(Date.now()-item.at>300000)turns.delete(key);metricMaximum=maxRecorded();progress();pin=false;selected=null;tooltip.hidden=true;for(const n of layout.nodes){if(!avatars.has(n.id)&&/^\/(?!\/)/.test(n.worker.avatar||'')){const img=new Image();img.onload=schedule;img.src=n.worker.avatar;avatars.set(n.id,img);}}fit();void loadCounts(++requestVersion);},
    search(text){query=text.trim().toLocaleLowerCase();schedule();},
    stop(){disposed=true;requestVersion++;observer.disconnect();if(raf)cancelAnimationFrame(raf);for(const c of controllers)c.abort();for(const img of avatars.values())img.onload=null;avatars.clear();},
  };
}
