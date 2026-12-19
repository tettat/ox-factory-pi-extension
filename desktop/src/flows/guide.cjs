'use strict';

const EXAMPLE_REVIEW_LOOP = Object.freeze({
  title: '强 Review 开发流程（示例）',
  brief: '负责人统筹需求派发，两位执行人并行开发，合并后由全新上下文的临时会话独立审查，不通过打回重做，最多三轮。',
  owner: 'r_owner',
  roles: [
    {
      id: 'r_owner',
      name: '流程负责人',
      kind: 'binding',
      occupancy: 'exclusive',
      occupancyNote: '启动时选择一位本机员工担任流程负责人，统一汇报进展并处理未指定执行人的连线动作'
    },
    {
      id: 'r_dev_session',
      name: '主实现会话',
      kind: 'session',
      occupancy: 'shared',
      providerId: 'codex',
      model: 'gpt-5.4'
    },
    {
      id: 'r_dev_worker',
      name: '开发协作者',
      kind: 'binding',
      occupancy: 'shared',
      occupancyNote: '启动时指派员工与主实现并行开发'
    },
    {
      id: 'r_reviewer',
      name: '独立评审',
      kind: 'freshSession',
      occupancy: 'shared',
      modelHint: '随意的 gemini 或 claude 模型'
    }
  ],
  groups: [
    {
      id: 'g_loop',
      title: '最多循环三次',
      brief: '代码 Review 不通过时沿回环打回功能开发，最多三轮；三轮后由负责人判断风险是否放行',
      x: 260,
      y: 80,
      width: 640,
      height: 260
    }
  ],
  nodes: [
    { id: 'n_start', kind: 'start', title: '开始', x: 40, y: 160, executors: [] },
    {
      id: 'n_dev',
      kind: 'task',
      title: '功能开发',
      brief: '两位执行人拿到相同输入快照并行实现与自测。',
      x: 280,
      y: 120,
      groupId: 'g_loop',
      executors: ['r_dev_session', 'r_dev_worker']
    },
    {
      id: 'n_rev',
      kind: 'task',
      title: '代码 Review',
      brief: '全新上下文严格审查逻辑、边界与测试覆盖；有问题明确列出修复项并打回。',
      x: 620,
      y: 120,
      groupId: 'g_loop',
      executors: ['r_reviewer']
    },
    { id: 'n_end', kind: 'end', title: '结束交付', x: 960, y: 160, executors: [] }
  ],
  edges: [
    { id: 'e1', from: 'n_start', to: 'n_dev', label: '同步派发' },
    { id: 'e2', from: 'n_dev', to: 'n_rev', label: '合并结果' },
    { id: 'e3', from: 'n_rev', to: 'n_dev', label: '不通过打回 · 最多三次' },
    { id: 'e4', from: 'n_rev', to: 'n_end', label: '评审通过' }
  ]
});

const EXAMPLE_HORSE_RACE = Object.freeze({
  title: '多方案盲测赛马流程（示例）',
  brief: '将同一需求冻结成统一规格同时派发给多个独立席位各自解题，再由全新上下文评委匿名打分，最后由负责人取优融合交付。',
  owner: 'r_host',
  roles: [
    {
      id: 'r_host',
      name: '赛马主持人',
      kind: 'binding',
      occupancy: 'exclusive',
      occupancyNote: '负责定题冻结、匿名编号、裁决融合与结果汇报'
    },
    {
      id: 'r_racer_a',
      name: '选手 A · 工程路线',
      kind: 'session',
      occupancy: 'shared',
      modelHint: '偏工程稳健的模型，如 codex / gpt-5.4'
    },
    {
      id: 'r_racer_b',
      name: '选手 B · 设计路线',
      kind: 'session',
      occupancy: 'shared',
      modelHint: '偏审美与交互的模型，如 claude 或 gemini'
    },
    {
      id: 'r_judge',
      name: '盲评裁判',
      kind: 'freshSession',
      occupancy: 'shared',
      modelHint: '独立新上下文模型，仅看匿名方案按标准打分'
    }
  ],
  groups: [
    {
      id: 'g_race',
      title: '盲测竞速区',
      brief: '选手席位收到完全一致的题目快照，互不可见，独立交付可验证结果',
      x: 260,
      y: 80,
      width: 340,
      height: 220
    }
  ],
  nodes: [
    { id: 'n_start', kind: 'start', title: '开始定题', x: 40, y: 140, executors: [] },
    {
      id: 'n_race',
      kind: 'task',
      title: '并行解题',
      brief: '各选手在隔离分支或沙盒中独立实现完整方案并附自测证据。',
      x: 280,
      y: 120,
      groupId: 'g_race',
      executors: ['r_racer_a', 'r_racer_b']
    },
    {
      id: 'n_judge',
      kind: 'task',
      title: '盲评打分',
      brief: '隐藏作者信息，从正确性、体验、维护成本和风险四个维度客观对比并给出胜出项与可吸纳亮点。',
      x: 640,
      y: 120,
      executors: ['r_judge']
    },
    {
      id: 'n_merge',
      kind: 'task',
      title: '取优融合',
      brief: '以胜出方案为主干吸纳其余方案亮点，回归验证后整理交付摘要。',
      x: 960,
      y: 120,
      executors: ['r_host']
    },
    { id: 'n_end', kind: 'end', title: '交付冠军方案', x: 1280, y: 140, executors: [] }
  ],
  edges: [
    { id: 'e1', from: 'n_start', to: 'n_race', label: '同步派发同题快照' },
    { id: 'e2', from: 'n_race', to: 'n_judge', label: '匿名编号送审' },
    { id: 'e3', from: 'n_judge', to: 'n_merge', label: '选出冠军并提炼亮点' },
    { id: 'e4', from: 'n_merge', to: 'n_end', label: '验证通过交付' }
  ]
});

