// Mobile wire extension on ox-browser-v1. The relay supplies the authenticated
// principal, role and connection; a phone message may not contain these.
export const MIRROR = new Set(['mirrorList','mirrorOpen','mirrorSync','mirrorAct','mirrorClose']);
const ident = s => typeof s === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(s);
const int = (v,lo,hi) => Number.isSafeInteger(v) && v>=lo && v<=hi;
const coord = v => typeof v === 'number' && Number.isFinite(v) && v>=0 && v<=1;
const fail = code => { throw Error(code); };
function keys(o,allowed) {
  if (!o || Object.getPrototypeOf(o)!==Object.prototype || Object.keys(o).some(k=>!allowed.includes(k))) fail('INVALID_MIRROR_MESSAGE');
}
export function mirrorRequest(m) {
  const base=['type','id','action'];
  if(m?.type!=='request'||!ident(m.id)||!MIRROR.has(m.action)) fail('INVALID_MIRROR_MESSAGE');
  if(m.action==='mirrorList'){keys(m,base);return m;}
  base.push('target','view');
  if(!ident(m.target)||!ident(m.view)) fail('INVALID_MIRROR_VIEW');
  if(m.action==='mirrorClose'){keys(m,base);return m;}
  if(m.action==='mirrorOpen'){
    keys(m,[...base,'width','height','mode','emulateMobile']);
    if(!int(m.width,240,2048)||!int(m.height,200,4096))fail('INVALID_MIRROR_SIZE');
    if(m.mode!==undefined&&!['semantic','dom'].includes(m.mode))fail('INVALID_MIRROR_MESSAGE');
    if(m.emulateMobile!==undefined&&typeof m.emulateMobile!=='boolean')fail('INVALID_MIRROR_MESSAGE');
    return m;
  }
  base.push('epoch','rev');
  if(!ident(m.epoch)||!int(m.rev,0,Number.MAX_SAFE_INTEGER))fail('INVALID_MIRROR_REVISION');
  if(m.action==='mirrorSync'){keys(m,base);return m;}
  base.push('op','ref'); if(!ident(m.ref))fail('INVALID_MIRROR_REF');
  if(m.op==='click'){keys(m,base);return m;}
  if(m.op==='fill'||m.op==='key'){
    keys(m,[...base,'text']); if(typeof m.text!=='string'||m.text.length>4000||m.text.includes('\0'))fail('INVALID_MIRROR_INPUT');return m;
  }
  if(['tap','drag'].includes(m.op)){
    keys(m,[...base,'frame','x','y',...(m.op==='drag'?['toX','toY']:[])]);
    if(!ident(m.frame)||!coord(m.x)||!coord(m.y)||m.op==='drag'&&(!coord(m.toX)||!coord(m.toY)))fail('INVALID_MIRROR_POINT'); return m;
  }
  fail('INVALID_MIRROR_INPUT');
}

// Desktop transport is owned by the desktop host. Wire it in once on the local
// device, never via a module path, port, or address supplied by a remote caller.
export function mirrorDriver({bridge,grant}) {
  const watches=new Map();
  async function release(peer) {
    const active=watches.get(peer);watches.delete(peer);
    if(active) await bridge.release(peer,active.view);
  }
  return {
    release, close:()=>Promise.allSettled([...watches.keys()].map(release)),
    async execute(peer,principal,role,msg){
      const m=mirrorRequest(msg);
      if(!ident(peer)||!ident(principal)||!['owner','operator'].includes(role)||grant(principal)!=='control'){
        await release(peer);fail('BROWSER_LOCAL_GRANT_DENIED');
      }
      if(!bridge)fail('EMBEDDED_BROWSER_OFFLINE');
      if(m.action==='mirrorList') return bridge.call({peer,principal,role},m);
      if(m.action==='mirrorOpen'){
        await release(peer);
        const session={view:m.view,target:m.target,principal};
        watches.set(peer,session);
        try {
          const result=await bridge.call({peer,principal,role},m);
          if(watches.get(peer)!==session||grant(principal)!=='control')fail('BROWSER_VIEW_CHANGED');
          return result;
        } catch(e) {
          if(watches.get(peer)===session) watches.delete(peer);
          await bridge.release(peer,m.view);
          throw e;
        }
      }
      const w=watches.get(peer);
      if(!w||w.view!==m.view||w.target!==m.target||w.principal!==principal) fail('BROWSER_VIEW_CHANGED');
      if(m.action==='mirrorClose'){await release(peer);return {closed:true};}
      return bridge.call({peer,principal,role},m);
    }
  };
}
