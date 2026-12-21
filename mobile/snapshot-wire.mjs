// The sender always supplies the complete device policy, capabilities and
// authoritative array lengths. Only unchanged display rows are references.
const tables=['workers','jobs','requests','tasks','projects'];
export function thinSnapshot(current, previous) {
  const snapshot={...current}, reuse=[];
  for(const name of tables){
    const rows=current[name],old=previous?.[name];
    if(!Array.isArray(rows)||!Array.isArray(old)||rows.some(r=>r==null))continue;
    const next=rows.map((r,i)=>JSON.stringify(r)===JSON.stringify(old[i]) ? null : r);
    if(next.includes(null)){reuse.push(name);snapshot[name]=next;}
  }
  return {snapshot,reuse};
}
export function expandSnapshot(sparse,reuse,previous) {
  if(!Array.isArray(reuse)||reuse.length>tables.length || !sparse)return null;
  const full={...sparse};
  for(const name of reuse){
    if(!tables.includes(name)||!Array.isArray(sparse[name])||sparse[name].length>500||!Array.isArray(previous?.[name]))return null;
    const rows=sparse[name].map((r,i)=>r===null ? previous[name][i] : r);
    if(rows.some(r=>r==null))return null;
    full[name]=rows;
  }
  return full;
}
