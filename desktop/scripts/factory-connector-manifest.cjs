'use strict';
// Print the local, reviewable manifest. This program never installs or enables anything.
const path=require('node:path'),fs=require('node:fs');
function manifest(cli){
  if(typeof cli!=='string'||!path.isAbsolute(cli)||path.basename(cli)!=='cli.cjs'||!fs.statSync(cli).isFile())throw Error('Specify the installed desktop-tools/cli.cjs');
  const action=(id,label,description,args,params={})=>({id,label,description,params,launch:{kind:'node',path:cli,args}});
  return {version:1,id:'desktop-client',name:'桌面客户端',description:'操作本设备当前用户的牛马工厂窗口；不开放任意命令、文件或操作员权限。',setup:'先打开本机桌面客户端，再由本机操作员审核此版本的设备连接器。',actions:[
    action('state','窗口标签','列出当前标签和选中项，不读草稿或会话正文。',['call','ui.state']),
    action('window','窗口尺寸','读取窗口尺寸和最大化状态。',['call','window.state']),
    action('capabilities','工具目录','列出桌面工具及所需能力；列出不代表已授权。',['list']),
    action('open-page','打开页面','打开 workbench、projects、connectors、usage、plugins、settings、providers 或 flows。',['page','{page}'],{page:{type:'slug'}})
  ]};
}
if(require.main===module){try{console.log(JSON.stringify(manifest(process.argv[2]),null,2));}catch{console.error('请指定已安装的 desktop-tools/cli.cjs 绝对路径。');process.exitCode=1;}}
module.exports={manifest};
