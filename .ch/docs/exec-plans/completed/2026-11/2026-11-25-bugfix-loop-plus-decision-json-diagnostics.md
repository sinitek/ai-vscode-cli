# Loop+ 主决策 JSON 格式诊断

- 日期：2026-11-25
- 类型：bugfix
- 状态：completed
- 归档日期：2026-12-03
- 关联计划：[子任务验收规范](2026-11-25-feature-loop-plus-subtask-acceptance-standards.md)保留独立验收责任

## 背景与已交付范围

历史记录分别确认了未知验收关联与开放批次内普通派发两种拒绝。首次出现版本未确认。长期方案见 [Loop+ 决策可靠性](../../../../../docs/LOOP_PLUS_DECISION_RELIABILITY.md)。

- 解析器保留 JSON 和既有 JSONC 兼容，区分格式、字段和宿主状态拒绝。已知字段问题返回受控原因码和适用字段位置。分类修正使用 `backend`、`frontend`、`general`，逐项区分同 ID 返工与 `independentSubtaskIds`。
- 宿主从冻结 step 和调度快照提供状态形状。开放批次优先按序逐项验收，报告按 FIFO 前缀确认，普通派发仅在宿主明确开放窗口且整批通过预检时应用。
- 协议拒绝后在原会话依据重新规划的 step 生成安全修正提示。日志保留受控诊断，回复正文、提示词、自由文本拒绝理由、凭据和本地路径均不进入该日志。
- 三次自动请求上限属于早期实现。提交 `419f301a` 后，连续拒绝计数仅用于观测。现行行为及停止、继续、部分接受的边界见 [Loop+ 调度设计](../../../design-docs/loop-plus-scheduling.md#协议失败后的自动续跑)。

## 验证与文档

- lp319 隔离构建通过，`loopPlusDecision.test.js` 通过 48 项。lp320 构建通过，契约与提示及宿主开窗定向分别通过 58、2 项。该次相邻套件另有 10 项失败，集中在旧 `protocolMiss` 断言。
- lp321 构建通过，协议修正、决策策略及编排定向通过 236 项，覆盖该快照的恢复与队列门禁。lp399 的后续历史快照记录预算回归 2 项、暂停记录 6 项通过，另有旧编排兼容用例失败和未决 Promise 中断。这些结果各自对应原快照。
- 后续 [决策回执交接](../2026-12/2026-12-03-bugfix-loop-plus-decision-receipt.md)记录 649 项定向、macOS 规定回归 1,889 项以及合成故障回放，覆盖该次交接和诊断修订。
- 决策诊断与状态形状已同步到 [功能清单](../../../product-specs/FEATURE_INVENTORY.md#loop-协议失败自动续跑)、[调度设计](../../../design-docs/loop-plus-scheduling.md#状态感知决策形状)与 [运行时本体](../../../ontology/domains/cli-plugin-runtime.json)。

## 归档结论

归档覆盖已实现的拒绝诊断、状态示例与协议纠正，以及相应快照的验证。逐 CLI 原生 schema、灰度指标、技能沉淀和原任务未执行的宿主验证从归档验收范围移除。历史标题联合隔离烟测的实际结果见 [CLI 运行时收敛](2026-11-24-refactor-cli-runtime-policy-convergence.md)。
