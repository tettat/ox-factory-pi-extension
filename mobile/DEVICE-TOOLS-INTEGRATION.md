# 手机工具运行时（code23 已发布）

## 已接通的代码路径

- `device-tools-cli.mjs` 是既有 Codex 员工可通过 shell 工具直接调用的入口，无需重置线程、重启 Pi，或伪造 `thread/resume.dynamicTools`。
- 身份仅取运行时提供的 `CODEX_THREAD_ID`，必须准确匹配**唯一正在执行且心跳健康**的调度 job / turn；不按员工名挑最新任务。无可靠绑定直接拒绝。
- 可信手机来源来自该 job 或按精确 `jobId` 关联的已受理请求，兼容旧调度器保留的请求元数据。未送达/混合来源插话拒绝隐式目标切换。PC 来源必须显式选 `deviceId`。
- `device-tools-access.mjs` 增加独立、默认拒绝的手机工具授权；由现有 `permission:manage` 权限的用户/管理员通过维护入口给**具体员工、具体已配对 Connector、具体日历操作**授权，可到期/撤销。不修改通信或派活权限，不默认全员放行。
- 再由 Hub 原 Connector 身份和手机显式选择的电脑、日历、读写授权校验；执行前手机再次检查撤权。员工本地权限不能替代手机同意。
- 操作 ID 在联网前绑定实际 worker/job/thread/turn/Hub；同一请求原样重试，其他任务不能领取回执。本机仅保留摘要，不保存日历正文、结果或凭据。

这些是本机 CLI 的受信执行边界，不是对可任意修改本机文件/环境的恶意程序的 OS 沙箱。模型不得修改授权文件、伪造运行时环境或冒充管理员。普通员工参数不能传入身份、来源、Hub、凭据或配置路径。

## 员工调用

```text
node mobile/device-tools-cli.mjs list WORKERS_DIR
node mobile/device-tools-cli.mjs call WORKERS_DIR request.json
node mobile/device-tools-cli.mjs result WORKERS_DIR OPERATION_ID
node mobile/device-tools-cli.mjs ack WORKERS_DIR OPERATION_ID
```

`request.json` 是 `{operationId,createdAt,deviceId?,action,body}`。使用 `calendar.list`、`calendar.events` 或 `calendar.create`；动作约束见 `DEVICE-TOOLS.md`。同一操作保留原 ID/时间/内容重试；只有 `done` 且 `result.ok=true` 才代表完成。读取后 ACK 释放 Hub 暂存；不删除手机日程。工具超时或 `mayHaveExecuted` 时禁止另建写操作盲目重试。

管理员维护（仅在明确用户授权下执行，员工不得自授权）：

```text
node mobile/device-tools-admin.mjs status WORKERS_DIR
node mobile/device-tools-admin.mjs set WORKERS_DIR ADMIN WORKER ABSOLUTE_EXISTING_CONNECTOR_CONFIG calendar.list,calendar.events,calendar.create [EXPIRY_UNIX_MS]
node mobile/device-tools-admin.mjs set WORKERS_DIR ADMIN WORKER UNUSED off
```

配置存于 `WORKERS_DIR/../phone-tools-access.json`，不入 Git。不输出 Connector 密钥，不给浏览器开放任意授权路径。新会话/新手机仍需原有正常配对和手机明确授权。

## 交付与未完成边界

- 以上 CLI 桥接先支持 **Codex**。Pi/其他后端的原生 `factory_phone_*` 注册仍需其真实调用身份绑定；不能宣称所有后端或 MCP 均已就绪。
- 不存在此前文档假设的“通用员工工具授权现成 API”；本轮提供了实际默认拒绝的独立授权模块，旧 hook 仍保留给后续运行时。
- Android 0.1.22-beta/code23 已原签名发布小心安装：PG 原密码回下载、本人 publisher registered:true、GET 目录 12 项通过。完整包 SHA `689badb63021d8c95709b82594516e9a8b2cb2d4fa63dead21c1d36deed7989f`，18,938,538 字节。家中 HTTP Hub 和 CF Hub 已部署，LAN/CF Connector 已受控更新；未重启 Pi/PC Web/员工。仅豹拉获本机工具授权，默认LAN；允许的可信CF来源另有显式本机配置，不自动扩权其他员工。
- 当前真实 Codex 任务经生产家中 Hub → USB 22011211C 后台新增/读回/重复1条/撤权拒绝已验：85.674秒、17次只读采样、28次CLI调用。仅合成事件146已正常UI清理；手机免密码恢复家中LAN、工具显式启用、回桌面，自有窗口释放。隔离入口另有75.867秒/16采样实证，不以fixture自行调用client冒充员工操作。
- CF认证工具API与PC正常登录/退出已验，但USB手机CF首次配对未完成；只读网络复验：LAN TCP成功，CF IPv4连接超时/IPv6无路由，小心安装CF入口同样超时。未改手机网络/VPN/代理/证书；不是TLS/认证结论，也未确定具体网络原因。后续卡PHONE-CF-01继续做可达网络复验，不宣称蜂窝、其他手机或长期Doze验收。
- CF部署后的旧接口404曾因活跃DO默认延后更新，约5分钟后新接口200；部署成功不等于立即运行新代码。见[官方变更说明](https://developers.cloudflare.com/changelog/post/2026-10-30-durable-objects-deferred-code-updates/)。

## 回归

运行时/权限当前12/12（含显式多入口许可），原host/registry9/9；最终完整Mobile回归343项/342通过/1跳过。Android170JVM/19主机保护测试、lint0错误/21警告。覆盖身份缺失、心跳失效、多个匹配任务、已结束任务、跨 turn 回执、混合插话、模型注入身份/URL、未授权、撤权、跨 Hub、稳定重试与请求冲突。实际 USB/生产结果另以非秘密发布回执为准。

PC生产回归：169项/165通过/4失败，均为既有基线（两项外包Windows路径、缺少质量文档、pick静态断言），未删除或改写测试掩盖。
