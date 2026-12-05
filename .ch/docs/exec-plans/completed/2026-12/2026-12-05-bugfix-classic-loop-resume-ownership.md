# 经典 Loop 中断续跑期间的父任务状态

- 日期：2026-12-05
- 类型：bugfix
- 状态：completed
- 负责人：Codex

## 背景与目标

群聊恢复原子任务后，宿主在 CLI 登记之前把已运行的父任务写回停止。恢复期间需要让群聊和主标签看到同一份执行权，并在子任务结束后交给原主任务。

## 范围与验收

- 经典 Loop 显式继续和切换模型共用子任务恢复协调器。它应在发布运行状态之前持有执行权，在子任务准备、执行、收尾及主任务接手期间维持该状态。
- 真实中止、启动失败和重复继续须保留原有语义。已有主控制器的等待和唤醒不能把恢复协调器当作第二个主控制器。
- 用指定任务的本机日志核对故障顺序。使用隔离数据验证任务状态与交接，运行相关 Node 测试、构建及 ontology 校验。

## 根因与决策

原记录在群聊续跑回执后 170 毫秒因 `runtime-owner-missing` 从运行转为停止。原实现已启动子任务恢复协调器，宿主收集活动任务时却只识别主控制器和已经登记的 CLI。现将协调器实际持有的任务计入宿主运行核对，并在原主任务取得执行权时交接。主控制器和恢复协调器分别等待各自的执行权释放。

真实宿主快速停止并继续时，旧主任务迟到的停止结果也可能覆盖新一轮。因此，旧运行仍在收尾时先等待其结束，再从当前持久化状态选取待续子任务。主任务接手时复核身份、活动子任务及终态。

## 验证

- `npm run build` 通过。
- 487 项 Node 回归通过。执行 `node --test dist/test/extensionHost/{loopModelSwitchResume,loopCrashRecovery,loopPlusEntryRouting,loopPlusRuntimeIntegration,loopWaitWatchdog,subtaskCliExecution,loopTaskStateMachine,loopMainDecisionParsing}.test.js dist/test/loop/{loopGroupChatCoordinator,loopGroupChatPanelState,loopOrchestrationOwnership,loopSubtaskLifecycle,loopGroupChat,loopPromptQueue}.test.js dist/test/session/conversationTabLock.test.js`。
- 在 macOS VS Code 1.149.0 的隔离 Extension Development Host 中，用本地 DSH 模拟模型运行经典 Loop。群聊继续一个含 4 个中断子任务和 1 个已完成子任务的合成记录，全部子调用运行期间检查磁盘状态和群聊中止按钮。4 项完成后原主会话收到一次继续调用。最终候选在 3 个新宿主内连续通过，均正常退出。使用同一共享入口的 Loop+ 场景 `node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=group-continue-panel` 也通过。
- ontology 校验及 9 项工具测试通过。恢复设计、功能清单与运行时 ontology 已同步。用户原任务仅作为只读诊断证据，测试均使用隔离任务。
