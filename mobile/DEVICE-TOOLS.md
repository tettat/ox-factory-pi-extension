# 手机日历工具接入（首批 Codex / Android 已发布）

Android code23 已发布。当前真实 Codex CLI → 现用家中 HTTP Hub → USB 手机原生日历后台整链路已通过；CF后端已部署，CF真机配对/蜂窝验收仍未通过。只有明确授权的员工可以调用，不是全部员工/后端自动获得工具。最新范围和命令见 `DEVICE-TOOLS-INTEGRATION.md`。

## 接入边界

- 手机通过原有配对登录；所有 `/api/device-tools/*` 复用会话、Origin 和 CSRF 检查，只有 owner 可配置。
- 手机默认关闭；本机明确选定电脑、日历、读取/新增权限。Android 系统权限与应用内授权必须同时满足。
- PC 使用原有 Connector bearer 调用 `/connector/device-tools/*`，服务端核对同一所有者和手机明确允许的电脑 ID，不按名字匹配。
- 设备 ID 由 Hub 按已认证会话生成。不同 Hub 的来源身份/授权不互相借用；新会话不继承旧授权。
- Android 可见通知提供关闭入口；不做无提示后台复活、无障碍点击、boot 自动启动或系统强停后在线承诺。

## 手机接口

`POST register {name}` → 服务端绑定的手机 `device.id`。

`GET status` → 当前手机及可选已配对电脑。

`POST config {enabled,allowRead,allowWrite,allowedDeviceIds}` → 显式授权（手机本地另外限制 calendarIds）。

`POST sync {results,availableActions,accepting}` → 最多两条命令、回执 ACK、建议轮询间隔。空闲 20 秒，拿到命令后 2 秒；Android 网络失败退避。

`POST authorize {operationId,deliveryToken,digest}` → 每次本地执行前再次校验撤权和期限。

## PC 接口与工具 hook

`POST list {}`、`POST call {operationId,deviceId,action,body,createdAt}`、`POST result {operationId}`、`POST ack {operationId}`，路径前缀 `/connector/device-tools/`。

- `calendar.list {}`：只返回手机选择的日历，不返回账户邮箱。
- `calendar.events {start,end,calendarIds?,limit?}`：最多 31 天、100 条；返回 `truncated`，按本地授权过滤。
- `calendar.create {calendarId,title,start,end,timeZone,allDay?,description?,location?,reminderMinutes?}`：系统 CalendarProvider 原生插入，不模拟 UI。毫秒时间；全天日程用 UTC 零点，结束日期为排他值。

`device-tools-registry.mjs` 提供 `registerPhoneTools(pi, host)`，但不自行绕过员工工具权限。推荐使用 `device-tools-host.mjs` 的 `createPhoneToolHost`，由实际调度器注入当前调用的 job / worker / 已送达插话 IDs 与员工授权检查。它把权限、来源和连接作为一次调用的快照解析，拒绝已结束 job、其他员工 job 或混合来源插话；不按员工名查找“最新 job”。底层旧 hook 也支持显式注入：

1. `authorize({tool,context,params})`：实际员工工具授权检查（默认拒绝）。
2. `sourceForContext(context)`：从当前真实用户请求/会话元数据读取来源，不能从模型参数或消息正文推断。
3. `connectionForSource(sourceDevice,context)`：按可信 Hub origin 查找本机现有 Connector 配置；禁止取消息中的任意 URL 再附上其他 Hub 的凭据。

注册 `factory_phone_list`、`factory_phone_calendar`、`factory_phone_result`、`factory_phone_ack`。默认使用可信来源手机，无来源则要求明确 `deviceId`；不会选择列表第一台同名手机。CLI 仅是本地连接适配入口，不替代工厂的员工工具授权。

## PC 来源接线与剩余接入

Hub 在 `talk.send` / `task.assign` 的 Connector 命令外层附加服务端派生的：

```json
{"sourceDevice":{"kind":"android","deviceId":"phone_...","name":"手机名称","hubOrigin":"https://paired-hub.example"}}
```

隔离副本中的 `mobile/factory-adapter.mjs` 已核对来源与该 Connector 固定 Hub 相同，经 `factory-extension/web-talk.mjs` / `task-requests.mjs` 的独立受信参数持久化，再由 `index.ts` / `jobs.mjs` 保存在实际 job；普通请求 body 的 `sourceDevice` 不会取得这一身份。原来源参与去重，重试不能换手机。

`loadPcConnectorForSource` 按精确 Hub origin 解析本机已有 CF / Netlify / LAN Connector，不改变 PC 当前选中的入口、不注册新设备、不借用其他 Hub 的凭据。家中 HTTP 必须在原配置中显式允许该 LAN origin。自定义已配对配置可由本机管理员在 `.pi/phone-tool-connectors.json` 以 `{version:1,connectorConfigs:["本机配置路径"]}` 注册；模型不能指定路径。相同 origin 存在冲突身份则拒绝，不猜测。

生产已接入 Codex CLI：运行时线程准确对应唯一健康任务，通过 `device-tools-access.mjs` 本地用户/管理员授权。旧调度器保留请求来源时可按精确 jobId 关联，因此不需重启 Pi。`factory_phone_*` 原生注册 hook 仍留给其他后端，不能声称它们已被加载。CLI 不再是无本地权限检查的裸 Connector 适配器。

## 去重、容量和清理

- 原 `operationId` / `createdAt` 必须跨重试保持不变；Hub 与手机均校验规范化摘要。2 分钟截止；过期不会联网恢复后突然新增日程。
- Android 私有 AtomicFile 在插入前记录占位；若在提交与回执间崩溃，返回不确定，不盲目第二次插入。
- 只有 `done` 且 `result.ok=true` 代表成功；`mayHaveExecuted` 不可改 ID 猜测重试。
- 回执 ACK 或 2 分钟期限释放日历内容，Hub 支持无 HTTP 的 alarm/Node 定时清理；去重摘要保留 7 天。
- 单回执 240,000 字符，聚合预留 2,000,000 字符；未完成、返回数据和队列均有上限。Android 读取正文另有 200,000 字符上限。
- 未注册任何修改/删除原有日程的工具。

## 验证范围

最新 USB / 生产 / 发布证据见 `DEVICE-TOOLS-INTEGRATION.md` 和 Android 项目 `release/CALENDAR-CODE23-AGENT-USB-QA-20261103.json`。测试只新增并清理自己标识的合成日程，不改原有日程；操作 ID/回执带真实员工任务边界。未经实际验证的 CF 真机配对、蜂窝链路、其他后端和长期后台行为均不算已交付。
