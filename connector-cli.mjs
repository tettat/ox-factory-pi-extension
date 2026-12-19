import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { inspectConnector, listDeviceConnectors, proposeConnector, runConnector, setConnectorEnabled } from "./device-connectors.mjs";

const specs={ list:[], inspect:["id"], propose:["manifest"], enable:["id","sha256"], disable:["id"], run:["id","action","json"] };
const [command,...args]=process.argv.slice(2);
if(!command || command==="--help"){
  console.log("connector-cli.mjs list | inspect --id ID | propose --manifest FILE | enable --id ID --sha256 SHA | disable --id ID | run --id ID --action ACTION [--json OBJECT]; all accept --workers-dir DIR");
}else try {
  if (!Object.hasOwn(specs,command)) throw Error("Unknown connector command");
  const flags = {};
  for(let i=0;i<args.length;i+=2){
    const key=args[i].slice(2), val=args[i+1];
    if(!args[i].startsWith("--") || !["workers-dir", ...specs[command]].includes(key) || !val || val.startsWith("--") || Object.hasOwn(flags,key))
      throw Error("Unexpected, duplicate or missing option: "+args[i]);
    flags[key]=val;
  }
  for(const k of specs[command]) if(k!=="json" && !Object.hasOwn(flags,k)) throw Error("Missing --"+k);
  const dir=resolve(flags["workers-dir"] || ".pi/workers");
  let result;
  if(command==="run"){
    result=await runConnector(dir,flags.id,flags.action,JSON.parse(flags.json || "{}"));
    console.log(result);
  } else {
    if(command==="list")result=listDeviceConnectors(dir);
    if(command==="inspect")result=inspectConnector(dir,flags.id);
    if(command==="propose")result=proposeConnector(dir,JSON.parse(readFileSync(flags.manifest,"utf8").replace(/^\uFEFF/,"")));
    if(command==="enable"||command==="disable")result=setConnectorEnabled(dir,flags.id,command==="enable",flags.sha256);
    console.log(JSON.stringify(result,null,2));
  }
} catch(error) { console.error(error.message); process.exitCode=1; }
