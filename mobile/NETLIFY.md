# Netlify 手机入口

## 当前生产选择：Functions + 持久 Blobs

2026-09-23 起，用户已有站点直接托管 Hub，状态放在 site-wide Blobs，不依赖函数进程内存或临时文件系统。详细发布、授权边界、限制与本机常驻交接见 [deploy/NETLIFY-HUB.md](deploy/NETLIFY-HUB.md)。固定密码仅存服务端 scrypt 校验值；Cookie/CSRF/原工厂授权继续生效。不是把 8787 或 Codex app-server 暴露到公网。

**以下是保留的独立 VPS Hub / Netlify 签名代理方案，目前没有启用。** 不要把其中配对方式、SSH 前置条件或静态部署步骤套到当前已配置的云端状态上，也不要重新 init 覆盖设备身份。

目标：手机只访问 Netlify HTTPS 站点。`/api/*` 由 Netlify **签名代理**到独立 Hub；工厂电脑 Connector 仍直接出站连接 Hub。该方案要求外部持久 Hub，不把 JSON 文件型 Hub 直接塞进无状态函数。

## 登录与跨域

- 登录继续使用 Hub 生成的 256-bit、一次性、10 分钟有效配对码；配对后手机凭证 30 天有效，可撤销和限制设备/角色。不在 JS 写死万能安全码。
- Cookie 为 `__Host-oxmobile`、Secure、HttpOnly、SameSite=Strict，不设 Domain。浏览器视角页面/API 同源，不需要第三方 Cookie，不开放 `Access-Control-Allow-Origin: *`。
- Hub 的 `origin` 是真实服务器 HTTPS origin；`browserOrigin` 是唯一手机站点 origin。Host 校验仍匹配服务器，浏览器写操作 Origin 必须匹配手机站点，并验证 CSRF。
- 每个站点单独随机代理密钥，仅保存于 Hub 私密配置与 Netlify **Runtime** 环境变量 `OX_PROXY_SIGNING_KEY`。Hub 验证 `x-nf-sign` 的 HS256 签名、过期、issuer、production context 和精确 site_url；代理签名不能代替用户/设备授权。
- 只代理 `/api/*`。不代理 `/management/*`、Connector 或任意 URL；额外设备直接使用 Hub HTTPS 地址接入。部署预览域名默认不能操纵生产工厂。
- Netlify 代理 26 秒超时，任务操作继续用“短请求入队 + 查询回执”，不等待员工长任务完成。API `Cache-Control: no-store`；Service Worker 不缓存业务 API。

官方依据：[Netlify 签名代理及限制](https://docs.netlify.com/manage/routing/redirects/rewrites-proxies/)、[CLI 登录](https://cli.netlify.com/commands/login/)、[CLI 部署](https://cli.netlify.com/commands/deploy/)。

## 发布包：只上传 public，不上传整个仓库

```powershell
# Node 22.13+；CLI 固定版本，不改旧服务的依赖
npx --yes --package netlify-cli@27.8.0 netlify login

# 未接通 Hub 时：生成明确标识“中转尚未接通”的纯静态预览
node mobile/netlify.mjs prepare output/mobile-netlify-v02

# 已验证服务器身份、配置有效 HTTPS 并成功运行新 Hub 后
node mobile/netlify.mjs prepare output/mobile-netlify-live-v01 --hub https://your-verified-hub.example.com
```

两个命令都不会初始化真实服务、修改工厂权限、部署或重启任何服务。输出目录必须为新目录，不覆盖前一个版本。`public` 只有白名单静态文件，无 `.pi`、员工数据、Token、私钥、hub-config 或 connector-config。

Netlify 未登录时可通过官方 `login --request "..." --json` 生成网页授权链接，用户在 Netlify 页面操作，不将密码/PAT 发进对话。登录后新建独立站点，不能覆盖其他现有网站。

匿名部署只适合**纯静态临时预览**：官方要求 60 分钟内认领，不能用作长期远程控制入口，也不运行 Serverless Functions。认领令牌保存在本地私密部署回执，不进入前端。预览的 `ox-backend=pending` 元数据让页面明确拒绝登录/派活，而不是假装连接成功。

2026-09-22 实测匿名 Drop 未应用本包的自定义响应头和 API 重写，`/api/me` 返回平台 404；页面通过显式 pending 标记拒绝提交，不发送用户输入的配对码。**不能因为匿名页面可打开就批准生产使用**。正式已认证部署必须通过 `verify` 检查 CSP、no-store 和真实 401 JSON，再做真实手机验收。

## 连接真实 Hub

1. 创建独立 Netlify 站点，确定固定站点 URL（或最终自定义域名）。整个会话、配对链接、签名 site_url 均用同一个 origin；不要给每个随机 preview 域名开权限。
2. 核实旧服务器 SSH 主机身份并检查现有服务；为新 Hub 配有效 HTTPS。之前的 SSH 指纹冲突不能靠 Netlify 绕过。
3. 生成至少 32 个随机字节的 base64url 密钥，写私密文件。将**相同值**设置到 Netlify 项目的 `OX_PROXY_SIGNING_KEY`，scope 含 Runtime；不能填进 TOML 或 JS。不要把值放在命令行参数/日志里。
4. 在新服务器私密状态目录初始化（示例路径需按部署核实）：

```sh
node mobile/cli.mjs hub-init --state /var/lib/ox-mobile \
  --origin https://your-verified-hub.example.com \
  --browser-origin https://your-mobile-site.netlify.app \
  --netlify-secret-file /private/ox-proxy-key.txt --port 8791
```

已有配置不得重新初始化覆盖身份。已有部署迁移必须先备份私密配置，按同样校验增加 `browserOrigin`/`netlifyProxy`，仅在允许维护时重载**新 Mobile Hub**；不动原工厂、Codex Connect 或员工。

5. 按主 README 的新服务部署步骤，接通 Hub 与本机 Connector。原管理配对命令仍从服务器 loopback 调用，生成的手机 URL 自动指向 Netlify；设备 bootstrap/enrollment 仍指向 Hub。
6. 在生成的正式 bundle 目录通过 CLI 对这个独立站点执行 `netlify deploy --prod --no-build --dir public --site <site-id>`。**已配置 Hub 的发布必须使用正常已认证 CLI，不能用匿名 Drop**，因为签名代理配置来自 `netlify.toml` 和 Runtime 环境变量。
7. 只读检查：`node mobile/netlify.mjs verify https://your-mobile-site.netlify.app`。未登录 `/api/me` 应返回 401 / LOGIN_REQUIRED，不是 HTML、403 签名失败或中转未配置。这个检查只证明入口鉴权可达，**不代表真实任务验收完成**。
8. 使用新配对链接在手机蜂窝网络登录：确认真实设备/员工 → 实际对话和派活 → 收到真实结果 → 图片 → 断网重连 → 撤销。通过后才标记“可远程使用”。

## 回滚 / 故障

- 仅回滚此 Netlify 项目的部署版本；原工厂事实源不迁移、不删除。
- 切换域名需要同时改 browserOrigin、签名 claim 校验和新配对链接，旧域名手机 Cookie 不会自动迁移。
- 网关返回 HTML/502 时，页面提示中转不可用，并保留未确认写请求的 ID，避免误导用户重复派活。
- 静态页面能打开不等于已连上工厂；Netlify 不能替代这台电脑上的出站 Connector，也不能解决电脑睡眠/断电。
