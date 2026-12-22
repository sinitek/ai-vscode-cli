import type { MemorySourceFileId } from "./memoryFiles";

// Exact shipped Markdown from cc4b6cb5, used to identify old scaffold text in existing projects.
export const LEGACY_SCAFFOLD_MEMORY_TEMPLATES: Readonly<Record<MemorySourceFileId, string>> = {
  rollingSummary: `---
memory_type: rolling_summary
scope: project
status: active
last_verified_at: template-fill-when-adopted
source_of_truth: .ch/docs/memory/ROLLING_SUMMARY.md
derived_from: []
supersedes: []
related_paths: []
---

# 滚动摘要

这个文件是记忆金字塔的 **L1**：把较旧、分散、但下一轮仍可能需要的 working / episodic 信息压缩成短摘要。

它的目的不是保存完整历史，而是降低 recall 时反复读取旧计划、旧 handoff、旧讨论的成本。

## 什么时候更新

- 一个非平凡任务完成或暂停后，active plan / handoff 中仍有跨会话价值
- 最近多份 handoff 或计划讲的是同一条脉络，适合合并为一段短摘要
- 某段阶段性背景仍要保留，但不值得进入长期项目画像、事件记忆、runbook 或设计文档

## 不该写什么

- 已经沉淀到 \`PROJECT_CONTEXT.md\`、\`USER_PREFERENCES.md\`、\`EVENT_MEMORY.md\`、\`LESSONS_LEARNED.md\`、\`ARCHITECTURE.md\` 或规格文档的重复内容
- 单次任务内的完整过程流水账
- 没有来源、无法追溯的推断
- 插件自动任务记录；本文件只在人工或任务收尾时按需维护
- 已经抽取到 \`EVENT_MEMORY.md\` 的失败原因、成功方案或关键决策原文；这里只留短状态和指向

## 维护规则

- 摘要应短，优先写“当前状态 + 为什么还要保留 + 去哪里看原文”。
- 如果摘要里的事实变成长期稳定规则，应上提到 L3 或 L4，并从这里删减。
- 如果摘要只剩历史价值，应移回原始归档，不继续占用热区。

## 当前滚动摘要

starter 默认不预置摘要。接入真实项目后，从第一段仍有跨会话价值的阶段摘要开始维护下表。

| 时间窗口 | 摘要 | 覆盖来源 | 保留原因 | 下一次复核 |
| --- | --- | --- | --- | --- |
`,
  eventMemory: `---
memory_type: event_memory
scope: project
status: active
last_verified_at: template-fill-when-adopted
source_of_truth: .ch/docs/memory/EVENT_MEMORY.md
derived_from: []
supersedes: []
related_paths: []
---

# 事件记忆

这个文件是记忆金字塔的 **L2**：从滚动摘要、handoff、执行计划和 runbook 中抽取重要事件。

事件记忆只保留以后会影响判断的节点，例如失败原因、成功方案、关键迁移、事故复盘、用户明确改变方向的决定。

## 什么时候更新

- 某次失败已经找到明确原因，未来可能复发
- 某次成功方案被验证有效，未来可能复用
- 某次迁移、回滚、事故、重大决策会影响后续判断
- 滚动摘要里出现了应长期记住的事件节点

## 不该写什么

- 普通任务流水账
- 没有明确结果或原因的临时观察
- 已经完全转化为 runbook、skill 或设计文档且不再需要事件索引的重复内容
- 与 \`ROLLING_SUMMARY.md\` 相同的任务回复、prompt 或阶段流水账

## 维护规则

- 每条事件必须能指回原始来源。
- 事件应写清“发生了什么、结果或原因是什么、可复用结论是什么”。
- 如果事件形成稳定规则，应继续上提到 L3 项目/用户画像或 L4 程序性经验。

## 当前事件

starter 默认不预置事件。接入真实项目后，从第一条真正影响后续判断的事件开始维护下表。

| 日期 | 类型 | 事件 | 结果/原因 | 可复用结论 | 来源 |
| --- | --- | --- | --- | --- | --- |
`,
  projectContext: `---
memory_type: project_context
scope: project
status: active
last_verified_at: template-fill-when-adopted
source_of_truth: .ch/docs/memory/PROJECT_CONTEXT.md
derived_from: []
supersedes: []
related_paths: []
---

# 项目上下文

这个文件只保留**跨会话优先需要知道**、且相对稳定的项目级事实。

## 什么时候更新

- 项目目标结构发生稳定变化
- 核心构建/测试命令变化
- 新增或调整跨模块边界、关键约束、关键入口
- 某项规则已经足够稳定，值得从计划或规格文档上提

## 不该写什么

- 单次任务的临时背景
- 只在某一阶段有效的操作细节
- 大段架构解释
- 无来源的推断

## 建议结构

### 项目目标

- starter 默认留空；接入真实项目后补充 3 到 5 条长期有效目标。

### 关键路径

- starter 默认留空；接入真实项目后补充核心目录、入口文件、关键脚本。

### 核心命令

- starter 默认留空；接入真实项目后补充 build、test、dev、lint 等最小命令集。

### 跨模块约束

- starter 默认留空；接入真实项目后补充必须优先遵守的边界。

### 事实来源

- starter 默认留空；接入真实项目后链接到对应 \`ARCHITECTURE.md\`、执行计划或规格。
`,
  userPreferences: `---
memory_type: user_preferences
scope: global
status: active
last_verified_at: template-fill-when-adopted
source_of_truth: .ch/docs/memory/USER_PREFERENCES.md
derived_from: []
supersedes: []
related_paths: []
---

# 用户偏好

这个文件只记录**用户明确表达过**、且希望长期保持的协作或实现偏好。

## 什么时候更新

- 用户明确要求长期保持某种实现、沟通、验证或工具使用方式
- 旧偏好被用户明确废弃或替换

## 不该写什么

- 代理自己的猜测
- 单次任务里的临时妥协
- 只出现一次、没有重复价值的口头偏好

## 建议结构

### 编码偏好

- starter 默认留空；接入真实项目后补充已确认的实现风格、约束和禁忌。

### 验证偏好

- starter 默认留空；接入真实项目后补充测试、构建、交付验证方面的稳定要求。

### 沟通偏好

- starter 默认留空；接入真实项目后补充用户希望长期保持的沟通方式。

### 工具偏好

- starter 默认留空；接入真实项目后补充常用工具优先级、禁用项或审批边界。

### 事实来源

- 每条偏好都应能追溯到用户明确表达的位置，例如 \`AGENTS.md\`、规格、计划或已确认的交互结论。
`,
  pendingItems: `---
memory_type: pending_items
scope: project
status: active
last_verified_at: template-fill-when-adopted
source_of_truth: .ch/docs/memory/PENDING_ITEMS.md
derived_from: []
supersedes: []
related_paths: []
---

# 未完成事项

这个文件只保留**跨会话仍然开放**、且需要后续继续跟进的事项。

## 什么时候更新

- 一个任务本轮未做完，但明确还有下一步
- 已对用户作出承诺，但尚未完成
- 某项后续动作被记录进技术债或后续阶段

## 不该写什么

- 已完成事项
- 没有 owner 或来源的模糊想法
- 长期产品 backlog 的全部明细

## 维护规则

- 每一项都应写清楚：状态、owner、来源、下一步。
- 完成后应尽快删除，或迁移到对应历史文档，不在这里堆积“已完成”记录。
- 如果事项已经升级成正式计划，应优先链接计划，而不是在这里重复写细节。

## 当前开放事项

starter 默认不预置事项。接入真实项目后，从第一条开放事项开始维护下表。

| 事项 | 状态 | Owner | 来源 | 下一步 |
| --- | --- | --- | --- | --- |
`,
  activeRisks: `---
memory_type: active_risk
scope: project
status: active
last_verified_at: template-fill-when-adopted
source_of_truth: .ch/docs/memory/ACTIVE_RISKS.md
derived_from: []
supersedes: []
related_paths: []
---

# 活跃风险

这个文件只记录**当前仍有效**、且在后续任务中需要优先留意的风险。

## 什么时候更新

- 某项风险已被确认存在，但还没有彻底关闭
- 某项能力上线、迁移或重构后仍需观察
- 某个外部依赖、环境约束或历史坑点仍可能复发

## 不该写什么

- 已经彻底关闭的风险
- 没有实际影响面的空泛担忧
- 已经迁入执行计划归档、经验教训或事实来源的历史问题

## 维护规则

- 每条风险至少写清楚：风险、影响、当前缓解、来源。
- 风险关闭后，应尽快移除，必要时沉淀到对应 runbook 或历史归档。
- 如果风险已经进入正式计划，应优先链接计划，而不是在这里重复长篇背景。

## 当前风险

starter 默认不预置风险。接入真实项目后，从第一条真实有效的风险开始维护下表。

| 风险 | 影响 | 当前缓解 | 来源 |
| --- | --- | --- | --- |
`,
  lessonsLearned: `---
memory_type: lesson
scope: project
status: active
last_verified_at: template-fill-when-adopted
source_of_truth: .ch/docs/memory/LESSONS_LEARNED.md
derived_from: []
supersedes: []
related_paths: []
---

# 经验教训

这个文件只记录**已经验证、值得重复使用或长期规避**的经验结论。

## 什么时候更新

- 某个问题已经重复出现，且已经确认更好的长期做法
- 某个实现选择已经被验证有效，值得以后默认复用
- 某类错误虽然已修复，但还值得作为通用经验保留

## 不该写什么

- 还没验证的猜测
- 纯历史流水账
- 已经过时且无人再需要的旧经验

## 写法要求

- 经验应尽量写成“触发场景 -> 推荐动作 -> 来源”的格式。
- 如果它本质上是稳定规则，应迁到 \`AGENTS.md\`、\`ARCHITECTURE.md\`、\`.ch/docs/SECURITY.md\`、\`.ch/docs/TESTING.md\` 或必要 \`skills/\`。
- 如果它只是当前阶段风险，先迁到 \`ACTIVE_RISKS.md\`。

## 当前经验

starter 默认不预置经验。接入真实项目后，从第一条被验证的长期经验开始维护下表。

| 场景 | 推荐动作 | 来源 |
| --- | --- | --- |
`,
  pitfalls: `# 避坑指南索引

这个文件用于记录仍有行动价值的真实踩坑。starter 默认不预置条目，也不为空内容预建模块分片。

历史复盘（已修复、已废弃、仅历史版本有效）先放在 [PITFALLS_HISTORY.md](./PITFALLS_HISTORY.md)。

## 记录原则

- 只记录真实发生过、已确认会复发或仍需长期防回归的问题。
- 每个条目必须写清楚“现象 → 触发条件/根因 → 长期规避 → 验证方式”。
- 如果问题已经被彻底修复或方案已废弃，不再留在主文件，迁移到历史归档。
- 条目状态尽量使用可执行语义：\`有效\`、\`需部署时检查\`、\`已规避\`、\`需观察\`。
- 同一主题超过 5 条仍有效条目，或单文件超过约 300 行时，再拆出专题文件并在本页建立索引。

## 当前有效条目

暂无。复制模板后，请从第一个真实、可复发且有长期规避价值的问题开始补充。

## 建议模板

\`\`\`md
## <坑点标题>

- 状态：有效 / 需部署时检查 / 已规避 / 需观察
- 首次发现：YYYY-MM-DD
- 适用范围：模块 / 环境 / 脚本 / 版本

### 现象
- 看到什么报错、错误行为或异常结果？

### 触发条件
- 在什么前提下会出现？

### 根因
- 已确认的根因是什么？如果只是推断，要明确写“推断”。

### 长期规避
- 以后应该怎么做，才能避免再次踩坑？

### 验证方式
- 修改后如何确认这个坑已被规避？

### 关联资料
- 相关代码路径、runbook、issue、设计文档、外部链接
\`\`\`

## 历史归档入口

- [PITFALLS_HISTORY.md](./PITFALLS_HISTORY.md)：已修复、已废弃、仅历史版本有效条目，保留完整追溯信息。
`,
};
