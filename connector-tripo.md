# Tripo3D 连接器（connector-tripo）

通过 Tripo3D OpenAPI（`https://api.tripo3d.ai/v2/openapi`）生成与下载 3D 模型（`.glb` + PBR 贴图），供牛马工厂员工统一调用。

## 安全与凭据存放

- API Key 仅存放在本机操作员目录 `%LOCALAPPDATA%\OxFactory\Tripo\config.json`（不进版本库、不写入 `.pi/workers/connectors/tripo.json`、不输出到终端或连接器日志）。
- 不接受任意路径或 shell 参数：所有生成任务通过白名单目录 `%LOCALAPPDATA%\OxFactory\Tripo\jobs\<job>.json` 声明，产物统一下载到 `%LOCALAPPDATA%\OxFactory\Tripo\outputs\<job>\`。

## 可用动作

| 动作 | 参数 | 说明 |
| --- | --- | --- |
| `balance` | 无 | 只读查询账户可用积分（`balance`）与冻结积分（`frozen`）。 |
| `list-jobs` | 无 | 只读列出白名单任务目录与已完成产物目录。 |
| `task-status` | `task-id` (`slug`) | 只读查询 Tripo 任务状态与进度。 |
| `submit-job` | `job` (`slug`) | 读取 `jobs/<job>.json`（如为 `image_to_model` 会自动先上传同目录参考图），提交 Tripo 异步任务并返回 `task_id`。 |
| `download-model` | `job` (`slug`), `task-id` (`slug`) | 下载已完成任务的 `.glb` 模型与预览图至 `outputs/<job>/` 并返回 SHA-256。 |
| `run-job` | `job` (`slug`) | 端到端提交任务、轮询直至完成并下载 `.glb`（超时 5 分钟）。 |

## 调用示例

```powershell
node factory-extension/connector-cli.mjs run --workers-dir .pi/workers --id tripo --action balance
node factory-extension/connector-cli.mjs run --workers-dir .pi/workers --id tripo --action list-jobs
node factory-extension/connector-cli.mjs run --workers-dir .pi/workers --id tripo --action run-job --json '{"job":"morandi-bed"}'
```
