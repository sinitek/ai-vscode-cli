# 经典 Loop 收尾报告恢复

- 日期：2026-12-13
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-13
- claim_ttl：本次会话
- handoff_to：

## 背景

经典 Loop 子任务的 CLI 已结束但完成提交竞争失败时，任务记录可能保留 `running + finishing`。群聊把该组合显示为“汇报中”，巡检重复尝试也会因成员已脱离活动列表而返回 `replaced`，导致主任务不能继续处理。

## 目标

以沟通文件中的真实执行报告作为分流依据。有报告的收尾成员结算为 completed 并唤醒主任务。无报告的收尾成员恢复为可派发状态并唤醒主任务重新执行。群聊不再显示误导性的“汇报中”或“阻塞中”。

## 范围

- 经典 Loop 收尾成员的持久化结算与巡检恢复。
- 主任务唤醒与重新派发门禁。
- 群聊状态投影和相关回归测试。
- 产品规格与运行设计事实同步。

## 非目标

- 不改变 Loop+ 的验收状态机。
- 不迁移现有用户任务文件，不直接修改用户本地运行数据。
- 不改变真正执行中的 running、真实失败或用户主动停止语义。

## 验收标准

- [x] 收尾成员有真实沟通报告时最终显示 completed，主任务被唤醒且只处理一次。
- [x] 收尾成员无真实沟通报告时恢复 pending 并唤醒主任务，不显示 blocked 或 reporting。
- [x] 迟到旧回报、重复回报和新 attempt 不覆盖当前任务。
- [x] 巡检、执行完成回调与主任务每轮决策均可处理活动列表已丢失的收尾成员。

## 影响面

- 代码目录：`src/extensionHost/loopOrchestration.ts`、`src/extensionHost/promptRunRuntime.ts`、`src/loopGroupChatPanelState.ts`、`src/webview/loopGroupChatPanel.ts`
- 测试目录：`src/test/extensionHost/loopWaitWatchdog.test.ts`、`src/test/extensionHost/subtaskCliExecution.test.ts`、`src/test/extensionHost/loopCrashRecovery.test.ts`、`src/test/extensionHost/loopMainDecisionParsing.test.ts`、`src/test/loop/loopSubtaskLifecycle.test.ts`、`src/test/loop/loopGroupChatPanelState.test.ts`、`src/test/loop/loopGroupChatPanel.test.ts`
- 文档目录：`.ch/docs/design-docs/loop-crash-recovery.md`、`.ch/docs/product-specs/FEATURE_INVENTORY.md`

## 风险与缓解

- 报告模板被误判为真实报告。只接受 `## 执行报告` 章节内的非模板正文，并核对文件修改时间不早于当前 attempt 启动。
- 无报告成员被重复派发。恢复写入采用当前 task 文件与 updatedAt 条件，并清除旧 attempt 身份后再唤醒主任务。

## 验证计划

- 最小相关验证：`npm run build` 通过
- 单元自测命令：`node --test dist/test/extensionHost/loopWaitWatchdog.test.js dist/test/extensionHost/subtaskCliExecution.test.js dist/test/extensionHost/loopCrashRecovery.test.js dist/test/extensionHost/loopMainDecisionParsing.test.js dist/test/loop/loopSubtaskLifecycle.test.js dist/test/loop/loopGroupChatPanelState.test.js dist/test/loop/loopGroupChatPanel.test.js`，412 项通过
- 扩展验证：未运行真实 Extension Host。状态投影、模板与交互已有定向单测覆盖。

## 测试与清单同步

- 单元测试新增/更新：覆盖有报告完成、无报告重新执行、群聊状态投影。
- 单元自测结果：上述 7 个编译后测试文件 412/412 通过。
- 失败处理记录：初次定向回归发现报告章节解析将模板说明后的标题误读为报告正文；解析器与模板回归已修正，最终重新构建及 412 项回归通过。
- 功能清单：已同步经典 Loop 巡检与报告恢复行为。
- 相关文档同步：`.ch/docs/design-docs/loop-crash-recovery.md`、`.ch/docs/product-specs/FEATURE_INVENTORY.md` 与 ontology 已更新并校验。

## 任务列表

- [completed] 修复收尾成员结算、主循环发现和巡检恢复
- [completed] 修复群聊状态投影
- [completed] 补充报告时效、身份、主循环唤醒和巡检回归测试
- [completed] 完成最终定向验证并同步事实文档

## 决策记录

- 2026-12-13：有真实沟通报告的收尾成员按完成处理，无报告成员恢复派发，避免误报阻塞。

## 当前结论

已修复终态提交要求活动成员导致的报告丢失。当前 attempt 的非模板沟通报告会结算 completed；无当前报告的 finishing attempt 清理旧身份并恢复 pending。执行器返回和主任务新一轮决策都会恢复，五分钟巡检负责宿主重建兜底。`npm run build`、7 个编译后回归文件的 412 项单测、`npm run validate:whitespace`、`python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 及 ontology 9 项单测均通过。修复已完成，尚未运行真实 Extension Host 场景。
