// The on-disk contract is unchanged: consecutive BLOBs concatenate to a single
// UTF-8 JSON object. No migration, dictionary, second table or rollback reader.
export const CF_STATE_CHUNK_BYTES = 1024 * 1024;
const HUB_CHUNK = 1536 * 1024; // headroom below 2 MB even including n + SQL record metadata
function encode(state,maxBytes) {
  let segments, width=CF_STATE_CHUNK_BYTES;
  if (state?.version===1 && state.devices && !Array.isArray(state)) {
    // Link estimate and lastSeenAt used to touch opposite ends. Keep the
    // volatile section together. A change in snapshot length should not shift
    // every byte of the command ledger. Do NOT reorder nested records/digests.
    const {linkMeter,devices,phoneTools,browserTickets,desktopTickets,...ledger}=state;
    const hot=Buffer.from(JSON.stringify({linkMeter,devices,phoneTools,browserTickets,desktopTickets}).slice(0,-1)+',');
    const cold=Buffer.from(JSON.stringify(ledger).slice(1)); // includes version
    width=HUB_CHUNK;
    segments=[hot,cold];
  } else segments=[Buffer.from(JSON.stringify(state))];
  const size=segments.reduce((n,b)=>n+b.length,0);
  if(size>maxBytes) throw Error('STATE_LIMIT');
  if(size<=width)return [segments.length===1?segments[0]:Buffer.concat(segments)];
  const parts=[];
  for(const bytes of segments)for(let at=0;at<bytes.length;at+=width)parts.push(bytes.subarray(at,at+width));
  return parts;
}

export function createCloudflareStateStorage({sql,transactionSync}, maxBytes=24*1024*1024) {
  sql.exec('CREATE TABLE IF NOT EXISTS hub_state_chunks (n INTEGER PRIMARY KEY, data BLOB NOT NULL)');
  function read() {
    const parts=[];let size=0;
    for(const {n,data} of sql.exec('SELECT n,data FROM hub_state_chunks ORDER BY n')){
      if(n!==parts.length)throw Error('STATE_CORRUPT');
      size+=data.byteLength;
      if(size>maxBytes)throw Error('STATE_LIMIT');
      parts.push(Buffer.from(data));
    }
    return parts;
  }
  function decode(parts) {
    return parts.length?JSON.parse(Buffer.concat(parts).toString('utf8')):null;
  }
  function commit(previous,next) {
    let written=0,bytes=0;
    for(const [i,part] of next.entries()){
      if(previous[i]?.equals(part))continue;
      const cursor=sql.exec('INSERT INTO hub_state_chunks(n,data) VALUES (?,?) ON CONFLICT(n) DO UPDATE SET data=excluded.data',i,part);
      written+=cursor.rowsWritten??1;
      bytes+=part.length;
    }
    if(previous.length>next.length){
      const cursor=sql.exec('DELETE FROM hub_state_chunks WHERE n >= ?',next.length);
      written+=cursor.rowsWritten??(previous.length-next.length);
    }
    return {written,bytes};
  }
  return {
    load:()=>decode(read()),
    save(state) {
      const next=encode(state,maxBytes);
      return transactionSync(()=>commit(read(),next));
    },
    // Scoped strictly to one ctx.blockConcurrencyWhile turn. No cached
    // authorization, commands or rows between requests, errors or alarms.
    exclusiveView() {
      let rows=read();
      return {
        load:()=>decode(rows),
        save(state){
          const next=encode(state,maxBytes);
          const stats=transactionSync(()=>commit(rows,next));
          rows=next; // only after successful transaction, including bootstrap
          return stats;
        }
      };
    }
  };
}
