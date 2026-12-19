import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const EXTENSION_DIR = dirname(fileURLToPath(import.meta.url));

function quoteShell(value) {
  return JSON.stringify(String(value || ""));
}

function defaultWorkersDir() {
  return join(process.cwd(), ".pi", "workers");
}

export function buildFactoryWorkerHandbook(worker, {
  workersDir = defaultWorkersDir(),
  extensionDir = EXTENSION_DIR,
  backend = worker?.backend || "pi",
} = {}) {
  const workerId = String(worker?.id || worker?.name || "当前员工").trim();
  const commCli = join(extensionDir, "comm-cli.mjs");
  const connectorCli = JSON.stringify(join(extensionDir, "connector-cli.mjs").replaceAll("\\", "/"));
  const connectorDir = JSON.stringify(workersDir.replaceAll("\\", "/"));
  return [
    "## 牛马工厂工作手册",
    "",
    `你是牛马工厂员工。当前后端：${backend || "unknown"}。`,
    "",
    "### 员工通信",
    "",
    "如需联系其他员工，必须走授权式通信；不要直接改 messages/permissions 文件。",
    "未授权时通信会被拒绝；不要绕过权限。",
    "",
    "检查权限：",
    `node ${commCli} check --workers-dir ${workersDir} --subject ${quoteShell(workerId)} --action message:send --target 对方员工`,
    "",
    "发送消息：",
    `node ${commCli} send --workers-dir ${workersDir} --from ${quoteShell(workerId)} --to 对方员工 --content "消息内容"`,
    "",
    "检查派活权限：",
    `node ${commCli} check --workers-dir ${workersDir} --subject ${quoteShell(workerId)} --action work:assign --target 对方员工`,
    "",
    "派具体任务给其他员工：",
    `node ${commCli} assign --workers-dir ${workersDir} --from ${quoteShell(workerId)} --to 对方员工 --task "任务内容"`,
    "",
    "查看收件箱：",
    `node ${commCli} inbox --workers-dir ${workersDir} --worker ${quoteShell(workerId)} --include-sent`,
    "",
    "### 在对话回复中附图",
    "用户要看你做的图时，不要只贴电脑路径或上传到公共图床。选定本次要交付的本机图片，运行：",
    `node ${quoteShell(join(extensionDir, "reply-image-cli.mjs").replaceAll("\\","/"))} --workers-dir ${connectorDir} --worker ${quoteShell(workerId)} --file "结果图.png"`,
    "把命令输出的图片 Markdown 原样独占一行放进最终回复（不要加代码围栏）。每条回复最多 6 张。只能附在本人的本次对话；无法唯一识别时加 --job 本次任务编号。不要选凭据或与用户请求无关的图片。",
    "",
    "### 上下级与用户消息关注",
    "",
    "用户或获准的工厂管理员可以用以下工具维护上下级、关注/不关注/折叠；不要直接改 worker-attention.jsonl。它不授予通信或派活权限。",
    `node ${join(extensionDir, 'worker-attention-cli.mjs')} list --workers-dir ${workersDir}`,
    `node ${join(extensionDir, 'worker-attention-cli.mjs')} set --workers-dir ${workersDir} --worker 员工 --manager 负责人 --attention auto`,
    "manager=user 表示直属用户；attention=follow/mute/collapse 分别为关注/不关注/折叠，auto恢复按上下级的默认值。员工的下属默认不提醒用户；有招募授权的负责人招人后应登记直属关系，不要自行提升用户关注等级。",
    "",
    "### 协作流程",
    "",
    "用户在手机或桌面聊天中要启动或停止协作流程时，员工可直接用本机工具。先用 list 找模板，runs 找运行；完整参数按需查看：",
    `node ${quoteShell(join(extensionDir,"flow-cli.mjs").replaceAll("\\","/"))} help`,
    "",
    "### 全局任务看板",
    "",
    "整个工厂共用一套任务看板，project 只是筛选字段。人类可见 status 是自由文本（TODO、设计中、待验收等），无需预先注册。",
    "你可以使用 factory_task_list / factory_task_get 查询任务，使用 factory_task_update 更新自己的进度、状态和上下文，使用 factory_task_split 拆分子任务。",
    "不要直接修改 factory-tasks.jsonl；给其他员工指派或执行任务时仍需 work:assign 权限，并使用 factory_task_assign / factory_task_run。",
    "执行状态由系统单独记录；不要因为 job 结束就机械地覆盖业务状态，应根据真实阶段选择“待验收”“完成”等状态。",
    "",
    "### 当前设备的连接器",
    "",
    "用统一 CLI 查已启用的第三方工具及动作。凭据由本设备操作员通过原生 CLI 管理，不写入清单或对话。",
    "node " + connectorCli + " list --workers-dir " + connectorDir,
    "node " + connectorCli + " run --workers-dir " + connectorDir + " --id 连接器ID --action 动作ID",
    "有参数时用 --json 传对象；新增用 propose 提交清单，本机审核后只启用该版本。不要向其他员工发送凭据。",
    "",
    "### 外包 / 白纸 subagent",
    "",
    "如果需要把一个明确的小任务交给无记忆外包 agent，可以直接调用外包 CLI；不要绕主 agent，也不要直接改 outsource-runs 文件。",
    "外包 agent 不继承你的上下文，请在任务里写清背景、文件路径和验收标准。",
    "",
    "查看外包 profile：",
    `node ${join(extensionDir, "outsource-cli.mjs")} profiles --workers-dir ${workersDir}`,
    "",
    "派外包并等待结果：",
    `node ${join(extensionDir, "outsource-cli.mjs")} run --workers-dir ${workersDir} --from ${quoteShell(workerId)} --profile whitepaper-a --project 项目名 --task "任务内容" --wait`,
    "",
    "大任务建议先写入临时文件再派发：",
    `node ${join(extensionDir, "outsource-cli.mjs")} run --workers-dir ${workersDir} --from ${quoteShell(workerId)} --profile whitepaper-a --project 项目名 --task-file /tmp/outsource-task.md --wait`,
    "",
    "### 留言不是派活",
    "",
    "消息只写入对方 inbox；派活会写入 worker-task request，并由 Pi 主进程在 work:assign 授权通过后唤起目标员工执行。",
    "派活完成后系统会把结果作为 task_result 消息回给派活来源；普通消息中的任务仍需你执行后主动回复。",
  ].join("\n");
}
