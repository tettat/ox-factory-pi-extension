import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, get } from "node:http";
import { proposeConnector, inspectConnector, setConnectorEnabled, listDeviceConnectors, runConnector } from "../device-connectors.mjs";
import { buildRouter } from "../web-server.mjs";
const make=()=>{
  const dir=mkdtempSync(join(tmpdir(),"ox-connectors-"));
  const path=join(dir,"fake.mjs");
  writeFileSync(path,'console.log(JSON.stringify({arg:process.argv[2],key:process.env.CONNECTOR_TEST_KEY || null}));');
  const manifest={version:1,id:"local-test",name:"A tool",description:"Test only",setup:"No configuration",
    actions:[{id:"read",label:"Read",description:"Read one",params:{item:{type:"slug"}},launch:{kind:"node",path,args:["{item}"]}}]};
  return {dir,manifest,done:()=>rmSync(dir,{recursive:true,force:true})};
};

test("connector proposal, exact review, execution and disable are isolated per device",async()=>{
  const a=make(),b=make();
  const previous=process.env.CONNECTOR_TEST_KEY;
  process.env.CONNECTOR_TEST_KEY="should-not-inherit";
  try{
    const p=proposeConnector(a.dir,a.manifest);
    assert.equal(p.state,"draft");
    assert.deepEqual(listDeviceConnectors(b.dir).connectors,[]);
    await assert.rejects(runConnector(a.dir,"local-test","read",{item:"ok"}),/approved/);
    assert.throws(()=>setConnectorEnabled(a.dir,"local-test",true,"incorrect"),/SHA-256/);
    assert.equal(setConnectorEnabled(a.dir,"local-test",true,p.sha256).state,"ready");
    assert.deepEqual(JSON.parse(await runConnector(a.dir,"local-test","read",{item:"ok"})),{arg:"ok",key:null});
    await assert.rejects(runConnector(a.dir,"local-test","read",{item:"--exec"}),/Invalid action argument/);
    await assert.rejects(runConnector(a.dir,"local-test","read",{item:"x; whoami"}),/Invalid action argument/);
    await assert.rejects(runConnector(a.dir,"local-test","read",{item:"ok",extra:1}),/Unexpected/);
    const publicData=listDeviceConnectors(a.dir);
    assert.equal(JSON.stringify(publicData).includes(a.manifest.actions[0].launch.path),false);
    assert.equal(publicData.connectors[0].actions[0].params.item.type,"slug");
    a.manifest.description="changed";
    assert.equal(proposeConnector(a.dir,a.manifest).state,"draft");
    assert.equal(setConnectorEnabled(a.dir,"local-test",false).state,"disabled");
  } finally {
    if(previous==null)delete process.env.CONNECTOR_TEST_KEY; else process.env.CONNECTOR_TEST_KEY=previous;
    a.done();b.done();
  }
});

test("connector validation and runtime timeout reject unsafe or invalid actions",async()=>{
  const a=make();try{
    assert.throws(()=>inspectConnector(a.dir,"../secrets"),/Invalid/);
    const original=a.manifest.actions[0].launch.path;
    a.manifest.actions[0].launch.path="script.js";
    assert.throws(()=>proposeConnector(a.dir,a.manifest),/absolute/);
    a.manifest.actions[0].launch.path=original;
    a.manifest.actions[0].launch.args=["x{item}","{item}"];
    assert.throws(()=>proposeConnector(a.dir,a.manifest),/entire arguments/);
    a.manifest.actions[0].launch.args=["{item}"];
    writeFileSync(original,"setTimeout(()=>{},12000);");
    const p=proposeConnector(a.dir,a.manifest);
    setConnectorEnabled(a.dir,p.id,true,p.sha256);
    await assert.rejects(runConnector(a.dir,p.id,"read",{item:"ok"},{timeoutMs:25}),/timed out/);
    a.manifest.actions[0].timeoutMs=999;
    assert.throws(()=>proposeConnector(a.dir,a.manifest),/Invalid action timeout/);
    a.manifest.actions[0].timeoutMs=86400001;
    assert.throws(()=>proposeConnector(a.dir,a.manifest),/Invalid action timeout/);
    a.manifest.actions[0].timeoutMs=0;
    const p0=proposeConnector(a.dir,a.manifest);
    assert.equal(p0.state,"draft");
    a.manifest.actions[0].timeoutMs=1000;
    const p2=proposeConnector(a.dir,a.manifest);
    assert.notEqual(p2.sha256,p.sha256);
    setConnectorEnabled(a.dir,p2.id,true,p2.sha256);
    await assert.rejects(runConnector(a.dir,p2.id,"read",{item:"ok"}),/timed out/);
  }finally{a.done();}
});

test("web endpoint is local, readonly and does not disclose launch config",async()=>{
  const a=make();const handler=buildRouter({workersDir:a.dir});
  const s=createServer(handler);
  try {
    proposeConnector(a.dir,a.manifest);
    await new Promise(ok=>s.listen(0,"127.0.0.1",ok));
    const url="http://127.0.0.1:"+s.address().port+"/api/connectors";
    const result=await fetch(url);
    assert.equal(result.status,200);
    assert.equal(result.headers.has("access-control-allow-origin"),false);
    const list=await result.json();
    assert.equal(list.connectors[0].id,"local-test");
    assert.ok(!list.connectors[0].actions[0].launch);
    assert.equal(await new Promise((ok, bad) => get(url, {headers:{Host:"not-local.test"}}, response => { response.resume(); ok(response.statusCode); }).on("error",bad)),403);
    assert.equal((await fetch(url,{method:"POST",body:"{}"})).status,405);
  } finally { s.closeAllConnections(); await new Promise(ok=>s.close(ok)); a.done(); }
});