const EXAMPLE_RELEASE_PIPELINE = Object.freeze({
  title: 'APP 打包验收与发布流程（示例）',
  brief: '主程完成功能实现后，并行执行构建打包与端到端实测门禁，任一门禁不通过自动打回修复，全部通过后由负责人汇总发版清单待确认上线。',
  owner: 'r_release_mgr',
  roles: [
    {
      id: 'r_release_mgr',
      name: '发布负责人',
      kind: 'binding',
      occupancy: 'exclusive',
      occupancyNote: '统筹发版节奏、汇总门禁证据并在最终放行前向用户汇报'
    },
    {
      id: 'r_builder',
      name: '构建与打包手',
      kind: 'session',
      occupancy: 'shared',
      modelHint: '擅长编译与打包脚本的会话'
    },
    {
      id: 'r_qa',
      name: '独立验收 QA',
      kind: 'freshSession',
      occupancy: 'shared',
      modelHint: '全新上下文执行回归、真机/真实窗口冒烟与边界挑刺'
    }
  ],
  groups: [
    {
      id: 'g_gates',
      title: '并行发布门禁',
      brief: '构建产物校验与真实运行验收并行推进，全部绿灯才允许进入发布环节',
      x: 560,
      y: 60,
      width: 340,
      height: 360
    }
  ],
  nodes: [
    { id: 'n_start', kind: 'start', title: '开始发版', x: 40, y: 200, executors: [] },
    {
      id: 'n_impl',
      kind: 'task',
      title: '收口与修 Bug',
      brief: '确认变更范围、版本号、单测结果，并修复上一轮门禁打回的问题。',
      x: 260,
      y: 180,
      executors: ['r_release_mgr']
    },
    {
      id: 'n_build',
      kind: 'task',
      title: '构建与产物校验',
      brief: '执行正式构建、校验安装包完整性与依赖边界，产出哈希与构建回执。',
      x: 580,
      y: 100,
      groupId: 'g_gates',
      executors: ['r_builder']
    },
    {
      id: 'n_qa',
      kind: 'task',
      title: '独立验收实测',
      brief: '在干净环境中验证核心路径、升级兼容与视觉表现，给出可复现问题清单。',
      x: 580,
      y: 260,
      groupId: 'g_gates',
      executors: ['r_qa']
    },
    {
      id: 'n_ship',
      kind: 'task',
      title: '汇总发版清单',
      brief: '汇总版本号、构建回执、测试证据与回滚说明，向用户汇报并完成发布切换。',
      x: 960,
      y: 180,
      executors: ['r_release_mgr']
    },
    { id: 'n_end', kind: 'end', title: '正式上线', x: 1280, y: 200, executors: [] }
  ],
  edges: [
    { id: 'e1', from: 'n_start', to: 'n_impl', label: '冻结发版范围' },
    { id: 'e2', from: 'n_impl', to: 'n_build', label: '触发正式构建' },
    { id: 'e3', from: 'n_impl', to: 'n_qa', label: '送入独立验收' },
    { id: 'e4', from: 'n_build', to: 'n_ship', label: '构建与哈希通过' },
    { id: 'e5', from: 'n_qa', to: 'n_ship', label: '实测全部通过' },
    { id: 'e6', from: 'n_qa', to: 'n_impl', label: '发现阻塞缺陷 · 打回修复' },
    { id: 'e7', from: 'n_ship', to: 'n_end', label: '确认放行上线' }
  ]
});

const EXAMPLES = Object.freeze({
  reviewLoop: EXAMPLE_REVIEW_LOOP,
  horseRace: EXAMPLE_HORSE_RACE,
  releasePipeline: EXAMPLE_RELEASE_PIPELINE
});

