# Loop+ 交付摘要和群聊复制修复

- 日期：2026-12-04
- 类型：bugfix
- 状态：in-progress
- 负责人：Codex
- 关联计划：无

## 背景与目标

Loop+ 各阶段仍可能提示模型生成或核对 SHA-256，内部回执、诊断标识、报告路径和锁路径也使用 SHA-256。群聊时间线无法选择或整条复制消息。本次清除 Loop+ 提示、验收和 Loop+-专用内部路径中的 SHA-256 工作，并恢复群聊整条原文复制和选区复制。共享工作区与主机身份标识保持其既有逻辑。

## 验收标准

- 首次执行、续跑、返工、主任务提示、子任务报告和 reviewer 提示均不包含 SHA-256 工作要求或术语，历史报告只作为交付证据。
- Loop+-专用回执、诊断匿名标识、报告路径和冻结批次关联不使用 SHA-256。执行权使用新文件名，并为仍按旧协议领取同一任务的宿主保留兼容文件名，见[跨版本执行权修复](../completed/2026-12/2026-12-04-bugfix-loop-plus-per-task-ownership.md)。
- 群聊正文提供整条原文和选区复制，动态内容替换时保留正在操作的选区，编辑框保持原有复制行为。
- 定向单测、Chromium 交互验证、构建、产品清单、Ontology 校验均通过。

## 影响面与验证

- 代码：`src/loopPlusReviewScope.ts`、`src/extensionHost/loopPlusPromptBuilders.ts`、`src/extensionHost/loopPlusReviewPrompt.ts`、`src/webview/loopGroupChatPanel.ts`、`src/webview/loopGroupChatPanelTypes.ts`、`src/webview/loopGroupChatPanelStyles.ts`
- 文档：并行审查设计、Loop+ 调度设计、功能清单、Ontology
- 验证：相关 build 后运行提示词与群聊回归，并运行 `node --test scripts/loop_plus_continue_refresh_smoke.cjs` 和 Ontology validate。
