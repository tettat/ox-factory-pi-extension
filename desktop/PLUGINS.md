# 本机工具和插件（alpha.12）

**工具**是单项接口。**插件**把这些工具编成可重复执行的流程，也能贡献页面。员工可以直接调用工具，不必先写插件。接口列表以正在运行的桌面版本为准。

桌面按钮不是业务操作的唯一入口。新增工厂业务动作时，把接口同时提供给已接入的员工，并测试员工通道实际能执行，而不只是能列出工具名。协作流程的 `flows.start` 和 `flows.stop` 就与桌面共用同一套调度、回执和运行记录；从手机聊天交代员工不需要额外桌面确认。

## 调用

运行中的员工默认只需要知道设备连接器入口；桌面能力列表在主动查询时返回。文件预览新增 `kind:"pdf"`，文档由文件标签内的隔离阅读器显示。PDF 内容并非默认的插件输入；打开 PDF 不等于授权插件读取、编辑或发送文件。

工厂的设备连接器和桌面员工 CLI 使用同一个员工通道，不使用操作员通道。可以运行
`node scripts/factory-connector-manifest.cjs "<安装目录>/resources/desktop-tools/cli.cjs"`
生成可审查清单，再经工厂的 `connector-cli propose` 提交；由本机操作员自行核对版本并启用。
此适配器只提供 `state`、`window`、`capabilities`、`open-page`；
其中 `open-page` 支持 workbench、usage、settings、plugins 和 providers。它不是把所有桌面工具直接授予所有员工。

在 Windows 的同一用户下先打开一次桌面客户端，让核心运行。在源码目录使用：

```powershell
node scripts/desktop-tools.cjs list
node scripts/desktop-tools.cjs call ui.state
node scripts/desktop-tools.cjs call plugins.propose --file proposal.json
```

绿色版/安装版对应入口是程序旁的 `resources/desktop-tools/cli.cjs`。请求是 UTF-8 JSON；有私有文本时用文件而不是命令行。CLI 不会自行启动服务，更不在公网开端口。Windows 用户隔离不是同一个 Windows 账号内部敌对程序的隔离。用户确认框只来自原生宿主。

## 最小插件

工厂标签和系统应用的统一入口是 `links.open`。例如固定动作 `{"tool":"links.open","input":{"target":{"$arg":"target"}}}`，manifest 的 capabilities 只需包含 `"links.open"`。默认跟随用户分别为网页/文件保存的偏好；一个本地文件链接只授权那个文件，不会授权同目录的其他文件。插件调用系统应用须用户确认。仅支持已批准的普通本地路径和公开 HTTPS 地址；请求打开本机或局域网 HTTP(S) 地址另需用户确认，不接受命令行、UNC、快捷方式、可执行文件启动或脚本 URL。打开设置只能由用户自己修改。

- `links.open {target,rootId?,basePath?,destination?}` → `{opened:"browser"|"files"|"system"}`。相对链接在已选目录内解析；缺少/过期授权则由用户选择目录。内置文件页收到已经核验的 `files.reveal` 事件；不要再递归打开链接。
- `files.scope {rootId}` 检查目录授权是否仍有效；`files.preview {rootId,path}` 返回安全 Markdown/文本、受限同源栅格图片或仅元信息；不是任意磁盘 URL 服务。具体文件/目录句柄只存在于当前桌面核心，核心重启会失效。交互用户可另行保存本地磁盘（含可移动盘）只读许可，插件和员工不能继承或更改它。
- `usage.read {date?,days?,workerLimit?}` 返回本机统计及独立的 reportState/trendState。单位是原始 **token 个数**：缓存是输入的子集，总计 = 输入 + 输出。日期取本机时区，趋势截至今天。冷读可能先返回 loading；有缓存立即返回，后台补齐时发 `usage.changed {date,days}`，不必轮询。
- 展示员工列表时传 `workerLimit: 1..100`；`factory.workers` 只带这几行，并返回 `workersCount/workersNext`。用 `usage.workers {date?,limit?,cursor?}` 按同一报告快照取后续页，不重扫历史。快照已换时旧 cursor 返回 conflict，从第一页重新读。不传 workerLimit 的已有调用仍返回原有列表。

把以下内容作为 `proposal.json` 提交，或将其中的 manifest 对象保存为 `%APPDATA%/OxFactoryDesktopPreview/plugins/open-usage/plugin.json`：

```json
{"manifest":{"schemaVersion":1,"id":"open-usage","name":"用量快捷入口","capabilities":["ui.control"],"commands":{"open":[{"tool":"ui.tab.open","input":{"kind":"usage"}}]},"contributes":{"pages":[{"id":"home","title":"本机用量","actions":[{"id":"open","title":"打开用量"}]}],"sidebar":[{"id":"usage","title":"本机用量","page":"home"}]}}}
```

在插件列表启用，再执行对应动作。更新已有提案时附上 `expectedRevision`（取自插件列表）。无权限纯展示插件可直接加载；新增权限或改变流程后暂停，须重新批准。停止后该插件不能再运行。监视器热载入完整有效文件；写入中或不合法的文件不会被执行。无需重启工厂。

