# 经典 Loop 补派和等待时更新总体进度

- 日期：2026-12-05
- 类型：feature
- 状态：completed
- 关联计划：[经典 Loop 子任务完成后补派](2026-12-05-feature-classic-loop-child-refill.md)

## 目标与验收

主任务在补派或等待时按本次已收到的有效交付估算总体进度。首轮、无新交付和重复唤醒保留原值。决策期间到达的报告留给后一轮，最终完成时为 100%。

## 实施与验证

- 在经典子任务提交汇报时标记顺序，主任务在调用模型前记录可用报告。手动续跑与正常完成共用此路径，兼容已有任务记录。
- 同步主任务提示、产品规格及 ontology。使用可控并发回归观察补派、等待和晚到报告，运行构建、相关 Node 测试与 ontology 校验。

## 验证结果

- 通过模拟模型的四项工作量回复验证了实际编排、解析和状态写入。A 仍运行时，B 完成触发补派 C 并写入 40%。收到 C 的汇报后选择等待并写入 70%，此时才到达的 A 汇报在下一轮出现，任务完成后写入 100%。
- 回归覆盖相同毫秒的多个报告、重复决策、追加需求、旧记录和手动续跑。首次定向运行时，提示规则的构建索引早于正文修改；重新构建后，完整和索引两种提示均通过。
- `npm run build` 成功。`node --test dist/test/extensionHost/{subtaskCliExecution,loopTaskStateMachine,loopMainDecisionParsing,loopCrashRecovery,loopModelSwitchResume,loopWaitWatchdog,extensionHostExtractionContracts,loopPlusOrchestration}.test.js dist/test/loop/{loopSubtaskLifecycle,loopParallel,loopTaskStore,loopTaskStoreCoreCoverage,loopTaskStorePersistence,loopGroupChatPanel,loopPlusDecision,loopPlusDecisionContract}.test.js dist/test/core/promptRuleLibrary.test.js` 执行 819 项，全部通过。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过，ontology 工具的 9 项 Python 测试通过。验证范围为当前工作区源码和模拟模型回复。
