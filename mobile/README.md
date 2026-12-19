# 牛马工厂 · 随身工作台（PWA）

## 当前版本与真实性边界

**2026-11-01：新增独立局域网入口。** 家中电脑可同时连接 LAN / Cloudflare / Netlify，手机通过三个独立入口选择线路。LAN 提供 HTTPS Hub、已有 PWA、浏览器/桌面中继和公开证书安装向导，不降低现有认证或修改旧服务。首次需在手机安装自己的本地证书；Windows 入站防火墙和真机 Wi-Fi 连通须单独验证。安装/安全/常驻边界见 [局域网部署](deploy/LAN.md)。

**2026-10-28：新增 Cloudflare 独立部署入口。** PWA 静态资源、Durable Object Hub、浏览器/桌面中继均可部署到同一个 Workers 域名；本机采用独立 Connector/agent 状态，不覆盖 Netlify、不重启工厂。构建、首次密钥、常驻运行与验收边界见 [Cloudflare 部署](deploy/CLOUDFLARE.md)。以下旧版本记录保留为历史，不代表旧平台当前在线状态。

**2026-09-27：手机前端 v0.4.0 已发布，新增与电脑同源的项目空间。** 原 Netlify 站点继续托管 PWA、Functions Hub 和 Blobs，密码/设备身份不变。本轮仅更新 Mobile Connector 既有计划任务，PID 47100；13:05 doctor.ready=true，未重启原工厂或员工。项目摘要随目录同步，详情按需读取；支持项目任务/动态/资料，以及预填项目的新建任务、准备派活。项目实体本身仍只读，不新建另一套项目库。Interactive 任务的注销/开机限制、真机验收边界不变。证据见 [STATUS.md](STATUS.md)，操作见 [FRONTEND.md](FRONTEND.md)。

### v0.4.0 手机前端

新增独立项目目录和四面板详情，复用电脑项目实体；此前默认按最近消息排序、Token 用量/趋势/排行、紧凑聊天和专注阅读、初始 20 条消息与长文按需展开、会话内存缓存、跨页面后台发送和可追踪发送记录。复用电脑端已有 `/api/workers` 与 Token 只读接口，**未改动工厂核心**。冷读取仍受现有轮询/日志读取影响，本轮没有宣称解决全部加载延迟。此前总览、收藏筛选、独立草稿、任务看板、附件、主题字号、诊断和权限管理均保留。完整说明见 [FRONTEND.md](FRONTEND.md)。

已有：一次性配对；设备/员工目录；对话、排队/插话、派活；工厂任务看板创建和版本检查更新；状态、最终结果、站内信；对话图片上传和受控预览；请求幂等和不确定回执；断线恢复；手机角色/设备范围、撤销；可选 Web Push；PWA 公共壳离线缓存。

图片上传：新版 Hub/PWA 与 Connector 配套更新后，单张上限 **50 MiB（52,428,800 字节）**，保留原图、不自动压缩，每条最多 6 张。大图分片传输并显示进度，切换应用内页面不影响发送；旧 Connector 不声明大图能力时保留原限制。详见 [图片传输](IMAGES.md)。

不包含：任意文件浏览、工作区切换、任意上传下载、YOLO 设置、直接遥控 Codex app-server。派活回执不代表任务完成；新增看板任务不自动执行。

## 拓扑与 transport 边界

手机（Android / PWA）仍连接已配对的 Hub。电脑上的 Connector 优先发现并核验本机统一员工内核，直接读取员工目录；没有可用内核时才兼容旧 Web。发消息、插话和附件沿用同一份持久化队列与回执，不向两个服务重复投递。无需修改手机地址或重新配对。`doctor` 的 `factorySource` 是此刻探测的来源；`connectorRuntime.health.factorySource` 是运行中的 Connector 实际读取的目录来源。

现支持 [Cloudflare Workers + Durable Objects](deploy/CLOUDFLARE.md) 和此前的 [Netlify Functions + 持久 Blobs](deploy/NETLIFY-HUB.md)，两者 Hub 均不监听本机端口。下图与 [NETLIFY.md](NETLIFY.md) 的签名代理部分保留为独立 VPS 部署方案，不代表当前正在使用旧服务器。

