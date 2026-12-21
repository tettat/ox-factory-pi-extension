// Only local source files are selectable. The signal contains NO code path.
// First-party ES modules form a release. Bootstrap, IPC contract, native/CJS
// and Node changes are service upgrades, not a control hot update.
import * as module from 'node:module';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
const root = new URL('.',import.meta.url);
const bootstrap = new Set(['kernel-endpoint.mjs','execution-host.mjs','dispatch-release.mjs','control-contract.mjs','kernel-control.mjs']);
const controls = new Set(['unified-control.mjs','unified-kernel-server.mjs']);
function digest(names) {
  const h=createHash('sha256');
  for(const name of names) {
    const data=readFileSync(new URL(name,root));
    h.update(name+'\0'+data.length+'\0').update(data);
  }
  return h.digest('hex');
}
export function releaseStamp() {
  const files=readdirSync(root,{withFileTypes:true})
    .filter(d=>d.isFile() && /^[a-zA-Z0-9_.-]+\.[cm]js$/.test(d.name)).map(d=>d.name).sort();
  return {
    fixed:digest(files.filter(n=>bootstrap.has(n)||n.endsWith('.cjs'))),
    dispatch:digest(files.filter(n=>!bootstrap.has(n)&&!controls.has(n)&&n.endsWith('.mjs'))),
    control:digest([...controls]),
  };
}
export function sameRelease(a,b) {
  return a.fixed===b.fixed && a.control===b.control && a.dispatch===b.dispatch;
}
export async function loadDispatch(stamp) {
  if(typeof module.registerHooks!=='function') throw Error('Hot dispatch requires compatible Node');
  const key='?oxDispatch='+stamp.dispatch;
  // Synchronous resolver, scoped to this one immutable import graph. Existing
  // adapters and callbacks continue using their original module instances.
  const hook=module.registerHooks({
    resolve(specifier,context,next) {
      const resolved=next(specifier, context);
      if(!context.parentURL?.endsWith(key) || !context.parentURL.startsWith(root.href) ||
         !specifier.startsWith('./') || !resolved.url.startsWith(root.href) ||
         !resolved.url.endsWith('.mjs')) return resolved;
      return {...resolved,url:resolved.url+key};
    },
  });
  try {
    const entry=new URL('unified-employee-kernel.mjs'+key,root);
    const mod=await import(entry.href);
    if(!sameRelease(stamp,releaseStamp())) throw Error('Release changed during warm-up');
    return mod;
  } finally {hook.deregister();}
}