function getFlowAuthoringGuide(input = {}) {
  const exampleKey = input && typeof input.example === 'string' ? input.example.trim() : '';
  const selectedExample = exampleKey && Object.hasOwn(EXAMPLES, exampleKey)
    ? EXAMPLES[exampleKey]
    : EXAMPLE_REVIEW_LOOP;

  const base = {
    summary: '协作流程是用自然语言和有向图描述牛马员工与模型会话如何配合的可复用模板。任何员工都可以把自己的工作经验沉淀成 graph JSON，调用 flows.save 保存草稿，用 flows.publish 发布上线，也可以用 flows.start 启动、用 flows.stop 停止运行。不论用户是在手机聊天还是在桌面发来的指令，都使用同一套流程。',
    workflow: [
      '1. 如需绑定固定员工，先调 employees.list 获取员工真实 { sourceId, id, name }，切勿只凭显示名猜测；若希望用户启动时任选员工，请用 kind="binding"。',
      '2. 组装 graph 对象并调用 flows.save({ graph })（CLI 可用 desktop-tools call flows.save --file my-flow.json）；更新已有模板时传入 id 和 expectedRevision。',
      '3. 调用 flows.publish({ id, expectedRevision }) 完成校验并发布；发布后立即出现在桌面端「协作流程」左上角切换列表（标记为「员工沉淀」）。',
      '4. 需要直接启动已发布流程时，可调用 flows.start({ templateId, input, bindings?, occupancyOverrides? })；返回的 id 是 runId。可用 flows.runs({templateId}) / flows.run({id:runId}) 查看进度，用 flows.stop({runId,operationId}) 停止指定的这次运行。按原 operationId 重试，不会重复启动；停止不删除模板或历史，也不关闭员工进程。',
      '5. 负责人在自己的回合里可以直接使用本机已授权连接器；通过 flow-actions 选择本次流程角色改派、补位，或同时派发独立节点。无需另外创建权限或让用户逐步确认。',
      '6. 正在等作业：flows.wait + retryAfterSeconds 会自动复查，重启仍有效；真正需要人授权或选择：flows.ask + question。'
    ],
    cliExamples: [
      'desktop-tools call flows.guide',
      'desktop-tools call flows.guide --json \'{"example":"horseRace"}\'',
      'desktop-tools call flows.save --file flow-draft.json',
      'desktop-tools call flows.publish --json \'{"id":"<templateId>","expectedRevision":1}\'',
      'desktop-tools call flows.start --json \'{"templateId":"<templateId>","input":"本次任务说明"}\'',
      'desktop-tools call flows.runs --json \'{"templateId":"<templateId>"}\'',
      'desktop-tools call flows.stop --json \'{"runId":"<runId>","operationId":"<uuid>"}\'',
      'desktop-tools page flows'
    ],
    schema: {
      graph: {
        title: '必填（发布时），流程名称，<=120字',
        brief: '可选，流程总说明，用自然语言写清协作原则、分支判断、循环上限与收口规则',
        owner: '必填（发布时），指向 roles 中某一项的 id；负责人不能是 freshSession',
        roles: '执行人定义数组，每项包含 { id, name, kind, occupancy, occupancyNote?, employee?, providerId?, model?, modelHint? }',
        groups: '可选分组框数组（如循环上限或并行阶段框），每项 { id, title, brief?, x, y, width, height, parentId?, owner? }',
        nodes: '节点数组，必须恰有 1 个 kind="start"，任务节点 kind="task" 发布时至少配置 1 个 executors，结束节点 kind="end"；每项 { id, kind, title, brief?, x, y, groupId?, executors:[roleId,...] }',
        edges: '有向连线数组，每项 { id, from, to, label?, brief?, executor? }；连线写上动作文字（如“合并结果”“取最好的”“不通过打回”）且不指定 executor 时，默认由流程负责人执行'
      },
      roleKinds: {
        employee: '固定员工：必须提供 employee:{ sourceId, id, name? }，始终按真实 ID 绑定',
        binding: '动态员工：模板中只写岗位名与占用方式，由用户在启动运行时挑选具体员工（最适合沉淀给全厂复用）',
        session: '会话（外包替代）：每次流程运行新建 1 个本地临时会话并在整次运行内复用，无需额外外包配置；可填 providerId/model 或自然语言 modelHint',
        freshSession: '临时会话（外包替代）：每次进入该节点都新开干净上下文临时会话，无需额外外包配置（最适合独立 Review / 盲评裁判 / 验收挑刺），不可做流程负责人'
      },
      occupancy: {
        exclusive: '独占：同一时间只参与一个运行，其他需要该员工的运行会公平排队等待',
        shared: '兼职：允许并发参与多个协作流程',
        decide: '按说明判断：配合 occupancyNote 写明忙闲规则，由负责人或用户启动时决定'
      },
      designTips: [
        '优先把岗位写成 binding/session/freshSession，避免硬编码单人 ID，这样全厂同事都能直接复用。',
        '同一节点 executors 填多个 roleId = 同题多席并行（所有席位拿到完全一致的输入快照）；多条边分叉到不同节点 = 分模块扇出并行。',
        '评审、验收、盲测打分强烈建议用 freshSession，避免作者上下文污染导致自检放水。',
        '用 groups 框出回环区间并在 brief 里写明最大轮次与兜底收口条件，防止无限循环。',
        '节点坐标按 20px 网格从左到右排列（列间距约 300~320px，分支行间距约 160~180px）。'
      ]
    },
    exampleNames: Object.keys(EXAMPLES),
    exampleGraph: selectedExample
  };

  if (!exampleKey) {
    base.examples = EXAMPLES;
  }
  return base;
}

module.exports = {
  getFlowAuthoringGuide,
  EXAMPLE_REVIEW_GRAPH: EXAMPLE_REVIEW_LOOP,
  EXAMPLES
};