```text
手机 PWA ── HTTPS / HttpOnly Cookie ── 旧服务器上的 Caddy
                                          │ loopback HTTP
                                      独立 Mobile Hub
                                          ↑ HTTPS 出站轮询 / 每设备凭证
工厂电脑：独立 Connector ── 工厂官方消息、任务和附件模块 + 本机员工目录
                              ↓
                     统一员工内核执行并回传（兼容旧部署）
```

- SSH 用来验证主机、盘点和部署维护；运行时使用旧服务器中转 HTTPS，不让手机直接登录电脑 SSH。
- 工厂不依赖 SSH/Tailscale；替换 Hub 的 HTTPS 可达地址/传输适配不改变工厂任务和权限模型。
- 默认电脑只出站，无须公网端口或反向 SSH 隧道；若未来改为 SSH 隧道，只转发**鉴权后的 Mobile Hub**到远端 loopback，不转发裸 Web 8787 或 app-server。
- Tailscale 可作为私有网络 transport 备选，不使用 Funnel；当前 Netlify 方案不需要手机 VPN。

## 1. 本机开发 / 管理员手工验收

Node.js 22.12.0+。从工作区根目录运行：

```powershell
npm ci --ignore-scripts --prefix mobile
node mobile/cli.mjs init --state .pi/mobile --actor 用户 --name 主工厂 --origin http://127.0.0.1:8791 --allow-loopback-http true
```

`init` 不覆盖已有配置；本机 `.pi/mobile` 若已初始化，不要再次初始化。所有新运行数据与旧工厂数据分离。

**以下是运行环境明确允许启动新服务之后的手工验收命令，不是当前策略拒绝的替代执行路径，也不是常驻方案。** 此前主控在独立获准的受控会话中启动成功，但 23:29 复核进程已不存在，具体退出原因尚未核实。本 agent 不改换启动器绕过拒绝。允许临时手工验收时，可分别以前台方式运行：

```powershell
node mobile/cli.mjs hub --state .pi/mobile
node mobile/cli.mjs connector --state .pi/mobile
```

另一个终端生成 10 分钟有效的一次性链接：

```powershell
node mobile/cli.mjs pairing --state .pi/mobile --role owner --output .pi/mobile/new-pairing.json
node mobile/cli.mjs doctor --state .pi/mobile
```

打开私有 `new-pairing.json` 中的 URL 即可配对。不要把该文件发到群聊或上传发布。`localhost` 链接只能在本机用，**不能拿给异地手机测试**。

### 只读运行诊断

`doctor` 保留 `hubReachable` / `factoryReachable` 字段，新增进程锁与 Connector 最近成功同步心跳检查。`ready=true` / 退出码 0 需要当前配置对应的服务均通过；未知／失联返回 2，配置无效返回 1。两个 HTTP 端点都可达但 Connector 已退出，不再误报成功。它不写文件、不清理旧锁、不启动／停止服务，也不发送凭证或业务命令。

`connectorRuntime.health` 使用本地 `connector/health.json`，由**新版 Connector 下次获准启动时**生成。旧版没有此文件会报告 `not-recorded`，不自动重启补齐；心跳超过 60 秒、锁无存活 PID、配置／PID 不匹配均不确认健康。局部 `ready` 不是公网／手机端到端验收。

## 2. 旧服务器部署（主机核实后）

### 部署前必须过的门

1. 云控制台核实旧公网 IP 仍属于用户且实例在运行；通过控制台获得 ED25519 host-key 指纹，与 SSH 实际返回匹配。指纹冲突时不覆盖 known_hosts、不发送旧密码/私钥。
2. 使用 `deploy/server-inventory.sh` 只读检查端口及旧服务；保留 Codex Connect 和已有 broker。不要先卸载/停止旧服务腾端口。
3. 确认一个能签发有效 HTTPS 证书的域名指向此服务器。独立域名根路径部署，不把 PWA 放进某个子目录。不依赖忽略证书错误，不暴露 HTTP 登录入口。
4. 选择新目录 `/opt/ox-mobile/releases/<版本>`、新状态目录 `/var/lib/ox-mobile`、新账号/单元 `ox-mobile` / `ox-mobile-hub`。模板假设 `/usr/bin/node`，以服务器真实路径核对。

### 打包与安装

```powershell
node mobile/release.mjs output/mobile-release-v01
Compress-Archive -LiteralPath output/mobile-release-v01/mobile,output/mobile-release-v01/factory-extension,output/mobile-release-v01/MANIFEST.json -DestinationPath output/mobile-release-v01.zip
```

