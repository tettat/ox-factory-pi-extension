// A local, reviewable catalog entry: only collaboration flow commands, on the existing employee channel.
import {resolve} from 'node:path';
export function collaborationFlowManifest(cli){
 const steps=[['help','使用方法','完整调用方式，包括带任务说明、动态员工和幂等编号的启动命令。'],['list','流程模板','列出本机协作流程模板。'],['get','模板详情','查看发布版本、角色和输入要求。','template'],['runs','运行列表','列出近期运行及状态。'],['run','运行详情','按运行 ID 查看进展。','run'],['start','启动流程','启动已发布模板。需要输入或动态员工时用 help 提供的本机 CLI。','template'],['stop','停止运行','停止指定运行，释放占用，保留模板和历史。','run']];
 return {version:1,id:'collaboration-flows',name:'协作流程',description:'在员工对话中启动、查看、停止工厂协作流程。',setup:'连接本机桌面核心。',actions:steps.map(([id,label,description,param])=>({id,label,description,params:param?{[param]:{type:'slug'}}:{},launch:{kind:'node',path:resolve(cli),args:[id,...(param?['{'+param+'}']:[])],env:[]}}))};
}
