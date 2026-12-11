# 第二台电脑接入同一个 Cloudflare Hub 与远程控制指南

本包仅包含无凭据的运行时代码（Connector + 浏览器/镜像中继 + 远程桌面中继 + 诊断工具），**不含任何密码、设备凭据、`.pi` 状态或第三方二进制文件**。

> **重要入口区分**：
> - **Android 原生 App（含 0.1.41-beta / code 42）**：支持「切换工厂」（查看/对话/派活/用量/额度/审批）与「电脑网页」（依赖 `browser-cli`），**不含完整远程桌面**。
> - **Web PWA（手机浏览器打开同一 Cloudflare Hub 地址）**：支持「生成设备接入码」「可信工厂设备管理」以及**完整远程桌面**（依赖 `desktop-cli` + UltraVNC）。

## 1. 在第二台电脑准备运行时

确认本机已安装 **Node 22.12+** 且已有本机工厂目录（`<HOST>\.pi\workers`）。解压本包到独立目录后执行：

```powershell
npm ci --ignore-scripts --omit=dev --prefix mobile
```

## 2. 生成一次性设备接入码（10 分钟有效）

在已用 `owner` 账号（且具备全部设备权限 `*`）登录的 **Web PWA** 中打开：
**设置 → 连接与偏好 → 连接另一台工厂电脑 → 生成设备接入码**。

把接入码写入第二台电脑的私有文本文件（如 `C:\private\device-code.txt`，不要留在命令行历史中），接入完成后立即删除该文件。

## 3. 注册第二台电脑独立身份并启动 Connector

**不要复制第一台电脑的 `connector-config.json` 或凭据。** 为第二台电脑创建独立私密状态目录（如 `<HOST>\.pi\mobile-cf`）：

```powershell
node mobile/cli.mjs enroll --hub "https://YOUR-HUB.workers.dev" --state "<HOST>\.pi\mobile-cf" --workers "<HOST>\.pi\workers" --factory "http://127.0.0.1:8787" --actor "用户" --name "第二台电脑" --code-file "C:\private\device-code.txt"
node mobile/pc-cli.mjs use --workers "<HOST>\.pi\workers" --config "<HOST>\.pi\mobile-cf\connector-config.json"
node mobile/cli.mjs connector --state "<HOST>\.pi\mobile-cf"
```

> 仅执行 `enroll` 后，第二台电脑在 `/api/state` 仍不可见；启动 `connector` 并完成首次 `sync` 后，手机（若会话范围为 `*`）即可在「切换工厂」看到第二台电脑。

## 4. 启动远程控制中继（按需启用）

`cli.mjs connector` **不会自动注册浏览器或远程桌面中继**。

### A. 电脑网页 / 桌面标签镜像（供 Android「电脑网页」与 Web 浏览器控制）

```powershell
node mobile/browser-cli.mjs init --state "<HOST>\.pi\mobile-cf\browser" --connector-config "<HOST>\.pi\mobile-cf\connector-config.json"
node mobile/browser-cli.mjs agent --state "<HOST>\.pi\mobile-cf\browser"
```

### B. 完整远程桌面（供 Web PWA「远程桌面」）

1. 从官方渠道下载便携版 **UltraVNC 1.8.3.0** 并核对 SHA-256（见 `mobile/DESKTOP.md`），解压 x64 `winvnc.exe` 与配套 DLL 到本机私有目录。
2. 初始化本机显式桌面授权并启动受监管的回环 VNC + 桌面中继：

```powershell
node mobile/desktop-cli.mjs init --state "<HOST>\.pi\mobile-cf\desktop" --connector-config "<HOST>\.pi\mobile-cf\connector-config.json" --vnc "PRIVATE_VNC_DIR\winvnc.exe"
node mobile/desktop-cli.mjs agent --state "<HOST>\.pi\mobile-cf\desktop"
```

## 5. 一键只读诊断与可逆回退

在第二台电脑运行（不输出任何凭据）：

```powershell
node mobile/second-pc-diagnose.mjs --workers "<HOST>\.pi\workers" --state "<HOST>\.pi\mobile-cf"
```

- 停用远程桌面（5 秒内断开活跃连接，不影响工厂）：`node mobile/desktop-cli.mjs disable --state "<HOST>\.pi\mobile-cf\desktop"`
- 完全撤销第二台设备：在 Web PWA「设置 → 访问与设备」撤销该设备，停止第二台上述三个常驻进程即可。
