# Freshness Report

热区文档的 freshness 默认按 `30` 天阈值检查；如果存在 `last_verified_at`，优先使用该字段，否则回退到文件修改时间。

| 文档 | 状态 | Freshness | last_verified_at | modified_at | Read | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
| `.ch/docs/MEMORY.md` | `active` | `fresh` | 2026-12-06 | 2026-12-06T15:05:44+00:00 | ~19 | 这个文件定义：**信息第一次出现时写到哪里，什么时候上提，什么时候清理。** |
| `.ch/docs/memory/ACTIVE_RISKS.md` | `active` | `starter` | template-fill-when-adopted | 2026-05-21T02:07:45+00:00 | ~15 | starter placeholder |
| `.ch/docs/memory/EVENT_MEMORY.md` | `active` | `fresh` | 2026-12-06 | 2026-12-06T15:28:29+00:00 | ~18 | 这个文件是记忆金字塔的 **L2**：从滚动摘要、执行计划和 runbook 中抽取重要事件。 |
| `.ch/docs/memory/LESSONS_LEARNED.md` | `active` | `starter` | template-fill-when-adopted | 2026-05-21T02:07:45+00:00 | ~14 | starter placeholder |
| `.ch/docs/memory/PENDING_ITEMS.md` | `active` | `starter` | template-fill-when-adopted | 2026-05-21T02:07:45+00:00 | ~14 | starter placeholder |
| `.ch/docs/memory/PROJECT_CONTEXT.md` | `active` | `starter` | template-fill-when-adopted | 2026-05-21T02:07:45+00:00 | ~15 | starter placeholder |
| `.ch/docs/memory/README.md` | `active` | `fresh` | 2026-12-06 | 2026-12-06T15:05:44+00:00 | ~29 | 这里集中放默认优先召回的短记忆；它们提供跨会话入口，不替代设计文档、runbook、产品规格或执行计划。信息写入、上提、隐私处理和清理规则统一见[记忆流转规则] |
| `.ch/docs/memory/ROLLING_SUMMARY.md` | `active` | `starter` | template-fill-when-adopted | 2026-09-27T06:12:11+00:00 | ~22 | starter placeholder |
| `.ch/docs/memory/USER_PREFERENCES.md` | `active` | `starter` | template-fill-when-adopted | 2026-05-21T02:07:45+00:00 | ~15 | starter placeholder |

## Active Plan Activity

- `.ch/docs/exec-plans/active/2026-12-06-bugfix-review-provider-error-diagnostics.md` 最后修改于 2026-12-06T15:14:16+00:00，读取成本约 148 tokens
- `.ch/docs/exec-plans/active/2026-12-06-refactor-loop-review-storage-and-roster.md` 最后修改于 2026-12-06T14:50:57+00:00，读取成本约 321 tokens
