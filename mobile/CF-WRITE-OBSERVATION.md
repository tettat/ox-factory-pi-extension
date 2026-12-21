# 手机 Hub：Cloudflare 写入与性能排查

## 只读账号观测（无需重启或发版）

在工厂根目录运行。使用操作员原生 Wrangler 的已登录账号，仅请求 Cloudflare 官方 API 的命名空间目录和固定 GraphQL 聚合。选择该账号下可信的发布配置和已安装的 Wrangler 入口。不接收令牌参数，不要在终端打印凭据。脚本不会安装 CLI、写数据库、保存登录、发版或定时轮询。

    $cfg = 'path/to/reviewed/wrangler.json'
    $cli = "path/to/wrangler/bin/wrangler.js"
    node mobile/cf-usage.mjs --config $cfg --wrangler $cli
    node mobile/cf-usage.mjs --config $cfg --wrangler $cli --day 2026-12-20

配置只读 account_id，不选择某个 Worker。时间按 UTC 日，标记 12/20 对应北京时间 12/20 08:00 到 12/21 08:00（不含）。数据可能延迟。单次报表不会自动通知。权限/分页/数据异常返回非零，不应把缺样本或缺权限当作零消耗。若上游查询时多个分组仍在收敛，verified=false，稍后重查。

- written / read：该账号下所有可见 DO 的 SQLite 行数，按应用和类分组后与独立账号聚合交叉校验。没有观测的类是 null。已移除的类若仍有统计会进入 unmapped，不得扔掉。不是 D1、KV、所有账号统一账单或精确剩余配额。
- writeRisk：按免费 100,000 行/日参考，70%、85%、100% 三档。paceWarning 是拿最近已闭合小时线性外推到下个 UTC 日的压力提示，只作参考。定时器调用次数不是 setAlarm 次数，不重复加到 SQL 行数上。
- hourly：每个命名空间小时级调用、错误、错误率、CPU 和处理墙钟 P95（毫秒）。不是手机送达延迟，也不是可直接计费的请求单位。callAlerts 独立看最近有样本的一小时；即便写入 0 行，仍可能是全部失败。另用 GET /health 及两条 connector/health.json 的 lastConnectedAt 核实实时状态。
- 技术参考：https://developers.cloudflare.com/durable-objects/observability/metrics-and-analytics/ 、https://developers.cloudflare.com/durable-objects/platform/pricing/ 。

## 隔离候选优化（不代表已部署）

旧版本将整份状态按固定偏移切块，心跳和末尾请求估计同时更新两块，快照变长还会挪动后面的指令和回执。新版本保持相同表、行号和可拼接 JSON，重排顶层字段，把设备和热元数据放在一起，与指令历史分块；每行不超过 1.5 MiB。只在一次 blockConcurrencyWhile 内复用本次已读的原始分块，提交后丢弃。不复用跨请求授权或员工数据，不减少真实心跳，不异步确认指令，不改业务 TTL。旧版可直接拼接解析，首次转换会多写若干行；布局跨越块边界时仍可能多写。

同一轮已有同步提交时顺带记账，命令单独落盘不会为计数再写一行。授权的原始所有者设备可收到 linkEstimate.sql，配套 Connector 把数字分组写到已有 smart-link.json 的 estimatedHubSql。按同步主因归类：回执 > 快照 > 租约 > 不可达 > 纯心跳，另有消息、设备工具、中继和其他。混合操作只归一组，行数是提交后 SQL 游标的 rowsWritten；没有单独后台写。Hub 休眠或重启可能丢失上次同步后的样本，不含初始化、闹钟及别的应用；用账号报表校准。SQL 或请求任一达到 7 万、8.5 万就提升原有 linkBudget，非必要刷新按原有策略降频。对已有旧 Hub 不引入新调用。

上线须另行批准。先核对健康、前一版、可回退版本、当日写入余量与是否有在途操作；不能靠换版本解除平台限额。先独立 Worker，再按需更新空闲 CF Connector。发布前后对照同样负载的总写入、分项、每千调用行数、错误率、P95、重连和回执；保持配对、数据、事务、权限、去重记录及局域网不变。若遇错误率上升、历史读取不一致或回执异常，立即停止推进并按审批回退，不清库。

## 复测（隔离工作树）

    cd mobile
    node --test --test-concurrency=2 *.test.mjs
    node qa/cf-write-bench.mjs <旧版的可信cloudflare-storage.mjs路径>
    node qa/cf-write-smoke.mjs <本机miniflare包目录> <使用测试配置dry-run构建的worker.js路径>

基准是本机合成 SQLite 工作负载，每组先热身 10 轮再测 60 轮（24 心跳、24 变长快照、6 条指令、6 条回执）。比较 SQL 改动行数、读取行数、字节和本机存储操作耗时。workerd 烟测仅使用虚构账号和本地临时状态。不能把基准降幅直接当成线上日节省比例或手机端实测。
