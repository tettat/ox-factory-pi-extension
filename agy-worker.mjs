import { execFile } from "node:child_process";
import { isAbsolute, resolve } from "node:path";
import { promisify } from "node:util";
import { getAgyCommand, listAgyGeminiProfiles, runAgyOutsource } from "./agy-backend.mjs";
import { sameAgyCwd, validAgyConversation } from "./agy-resume.mjs";
import { buildWorkerSystemPrompt, buildWorkerTaskPrompt } from "./worker-prompts.mjs";
import { runAgyAcp } from "./agy-acp.mjs";
import { makeAgyImagePrompt } from "./agy-image-input.mjs";

const exec = promisify(execFile);
export async function resolveAgyHireModel(model, thinking, { catalog } = {}) {
  model = String(model || "").trim();
  thinking = String(thinking || "").trim();
  if (!model) throw Error("AGY 招募需要 model，例如 gemini-4-neon-high");
  if (/^gemini-4-(neon|carbon)$/.test(model)) {
    if (!thinking) throw Error("用 AGY 基础模型名时必须传思考深度");
    model += "-" + thinking;
  }
  const [candidate] = listAgyGeminiProfiles(model);
  if (!candidate || candidate.model !== model) throw Error("当前正式 AGY 后端只支持有明确档位的 Gemini 4 Neon / Carbon");
  if (thinking && candidate.thinking !== thinking) throw Error("AGY 模型 ID 的档位与 thinking 不一致");
  if (catalog == null) {
    try { catalog = (await exec(getAgyCommand(), ["models"], { windowsHide: true, timeout: 25000, maxBuffer: 512 * 1024 })).stdout; }
    catch { throw Error("无法读取本机 AGY 模型列表；请检查 CLI 与登录"); }
  }
  if (!listAgyGeminiProfiles(catalog).some(x => x.model === model)) throw Error("当前 AGY 账号未列出指定模型与思考深度：" + model);
  return { model, thinking: candidate.thinking };
}

export function assertAgyWorkerBinding(worker) {
  const id = worker?.agyConversationId;
  if (id && worker.agySessionInitialized === true && validAgyConversation(id) &&
      typeof worker.agyCwd === "string" && isAbsolute(worker.agyCwd)) return id;
  if (!id && !worker?.agyCwd && worker?.agySessionInitialized === false) return null;
  throw Error("AGY 持久会话绑定缺失或无效；拒绝新开会话，请管理员核对原会话 ID 与目录");
}

export async function runAgyWorkerStreaming({worker, task, project, cwd, additionalContext, attachments=[], attachmentMentions=[], signal,
  agentDef, workersDir, onWorkerPatch, spawnImpl, executionId, preferAcp=false}, onEvent = () => {}) {
  const id=assertAgyWorkerBinding(worker);
  const actualCwd=resolve(cwd || worker.agyCwd || process.cwd());
  if (id && !sameAgyCwd(actualCwd, worker.agyCwd)) throw Error("AGY 员工的会话绑定了原工作目录；请在该目录派活：" + worker.agyCwd);
  if (!id && typeof onWorkerPatch !== "function") throw Error("Cannot start AGY worker without persistent session storage");
  if(attachments.length&&!preferAcp)throw Error("此设备未启用 AGY ACP，图片没有发送；文字模式不能代收图片");
  const prompt=[id ? "" : buildWorkerSystemPrompt(worker,{workersDir,agentDef,backend:"agy"}),
    buildWorkerTaskPrompt({task:task || (attachments.length?"请查看随附图片。":""),project,additionalContext})].filter(Boolean).join("\n\n");
  const imagePrompt=makeAgyImagePrompt({workersDir,attachments,attachmentMentions,task,signal},prompt);
  let confirmed=id;
  const bind = sessionId => {
    if (!id) onWorkerPatch({agyConversationId:sessionId,agySessionInitialized:true,agyCwd:actualCwd});
    confirmed=sessionId;
    onEvent({type:"agy_session",sessionId:confirmed});
  };
  let r;
  if(preferAcp) {
    r=await runAgyAcp({workerId:worker.id,executionId,model:worker.model,thinking:worker.thinking,cwd:actualCwd,
      conversationId:id,prompt,imagePrompt,signal,spawnImpl,onBinding:bind},onEvent);
    if(r.safeToFallback&&!imagePrompt){
      onEvent({type:"agy_acp_fallback",message:r.errorMessage});
      r=undefined;
    }
  }
  r??=await runAgyOutsource({
    profile:{model:worker.model,thinking:worker.thinking},task:prompt,cwd:actualCwd,signal,spawnImpl,
    agyResume:id ? {conversationId:id} : undefined, benchmarkAudit:false,
  }, e=>{
    if(e.type==="agy_init"){
      if (!validAgyConversation(e.conversationId) || !sameAgyCwd(e.cwd,actualCwd)) throw Error("Unexpected AGY working directory or session ID");
      bind(e.conversationId);
    } else onEvent(e);
  });
  const result={...r,agyConversationId:confirmed||undefined};
  if(result.errorMessage)onEvent({type:"error",message:result.errorMessage});
  onEvent({type:"done",...result});
  return result;
}
