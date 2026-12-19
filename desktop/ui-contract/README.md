# 给桌面页面作者

你拥有 **desktop/renderer/**，可将其中的联调页全部替换。不依赖旧 Web、Node API 或 HTTP。宿主和数据我（豹拉）维护，两边按 **window.oxDesktop v1** 联调。

- 精确类型见 [desktop.d.ts](desktop.d.ts)。开发时可用 [mock.mjs](mock.mjs) 的 makeMock 注入，支持 normal/missing/failure 三种情境及自定义延迟；它不打入成品。不要把 mock 作为正式失败时的兜底。
- 新 UI 输出为本地 index.html、外置 JS/CSS、可选本地图片/字体。把需要的相对路径加入 renderer/assets.json；允许 js/css/svg/png/webp/woff2，唯一文档入口为 index.html。无需改宿主。不能用 CDN、内联 JS/CSS、外部请求、任意命令或 iframe；AI 返回值与标题都当不可信文本。路由若需要用 hash。
- providers.list() **只发现安装**；check({id:'codex'}) 才检查 CLI 能力/账户。入口不要阻塞在登录检查上。detect-only 不显示为可发消息。CLI 的登录在本机官方入口完成。
- 建立有名字的会话后才可发送。发送时生成一次 UUID 作为 operationId；同一发送若因 IPC 丢回执重试，要用相同编号与相同正文。send 返回表示受理，不等于模型完成。sessions.onChange 是提示重新取该会话，不是全部消息，不轮询。切换时保留每会话草稿；订阅记得取消。失败/中断不自动重发，不伪造逐字流或在线状态。
- list、get 默认一页 50，最多 100。历史按 seq 顺序，nextBeforeSeq 拉更早，滚动位置由页面维护。时间均为 Unix 毫秒。接口都返回 {ok,value} 或 {ok:false,error:{code,message}}。
- v1 扩展：window 自绘窗框、providers.models/configure、library 旧员工目录/公共问答/本人投递与回执。旧 mock 仍用于普通会话兼容，扩展测试的 fixture 在 test-ui/。原始路径、原生会话 ID、命令行和凭据不跨 IPC 下发。旧员工 offline 可看；显示“已受理”不等于“已完成”。详情见 [实体与迁移边界](../MIGRATION.md)。
- 真宿主联调：在 desktop/ 执行 npm ci、npm start（PowerShell 可用 npm.cmd）。不需要 Pi 和外部 Web。用 mock 测发送不会计费；真客户端中主动发送会用本机登录的模型额度。
