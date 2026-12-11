# 定时任务停机与执行交接结果

- 日期：2026-12-10
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-10
- claim_ttl：本轮
- handoff_to：无

## 背景

定时任务调度器把 executor 正常返回等同于任务已执行。扩展停机时，Vibe/Loop/Loop+ 路径可能在运行接管前正常返回，调度器因而误写 completed；停机也没有阻止当前到期批次派发后续任务。反过来，已经接管的任务若仍留在 running，重启恢复为 pending 会重复派发。

## 目标

用明确的执行结果和可持久化交接点区分未开始与已接管任务。未接管任务保留 pending 供重启恢复；已接管任务记录 completed 防止重复派发；停机后不启动同批后续任务。

## 范围

- `src/scheduledTaskStore.ts` 的执行器契约及调度状态转换。
- `src/extensionHost/scheduledTaskExecution.ts` 为 Vibe、Loop、Loop+ 传递真实交接信号。
- `src/extension.ts` 将交接点绑定到提示词运行接管或 Loop 主任务所有权接管。
- 定向回归测试、定时任务功能清单和 Ontology 事实。

## 非目标

- 不改变提示词、模型、工作区、CLI 或附件路由。
- 不改变运行中实际 CLI/Loop 的停止处理。
- 不处理独立于扩展停机的多窗口任务租约。

## 验收标准

- [x] executor 未交接即返回时任务恢复为 pending，且不会在同一轮立即忙循环。
- [x] 扩展停机阻止同批后续任务启动。
- [x] Vibe 与 Loop/Loop+ 的运行时接管会先持久化完成，重启不会重复派发已接管任务。
- [x] 正常交接、执行异常、已有 running 恢复和工作区隔离保持正确。
- [x] 构建、最小相关测试和 Ontology 校验通过。

## 影响面

- 代码目录：`src/`、`src/test/`
- 文档目录：`.ch/docs/product-specs/`、`.ch/docs/ontology/`
- 配置与脚本：无

## 风险与缓解

- 风险：交接点过早会把未实际接管的提示标为完成。
- 缓解：Vibe 只在提示词运行通过停机/目标/会话门禁后触发；Loop/Loop+ 只在任务运行所有权获取后触发；用未开始、已交接停机和失败回归锁定边界。

## 验证计划

- 最小相关验证：`npm run build`；`node --test dist/test/scheduledTaskStore.test.js dist/test/extensionHost/scheduledTaskConfigOwnership.test.js`
- 单元测试变化：扩展调度器停止、执行未开始、已交接回执及重启不重派；执行器 Vibe/Loop/Loop+ 交接回调。
- 扩展验证：Ontology 校验、whitespace 校验。

## 测试与清单同步

- 单元测试新增/更新：更新调度器、scheduled executor 和预写消息恢复用例。
- 单元自测结果：最新基线加本任务代码通过 `npm run build`；五个定向测试文件 64/64 通过；Ontology 校验通过且 ontology tests 9/9；whitespace 校验通过。
- 失败处理记录：实现前新增的停机回归按预期失败，确认停机后的 executor 仍被调用；修复后通过。
- 功能清单：需要更新交接后任务完成与停机恢复说明。
- 相关文档同步：已更新 `plugin.scheduled_task` 与 `plugin.rule.scheduled_task_one_shot_lifecycle`。

## 任务列表

- [x] 核对当前实现、测试入口、产品清单和 Ontology。
- [x] 先补确定性停机/交接回归测试。
- [x] 实施 scheduler、executor 和 extension handoff 契约。
- [x] 同步功能清单及 Ontology，完成测试验证。
- [x] 生成基线和仅本任务差异清单。

## 决策记录

- 2026-12-10：采用执行器同步回调持久化 handoff，使 running 只在运行接管前短暂存在。handoff 后即使 CLI 被停机中断，定时任务本身已被消费，不在重启后重发；handoff 前的任务保持 pending。

## 当前结论

已交付定时任务 handoff 结果契约、停机批次截断与稳定预写消息去重。最终 worktree 基线提交为 `cc77c7ad`，包含主工作区当时最新的 58 项文件变化。最新基线 `cc77c7ad` 上通过 `npm run build`、64 项定向测试、Ontology 校验与 9 项 Ontology 测试、whitespace 校验。未运行全量单测、真实 CLI 或 Windows 原生扩展宿主。仅执行单元与宿主模拟测试，不依赖真实 CLI 配置或运行数据。
