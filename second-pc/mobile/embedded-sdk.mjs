// Only load the first-party SDK shipped next to the connector. In particular
// do not discover code via a phone request, URL, PATH or writable config.
const bundled=()=>import('./desktop-mirror-sdk/index.cjs');
export function companionBridge(load=bundled){
  let driver,starting,unsub,closed=false;const observers=new Set(),views=new Map();
  function update(){
    if(driver && !closed && views.size && !unsub)unsub=driver.subscribe(m=>{for(const fn of observers)fn(m)});
    if(!views.size && unsub){unsub();unsub=null;}
  }
  async function ensure(){
    if(closed)throw Error('EMBEDDED_BROWSER_OFFLINE');
    if(driver)return driver;
    if(!starting)starting=(async()=>{
      let mod;try{mod=await load();}catch{throw Error('EMBEDDED_BROWSER_OFFLINE');}
      const factory=mod.createConnectorMirrorBridge||mod.default?.createConnectorMirrorBridge;
      if(typeof factory!=='function')throw Error('EMBEDDED_BROWSER_OFFLINE');
      const d=await factory();
      if(closed){await d.close?.();throw Error('EMBEDDED_BROWSER_OFFLINE');}
      driver=d;return d;
    })().finally(()=>{starting=null});
    return starting;
  }
  return {async call(c,m){
      const d=await ensure();if(m.action!=='mirrorOpen')return d.call(c,m);
      views.set(c.peer,m.view);update();
      try{return await d.call(c,m)}catch(e){if(views.get(c.peer)===m.view)views.delete(c.peer);update();throw e}
    },async release(p,v){if(views.get(p)===v)views.delete(p);update();return driver?.release(p,v)},
    subscribe(fn){observers.add(fn);return ()=>observers.delete(fn)},
    async close(){closed=true;views.clear();update();observers.clear();await driver?.close?.();driver=null;}
  };
}
