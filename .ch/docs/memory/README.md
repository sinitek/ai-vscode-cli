---
doc_type: memory_index_rules
scope: global
status: active
last_verified_at: 2026-12-06
source_of_truth: .ch/docs/memory/README.md
derived_from:
  - .ch/docs/MEMORY.md
supersedes: []
related_paths:
  - .ch/docs/generated/memory-index/
---

# 热区记忆面

这里集中放默认优先召回的短记忆；它们提供跨会话入口，不替代设计文档、runbook、产品规格或执行计划。信息写入、上提、隐私处理和清理规则统一见[记忆流转规则](../MEMORY.md)。

## 文件分工

- `ROLLING_SUMMARY.md`：L1 滚动摘要。压缩较旧、分散但仍有跨会话价值的阶段信息。
- `EVENT_MEMORY.md`：L2 事件记忆。记录失败原因、成功方案、迁移/回滚/事故/关键决策等重要事件。
- `PROJECT_CONTEXT.md`：项目级稳定上下文。记录跨模块约束、关键路径、核心命令、长期有效的结构结论。
- `USER_PREFERENCES.md`：用户明确表达过、希望长期保持的协作和实现偏好。
- `PENDING_ITEMS.md`：跨会话未完成事项、明确承诺和后续跟进点。
- `LESSONS_LEARNED.md`：已验证、值得复用的经验与反模式结论。
- `ACTIVE_RISKS.md`：当前仍有效、尚未关闭的风险和观察点。

## 体积上限

为了保证“先读成本”稳定，建议保持下面的上限：

- `ROLLING_SUMMARY.md`：不超过 10 条阶段摘要
- `EVENT_MEMORY.md`：不超过 30 条重要事件
- `PROJECT_CONTEXT.md`：不超过 20 条有效要点
- `USER_PREFERENCES.md`：不超过 15 条明确偏好
- `PENDING_ITEMS.md`：不超过 20 条开放事项
- `LESSONS_LEARNED.md`：不超过 20 条稳定经验
- `ACTIVE_RISKS.md`：不超过 15 条有效风险

超过上限时，应先合并、提炼或清理，而不是继续堆叠。

## 阅读顺序

复杂任务按以下顺序召回；按本次主题展开所需条目即可，不必逐篇通读：

1. `ROLLING_SUMMARY.md`
2. `EVENT_MEMORY.md`
3. `PROJECT_CONTEXT.md`
4. `USER_PREFERENCES.md`
5. `ACTIVE_RISKS.md`
6. `PENDING_ITEMS.md`
7. 再跳转到关联的 `exec-plans/`、`design-docs/`、`runbooks/`、`product-specs/`

## 相关流程

热区文件是可审阅的 Markdown 事实来源。需要生成索引或召回包时，使用 `memory-indexer`、`memory-recall` 或 `memory-consolidator`；生成物的位置、隐私过滤和重建规则见[记忆流转规则](../MEMORY.md)。条目字段和填写示例见[热区记忆维护指南](../runbooks/memory-maintenance.md)。
