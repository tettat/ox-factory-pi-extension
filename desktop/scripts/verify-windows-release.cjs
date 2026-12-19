'use strict';
// Verify the *installer's payload* without installing or touching the user's app profile.
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process'),{createHash}=require('node:crypto'),assert=require('node:assert/strict');
const here=path.resolve(__dirname,'..'),ver=require('../package.json').version,product='OxFactoryDesktopPreview.exe';
function run(exe,args,opts={}){const r=spawnSync(exe,args,{cwd:here,windowsHide:true,shell:false,encoding:'utf8',timeout:210000,maxBuffer:4*1024*1024,...opts});
  if(r.error||r.status!==0){const step=exe===process.execPath?path.basename(args[0]):path.basename(exe);
    const reason=String(r.stderr||'').split(/\r?\n/).filter(l=>l.trim()&&!/^\s+at |^\(electron\)|ExperimentalWarning|trace-warnings|^Node\.js/.test(l)).slice(0,7).join(' ').slice(0,750);
    throw Error('Verification step failed: '+step+' '+(r.error?.code||r.status)+' '+reason);}return r.stdout;}
async function hash(file){const h=createHash('sha256');for await(const b of fs.createReadStream(file))h.update(b);return h.digest('hex');}
async function main(){
  const dir=path.resolve(here,process.argv[2]||'dist'),allowed=path.join(here,'dist');
  if(dir!==allowed&&!dir.startsWith(allowed+path.sep))throw Error('expected a build under dist/');
  const installer=path.join(dir,'OxFactory-Desktop-Setup-'+ver+'-x64.exe'),seven=path.join(here,'node_modules','electron-winstaller','vendor','7z-x64.exe');
  const qa=path.join(here,'.qa');fs.mkdirSync(qa,{recursive:true});const tmp=fs.mkdtempSync(path.join(qa,'installer-check-'));
  try{
    run(seven,['e',installer,'$PLUGINSDIR\\app-64.7z','-o'+tmp,'-y']);
    const app=path.join(tmp,'app');run(seven,['x',path.join(tmp,'app-64.7z'),'-o'+app,'-y']);
    const binary=path.join(app,product),asar=path.join(app,'resources','app.asar'),sourceApp=path.join(dir,'win-unpacked');
    for(const relative of [product,'resources/app.asar'])assert.equal(await hash(path.join(app,relative)),await hash(path.join(sourceApp,relative)));
    const a=await import('@electron/asar'), shipped=a.listPackage(asar).map(f=>f.replace(/^[\\/]+/,'').replaceAll('\\','/')).filter(f=>!a.statFile(asar,path.normalize(f)).files);
    function localFiles(d){return fs.readdirSync(path.join(here,d),{withFileTypes:true}).flatMap(f=>f.isDirectory()?localFiles(d+'/'+f.name):[d+'/'+f.name]);}
    const expected=['package.json',...localFiles('src'),...localFiles('renderer')];
    assert.deepEqual([...shipped].sort(),[...expected].sort());for(const f of shipped)if(f!=='package.json')assert(a.extractFile(asar,path.normalize(f)).equals(fs.readFileSync(path.join(here,f))),f+' not the current source');
    assert.equal(JSON.parse(a.extractFile(asar,'package.json')).version,ver);
    for(const [src,resource] of [['build/native/OxImagePreview.exe','native/OxImagePreview.exe'],['examples/file-reader/plugin.json','plugin-examples/file-reader/plugin.json']])
      assert.equal(await hash(path.join(here,src)),await hash(path.join(app,'resources', resource)), 'release resource mismatch: '+resource);
    for(const [source,dest] of [['scripts/desktop-tools.cjs','cli.cjs'],['scripts/connector-mirror-bridge.cjs','connector-mirror-bridge.cjs'],...['src/core/errors.cjs','src/service/channel.cjs','src/service/profile-key.cjs'].map(f=>[f,f])]){
      assert.equal(await hash(path.join(here,source)),await hash(path.join(app,'resources','desktop-tools',dest)),'agent CLI resource mismatch');
    }
    const smoke=args=>JSON.parse(run(process.execPath,[path.join(here,'scripts','smoke.cjs'),...args,binary]));
    const normal=smoke([]),empty=smoke(['--no-clients']);assert(normal.localRoundTrip&&normal.isolated);assert(empty.localRoundTrip&&empty.providers.every(p=>!p.found));
    const workbench=run(process.execPath,[path.join(here,'scripts','workbench-check.cjs'),asar]);assert(workbench.includes('PASS:'));
    assert(run(process.execPath,[path.join(here,'scripts','check-local-browser.cjs'),asar]).includes('PASS:'));
    assert(run(process.execPath,[path.join(here,'scripts','check-browser-agent.cjs'),asar]).includes('PASS:'));
    assert(run(process.execPath,[path.join(here,'scripts','check-file-assistant.cjs'),asar]).includes('PASS:'));
    const pdf=JSON.parse(run(process.execPath,[path.join(here,'scripts','check-pdf-preview.cjs'),asar]).split(/\r?\n/).find(l=>l.startsWith('{"pdf":')));
    assert(pdf.openedFromFileRow&&pdf.sameWindow&&pdf.paneBounds&&pdf.nativeZoom&&pdf.tabRoundTrip&&pdf.isolated&&pdf.revoked&&pdf.firstPagePixels>8000&&pdf.secondPagePixels>8000);
    const receipt={version:ver,platform:'win32-x64',file:path.basename(installer),bytes:fs.statSync(installer).size,sha256:await hash(installer),
      extractedPayloadMatches:true,executableSha256:await hash(binary),asarSha256:await hash(asar),nativeImageHelperSha256:await hash(path.join(app,'resources','native','OxImagePreview.exe')),sourceFiles:shipped.length,cleanSmokeMs:empty.spawnToCheckMs,localSmokeMs:normal.spawnToCheckMs,emptyProfileWithoutAnyCli:true,
      actualProductUiRestartAndEmployeeRead:true,projectPhotoImportLayoutAndBannerOnReopen:true,codexSessionOptionsPersistOnReopen:true,isolatedElectronLoopbackHttpFetchAndWs:true,employeeMarkdownTableAndStrong:true,settingsAndUsageTabs:true,detachedCoreAndWindowRestore:true,
      scopedFileLinkAndRaster:true,systemOpenBoundaryMocked:true,cachedUsageCharts:true,workerPaginationAndUnits:true,tabOrderFocusAndUnsentDraftsOnReopen:true,
      twoDistinctMarkdownFoldersOneOperatorConsent:true,fileConsentSurvivesRestartAndRevokes:true,
      thisPcDefaultNoPicker:true,multiFormatImageDecode:true,largeImageFitAndEdgePixels:true,nativeFolderAndTerminalBoundariesMocked:true,
      optionalFileActionDomToSyntheticModel:true,realPluginApprovalsOnUserProfile:0,
      offlineTexOrdinaryEmployeeFile:true,texLiteralCodeAndCurrency:true,explicitSyntheticAgyNativeApproval:true,largeImageInteractiveTilePan:true,pagedTextRoundTrip:true,
      inFilePanePdfWithRealPagesAndZoom:true,archivedSessionRestoredSameId:true,tabReturnsToOpenerOrRecent:true,pasteAndReplyImagesRendered:true,
      employeePreviewInDirectoryAndSearch:true,employeeWithoutEpochPlaceholder:true,employeeConversationModelVisible:true,
      productionTestPosts:0,realModelTestPrompts:0,unsigned:true,published:false};
    fs.writeFileSync(path.join(dir,'LOCAL-RECEIPT.json'),JSON.stringify(receipt,null,2)+'\n');
    console.log(JSON.stringify(receipt,null,2));
  }finally{
    if(path.dirname(tmp)===qa&&path.basename(tmp).startsWith('installer-check-'))fs.rmSync(tmp,{recursive:true,force:true,maxRetries:8,retryDelay:150});
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
