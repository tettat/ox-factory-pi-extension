# Codex 账号
在电脑终端从本目录运行（Node 22+、已安装官方 Codex CLI）：

```powershell
node scripts/codex-accounts.cjs list
node scripts/codex-accounts.cjs add second "账号 2"
node scripts/codex-accounts.cjs login second
node scripts/codex-accounts.cjs quota second
node scripts/codex-accounts.cjs chat second
```

在桌面账号预览版也可以打开「设置 → Codex 账号 → 添加账号」，或选已有的命名账号点登录。官方浏览器登录完，回到窗口即可按账号新建会话；不会自动切换正在运行的任务。若连接的是运行中的旧版桌面核心，在它空闲时通过设置中的核心服务重启使新版本生效；不需要重启工厂员工内核。

每个新增代号有自己的登录、会话存储和本机身份绑定。登录在官方页面完成；无需向工厂交付密码、API Key 或验证码。已有同名代号时直接登录，不必再 add。已有另一份本机登录可用 `attach <代号> <绝对目录> [名称]`（只引用，不复制）；`list` 的 sameLoginAs 表示同一登录，不是两份额度。
`chat` 在该账号创建官方交互会话，`resume <代号> <原生会话 ID>` 续聊。桌面集成版在设置选择新会话默认账号，或新建时单独选；终端可用 `use <代号>`。不迁移既有线程，不自动轮换账号。原默认、工厂默认的现有登录不由这个工具更换。

## 工厂员工接线（需要支持命名账号的后端）
`serve second` 启动且仅在本机保留一个独立、鉴权的官方 app-server；保持这个终端打开。招募**新** Codex 员工时填写 `codexServerUrl: "codex-account:second"`；不需要填写端口或口令。不把已有员工的 thread ID 移到另一个账号。只为新建独立目录托管服务，普通和工厂默认的已有服务不重复启动。Windows 使用当前用户的 DPAPI 保管本地连接凭据。服务关闭后该账号的员工明确报离线，不回落到另一个账号。
正常退出 Ctrl+C 只结束自己启动的服务。异常强制关机后如提示锁未释放，需操作员确认该代号的启动器和其 app-server 均已退出，再恢复该代号；不结束工厂进程。
