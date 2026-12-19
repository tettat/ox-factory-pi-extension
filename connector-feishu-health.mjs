import { execFileSync } from "node:child_process";
import { isAbsolute } from "node:path";
try {
  const path=process.argv[2];
  if (!path || !isAbsolute(path) || !/\.[cm]?js$/i.test(path)) throw Error("Invalid lark-cli entrypoint");
  const raw=execFileSync(process.execPath,[path,"auth","status","--json","--verify"],{
    encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:12000,maxBuffer:100*1024,windowsHide:true,
    env:{...process.env,LARKSUITE_CLI_NO_UPDATE_NOTIFIER:"1",LARKSUITE_CLI_NO_SKILLS_NOTIFIER:"1"}
  });
  const value=JSON.parse(raw), envelope=value.data || value;
  const identity = ["user","bot"].includes(envelope.identity) ? envelope.identity : "unknown";
  console.log(JSON.stringify({identity,verified:envelope.verified===true,
    userTokenValid:envelope.identities?.user?.tokenStatus==="valid"}));
} catch { console.error("Could not verify lark-cli credentials on this device"); process.exitCode=1; }
