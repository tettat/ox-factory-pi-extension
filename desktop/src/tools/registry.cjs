'use strict';
const {randomUUID,createHash}=require('node:crypto'),{fail,keys,uuid}=require('../core/errors.cjs');
const {Files}=require('../workspace/files.cjs'),{allowedUrl,interactiveUrl}=require('../workspace/browser.cjs');
const {Plugins,expand,cleanTree}=require('./plugins.cjs'),{FrontBus,kinds}=require('./front-bus.cjs');
const F=[
  ['service.status','platform.read','工厂核心、员工和局域网状态','{}'],
  ['service.pair','platform.read','仅本机 Hub 连接地址（不含授权）','{}'],
  ['ui.state','ui.read','当前窗口标签和选中项；不含草稿、口令或网页内容','{}'],
  ['ui.tab.open','ui.control','在窗口打开页面','{kind,id?,url?,pluginId?,page?}'],
  ['ui.tab.activate','ui.control','切换到已打开的标签','{id}'],
  ['ui.tab.close','ui.control','关闭标签，不结束对应会话','{id}'],
  ['window.state','ui.read','读取窗口尺寸和最大化状态','{}'],
  ['window.toggleMaximize','ui.control','切换最大化','{}'],
  ['browser.state','ui.read','查看浏览器标签标题和站点，不含查询参数','{id}'],
  ['browser.navigate','ui.control','导航已有隔离网页标签','{id,url}'],
  ['browser.back','ui.control','后退','{id}'],['browser.forward','ui.control','前进','{id}'],
  ['browser.reload','ui.control','刷新已有网页标签','{id}'],
  ['browser.granted','browser.operate','查看当前由员工操作的内置浏览器标签','{}',false],
  ['browser.claim','browser.operate','按标签 ID 接管网页；未授权的后台标签请求一次确认，不必切换标签；从 ui.state 获取标签 ID','{id}',false],
  ['browser.release','browser.operate','结束本次自主接管','{id}',false],
  ['browser.snapshot','browser.operate','读取已授权浏览器标签（可在后台）的可见文本与控件编号（导航后须重取）','{id,maxTextChars?,maxControls?}',false],
  ['browser.click','browser.operate','按控件编号点击已授权浏览器标签（可在后台）内的元素','{id,ref,snapshotId?}',false],
  ['browser.type','browser.operate','向已授权浏览器标签（可在后台）内的输入框输入中文或文本（不含密码框）','{id,ref,text,clear?,submit?,snapshotId?}',false],
  ['browser.scroll','browser.operate','滚动已授权浏览器标签（可在后台）或将控件滚动到视口内','{id,deltaY?,deltaX?,to?,ref?,snapshotId?}',false],
  ['browser.screenshot','browser.operate','截取已授权浏览器标签（可在后台）当前画面并保存为本机 PNG 返回路径','{id}',false],
  ['browser.eval','browser.operate','在已授权浏览器标签页中执行 JavaScript 表达式并返回可序列化结果','{id,expression,awaitPromise?,timeoutMs?}',false],
  ['browser.storage','browser.operate','读取已授权浏览器标签页当前站点的 localStorage / sessionStorage 数据','{id,area?,keys?}',false],
  ['browser.handoff','browser.operate','遇到验证码、登录或站点拒绝自动化时收回授权并将标签交回用户','{id,reason?}',false],
  ['browser.cdp.send','browser.operate','在已授权浏览器标签页的真实 guest 会话上发送 CDP 命令并返回结果、耗时与字节数','{id,method,params?,timeoutMs?}',false],
  ['browser.cdp.subscribe','browser.operate','订阅已授权浏览器标签页的 CDP 事件与移动渲染诊断遥测（耗时/字节/帧统计）','{id,domains?,events?,includeMirrorTelemetry?}',false],
  ['browser.cdp.poll','browser.operate','拉取或等待已订阅的 CDP 事件与最新移动渲染诊断统计','{id,subscriptionId,afterSeq?,limit?,waitMs?}',false],
  ['browser.cdp.unsubscribe','browser.operate','取消已授权浏览器标签页的 CDP 事件订阅并释放域监听','{id,subscriptionId}',false],
  ['providers.list','models.read','检测本机 AI 客户端','{}'],
  ['providers.models','models.read','列出指定客户端的模型','{id}'],
  ['sessions.list','chat.read','列普通会话','{limit?,before?,archived?}'],
  ['sessions.get','chat.read','读取普通会话历史','{id,limit?,beforeSeq?}'],
  ['sessions.create','chat.write','新建会话，名称可不填','{providerId?,title?,model?,effort?}'],
  ['sessions.configure','chat.write','修改此 Codex 会话后续消息的模型或思考深度，不启动新一轮','{id,model?,effort?}'],
  ['settings.models.get','models.read','获取分用途默认模型','{}'],
  ['settings.models.set','models.configure','设置或清空一种模型偏好','{purpose,providerId,model?}',false],
  ['models.resolve','models.read','读取一种用途的默认模型','{purpose}'],
  ['usage.read','usage.read','查看指定日期的 Token 用量和最近趋势','{date?,days?,workerLimit?}'],
  ['usage.workers','usage.read','读取同一份员工用量报告的下一页，不重扫日志','{date?,cursor?,limit?}'],
  ['sessions.promote','employees.enroll','经用户确认向管理员申请转员工','{sessionId,name,role,operationId}',false],
  ['sessions.promotion','chat.read','查看转员工申请状态','{sessionId}',false],
  ['sessions.send','ai.run','向指定普通会话发送一轮','{sessionId,operationId,text}'],
  ['employees.list','chat.read','本机员工目录','{query?,limit?,cursor?}'],
  ['employees.request','employees.enroll','向本机管理员申请新员工；不创建空会话，不等于已入职','{name,role,providerId?,operationId}',false],
  ['employees.history','chat.read','读取员工的公开会话','{id,limit?,before?}'],
  ['employees.status','chat.read','读取员工连接及投递状态','{id}'],
  ['files.choose','files.read','由用户选择此轮可浏览的文件夹','{}'],
  ['files.scope','files.read','核验已选目录授权是否仍有效，不枚举文件','{rootId}'],
  ['files.list','files.read','列出明确选择的文件夹下的内容','{rootId,path}'],
  ['files.read','files.read','只读文本预览','{rootId,path}'],
  ['files.textPage','files.read','按字节游标查看文本的下一段，不一次加载整个文件','{rootId,path,offset,version?}'],
  ['files.preview','files.read','预览已选文件，返回安全文本或同源图片引用','{rootId,path}'],
  ['files.openLocation','files.localUI','在文件管理器或可见终端中打开所选位置；仅限本机用户','{rootId,path,where}',false],
  ['files.computer','files.localUI','本机文件首页：列出已有只读许可的固定盘符','{}',false],
  ['files.openDrive','files.localUI','打开本机文件页的已授权盘符','{id}',false],
  ['files.askAI','files.selectedText','仅在用户点击文件页插件动作时，让所选模型解读当前文本','{instruction,modelSetting?}'],
  ['links.open','links.open','按用户偏好打开网页或本地文件，按需请求授权','{target,rootId?,basePath?,destination?}'],
  ['settings.opening.get','ui.read','读取网页和文件的打开方式','{}'],
  ['settings.opening.set','settings.configure','选择标签或系统应用；仅用户设置','{web?,files?}',false],
  ['connectors.list','platform.read','已接入工厂的设备连接器目录；不执行动作','{}'],
  ['projects.list','projects.read','列出本机工厂的项目','{}'],
  ['projects.get','projects.read','读取项目文档索引、成员、待办和进展','{id}'],
  ['projects.photos.edit','projects.decorate','摆放已挂的照片、设置或撤下横幅、移除照片','{id,sourceId,revision,photoId,action:move|cover|uncover|remove,x?,y?}'],
  ['projects.apps.status','projects.localUI','查询项目本地体验脚本运行状态','{projectId}',false],
  ['projects.apps.start','projects.localUI','启动项目登记的本地体验脚本（仅限本机用户点击，无超时）','{projectId,appId}',false],
  ['projects.apps.stop','projects.localUI','停止由桌面启动的项目本地体验脚本','{projectId,appId}',false],
  ['callAI','ai.run','通过本机模型创建独立一轮，返回结果句柄','{providerId?,purpose?,model?,prompt,operationId,title?}'],
  ['ai.result','ai.run','读取自己发起的模型调用结果','{operationId}'],
  ['plugins.list','plugins.manage','查看本地插件','{}',false],
  ['plugins.settings.get','plugins.manage','读取指定插件的模型选择','{id}',false],
  ['plugins.settings.set','plugins.manage','配置插件模型；仅限本机用户','{id,key,value}',false],
  ['plugins.runFileAction','plugins.fileUI','执行用户点击的当前文件动作；仅限文件页','{id,action,contextId,operationId}',false],
  ['plugins.fileResult','plugins.fileUI','在本机窗口查看文件分析结果','{id,operationId}',false],
  ['plugins.propose','plugins.author','提交或更新本地声明式插件','{manifest,expectedRevision?}',false],
  ['plugins.enable','plugins.manage','启用，经用户批准所需能力','{id}',false],
  ['plugins.disable','plugins.manage','停用插件','{id}',false],
  ['plugins.run','plugins.use','运行已启用插件的固定流程','{id,action,params?,operationId?}',false],
  ['flows.guide','flows.read','读取协作流程 JSON 格式说明与完整示例，供员工总结工作流并创建模板','{example?}',false],
  ['flows.list','flows.read','列出所有协作流程模板','{}',false],
  ['flows.get','flows.read','读取协作流程模板与最新已发布版本','{id}',false],
  ['flows.save','flows.author','新建或保存协作流程草稿（员工与用户通用）','{id?,expectedRevision?,operationId?,graph}',false],
  ['flows.publish','flows.author','校验并发布协作流程模板','{id,expectedRevision?,operationId?}',false],
  ['flows.start','flows.run','启动已发布的协作流程，返回运行 ID；员工和桌面共用','{templateId,operationId?,input?,bindings?,occupancyOverrides?}',false],
  ['flows.runs','flows.read','列出协作流程运行记录；用 nextCursor 继续翻页','{templateId?,limit?,cursor?}',false],
  ['flows.run','flows.read','读取协作流程运行详情、节点席位状态与负责人汇报','{id}',false],
  ['flows.intervene','flows.run','向当前运行中的流程负责人发送人工干预消息','{runId,operationId?,text}',false],
  ['flows.stop','flows.run','按运行 ID 停止后续调度并释放占用；员工和桌面共用','{runId,operationId?}',false]
].map(([name,capability,description,input,plugin=true])=>({name,capability,description,input,plugin}));
const find=n=>F.find(t=>t.name===n),digest=s=>createHash('sha256').update(JSON.stringify(s)).digest('hex');
const aliases={'sessions.list':'list','sessions.get':'get','sessions.create':'create','sessions.configure':'configureSession','sessions.send':'toolSessionSend',
  'providers.list':'providers','providers.models':'models','employees.list':'library.directory','employees.history':'library.get','employees.status':'library.status','service.status':'service.status','service.pair':'service.pair'};
