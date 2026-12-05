# Loop+ 交付摘要和群聊复制修复

- 日期：2026-12-04
- 类型：bugfix
- 状态：completed
- 负责人：Codex
- 关联计划：无
- 归档日期：2026-12-05

## 背景与目标

Loop+ 各阶段仍可能提示模型生成或核对 SHA-256，内部回执、诊断标识、报告路径和锁路径也使用 SHA-256。群聊时间线无法选择或整条复制消息。本次清除 Loop+ 提示、验收和 Loop+-专用内部路径中的 SHA-256 工作，并恢复群聊整条原文复制和选区复制。共享工作区与主机身份标识保持其既有逻辑。

## 已完成范围

- 首次执行、续跑、返工、主任务提示、子任务报告和 reviewer 提示均不包含 SHA-256 工作要求或术语，历史报告只作为交付证据。
- Loop+-专用回执、诊断匿名标识、报告路径和冻结批次关联不使用 SHA-256。执行权使用新文件名，并为仍按旧协议领取同一任务的宿主保留兼容文件名，见[跨版本执行权修复](2026-12-04-bugfix-loop-plus-per-task-ownership.md)。
- 群聊正文提供整条原文和选区复制，动态内容替换时保留正在操作的选区，编辑框保持原有复制行为。
- 功能清单已记录群聊逐条原文复制、选区复制、刷新时保留选区及宿主剪贴板边界。

## 影响面与证据

- 代码：`src/loopPlusReviewScope.ts`、`src/extensionHost/loopPlusPromptBuilders.ts`、`src/extensionHost/loopPlusReviewPrompt.ts`、`src/webview/loopGroupChatPanel.ts`、`src/webview/loopGroupChatPanelTypes.ts`、`src/webview/loopGroupChatPanelStyles.ts`
- 文档：并行审查设计、Loop+ 调度设计、功能清单、Ontology
- 静态核对：`src/loopPlusReviewScope.ts` 使用实际交付、执行命令和观察结果作为证据规则；Loop+ 提示、回执、诊断及材料模块中未检出 SHA-256，`src/loopPlusHostOwnership.ts` 仅为旧宿主互斥兼容保留旧文件名计算，新文件名采用任务 ID 编码。
- 复制实现：`src/webview/loopGroupChatPanel.ts` 将整条原文和选区交给宿主剪贴板，跳过编辑控件并在动态更新时延后替换含活动选区的内容；样式允许正文选中。
- 回归覆盖：`src/test/loop/loopGroupChatPanel.test.ts` 已有宿主剪贴板用例；`scripts/loop_plus_continue_refresh_smoke.cjs` 已有整条复制和选区复制的 Chromium 场景。这里记录用例存在，不将其视为本次运行通过。
- 本次为文档整理，只做静态核对；原计划没有完整的构建、Chromium 或本体验证通过记录，不补写运行结论。

## 当前结论

按 2026-12-05 的计划清理要求，以已确认的摘要要求清理和群聊复制实现结项归档。
