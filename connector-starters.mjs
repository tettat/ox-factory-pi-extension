// Explicit installer: each device supplies its own installed executable paths.
const action=(id,label,description,launcher,args,env=[])=>({id,label,description,launch:{...launcher,args,env}});
export function connectorStarterManifests({netlify,wrangler,lark,feishuHealth,colab,kaggle,datacrunch}={}) {
  return [
    {id:"netlify",name:"Netlify",description:"站点部署平台。首版只检查 CLI 和列出可访问站点。",
      setup:"在当前设备安装 Netlify CLI，使用已有授权或由本机操作员用官方 CLI 登录。部署不包含在默认动作里。",
      actions:netlify?[action("version","CLI 版本","检查本机 Netlify CLI。",netlify,["--version"]),
        action("sites","列出站点","只读；使用本机已授权账号。",netlify,["sites:list"],["NETLIFY_AUTH_TOKEN"])]:[]},
    {id:"cloudflare",name:"Cloudflare",description:"通过 Wrangler 管理 Workers 等资源；首版仅检查 CLI 和账号。",
      setup:"当前设备安装 Wrangler。账号授权请由本机操作员通过 Wrangler 完成；避免把 token 写进连接器清单。",
      actions:wrangler?[action("version","CLI 版本","检查本机 Wrangler。",wrangler,["--version"]),
        action("whoami","检查授权","只读；查看当前 Wrangler 用户和账户权限。",wrangler,["whoami"],["CLOUDFLARE_API_TOKEN"])]:[]},
    {id:"feishu",name:"飞书",description:"复用本机飞书 CLI 登录；默认不把个人文档、消息或日历开放给全部员工。",
      setup:"现有飞书使用方式不变。新增业务动作时显式声明 user/bot 身份并单独审批最小权限。",
      actions:lark?[action("version","CLI 版本","检查本机飞书 CLI。",lark,["--version"]),
        ...(feishuHealth?[action("auth-status","登录检查","仅返回身份类型和验证结果，不返回账号明细、scope 或凭据。",feishuHealth,[lark.path])]:[])]:[]},
    {id:"colab",name:"Google Colab",description:"查看本设备账号的 Colab 计算余额和会话；不启动 GPU。",
      setup:"需在有官方 Colab CLI 的设备或已验证 Linux/WSL 环境完成 Google 登录。浏览器登录不代表 CLI 已登录；不要共享 token。",
      actions:colab?[action("usage","查询余额","只读，不分配算力。",colab,["usage"]),action("sessions","列出会话","只读，不停止会话。",colab,["sessions"])]:[]},
    {id:"datacrunch",name:"DataCrunch",description:"DataCrunch #2 只读：竞赛规则、授权状态、额度、提交及运行。",
      setup:"公开规则无需登录。私有查询由设备操作员配置官方 Crunch CLI 和独立项目工作区；不复用个人浏览器、不给员工分发密钥。写入动作需另审。",actions:datacrunch?[
        action("competition-info","竞赛规则","读取官方资料：周额度、embargo、评分指标。",datacrunch,["competition-info"]),
        ...[["account-check","验证授权"],["quota","查询额度"],["submission-list","列出提交"],["run-list","列出运行"]].map(([id,label])=>
          ({...action(id,label,"只读，绑定操作员预配置槽位；不返回凭据或原始日志。",datacrunch,[id,"{slot}"]),params:{slot:{type:"slug"}}})),
        {...action("run-status","查询运行状态","只读，输出运行号、提交、状态、安全故障类别。",datacrunch,["run-status","{slot}","{run-id}"]),params:{slot:{type:"slug"},"run-id":{type:"positive-int"}}}
      ]:[]},
    {id:"kaggle",name:"Kaggle",description:"查看竞赛和竞赛文件清单；默认不提交结果、不运行 Notebook。",
      setup:"请在本机安装并登录 Kaggle 官方 CLI。竞赛账号、规则和提交额度按项目确认，不能把网页登录当成 CLI 已连接。",
      actions:kaggle?[action("competitions","浏览竞赛","只读竞赛列表。",kaggle,["competitions","list"],["KAGGLE_API_TOKEN"]),
        {...action("files","查询竞赛文件","只读；输入竞赛 slug，不下载。",kaggle,["competitions","files","{competition}"],["KAGGLE_API_TOKEN"]),
          params:{competition:{type:"slug"}}}]:[]},
  ].map(m=>({version:1,...m}));
}
