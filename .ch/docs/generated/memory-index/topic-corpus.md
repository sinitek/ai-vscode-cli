# Topic Corpus

这个文件把 observation entries 按 topic 分组，作为跨任务复用和 reference pack 导出的轻量 corpus 起点。

## plan

- Entries: 2
- Estimated read cost: ~99 tokens

- `mem-78d1570102` `plan` Loop 验收选序、任务记录读取与群聊成员展示重构 -> `.ch/docs/exec-plans/active/2026-12-06-refactor-loop-review-storage-and-roster.md`
- `mem-58bba03f5f` `plan` 并行验收供应商流错误诊断 -> `.ch/docs/exec-plans/active/2026-12-06-bugfix-review-provider-error-diagnostics.md`

## event

- Entries: 1
- Estimated read cost: ~46 tokens

- `mem-5daead0d5f` `event` 事件记忆 -> `.ch/docs/memory/EVENT_MEMORY.md`

## procedure

- Entries: 1
- Estimated read cost: ~69 tokens

- `mem-400ba8e932` `rule` 热区记忆面 -> `.ch/docs/memory/README.md`

## rule

- Entries: 1
- Estimated read cost: ~39 tokens

- `mem-c1d7e714b7` `rule` 记忆流转规则 -> `.ch/docs/MEMORY.md`

## Topic Reuse Hint

如果某个 topic 已经稳定，应优先回链对应原始事实来源、runbook、design docs 和 core skills；不要把 generated corpus 本身复制成唯一事实来源。
