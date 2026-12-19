'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),fss=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Files}=require('../src/workspace/files.cjs');

test('PDF preview returns an opaque ticket and serves bounded chunks only while the grant lives',async t=>{
  const dir=fss.mkdtempSync(path.join(process.cwd(),'pdf-ticket-fixture-')),pdf=path.join(dir,'两页.pdf');
  const body=Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n正文夹具\n');await fs.writeFile(pdf,body);
  const files=new Files({platform:'win32',homedir:'Z:\\NoHome',env:{SystemRoot:'Z:\\Windows',APPDATA:'Z:\\AppData',LOCALAPPDATA:'Z:\\LocalAppData'},driveType:()=>true});const grant=await files.grant(dir);t.after(()=>fss.rmSync(dir,{recursive:true,force:true}));
  const v=await files.preview({rootId:grant.rootId,path:'两页.pdf'});
  assert.deepEqual({kind:v.kind,name:v.name,size:v.size,mime:v.mime}, {kind:'pdf',name:'两页.pdf',size:body.length,mime:'application/pdf'});
  assert.match(v.pdfId,/^[a-f0-9-]{36}$/);
  const meta=await files.pdfSource({action:'meta',pdfId:v.pdfId});assert.deepEqual(meta,{pdfId:v.pdfId,name:'两页.pdf',size:body.length,mime:'application/pdf'});
  const part=await files.pdfSource({action:'chunk',pdfId:v.pdfId,offset:0,length:8});assert.equal(Buffer.from(part.data,'base64').toString(),body.subarray(0,8).toString());
  assert.equal(part.nextOffset,8);assert.equal(part.done,false);
  files.revokeRoot(grant.rootId);await assert.rejects(files.pdfSource({action:'meta',pdfId:v.pdfId}),e=>e.code==='fileContextExpired');
});

test('a PDF extension without the PDF magic header is not handed to Chromium',async t=>{
  const dir=fss.mkdtempSync(path.join(process.cwd(),'pdf-bad-fixture-')),pdf=path.join(dir,'not-a-pdf.pdf');await fs.writeFile(pdf,'not a pdf');
  const files=new Files({platform:'win32',homedir:'Z:\\NoHome',env:{SystemRoot:'Z:\\Windows',APPDATA:'Z:\\AppData',LOCALAPPDATA:'Z:\\LocalAppData'},driveType:()=>true});const grant=await files.grant(dir);t.after(()=>fss.rmSync(dir,{recursive:true,force:true}));
  const v=await files.preview({rootId:grant.rootId,path:'not-a-pdf.pdf'});assert.equal(v.kind,'unsupported');assert.equal(v.pdfId,undefined);
});
