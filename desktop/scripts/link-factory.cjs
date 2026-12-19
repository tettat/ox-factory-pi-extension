'use strict';
// Operator-only convenience. Does not start either application or open/upgrade its SQLite DB.
const fs=require('node:fs/promises'),path=require('node:path'),{Library}=require('../src/core/library.cjs'),{register}=require('../src/core/zcode-local.cjs');
async function main(){
  const [root,flag]=process.argv.slice(2);if(!root||!path.isAbsolute(root)||(flag&&flag!=='--trust-installed-zcode')||process.argv.length>4)throw Error('usage');
  const dir=path.join(process.env.APPDATA,'OxFactoryDesktopPreview','workspace-v1');
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  const l=new Library(dir,{roots:[]});const v=await l.choose(root);
  const count=flag?(await register(dir,path.resolve(l.root,'..','..'))).profiles:0;
  console.log(JSON.stringify({sourceConfigured:v.connected,zcodePresetsRegistered:count}));
}
main().catch(e=>{console.error(e.message==='usage'?'Usage: node scripts/link-factory.cjs <absolute trusted factory root> [--trust-installed-zcode]':'未连接。请检查所选的本机目录或使用客户端内的选择器。');process.exitCode=1;});
