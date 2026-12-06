# Observation Registry

这是 generated-only 的轻量 observation registry。它把热区、开放事项、风险、经验和 active plans 转成可按 ID 召回的结构化条目。

## mem-5daead0d5f - 事件记忆

- Type: `event`
- Topic: `event`
- Read: ~46 tokens
- Source: `.ch/docs/memory/EVENT_MEMORY.md`
- Source kind: `memory_doc`
- Content hash: `5daead0d5ffef8f1551fd8745e83ae99f01e57bd34cb03087156c6f9b50d4c1e`
- Concepts: `procedure`
- Files: `../TESTING.md`, `../design-docs/loop-plus-scheduling.md#完成回复遇到任务存储锁`, `../design-docs/loop-plus-scheduling.md#状态感知决策形状`, `../design-docs/loop-subtask-session-reuse.md`, `../product-specs/FEATURE_INVENTORY.md#当前清单`, `../runbooks/PITFALLS.md#loop-并行验收回执解析失败`, `.ch/docs/design-docs/loop-plus-scheduling.md#协议失败后的自动续跑`, `.ch/docs/design-docs/loop-subtask-session-reuse.md`, `.ch/docs/design-docs/vscode-cli-extension-runtime.md#Tab-运行状态与配置协调`, `.ch/docs/exec-plans/completed/2026-10/2026-10-27-bugfix-kimi-replay-model-selection.md#验收标准`, `.ch/docs/exec-plans/completed/2026-10/2026-10-27-feature-kimi-config-simplification.md#2026-10-27-思考声明回归修复`, `.ch/docs/exec-plans/completed/2026-10/2026-10-27-feature-kimi-model-management.md#当前结论`

Subtitle: L2 event_memory / memory-pyramid

Facts:
- 这个文件是记忆金字塔的 **L2**：从滚动摘要、执行计划和 runbook 中抽取重要事件。
- Source of truth: .ch/docs/memory/EVENT_MEMORY.md

Narrative:

这个文件是记忆金字塔的 **L2**：从滚动摘要、执行计划和 runbook 中抽取重要事件。

## mem-78d1570102 - Loop 验收选序、任务记录读取与群聊成员展示重构

- Type: `plan`
- Topic: `plan`
- Read: ~61 tokens
- Source: `.ch/docs/exec-plans/active/2026-12-06-refactor-loop-review-storage-and-roster.md`
- Source kind: `active_plan`
- Content hash: `78d1570102ca93144beb31565b4f1d849da87f3a2045ebdc5ffc142a37673265`
- Concepts: `open-loop`

Subtitle: Active execution plan

Facts:
- 日期：2026-12-06 类型：refactor 状态：in-progress 负责人：Loop+ 主审协调，三个实现任务分别负责一个模块 关联计划：无
- Modified at: 2026-12-06T14:50:57+00:00

Narrative:

日期：2026-12-06 类型：refactor 状态：in-progress 负责人：Loop+ 主审协调，三个实现任务分别负责一个模块 关联计划：无

## mem-58bba03f5f - 并行验收供应商流错误诊断

- Type: `plan`
- Topic: `plan`
- Read: ~38 tokens
- Source: `.ch/docs/exec-plans/active/2026-12-06-bugfix-review-provider-error-diagnostics.md`
- Source kind: `active_plan`
- Content hash: `58bba03f5fbe0abbca9369754bbaa5a9eecad8385c28ce5c30b68a308ce2cc89`
- Concepts: `open-loop`, `problem-solution`

Subtitle: Active execution plan

Facts:
- 日期：2026-12-06 类型：bugfix 状态：in-progress
- Modified at: 2026-12-06T15:14:16+00:00

Narrative:

日期：2026-12-06 类型：bugfix 状态：in-progress

## mem-c1d7e714b7 - 记忆流转规则

- Type: `rule`
- Topic: `rule`
- Read: ~39 tokens
- Source: `.ch/docs/MEMORY.md`
- Source kind: `memory_doc`
- Content hash: `c1d7e714b7e6c4976f0acfe2caff3fd8bfa441accb5b8b14f663d6735c3e709e`
- Concepts: `general`
- Files: `.ch/docs/exec-plans/README.md`, `.ch/docs/generated/`, `.ch/docs/generated/memory-index/.local/`, `.ch/docs/ontology/`

Subtitle: operational_hot_zone / memory-rules

Facts:
- 这个文件定义：**信息第一次出现时写到哪里，什么时候上提，什么时候清理。**
- Source of truth: .ch/docs/MEMORY.md

Narrative:

这个文件定义：**信息第一次出现时写到哪里，什么时候上提，什么时候清理。**

## mem-400ba8e932 - 热区记忆面

- Type: `rule`
- Topic: `procedure`
- Read: ~69 tokens
- Source: `.ch/docs/memory/README.md`
- Source kind: `memory_doc`
- Content hash: `400ba8e9329c57a5d9318548f62ef9193e1f78c1cc11eea53273e022723e2dc8`
- Concepts: `procedure`
- Files: `../MEMORY.md`

Subtitle: operational_hot_zone / hot-memory

Facts:
- 这里集中放默认优先召回的短记忆；它们提供跨会话入口，不替代设计文档、runbook、产品规格或执行计划。信息写入、上提、隐私处理和清理规则统一见[记忆流转规则](../MEMORY.md)。
- Source of truth: .ch/docs/memory/README.md

Narrative:

这里集中放默认优先召回的短记忆；它们提供跨会话入口，不替代设计文档、runbook、产品规格或执行计划。信息写入、上提、隐私处理和清理规则统一见[记忆流转规则](../MEMORY.md)。
