'use strict';
// Isolated vendor protocol double. This executable and its marker are never present in the desktop bundle.
const fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const raw=process.argv.slice(2), text=fs.readFileSync(0,'utf8'), resume=raw[1]==='resume';
if(raw[0]!=='exec' || raw.at(-1)!=='-' || !raw.includes('--ignore-user-config') || !raw.includes('--json')) process.exit(2);
const id=resume?raw.at(-2):randomUUID();
if(!/^[a-f\d-]{36}$/i.test(id)) process.exit(3);
const file=path.join(process.cwd(),id+'.fixture'), output=e=>console.log(JSON.stringify(e));
let reply;
if(resume) reply=fs.readFileSync(file,'utf8');
else {
  const match=/PAPER-[A-F0-9]{8}/.exec(text);
  if(!match) process.exit(4);
  fs.writeFileSync(file,match[0],{flag:'wx'}); reply='READY';
}
output({type:'thread.started',thread_id:id});
output({type:'item.completed',item:{type:'agent_message',text:reply}});
output({type:'turn.completed'});
