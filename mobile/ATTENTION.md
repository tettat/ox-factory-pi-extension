# 手机端员工关系与消息关注

## 交付阶段

本功能已在本地实现、完成隔离测试，**尚未发布到手机生产入口**。
需要共享后端、Mobile Hub、Connector 和 PWA 一起具备下述契约，不能只更新网页便宣称上线。

## 使用方式

- 员工卡片显示直属上级；通过“汇报关系”筛选某位负责人直属的员工。
- 点卡片上的关注标签可打开“关系与关注”，查看完整汇报路径、调整上级和关注级别。
- 聊天中也可从搜索/筛选面板打开该设置，不增加常驻聊天顶部高度。
- `follow` 正常显示未读和提醒；`mute` 灰显、不显示提醒用未读徽标、不发通知；`collapse` 不发通知，并收入可展开分组。搜索会展开匹配的折叠员工。
- `auto` 恢复默认：`manager: null` 表示直属用户，默认正常关注；有上级默认不提醒。手动关注选择优先于上下级关系。
- 只有该工厂的 **owner** 能修改；operator/viewer 可查看。上级候选仅来自当前设备，排除自己及下属链；后端仍做最终存在性、循环关系检查。

关注不是授权：不修改通信权限、任务、真实未读记录或聊天历史。设置面板可手动查看原始未读数量；打开会话后的历史已读确认仍沿用已有行为。
**静音/折叠不会停掉原有 IM 式消息预取**，预取继续遵守既有只读、轻量预览和并发/冷却预算。提醒与内容获取是两回事。

## 数据与认证

共享真值由工厂维护于 `.pi/workers/worker-attention.jsonl`，手机不另建关系库，也不直接写该文件。

```text
PWA → 已配对、含 CSRF 与设备范围的 Hub command
    → Connector 再次检查当前本地授权
    → 固定 loopback 工厂接口
```

| Hub action | 最低角色 | Connector 调用 |
| --- | --- | --- |
| `worker.attention.read` | viewer | `GET /api/worker-attention` |
| `worker.attention.update` | owner | `PATCH /api/worker-attention` |

GET 返回 `{ workers: [{ worker, manager, attention, effectiveAttention }] }`。
PATCH 输入 `{ worker, manager?, attention? }`，至少修改一个字段；成功返回 `{ ok: true, worker: { worker, manager, attention, effectiveAttention } }`。
手机只提交发生变化的字段，避免改关注时覆盖电脑刚改过的上级，反之亦然。同一字段并发修改仍采用后端最后写入结果，并非版本比较交换。

- Connector 根据固定本地 URL 生成相同 Host/端口的 Origin；不透传手机 Origin，不开放任意 URL 代理。
- 每次执行（包括重复请求）检查当前授权。已完成请求重用原回执；丢失确认的设置请求不自动重放覆盖随后发生的电脑修改，可重新读取确认。
- Worker 快照和详情增加 `manager`、`attention`、`effectiveAttention`、`humanUnreadCount`；原始 `unreadCount` 保留。
- 同时支持共享字段的 Connector 上报 `worker-attention-v1`。旧组件不冒充支持设置，前端只读提示升级，不阻断既有对话。
- 关系、覆盖缓存、表单写入和通知均绑定来源 `deviceId`。不同工厂同名员工不合并；上级不可跨设备设置。
- 写入回执后会优先更新 Connector 快照；前端保留已确认策略，直到更新的工厂快照到达，避免旧快照暂时回退 UI。

## 提醒

前台通知与可选 Web Push 使用同一有效关注策略。Push 入队和每次发送/重试前均检查所属设备的最新策略；未知员工在支持此能力的快照中不通知。
静音期间的已结束任务不会因后来恢复关注补发历史通知。Push 外部载荷保持通用，不携带员工姓名、任务正文或凭证。

策略传播受 Connector/Hub 快照时效影响；已交给系统推送服务的通知不能保证撤回。本功能没有增加后台运行保证，系统冻结 PWA 后仍受原有平台限制。

## 验证与发布前检查

```sh
node --test --test-concurrency=2 mobile/*.test.mjs
npm --prefix mobile run check
node --check mobile/web/attention.js
```

覆盖默认与手动策略、部分更新、循环拒绝、owner/本地授权/配对/CSRF/设备范围、重复与不确定回执、保留原始未读、旧组件兼容、Push 过滤与重试、前端通知、陈旧快照与跨设备/会话竞态。
Chromium 隔离样例覆盖 320/390 px、展开与搜索、保存失败、只读设置、切页继续保存、聊天草稿与紧凑顶部。

正式发布须经批准：

1. 共享后端具备上述接口与 Worker 字段。
2. 审查并发布 Hub/PWA 的本功能改动；包含公共 `/attention.js` 和 Hub runtime 的 `web/attention.js`，Service Worker 壳版本已预备更新。
3. 在安全窗口使用既有服务管理方式加载新 Connector，不清理凭证、ledger、outbox 或聊天缓存，不为此重启员工。
4. 检查来源设备的 `worker-attention-v1`、已配对 owner 修改与 PC 回流；在真实手机做最终体验和通知验收。

这轮未进行生产发布、服务重启或真实员工设置测试。发布前应使用审查过的公开源码构建，不能整包复制本机未发布的其他实验性模块或运行文档。