- `ui.state`、`ui.tab.*` 与 `window.*` 操作实际打开的客户端；切换或关闭标签不等于删除历史。没有窗口就不会假装操作成功。
- `ui.tab.open {kind:"projects"|"connectors"}` 打开对应的原生标签。`projects.list {}` 返回项目摘要；`projects.get {id}` 返回文档索引、成员职责、待办和进展，读取内容须具有 `projects.read` 能力。文档点击走 `links.open`，列出索引不授予文件读取权限。`connectors.list {}` 只返回本设备的公开目录、动作说明和配置指引。
- `projects.get` 的 `project.home` 描述该项目的照片、横幅和布局，不传输图像内容。`projects.photos.edit {id,sourceId,revision,photoId,action,x?,y?}`（`projects.decorate`）操作已有照片；`move` 的 x/y 为 0..1，另有 `cover`、`uncover`、`remove`。非页面操作需经用户确认。遇到 `projectHomeConflict` 后重读，不重放旧编辑。新照片只能由本机用户在主页选取；不提供任意文件路径/外部 URL 导入工具。
- `providers.*`、`models.resolve`、`sessions.*`、`employees.*`、`usage.read` 只提供列出的投影；不提供原始内部记录、凭据或操作系统命令。
- 读取 `providers.models {id:"codex"}` 查看本机账号的可选模型、各自的 `effortLevels` 和 `defaultEffort`。新建时可传 `effort`；`sessions.configure {id,model?,effort?}` 修改同一 Codex 会话后续轮次，传 null 恢复默认，不会发消息或切换原生线程。
- `callAI` 使用本地适配器，参数为 `{operationId,prompt,providerId?,model?,purpose?}`。不会在加载插件时自动调用；一次真实调用可能消耗模型额度。`ai.result` 按 operationId 查看同一调用者的结果。重复点击/断线重试务必沿用相同编号。同一参数未知是否送达时不改号重发。
- `files.*` 在用户手选的只读目录内工作；公网网页与用户打开的本机/局域网服务相互隔离。本地标签固定到选中的来源，两者都不带桌面 preload，也不能调用工厂工具。
- 声明式贡献点：`sidebar`、`pages`、`shortcuts`（Ctrl+Shift+字母/数字并避开保留键）、`message`（安全前后缀）。按顺序调用已登记工具，支持 `{"$arg":"字段"}` / `{"$result":"字段"}` 取参数或上一步结果。不能注入 HTML、任意脚本或跨越用户授予的权限。
- 插件内置网页视图：`contributes.pages[]` 除静态 Markdown（`text`）外，可选声明 `url`（受控本机/私有局域网 HTTP(S) 服务地址，如 `http://127.0.0.1:18790/`）或 `entry`（插件目录内相对静态 HTML 路径，如 `newspaper.html` / `ui/index.html`，二者互斥）。含网页视图的插件在启用时须经本机用户一次性确认来源，变更来源后须重新批准；打开后在无桌面核心权限的隔离 `WebContentsView` 中直接渲染（固定来源隔离、支持手机端镜像），页面内点击外部 `https://` 链接会在内置公开浏览器标签打开。
- 默认不安装插件。模型和设备连接器目录仍是平台工具（`providers.list`、`connectors.list`），不需要安装示例；用户自己创建的插件保留。

## 写一个文件页助手

[文件小助手示例](examples/file-reader/plugin.json) 是一个可复制的清单，不是预装插件。安装包中的副本在 `resources/plugin-examples/file-reader/plugin.json`。用编辑器或员工会话改好清单，把它包成 `{"manifest": …}` 后交给上面的 `plugins.propose`；在客户端「插件」核对能力并启用即可，无须重启。

- `contributes.fileActions` 声明文件预览中的动作（如「总结这个文件」）。只要有已启用且匹配的动作，文件页才显示悬浮入口。不浏览目录、不悬浮发送内容。
- 文件 AI 动作需要 `files.selectedText` 和 `ai.run` 两项授权，命令由一步 `files.askAI` 构成，`instruction` 是插件的固定提示。它只接受操作员点击时正在打开的文本文档；不会收到绝对路径、同目录其他文件或任何聊天记录。授权变化后必须重新确认。
- 在清单的 `settings` 中声明 `{"id":"assistant","type":"model","title":"文件解读模型"}`，动作通过 `modelSetting:"assistant"` 使用该设置；可为不同插件选不同本机适配器/模型，留空则跟随会话默认。模型是否通过云处理、是否计费取决于选择的提供方。
- 一次 AI 请求最多取正在看的文件**开头 12,000 个 UTF-16 单元**，超出会明确标为节选。阅读器本身可从磁盘继续翻页，不要求把整份文件塞进模型。按同一个操作编号重试不会重复发起调用，撤销、切换文档或文件变化后旧动作不再有效。
- 图像查看、`files.computer`（此电脑）、`files.openDrive` 和 `files.openLocation` 的本机操作员许可与插件分开。插件不得借悬浮入口打开终端、继承整个磁盘授权或执行命令。