function receiptId(parent,pid,step){const s=digest([parent,pid,step]);return [s.slice(0,8),s.slice(8,12),'4'+s.slice(13,16),'8'+s.slice(17,20),s.slice(20,32)].join('-');}
class Registry{
  constructor({dir,rt,dispatch,changed,onApprovalsChanged,connectors,projects,projectApps,usage,promotions,flows,confirmFileAccess,fileAccessOptions}){
    this.usage=usage;this.promotions=promotions;this.flows=flows||null;this.projects=projects;this.projectApps=projectApps||null;
    this.rt=rt;this.dispatch=dispatch;this.connectors=connectors;this.bus=new FrontBus(changed,{onApprovalsChanged});
    this.files=new Files({dir,...(fileAccessOptions||{}),confirm:confirmFileAccess||(async()=>{
      try{await this.bus.ask('approval','workspace.fileAccess',{label:'允许只读访问本机磁盘和文件夹？',detail:'仅限此窗口只读浏览本机固定盘符、磁盘根和普通目录，不授权给智能体、插件或网页。',capabilities:['本机文件只读浏览']});return true;}
      catch(e){if(e?.code==='denied'||e?.code==='cancelled')return false;throw e;}
    })});
    this.links=new (require('../workspace/links.cjs').Links)(rt.store.db,this.files,this.bus);
    this.plugins=new Plugins(dir,F,changed);this.rt.store.db.exec('CREATE TABLE IF NOT EXISTS plugin_ai_calls(op TEXT PRIMARY KEY,actor TEXT NOT NULL,fp TEXT NOT NULL,session_id TEXT NOT NULL)');
    this.fileActions=new (require('./file-actions.cjs').FileActions)(this);
    this.largeImages=new (require('../workspace/large-image.cjs').LargeRefs)(this.files);
    this.computer=new (require('../workspace/computer.cjs').Computer)(this.files,fileAccessOptions?.fixedLetters);
  }
  catalog(){return {tools:F.map(({plugin,...t})=>t)};}
  async run(envelope,actor='ui',parentAgent=false){
    keys(envelope,['name','input']);const {name,input={}}=envelope,t=find(name);if(!t)fail('unsupported');
    if(typeof input!=='object'||!input||Array.isArray(input)||JSON.stringify(input).length>180000)fail('invalid');
    const external=actor==='agent'||parentAgent,isPlugin=actor.startsWith('plugin:');
    const effectiveActor=actor==='ui'&&!parentAgent?'ui':(isPlugin?actor:'agent');
    if(isPlugin&&!t.plugin||effectiveActor!=='ui'&&['employees.request','sessions.promote','settings.models.set','settings.opening.set','files.computer','files.openDrive','files.openLocation','plugins.settings.set','plugins.runFileAction','plugins.fileResult','flows.intervene','projects.apps.status','projects.apps.start','projects.apps.stop'].includes(name))fail('denied');
    if(name==='projects.photos.edit'&&effectiveActor!=='ui'){
      const action={move:'移动照片',cover:'设置横幅',uncover:'撤下横幅',remove:'移除照片'}[input.action];
      if(typeof action!=='string'||typeof input.id!=='string')fail('invalid');
      await this.bus.ask('approval',name,{label:'允许修改项目主页？',detail:action+' · '+input.id.slice(0,128),capabilities:['项目主页布置']});
    }
    if(external&&['ai.run','chat.read','chat.write','files.read','usage.read','projects.read'].includes(t.capability)){
      await this.bus.ask('approval',name,{label:'本机工具请求',capabilities:[t.capability],detail:name==='callAI'?String(input.providerId||'')+' · '+String(input.model||'默认模型'):name});
    }
    if(aliases[name])return this.dispatch(aliases[name],input);
    if(name==='links.open')return this.links.open(input,effectiveActor);
    if(name==='settings.opening.get'){keys(input,[]);return this.links.prefs.get();}
    if(name==='settings.opening.set')return this.links.prefs.set(input);
    if(name==='settings.models.get'){keys(input,[]);return this.rt.store.prefs.get();}
    if(name==='settings.models.set')return this.rt.store.prefs.set(input);
    if(name==='models.resolve')return this.rt.store.prefs.resolve(input);
    if(name==='usage.read')return this.usage.read(input);
    if(name==='usage.workers')return this.usage.workers(input);
    if(name==='files.scope'){keys(input,['rootId']);if(!uuid(input.rootId))fail('invalid');
      if(this.files.wasBroad(input.rootId)&&effectiveActor!=='ui')fail('denied');
      if(!this.files.roots.has(input.rootId)||this.files.only.has(input.rootId))return {valid:false};
      try{await this.files.open({rootId:input.rootId,path:''},effectiveActor);return {valid:true};}catch{return {valid:false};}}
    if(name==='sessions.promotion')return this.promotions.get(input);
    if(name==='employees.request')return this.promotions.recruit(input,p=>this.bus.ask('approval',name,p));
    if(name==='sessions.promote')return this.promotions.request(input,p=>this.bus.ask('approval',name,p));
    if(name==='projects.list')return this.projects.list(input);
    if(name==='projects.get')return this.projects.get(input);
    if(name==='projects.photos.edit')return this.projects.homes.edit(input);
    if(name==='projects.apps.status'){if(!this.projectApps)fail('unsupported');return this.projectApps.status(input);}
    if(name==='projects.apps.start'){if(!this.projectApps)fail('unsupported');return this.projectApps.start(input);}
    if(name==='projects.apps.stop'){if(!this.projectApps)fail('unsupported');return this.projectApps.stop(input);}
    if(name==='connectors.list')return this.connectors(input);
    if(name==='ui.state')return this.bus.snapshot();
    if(name==='files.choose'||name.startsWith('browser.')||name.startsWith('window.')){
      if(name.startsWith('browser.')){
        const validTabId=v=>typeof v==='string'&&v.startsWith('browser:')&&uuid(v.slice(8));
        const validRef=v=>typeof v==='string'&&/^c[1-9]\d{0,3}$/.test(v);
        if(name==='browser.granted'){keys(input,[]);}
        else if(name==='browser.snapshot'){
          keys(input,['id','maxTextChars','maxControls']);
          if(!validTabId(input.id))fail('invalid');
          if(input.maxTextChars!==undefined&&(!Number.isSafeInteger(input.maxTextChars)||input.maxTextChars<200||input.maxTextChars>12000))fail('invalid');
          if(input.maxControls!==undefined&&(!Number.isSafeInteger(input.maxControls)||input.maxControls<5||input.maxControls>250))fail('invalid');
        }else if(name==='browser.click'){
          keys(input,['id','ref','snapshotId']);
          if(!validTabId(input.id)||!validRef(input.ref)||(input.snapshotId!==undefined&&!uuid(input.snapshotId)))fail('invalid');
        }else if(name==='browser.type'){
          keys(input,['id','ref','text','clear','submit','snapshotId']);
          if(!validTabId(input.id)||!validRef(input.ref)||typeof input.text!=='string'||input.text.length>4000)fail('invalid');
          if(input.clear!==undefined&&typeof input.clear!=='boolean')fail('invalid');
          if(input.submit!==undefined&&typeof input.submit!=='boolean')fail('invalid');
          if(input.snapshotId!==undefined&&!uuid(input.snapshotId))fail('invalid');
        }else if(name==='browser.scroll'){
          keys(input,['id','deltaY','deltaX','to','ref','snapshotId']);
          if(!validTabId(input.id))fail('invalid');
          if(input.deltaY!==undefined&&(typeof input.deltaY!=='number'||!Number.isFinite(input.deltaY)||Math.abs(input.deltaY)>4000))fail('invalid');
          if(input.deltaX!==undefined&&(typeof input.deltaX!=='number'||!Number.isFinite(input.deltaX)||Math.abs(input.deltaX)>4000))fail('invalid');
          if(input.to!==undefined&&!['top','bottom'].includes(input.to))fail('invalid');
          if(input.ref!==undefined&&!validRef(input.ref))fail('invalid');
          if(input.snapshotId!==undefined&&!uuid(input.snapshotId))fail('invalid');
        }else if(name==='browser.screenshot'){
          keys(input,['id']);
          if(!validTabId(input.id))fail('invalid');
        }else if(name==='browser.eval'){
          keys(input,['id','expression','awaitPromise','timeoutMs']);
          if(!validTabId(input.id)||typeof input.expression!=='string'||!input.expression.trim()||input.expression.length>32000)fail('invalid');
          if(input.awaitPromise!==undefined&&typeof input.awaitPromise!=='boolean')fail('invalid');
          if(input.timeoutMs!==undefined&&(!Number.isSafeInteger(input.timeoutMs)||input.timeoutMs<200||input.timeoutMs>30000))fail('invalid');
        }else if(name==='browser.storage'){
          keys(input,['id','area','keys']);
          if(!validTabId(input.id))fail('invalid');
          if(input.area!==undefined&&!['local','session','both'].includes(input.area))fail('invalid');
          if(input.keys!==undefined&&(!Array.isArray(input.keys)||input.keys.length>50||!input.keys.every(k=>typeof k==='string'&&k.length>0&&k.length<=256)))fail('invalid');
        }else if(name==='browser.handoff'){
          keys(input,['id','reason']);
          if(!validTabId(input.id)||(input.reason!==undefined&&(typeof input.reason!=='string'||input.reason.length>160)))fail('invalid');
        }else if(name==='browser.cdp.send'){
          keys(input,['id','method','params','timeoutMs']);
          if(!validTabId(input.id)||typeof input.method!=='string'||!/^[A-Za-z][A-Za-z0-9]{0,40}\.[A-Za-z][A-Za-z0-9]{0,60}$/.test(input.method))fail('invalid');
          if(input.params!==undefined&&(typeof input.params!=='object'||!input.params||Array.isArray(input.params)))fail('invalid');
          if(input.timeoutMs!==undefined&&(!Number.isSafeInteger(input.timeoutMs)||input.timeoutMs<200||input.timeoutMs>30000))fail('invalid');
        }else if(name==='browser.cdp.subscribe'){
          keys(input,['id','domains','events','includeMirrorTelemetry']);
          if(!validTabId(input.id))fail('invalid');
          if(input.domains!==undefined&&(!Array.isArray(input.domains)||input.domains.length>16||!input.domains.every(d=>typeof d==='string'&&/^[A-Za-z][A-Za-z0-9]{0,40}$/.test(d))))fail('invalid');
          if(input.events!==undefined&&(!Array.isArray(input.events)||input.events.length===0||input.events.length>32||!input.events.every(e=>typeof e==='string'&&e.length>0&&e.length<=100)))fail('invalid');
          if(input.includeMirrorTelemetry!==undefined&&typeof input.includeMirrorTelemetry!=='boolean')fail('invalid');
        }else if(name==='browser.cdp.poll'){
          keys(input,['id','subscriptionId','afterSeq','limit','waitMs']);
          if(!validTabId(input.id)||!uuid(input.subscriptionId))fail('invalid');
          if(input.afterSeq!==undefined&&(!Number.isSafeInteger(input.afterSeq)||input.afterSeq<0))fail('invalid');
          if(input.limit!==undefined&&(!Number.isSafeInteger(input.limit)||input.limit<1||input.limit>500))fail('invalid');
          if(input.waitMs!==undefined&&(!Number.isSafeInteger(input.waitMs)||input.waitMs<0||input.waitMs>15000))fail('invalid');
        }else if(name==='browser.cdp.unsubscribe'){
          keys(input,['id','subscriptionId']);
          if(!validTabId(input.id)||!uuid(input.subscriptionId))fail('invalid');
        }else{
          keys(input,name==='browser.navigate'?['id','url']:['id']);
          if(!validTabId(input.id)||name==='browser.navigate'&&!(effectiveActor==='ui'?interactiveUrl:allowedUrl)(input.url))fail('invalid');
        }
      }else keys(input,[]);
      if(name==='files.choose'){
        const picked=await this.bus.ask('native.command',name,effectiveActor==='ui'?input:{actor:effectiveActor});
        if(picked?.rootId&&this.files.wasBroad(picked.rootId)&&effectiveActor!=='ui'){this.files.revokeRoot(picked.rootId);fail('denied');}
        return picked;
      }
      if(name==='browser.claim'){
        const plan=await this.bus.ask('native.command','browser.claimPrepare',input);
        if(!plan?.requiresApproval)return this.bus.ask('native.command',name,input);
        await this.bus.ask('approval','browser.claimOnce',{
          label:'允许员工接管此网页？',
          detail:plan.origin,
          capabilities:['仅本次请求','限当前网页，不读取凭据'],
          once:true
        });
        return this.bus.ask('native.command','browser.claimApproved',{id:input.id,plan});
      }
      return this.bus.ask('native.command',name,input);
    }
    if(name.startsWith('ui.tab.')){
      if(name==='ui.tab.open'){keys(input,['kind','id','url','pluginId','page']);
        if(!kinds.includes(input.kind)||input.url!==undefined&&(!(effectiveActor==='ui'?interactiveUrl:allowedUrl)(input.url)||input.kind!=='browser'))fail('invalid');
        if(input.kind==='plugin'&&!this.plugins.items.get(input.pluginId)?.view.enabled)fail('denied');
      }else {keys(input,['id']);if(!this.bus.snapshot().tabs.some(t=>t.id===input.id))fail('notFound');}
      if(Object.values(input).some(v=>typeof v!=='string'||v.length>8192))fail('invalid');
      if(name==='ui.tab.open'&&input.kind==='files'&&effectiveActor!=='ui'){
        const picked=await this.bus.ask('native.command','files.choose',{actor:effectiveActor});
        if(!picked?.rootId)fail('cancelled');
        if(this.files.wasBroad(picked.rootId))fail('denied');
        return this.bus.ask('ui.command','files.reveal',await this.files.describe({rootId:picked.rootId,path:''},effectiveActor));
      }
      return this.bus.ask('ui.command',name,input);
    }
    if(name==='files.preview'&&effectiveActor==='ui'){keys(input,['rootId','path']);return this.fileActions.inspect(input);}
    if(name==='files.askAI')fail('denied'); // Available only inside runFileAction with an operator preview ticket.
    if(name==='files.computer')return this.computer.list(input);
    if(name==='files.openDrive')return this.computer.open(input);
    if(name==='files.openLocation'){
      keys(input,['rootId','path','where']);if(!uuid(input.rootId)||typeof input.path!=='string'||!['folder','terminal'].includes(input.where))fail('invalid');
      const ref={rootId:input.rootId,path:input.path},target=await this.files.open(ref,'ui');
      const r=await this.bus.ask('native.command','files.location',{target,where:input.where});
      if(r!==true)fail('nativeLocationFailed');return {opened:input.where};
    }
    if(['files.list','files.read','files.preview','files.textPage'].includes(name))return this.files[name.slice(6)](input,effectiveActor);
    if(name==='plugins.settings.get')return this.fileActions.get(input);
    if(name==='plugins.settings.set')return this.fileActions.set(input);
    if(name==='plugins.runFileAction')return this.fileActions.run(input);
    if(name==='plugins.fileResult')return this.fileActions.result(input);
    if(name==='plugins.list'){keys(input,[]);return this.plugins.refresh();}
    if(name==='plugins.propose')return this.plugins.propose(input);
    if(name==='plugins.enable'){keys(input,['id']);return this.plugins.enable(input.id,v=>{
      const webPages=(v.contributes?.pages||[]).filter(p=>p&&(p.url||p.entry));
      const parts=[];
      if(v.capabilities.includes('files.selectedText')){
        parts.push('你点文件动作时，会将该文件的最多 12,000 字符发送给插件选定的 AI，并保存在本机结果会话。模型可能由云端提供。仅浏览文件不会发送。');
      }
      if(webPages.length){
        const lines=webPages.map(p=>'· '+(p.title||p.id)+'：'+(p.url||('插件静态页 '+p.entry)));
        parts.push('内置隔离网页来源（无桌面权限）：\n'+lines.join('\n'));
      }
      if(!parts.length)parts.push('启用此版本的工具流程');
      return this.bus.ask('approval',name,{label:v.name,capabilities:v.capabilities,detail:parts.join('\n\n')});
    });}
    if(name==='plugins.disable'){keys(input,['id']);return this.plugins.disable(input.id);}
    if(name==='plugins.run'){
      keys(input,['id','action','params','operationId']);const item=this.plugins.resolve(input.id,input.action),params=input.params||{},op=input.operationId||randomUUID();
      if(!uuid(op))fail('invalid');cleanTree(params);
      return this.executePlugin(item,input.action,params,op,external);
    }
    if(name==='callAI')return this.invokeAI(input,actor);
    if(name==='ai.result')return this.aiResult(input,actor);
    if(name.startsWith('flows.')){
      if(!this.flows)fail('unsupported');
      if(name==='flows.guide'){keys(input,['example']);if(input.example!==undefined&&typeof input.example!=='string')fail('invalid');return require('../flows/guide.cjs').getFlowAuthoringGuide(input);}
      if(name==='flows.list')return this.flows.listTemplates(input);
      if(name==='flows.get')return this.flows.getTemplate(input);
      if(name==='flows.save')return this.flows.saveTemplate(input,effectiveActor);
      if(name==='flows.publish')return this.flows.publishTemplate(input);
      if(name==='flows.start')return this.flows.start(input);
      if(name==='flows.runs')return this.flows.runs(input);
      if(name==='flows.run')return this.flows.run(input);
      if(name==='flows.intervene')return this.flows.intervene(input);
      if(name==='flows.stop')return this.flows.stop(input);
    }
    fail('unsupported');
  }
  async executePlugin(item,action,params,op,external,guard=()=>{}){
      const id=item.view.id;let result=null,seq=0;
      for(const step of item.m.commands[action]){
        guard();const current=this.plugins.resolve(id,action);
        if(current.exec!==item.exec||!current.view.capabilities.includes(find(step.tool)?.capability))fail('denied');
        const args=expand(step.input,params,result,0,item.view.settings.length?this.fileActions.values(id).values:{});
        if(step.tool==='callAI'){
          if(Object.hasOwn(args,'modelSetting')){Object.assign(args,this.fileActions.model(item,args.modelSetting));delete args.modelSetting;}
          if(!args.operationId)args.operationId=receiptId(op,id,seq);
        }
        result=await this.run({name:step.tool,input:args},'plugin:'+id,external);
        if(JSON.stringify(result??null).length>500000)fail('limit');seq++;
      }return {result};
    }
  async invokeAI(input,actor,guard=()=>{}){
      keys(input,['providerId','purpose','model','prompt','operationId','title']);
      const {purpose='session',prompt,operationId,title='插件 · 模型调用'}=input;
      const pref=this.rt.store.prefs.resolve({purpose});
      if(purpose==='image')fail('imageUnavailable');
      const providerId=input.providerId===undefined?(pref?.providerId||'codex'):input.providerId;
      const model=input.model===undefined&&pref?.providerId===providerId?pref.model:input.model;
      if(!uuid(operationId)||typeof prompt!=='string'||!prompt.trim()||prompt.length>16000)fail('invalid');
      const db=this.rt.store.db,fp=digest([input.providerId??('default:'+purpose),input.model??null,prompt,title]);
      const existing=db.prepare('SELECT * FROM plugin_ai_calls WHERE op=?').get(operationId);
      if(!existing&&!(await this.rt.providers()).some(p=>p.id===providerId&&p.found&&p.adapter==='chat'))fail('missing');
      guard();
      if(!existing&&this.rt.activeCount()>=3)fail('busy');
      const sessionId=this.rt.store.tx(()=>{
        const row=db.prepare('SELECT * FROM plugin_ai_calls WHERE op=?').get(operationId);
        if(row){if(row.actor!==actor||row.fp!==fp)fail('conflict');return row.session_id;}
        if(db.prepare('SELECT 1 FROM turns WHERE op=?').get(operationId))fail('conflict');
        const s=this.rt.store.create({providerId,model,title});
        db.prepare('INSERT INTO plugin_ai_calls VALUES(?,?,?,?)').run(operationId,actor,fp,s.id);return s.id;
      });
      this.rt.send({sessionId,operationId,text:prompt});
      return {sessionId,operationId};
    }
  aiResult(input,actor){
      keys(input,['operationId']);if(!uuid(input.operationId))fail('invalid');
      const row=this.rt.store.db.prepare('SELECT a.session_id AS sessionId,t.op AS operationId,t.state,t.answer,t.error FROM plugin_ai_calls a JOIN turns t ON a.op=t.op AND a.session_id=t.session_id WHERE a.op=? AND a.actor=?').get(input.operationId,actor);
      if(!row)fail('notFound');return row;
    }
  gone(){this.fileActions.clear();this.largeImages.clear();this.bus.gone();}
  close(){this.gone();this.flows?.close();this.plugins.close();}
}
module.exports={Registry,F};
