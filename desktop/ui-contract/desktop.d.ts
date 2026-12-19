// Version 1 · renderer contract. No Electron or Node types are needed.
export type ErrorCode = 'invalid'|'missing'|'unsupported'|'incompatible'|'login'|'busy'|'conflict'|'notFound'|'limit'|'binding'|'interrupted'|'timedOut'|'cli'|'internal'|'denied'|'noWindow'|'coreBusy'|'coreUnavailable'|'duplicateEmployee'|'imageUnavailable'|'fileMissing'|'folderGrantExpired'|'cancelled'|'linkUnsupported'|'nativeFileUnsupported'|'nativeOpenFailed';
export type Problem = {code:ErrorCode; message:string};
export type Result<T> = {ok:true; value:T}|{ok:false; error:Problem};
export type ProviderId = 'codex'|'claude'|'pi'|'agy'|'kimi'|'zcode';
export type Provider = {id:ProviderId; name:string; found:boolean; kind:'native'|'package'|'launcher'|null; adapter:'chat'|'detect-only'};
export type Summary = {id:string; title:string; providerId:ProviderId;model:string|null; updatedAt:number};
export type Source = {connected:boolean;label:string;sourceId?:string|null;changed?:boolean};
export type Employee = Omit<Summary,'providerId'|'model'>&{providerId:ProviderId|'unknown';sourceLabel:string;model?:string;avatarUrl?:string};
export type Receipt = {operationId:string;requestId?:string;jobId?:string;status:'pending'|'processing'|'accepted'|'delivered'|'completed'|'failed'|'cancelled'|'unknown'};
export type EmployeeMessage={id:string;role:'assistant'|'user';jobId?:string;streamId?:string;kind?:'progress'|'steer'|'final';seq?:number;authorLabel?:string;text:string;time:number};
export type WindowState={maximized:boolean};
export type OpenDestination='tab'|'system';
export type OpeningPrefs={web:OpenDestination;files:OpenDestination};
export type LinkTarget={target:string;rootId?:string;basePath?:string;destination?:OpenDestination};
export type FilePage={offset:number;nextOffset:number|null;size:number;version:string};
export type FilePreview={kind:'text'|'markdown'|'image'|'unsupported';name:string;size:number;text?:string;truncated?:boolean;page?:FilePage;url?:string;imageMode?:'tiled';tileBase?:string;tileSize?:number;imageWidth?:number;imageHeight?:number;contextId?:string;canOpenSystem:boolean};
export type FileComputer={mode:FileAccessMode;drives:{id:string;label:string}[]};
export type FileActionContribution={id:string;title:string;for:'text'};
export type PluginModelField={id:string;title:string;type:'model'};
export type PluginModelValue={providerId:string;model?:string|null}|null;
export type UsageState='ready'|'loading'|'stale'|'unavailable';
export type FileAccessMode='ask'|'allowed'|'declined';
export type FileAccessState={mode:FileAccessMode};
export type WorkspaceLayout={v:1;activeTabId:string;tabs:{id:string;kind:string;title?:string;url?:string;rootId?:string;path?:string;pluginId?:string;pageId?:string}[];sidebarSection?:'sessions'|'library';drafts?:Record<string,string>};
export type Cursor = Pick<Summary,'id'|'updatedAt'>;
export type Turn = {seq:number; operationId:string; state:'running'|'completed'|'failed'|'interrupted'; prompt:string; answer:string|null; error:Problem|null; createdAt:number; finishedAt:number|null};
export type Change = {sessionId:string; operationId?:string};
export interface OxDesktop {
  service?:{status():Promise<Result<{core:'online'|'offline'|'unknown'|'starting';nativeRunning:number|null;employeesRunning:number|null;employeesQueued:number|null;employeeService:'online'|'offline'|'unknown';lanOrigin:string|null}>>;
    start():Promise<Result<{started:boolean}>>;restart():Promise<Result<{started:boolean}>>;pair():Promise<Result<{origin:string;modules:string[]}>>};
  tools?:{list():Promise<Result<{tools:{name:string;capability:string;description:string;input:string}[]}>>;call(q:{name:string;input?:Record<string,unknown>}):Promise<Result<unknown>>;
    onEvent(fn:(e:{type:'plugins.changed'}|{type:'usage.changed';date:string;days:number}|{type:'ui.command';requestId:string;name:string;input:Record<string,unknown>})=>void):()=>void};
  workspace?:{browser(i:{id:string;action:'open'|'navigate'|'show'|'hide'|'close'|'back'|'forward'|'reload';url?:string;bounds?:{x:number;y:number;width:number;height:number}}):Promise<Result<{id:string}>>;
    restoreLayout():Promise<Result<WorkspaceLayout|null>>;rememberLayout(layout:WorkspaceLayout):void;flushLayout(layout:WorkspaceLayout):boolean;
    onBrowser(fn:(v:{id:string;title:string;url:string;canBack:boolean;canForward:boolean;error?:string})=>void):()=>void;
    fileAccess():Promise<Result<FileAccessState>>;
    configureFileAccess(i:{action:'request'|'revoke'}):Promise<Result<FileAccessState>>;
    pickFolder():Promise<Result<{rootId:string;label:string}|null>>;publish(i:{activeTabId:string;tabs:{id:string;kind:string;title:string}[]}):Promise<Result<{applied:boolean}>>;
    reply(i:{requestId:string;ok:boolean}):Promise<Result<boolean>>};
  version:1;
  providers:{
    list():Promise<Result<Provider[]>>;
    check(input:{id:ProviderId}):Promise<Result<{id:ProviderId;version:string;ready:true;auth?:'verified'|'unverified'}>>;
    models(input:{id:ProviderId}):Promise<Result<{items:{id:string;label:string}[];allowCustom:boolean}>>;
    configure(input:{id:'zcode'}):Promise<Result<{configured:boolean}>>;
  };
  window:{getState():Promise<Result<WindowState>>; minimize():Promise<Result<WindowState>>;toggleMaximize():Promise<Result<WindowState>>;close():Promise<Result<boolean>>;onState(fn:(s:WindowState)=>void):()=>void};
  library:{
    list(input?:{query?:string;limit?:number;cursor?:string}):Promise<Result<{source:Source;items:Employee[];next:string|null}>>;
    chooseSource():Promise<Result<Source>>;
    get(input:{id:string;before?:string;limit?:number}):Promise<Result<{session:Employee;messages:EmployeeMessage[];watchJobs?:string[];nextBefore:string|null}>>;
    live?(input:{id:string;jobs:string[]}):Promise<Result<{groups:{id:string;active:boolean;final:boolean;messages:EmployeeMessage[]}[]}>>;
    branch(input:{id:string}):Promise<Result<Summary>>;
    status(input:{id:string}):Promise<Result<{online:boolean;canSend:boolean;reason?:string;receipts?:Receipt[]}>>;
    talk(input:{id:string;text:string;operationId:string;mode?:'queue'|'steer'}):Promise<Result<Receipt>>;
    receipt(input:{id:string;operationId:string}):Promise<Result<Receipt>>;
  };
  sessions:{
    list(input?:{limit?:number;before?:Cursor}):Promise<Result<{items:Summary[];next:Cursor|null}>>;
    get(input:{id:string;limit?:number;beforeSeq?:number}):Promise<Result<{session:Summary;turns:Turn[];nextBeforeSeq:number|null}>>;
    create(input:{providerId?:ProviderId;title?:string;model?:string|null}):Promise<Result<Summary>>;
    send(input:{sessionId:string;operationId:string;text:string}):Promise<Result<{operationId:string;duplicate:boolean}>>;
    onChange(fn:(change:Change)=>void):()=>void;
  };
}
declare global { interface Window { oxDesktop:OxDesktop } }
