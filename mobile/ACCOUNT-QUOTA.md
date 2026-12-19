# 手机用量 · 剩余额度

余额与 Token 报表是两种读操作，不从 Token 反推额度。只有进入额度标签、点击刷新才会请求；设备目录只广播支持标记，不含余额。

- **Codex**：只读工厂当前的本机 app-server：`initialize → initialized → account/rateLimits/read`。优先使用本机的 `OX_CODEX_ISOLATED_URL`，其次 `OX_CODEX_APP_SERVER_URL`，默认工厂监控的回环端口 48179。独立启动的 Connector 可在本机私有 connector-config.json 设置 `factoryQuotaUrl` 为工厂实际的回环地址（不从手机接收；不探测或轮询其他登录）。只接受回环 WS；不启动 Codex、不切换账号、不连接桌面账号叠加统计。
- **Antigravity**：在本机运行已安装的 `agy usage --json`，保留模型组和窗口。未返回重置时间的有效余额仍可显示。
- **GLM Coding Plan / Kimi**：沿用桌面端的只读查询。只读工厂选中 GLM profile 并只向对应官方 Coding Plan HTTPS 域名取数，不跟随重定向。Kimi 用自己的 CLI 在临时回环端口提供 usage 接口，禁止代理转发本地 bearer，不打开浏览器，查询完退出这个子进程。无需开启桌面客户端。
- 无法查询与真实 0% 是两种状态。401/已知未登录、403/无权、未配置、临时失败分别处理。窗口与百分比缺失时不补默认值；界面按亚洲/上海时间显示。查询不会启动 AI 会话或修改额度。

## 协议、权限和频率

复用配对 Hub 的 `usage.read`，额度 body 为 `{"section":"accountQuota","refresh":false}`，与 `{days,date?}` 排他；不允许指定账号、URL 或命令。使用现有 viewer 以上的会话权限、设备白名单、Connector 当前本地授权和回执归属。不增加跨设备 peer actions。只将版本号、白名单枚举、百分比、查询/重置时间发送给手机；供应商原始响应、账号标识、邮箱和凭据不进入快照或回执。

Connector 按需并行读各后端，同一实例合并并发查询。自动读缓存 5 分钟，显式刷新最短 30 秒；Token 和额度各有独立的后台读槽，不占用聊天投递。Android 以配对账号和设备隔离历史；网络故障显示最后一次成功读数和时间，未登录/无权不会沿用原有额度。倒计时只更新 UI，不发网络请求。

## 兼容和切换

1. 更新 **LAN Hub / CF Worker** 的 Hub 与 protocol。Worker 包不含本机额度采集器或 provider 配置，没有新增 CF 凭据。旧 App 仍使用原 Token 读法。
2. 依次热切换 LAN、CF 的 **手机 Connector**（包括本机只读 monitor helper），不要停工厂新内核、旧 Web 或任何员工。先完成一条连接并验健康、目录与聊天回执，再切下一条。切换同一入口可能短暂断线重连，进行中的额度读可能要再刷新一次；这不是重启员工。
3. 上架新 Android。客户端仅在配对设备同时具有 Hub 返回的 `accountQuota` 和 Connector 的 `account-quota-v1` 标记时发送查询。旧 Hub/新 Connector 或反向混搭都显示暂不支持，Token/普通对话仍可用。撤回任一端不会引入旧 Hub 无法识别的命令类型。旧 Web 无改动。

## 隔离验收

`node --test mobile/account-quota*.test.mjs mobile/usage.test.mjs mobile/connector-slow-read.test.mjs`。可选择设置 `OX_TEST_OLD_MOBILE` 为旧 **源码目录**（不是线上服务），额外覆盖两个方向的混搭。测试中使用合成凭据和临时工厂，不调用模型。真数据 Android 测试工具另见 `mobile/qa/account-quota-device.mjs`：只用于临时配对的隔离 App，连接自定义临时 Hub，不使用生产配对码。
