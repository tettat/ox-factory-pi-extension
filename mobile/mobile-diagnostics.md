# 手机故障诊断

Android 在原账号、原入口和目标电脑的本地队列中保存最近的错误和恢复时间。成功刷新设备状态时，若该 Hub 和电脑均支持 `mobile-diagnostics-v1`，才在后台补报，每批最多 16 条；收到电脑落盘确认才移除。正常使用无诊断轮询。离线、旧版本、账号切换都不是丢弃记录的依据；本机待补报窗口为 7 天、每个范围最多 128 条。关机、进程被系统终止时不会在后台运行，下次打开可继续。

在接入该手机的电脑上运行：

    node mobile/mobile-diagnostics-cli.mjs --hours 24
    node mobile/mobile-diagnostics-cli.mjs --operation 消息的原始请求ID

独立安装的 Connector 也可以用 `--root 工厂目录` 指定本机数据位置。遇到连接器进程还在、心跳却不再更新时，看 `LONG_WAIT` 的阶段：`hub.sync` 是在等中继，`hub.authorize` 是在等操作授权，`command.execute` 是本地操作未返回，`snapshot` 是在等目录快照。超过 20 秒才记，不会取消或重发；`WAIT_ENDED` 只表示这次等待已结束，不代表消息成功。

查看 `side`、`route`、`stage`、`code` 和时间。手机的发生时间与电脑的收到时间分开。`HEARTBEAT_STALE` 指电脑到 Hub 的心跳过期；`FACTORY_UNREACHABLE` 指心跳新鲜但工厂快照不可读；`state` 的 DNS/TLS/超时错误指手机获取 Hub 状态失败。恢复记录 `RECOVERED.ms` 是对应中断持续时间。电脑端失败可按相同的 `operation` 查目录请求、核验结果及重试次数。`send.receipt` 的 HTTP 字段可能是客户端回执封装的状态值，优先使用原始业务错误码。没有本机回执不等于命令一定没有受理。

诊断仅保留阶段、错误码、操作 ID、耗时、App 构建号和传输方式。不采集消息、图片、员工姓名、地址、密码或原始异常。电脑最多保留 512 条手机事件及 256 条本机事件；诊断不投递员工消息、不重放业务操作。

公网 HTTPS 入口的 Connector 有新回执时立即同步，不等下一次空闲轮询。中继尚未确认的旧回执仍按正常间隔等待，不重复执行原请求。查看消息之前查目录失败时，电脑事件的 `directory` 可区分新内核（`unified-kernel`）和旧 Web（`legacy-web`）。

排查持续离线时先分别运行 `node mobile/cli.mjs doctor --state .pi/mobile-cloudflare` 和 `node mobile/cli.mjs doctor --state .pi/mobile-lan`。进程存在、上次状态为 connected 不表示此刻在线，需同时看心跳年龄和目录更新时间。手机端心跳超过 20 秒就可能离线，比 doctor 的 60 秒判定更早。事后补报以 time 对齐，不以 received 计算故障发生时间。

HTTP 同步与授权的独立超时分别记作 `HUB_SYNC_TIMEOUT` 和 `HUB_AUTHORIZE_TIMEOUT`（通常 12 秒，超过 2 MiB 的请求 25 秒），涵盖读取响应体。迟到的响应不处理；下一轮正常同步，不自动重发业务指令。员工详情、任务详情和用量查询可在后台进行，此时 `command.execute` 长等待不一定阻塞心跳，应核对是否同时出现 `HEARTBEAT_STALE`。手机 `TLS_FAILED` 只代表 SSL 异常，不能据此断定证书过期或电脑断线。
