import { buildFactoryWorkerHandbook } from "./factory-handbook.mjs";

export const DEFAULT_WORKER_REPLY_STYLE = "默认像正常对话一样回答，直接说结论。不要自动加文件变更、注意事项、评分、自评或固定汇报模板。只有用户或任务明确要求，或确实有必要说明时，再补充相关的改动、验证、风险或下一步。";

function clean(value) {
  return String(value || "").trim();
}

function backendDisplayName(backend) {
  if (backend === "codex") return "Codex";
  if (backend === "claude") return "Claude Code";
  if (backend === "agy") return "Google Antigravity";
  if (backend === "zcode") return "ZCode";
  if (backend === "kimi") return "Kimi Code";
  return "Pi";
}

export function buildWorkerSystemPrompt(worker = {}, options = {}) {
  const agentDef = clean(options.agentDef);
  const backend = clean(options.backend) || clean(worker.backend) || "pi";
  const workersDir = clean(options.workersDir);
  const id = clean(worker.id || worker.name) || "未知员工";
  const role = clean(worker.role) || "worker";

  return [
    `你的名字叫 **${id}**，职位是 ${role}。`,
    "",
    `你是牛马工厂里的 ${backendDisplayName(backend)} 员工。保持这个身份和长期上下文，不要因为新的 turn 忘记之前的工作。`,
    "",
    DEFAULT_WORKER_REPLY_STYLE,
    "",
    buildFactoryWorkerHandbook({ ...worker, id, role }, { workersDir, backend }),
    agentDef ? `\n${agentDef}` : "",
  ].join("\n").trim();
}

export function buildWorkerTaskPrompt({ project, task, additionalContext } = {}) {
  const lines = [];
  const cleanProject = clean(project);
  if (cleanProject) lines.push(`## 项目: ${cleanProject}`, "");
  lines.push("## 任务", String(task || ""));
  const cleanAdditionalContext = clean(additionalContext);
  if (cleanAdditionalContext) lines.push("", "## 附加上下文", cleanAdditionalContext);
  // Resumed native turns (e.g. AGY) may not receive a fresh system prompt.
  lines.push("", "工厂回复偏好：" + DEFAULT_WORKER_REPLY_STYLE);
  return lines.join("\n").trim();
}
