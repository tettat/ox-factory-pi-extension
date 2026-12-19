// Design-time only. Not imported or packaged by the desktop app. No network, CLI or real data.
// Pass this object to your renderer as an alternative to window.oxDesktop.
export function makeMock({delay=200, scenario='normal'}={}) {
  const db=new Map(), ops=new Map(), subs=new Set(); let seq=0;
  const success=value=>({ok:true,value:structuredClone(value)});
  const err=(code,message)=>({ok:false,error:{code,message}});
  const emit=(sessionId,operationId)=>{for(const fn of subs)fn({sessionId,operationId});};
  const summary=({turns,...data})=>data;
  const providers=[['codex','Codex'],['claude','Claude Code'],['pi','Pi'],['agy','Antigravity (agy)']].map(([id,name],i)=>({
    id,name,found:scenario!=='missing' && i<2,kind:scenario==='missing'||i>1?null:i?'launcher':'native',adapter:i?'detect-only':'chat'}));
  return {
    version:1, providers:{
      async list(){return success(providers);},
      async check({id}){return !providers.find(p=>p.id===id)?.found ? err('missing','未检测到') : id==='codex'?success({id,ready:true,version:'0.0.0-mock'}):err('unsupported','仅检测');}
    }, sessions:{
      async create({providerId,title}){
        if(providerId!=='codex')return err('unsupported','仅检测');
        if(!title?.trim()||title.trim().length>80)return err('invalid','名称无效');
        const s={id:crypto.randomUUID(),providerId,title:title.trim(),updatedAt:Date.now(),turns:[]};
        db.set(s.id,s);emit(s.id);return success(summary(s));
      },
      async list({limit=50,before}={}){
        const all=[...db.values()].filter(s=>!before||s.updatedAt<before.updatedAt||(s.updatedAt===before.updatedAt&&s.id<before.id))
          .sort((a,b)=>b.updatedAt-a.updatedAt||b.id.localeCompare(a.id));
        const items=all.slice(0,limit).map(summary),last=items.at(-1);
        return success({items,next:all.length>limit?{id:last.id,updatedAt:last.updatedAt}:null});
      },
      async get({id,beforeSeq=Infinity,limit=50}){
        const s=db.get(id);if(!s)return err('notFound','不存在');
        const all=s.turns.filter(t=>t.seq<beforeSeq),turns=all.slice(-limit);
        return success({session:summary(s),turns,nextBeforeSeq:all.length>limit?turns[0].seq:null});
      },
      async send({sessionId,operationId,text}){
        const s=db.get(sessionId);if(!s)return err('notFound','不存在');
        const old=ops.get(operationId);
        if(old)return old.s===s && old.t.prompt===text?success({operationId,duplicate:true}):err('conflict','请求冲突');
        if(s.turns.at(-1)?.state==='running')return err('busy','已有请求进行中');
        const t={seq:++seq,operationId,prompt:text,state:'running',answer:null,error:null,createdAt:Date.now(),finishedAt:null};
        s.turns.push(t);s.updatedAt=t.createdAt;ops.set(operationId,{s,t});emit(sessionId,operationId);
        setTimeout(()=>{t.finishedAt=Date.now();s.updatedAt=t.finishedAt;
          if(scenario==='failure'||scenario==='missing'){t.state='failed';t.error=scenario==='missing'?{code:'missing',message:'未检测到 Codex'}:{code:'cli',message:'模拟请求失败'};}
          else{t.state='completed';t.answer='这是联调样例回复，不是真实模型。';} emit(sessionId,operationId);
        },delay);
        return success({operationId,duplicate:false});
      },
      onChange(fn){subs.add(fn);return()=>subs.delete(fn);}
    }
  };
}