发布包只收集明确的代码/静态资源及依赖闭包，附 SHA-256 manifest；不含 `.pi`、密码、历史对话、Cookie、push 私钥或 `node_modules`。文件完整性校验通过后再部署到**已验证的主机**。

在新发布目录安装依赖，然后以新服务用户初始化远端 Hub（下面的域名必须替换）：

```sh
npm ci --ignore-scripts --prefix mobile
node mobile/cli.mjs hub-init --state /var/lib/ox-mobile --origin https://factory.example.com --port 8791 --name 主工厂
node mobile/cli.mjs push-init --state /var/lib/ox-mobile --subject https://factory.example.com
```

这会生成 `connector-bootstrap.json`（设备秘密）、`management.json`（所有者恢复秘密）和一次性配对文件。目录设 0700、文件 0600；Windows 端另用用户 ACL 保护，POSIX mode 不等于 Windows ACL。

- `deploy/ox-mobile-hub.service` 仅启动新 Hub；不触碰旧 Pi/Web/Codex。
- `deploy/Caddyfile.example` 是独立站点块，先合并审查、`caddy validate` 再安全 reload；若 80/443 已有 nginx/Caddy，复用其站点配置，不盲目启第二个代理。
- Caddy 自动 HTTPS 与反向代理按[官方部署文档](https://caddyserver.com/docs/running)、[反向代理文档](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)配置。仅公网 HTTPS 443（证书流程需要时开放 80）；8791 始终 loopback，8787/app-server 不得公开。
- `/management/*` 不由公网代理转发；在服务器内执行 `pairing`，CLI 使用 loopback + 严格 Host + 独立管理秘密创建链接。

### 接通工厂电脑

通过已验证 SSH 的文件传输将 `connector-bootstrap.json` 保存到这台电脑的私有目录；不要打印秘密或放进命令行参数。

```powershell
node mobile/cli.mjs connector-import --state .pi/mobile-remote --bootstrap-file .pi/mobile-remote/connector-bootstrap.json --actor 用户 --workers .pi/workers
node mobile/cli.mjs connector --state .pi/mobile-remote
node mobile/cli.mjs doctor --state .pi/mobile-remote
```

不要改写本机已有 `.pi/mobile` 的测试身份。`--actor 用户` 是用户明确授权的远程人类身份绑定，并非授予任何员工管理员权限。原工厂 `message:send` / `work:assign` 仍逐操作复查。

后续其他电脑：手机设置 → 生成设备接入码 → 目标电脑保存到私有文件后执行：

```powershell
node mobile/cli.mjs enroll --state .pi/mobile-remote --hub https://factory.example.com --code-file .pi/private-enrollment.txt --actor 用户 --name 第二台工厂
```

每台电脑独立凭证；不能靠传入 deviceId 冒充另一台。长期 Connector 由主控在核验运行许可后采用正式管理方式启动，具体见 [Windows 常驻部署交接](deploy/WINDOWS-SERVICE.md)。方案尚未安装／验收，不注册到旧 Pi 进程；不要为上线新版本重启员工。

## 手机关键流程与验收清单

1. 服务器生成新配对链接，用手机**蜂窝网络**打开；配对后 URL 清除 code，刷新仍登录；同一码第二次使用失败。
2. iPhone Safari 分享 → 添加到主屏幕；Android 浏览器安装应用。查看所有获授权设备，切换设备查看员工；离线设备明确标注快照。
3. 经用户确认的测试员工：发送短对话 → 原工厂收到一次 → 员工回复 → 手机收到结果；再派一个小任务，核对原 task request、job 和返回结果。
4. 粘贴/选择图片 → 工厂原附件 → 手机预览；未知附件与跨员工附件访问应拒绝。
5. 看板新建、更新；其他终端先更新后，手机旧版本保存必须提示冲突，不能覆盖。
6. 断网提交禁止；提交后断网要显示“待确认”，恢复后查询/重试**同一请求 ID**，不能创建重复派活。
7. 只读手机不能写；限定设备手机不能看其他设备；撤销手机/设备后失效，包括撤销者发出但尚未使用的接入码。
8. 已完成任务关闭页面测试 Web Push；通知只作提示，不承诺准时送达。iOS 16.4+ 需主屏幕 Web App，详见 [WebKit 官方说明](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)。推送在当前实现中支持 Apple/FCM/Firefox 的端点；不支持的浏览器可继续前台查看。

**上面真实手机/真实员工/真实服务器步骤当前待验收。** `mobile.test.mjs` 的工厂执行使用临时目录，不会派活给真实员工；浏览器 QA 用带“模拟”标识的网络 fixture，不冒充真实运行结果。

## 离线、通知和重连

- Service Worker 只缓存公开页面壳，不缓存 API、图片或任务正文。目录缓存默认关，可在设置中主动开启。
- 输入草稿和待确认命令只暂存在本标签页 sessionStorage；退出登录清除。手机丢失可在其他 owner 手机撤销凭证。
- 写操作 120 秒有效，客户端提交时间最多偏差 10 分钟。离线不排队；已送达但未确认可能有副作用，需查看原工厂记录。
- Connector 出站轮询，指数退避至 30 秒；结果 outbox 落盘，收回执后才删除。命令本地 ledger 防重；不能证明幂等的崩溃窗口返回“需确认”，不盲重跑。
- Web Push 队列有期限、重试上限、去重、凭证/设备权限复查和过期订阅清除；只发通用提示。重新打开后从工厂快照补齐事实。

## 测试、回滚与迁移

```powershell
npm test --prefix mobile
node --test hub/relay-preflight.test.mjs hub/hub-server.test.mjs factory-extension/test/codex-compaction-events.test.mjs
Push-Location factory-extension
node validate-tools.mjs
Pop-Location
```

- 更新用新 release 目录，备份移动端状态后仅切换新 Hub/Connector；旧工厂及 Codex Connect 不迁移、不删除。
- 回滚只停止新增 Hub/Connector、切回前版 release；已进入工厂的任务仍由工厂正常完成，不撤销/重派。
- 本机/VPS 版本使用单进程 JSON 状态存储，不支持多个进程并发写；**当前 Netlify 版本使用站点 Blobs 的强一致读取与条件写入（CAS）**，不要把本机状态文件覆盖到线上或重复 provision。
- 文件备份包含访问凭证等敏感信息，必须加密存储，不得把运行目录混入代码发布包。


## 可信设备调用（2026-10-07，本地开发版本）

- 不需要重新配对手机，也不要覆盖已有 Connector 身份。两台工厂必须在同一 Hub 且属于同一 ownerPrincipalId；不同 owner 默认拒绝，不自动合并身份。
- 手机所有者在“连接与偏好 → 可信工厂设备”分别设置 A→B、B→A。只读允许 worker.detail/job.detail；操作增加 talk.send/task.assign；撤销只需将该方向 actions 置空。
- Hub 新增 POST /api/device-trusts（所有者+Origin+CSRF）；GET 返回当前身份有权管理的信任关系。设备凭据使用 POST /connector/directory、/connector/peer-command、/connector/peer-result，不借用手机 Cookie。
- 员工目录只下发本设备及明确授权 worker.detail 的目标；已有手机会话与手机访问范围不变。调用使用源设备身份，不允许浏览器指定 principalId、actor、任意目标 URL 或 shell 命令。
- 目标 Connector 沿用原命令租约、authorize、幂等收据与本机 grants；目标员工 message:send/work:assign 权限仍必须通过。撤销会阻止未送达操作，已接收的员工任务不强行停止。
- 本机工厂新增 POST /api/device-peer/command、GET /api/device-peer/result/:id，复用私有 Connector 配置。跨设备员工详情提供读取对话/结果、文本对话和派活；当前不支持跨设备附件、磁盘挂载、任意终端命令或员工自动互派。
- 目标回执 done 代表转发操作完成（可能仅已接受员工请求），不等于员工任务完成。网络超时不要重发新 ID，先用原 ID 查询；Hub 两分钟命令期限保持不变。
- 发布顺序：先新 Hub（保留现有站点 Blobs 状态，禁止重复 provision），再本机 web 路由；目标 Connector 无需为此次协议扩展重启。已有 Connector 下次安全启动即可读取新目录缓存代码。用现有维护窗口仅更新 web，不停止 Pi/Codex。
- 发布产物 output/mobile-device-peers-20261007 不包含状态或凭据。本版本未在两台真实设备上完成验收；本地双设备模拟、撤销与幂等测试见 device-trust.test.mjs。

## 手机远程桌面

手机版新增 **电脑 → 远程桌面**，使用现有 Hub 认证控制本机正常桌面。
独立启用、不影响原工厂或 Chrome；部署、授权、撤销与限制见 [DESKTOP.md](DESKTOP.md)。
