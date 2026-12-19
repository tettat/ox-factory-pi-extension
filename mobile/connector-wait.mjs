// Record an already-running operation that keeps the Connector's main loop
// waiting. This is an observation, not a reason to cancel or replay work.
export function observeLongWait(write, {now=()=>performance.now(), after=setTimeout, cancel=clearTimeout, threshold=20_000}={}) {
  return async (stage, operation, work) => {
    const start=now(); let reported=false;
    function note(code) { try { write(stage,code,undefined,now()-start,operation); } catch {} }
    const timer=after(()=>{reported=true;note('LONG_WAIT');},threshold);
    timer?.unref?.();
    try { return await work(); }
    finally {
      cancel(timer);
      // Synchronous stalls may have prevented even the timer from firing.
      if(!reported && now()-start>=threshold){reported=true;note('LONG_WAIT');}
      if(reported)note('WAIT_ENDED');
    }
  };
}
