// Explicit LAN fast lane, same origin/cookie/CSRF. No cloud credential migration.
export function createBrowserRealtime({ origin, enabled, csrf, onEvent = () => {}, WebSocketImpl = globalThis.WebSocket }) {
  let socket, opening, ready=false, retryAt=0, seq=0, epoch=0;
  const pending=new Map(), versions=new Map(), listeners=new Set();
  const version=topic=>versions.get(topic)||0;
  function event(topic){versions.set(topic,version(topic)+1);for(const f of listeners)f();onEvent(topic);}
  async function connect(){
    if(!enabled || !WebSocketImpl)return false;
    if(ready)return true;
    if(Date.now()<retryAt)return false;
    if(opening)return opening;
    opening=new Promise(resolve=>{
      const ws=socket=new WebSocketImpl(origin.replace(/^http/,'ws')+'/api/realtime');const generation=epoch;
      let settled=false;
      const done=ok=>{if(!settled){settled=true;clearTimeout(timer);resolve(ok);}};
      const timer=setTimeout(()=>{done(false);ws.close();},1800);
      ws.onmessage=e=>{
        if(generation!==epoch || socket!==ws)return;
        let v;try{v=JSON.parse(e.data);}catch{ws.close();return;}
        if(v.type==='ready'&&v.version===1){ready=true;done(true);event('connected');}
        else if(v.type==='event'&&['state','receipt'].includes(v.topic))event(v.topic);
        else if(v.type==='response'){const p=pending.get(v.id);if(p){pending.delete(v.id);clearTimeout(p.timer);p.resolve({ok:v.status>=200&&v.status<300,status:v.status,json:async()=>v.body});}}
      };
      ws.onerror=()=>{};
      ws.onclose=()=>{done(false);if(socket!==ws)return;ready=false;retryAt=Date.now()+3000;for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('REALTIME_DISCONNECTED'));}pending.clear();event('receipt');event('disconnected');};
    }).finally(()=>{opening=null;});
    return opening;
  }
  return { get ready(){return ready;},version,
    async request(path,body){
      if(['/api/login','/api/logout'].includes(path)||!await connect())return null;
      const id=`browser_${++seq}`;
      return new Promise((resolve,reject)=>{
        if(pending.size>=32){reject(Error('RPC_BUSY'));return;}
        const ws=socket;
        const timer=setTimeout(()=>{pending.delete(id);reject(Error('REALTIME_TIMEOUT'));if(ws===socket)ws.close();},body===undefined?12000:30000);
        pending.set(id,{resolve,reject,timer});
        try{socket.send(JSON.stringify({id,path,method:body===undefined?'GET':'POST',...(body===undefined?{}:{body}),csrf:csrf()}));}
        catch(e){pending.delete(id);clearTimeout(timer);reject(e);}
      });
    },
    async wait(topic,since,ms){
      if(version(topic)!==since)return;
      await new Promise(resolve=>{const done=()=>{if(version(topic)!==since){clearTimeout(timer);listeners.delete(done);resolve();}};const timer=setTimeout(()=>{listeners.delete(done);resolve();},ms);listeners.add(done);done();});
    },
    close(){epoch++;const ws=socket;socket=null;ready=false;retryAt=0;
      for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('REALTIME_DISCONNECTED'));}
      pending.clear();ws?.close();event('receipt');},
  };
}
