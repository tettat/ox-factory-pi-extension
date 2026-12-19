import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync, openSync, closeSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { assertWorkerThinkingSupported, CodexAppServerClient, getCodexServerUrl, normalizeCodexEffort, normalizeCodexModel } from './codex-backend.mjs';

const dir = workersDir => join(workersDir,'model-switches');
const validId = id => /^[a-f0-9-]{36}$/.test(id);
export function readModelSwitch(workersDir,id) {
  if (!validId(id)) return null;
  try { return JSON.parse(readFileSync(join(dir(workersDir),id+'.json'),'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
export function saveModelSwitch(workersDir,job) {
  const file=join(dir(workersDir),job.id+'.json'), tmp=file+'.'+randomUUID()+'.tmp';
  mkdirSync(dir(workersDir),{recursive:true});
  writeFileSync(tmp,JSON.stringify(job),{flag:'wx'});
  renameSync(tmp,file);
  return job;
}
export function pendingModelSwitches(workersDir) {
  let files;
  try { files=readdirSync(dir(workersDir)); } catch(e) { if(e.code==='ENOENT')return [];throw e; }
  return files.filter(f=>f.endsWith('.json')).map(f=>readModelSwitch(workersDir,f.slice(0,-5)))
    .filter(r=>r?.status==='pending').sort((a,b)=>a.createdAt.localeCompare(b.createdAt));
}
export function updatePendingModelSwitch(workersDir,id,patch,apply=()=>{}) {
  if (!validId(id)) throw Error('无效的切换请求');
  const lock=join(dir(workersDir),id+'.lock');
  let fd;
  try { fd=openSync(lock,'wx'); } catch(e) {
    if(e.code==='EEXIST')throw Error('正在提交切换，请刷新状态后重试');
    if(e.code==='ENOENT')throw Error('未找到切换请求');
    throw e;
  }
  try {
    const current=readModelSwitch(workersDir,id);
    if(!current)throw Error('未找到切换请求');
    if(current.status!=='pending')return current;
    apply(current);
    return saveModelSwitch(workersDir,{...current,...(typeof patch==='function'?patch(current):patch)});
  } finally { closeSync(fd);unlinkSync(lock); }
}
export function cancelModelSwitch(workersDir,id) {
  return updatePendingModelSwitch(workersDir,id,{status:'cancelled',finishedAt:new Date().toISOString()});
}
export function requestModelSwitch(workersDir,worker,input) {
  if (!worker || worker.status==='fired' || worker.remote) throw Error('请选择本机在册员工');
  const source=worker.backend||'pi';
  const backend=String(input.backend||source);
  if (!['codex','agy'].includes(backend) || !['codex','agy'].includes(source)) throw Error('目前仅支持 Codex 和 AGY 员工');
  let providedHandoff;
  if (input.providedHandoff != null) {
    if (source !== 'agy' || backend !== 'codex') throw Error('只支持为 AGY 转 Codex 提供离线交接');
    if (typeof input.providedHandoff !== 'string' || input.providedHandoff.length > 12000) throw Error('离线交接内容无效或过长');
    providedHandoff = cleanSwitchHandoff(input.providedHandoff);
    if (!providedHandoff) throw Error('离线交接不能为空');
  }
  const thinking=String(input.thinking||'').trim();
  let model=String(input.model||'').trim();
  if(backend==='codex'){
    model=normalizeCodexModel(model);
    if(!/^gpt-[a-z0-9][a-z0-9.-]{0,59}$/.test(model||''))throw Error('请输入有效的 Codex 模型 ID');
    if(!thinking) throw Error('请选择思考深度');
    assertWorkerThinkingSupported(backend,thinking);
    if(!worker.codexThreadId && source!=='agy')throw Error('没有既有 Codex 会话，本版不自动开启空白 Codex 会话');
  }else{
    if (!/^gemini-4-(neon|carbon)-(low|medium|high|xhigh|max)$/.test(model) || !model.endsWith('-'+thinking)) throw Error('AGY 模型和思考深度必须匹配');
  }
  const previous=pendingModelSwitches(workersDir).find(r=>r.worker===worker.id);
  if(source===backend && worker.model===model && worker.thinking===thinking){
    return previous ? cancelModelSwitch(workersDir,previous.id) : {worker:worker.id,status:'unchanged',backend,model,thinking};
  }
  if(previous)throw Error('已有待处理的模型切换，请先取消：'+previous.id);
  return saveModelSwitch(workersDir,{id:randomUUID(),worker:worker.id,source,previousModel:worker.model||null,previousThinking:worker.thinking||null,
    backend,model,thinking,status:'pending',createdAt:new Date().toISOString(),...(providedHandoff ? {providedHandoff} : {})});
}

export async function validateCodexSwitch(worker,{model,thinking},{clientFactory=url=>new CodexAppServerClient(url)}={}) {
  const client=clientFactory(getCodexServerUrl(worker));
  try {
    await client.connect(); await client.initialize();
    let cursor;
    do {
      const page=await client.request('model/list',{limit:100,includeHidden:true,cursor},5000);
      const match=(page.data||[]).find(info=>info.model===model||info.id===model);
      if (match) {
        if (!(match.supportedReasoningEfforts||[]).some(row=>row.reasoningEffort===normalizeCodexEffort(thinking))) {
          throw Error('该 Codex 模型未列出所选思考深度');
        }
        return;
      }
      cursor=page.nextCursor;
    } while(cursor);
    throw Error('当前 Codex 后端未列出这个模型');
  } finally { client.close(); }
}

export const SWITCH_HANDOFF_TASK = '只为模型切换撰写交接，不执行任何项目任务，不调用工具、不修改文件、不派活。依据你自己当前会话，只输出一份简短交接：用户最近的明确要求与暂停状态、当前进度和关键决定、相关本地路径、未完成事项与下一步。没有把握的内容标为待核实，不得包含凭据、私人数据原文或完整聊天记录。';
export function cleanSwitchHandoff(value) {
  return String(value||'')
    .replace(/https?:\/\/[^\s<>"]+/gi,'[链接已省略]')
    .replace(/(?:\bsk-[\w-]{12,}|\bBearer\s+[^\s]+|\b(?:token|api[_ -]?key|password|cookie|密码|密钥)\s*[:=]\s*[^\r\n]+)/gi,'[疑似凭据已省略]')
    .trim().slice(0,4000);
}
