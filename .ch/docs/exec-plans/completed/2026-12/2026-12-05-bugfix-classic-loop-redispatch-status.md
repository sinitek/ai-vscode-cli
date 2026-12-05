# 经典 Loop 复用子任务 ID 后的运行状态

- 日期：2026-12-05
- 类型：bugfix
- 状态：completed
- 负责人：Codex

## 范围与验收

同一成员再次派发时应立即占用名额、显示运行中，保留可续接的会话。新增汇报应在本次执行结算后唤醒主任务。检查旧版留下的活动成员与完成状态矛盾，只在启动和结算记录足以区分执行轮次时还原。显式停止、真实结算和 Loop+ 用作反例。

## 验证计划

先用状态机、磁盘读取及并发编排回归验证派发和结算。再用指定任务的只读数据及巡检测试核对五分钟检查的触发条件，最后执行构建和 ontology 校验。

## 根因和处理

经典派发合并同 ID 记录时继承了上次的完成状态，后续补派根据该状态过滤活动成员，又可能遗漏仍在执行的同级成员。现在派发保留会话绑定，启动或续跑按本次执行更新状态，历史结论留在轮次和沟通记录。旧版记录的最新启动晚于成员状态，且启动后没有结算和报告时，可恢复活动成员；已经漏出活动列表时还要求有此前成功轮次佐证。

五分钟巡检根据当前宿主的等待批次及真实调用判断是否失联。本机任务的两个再派成员都在执行，其中一项结束后 69 毫秒，下一次主决策即开始。后续在第 14 轮只读加载现场任务，活动列表遗漏的成员得到还原，群聊显示两项在执行。定时器按既有条件运行。

## 验证结果

- 修复前，复用 ID 的派发及旧记录读取两条回归均得到错误的 completed。修复后，执行 `npm run build` 并运行以下 12 个测试文件，370 项通过。补充直接续跑的断言后再运行巡检文件，15 项通过。
- `node --test --test-timeout=30000 dist/test/extensionHost/{loopTaskStateMachine,subtaskCliExecution,loopMainDecisionParsing,loopModelSwitchResume,loopWaitWatchdog,loopCrashRecovery}.test.js dist/test/loop/{loopTaskStore,loopTaskStoreCoreCoverage,loopTaskStorePersistence,loopGroupChatPanelState,loopSubtaskLifecycle,loopMainDecisionHelper}.test.js`。并发夹具按实际空余名额返回决策，并核对迟到的汇报和未消费的汇报在下一轮合并审阅。
- 本机实证采用任务记录与日志，只在内存中运行新版读取与群聊投影。工作区构建未发布。产品清单、恢复设计、排障手册及 ontology 已同步，ontology 校验及 9 项工具测试通过。
