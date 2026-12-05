# 经典 Loop 补充需求唤醒主任务

- 日期：2026-12-05
- 类型：feature
- 状态：completed
- 负责人：Codex
- 关联计划：.ch/docs/exec-plans/completed/2026-12/2026-12-05-bugfix-classic-loop-resume-ownership.md

## 目标与验收

群聊提交需求后，运行中的经典 Loop 原主任务按最新需求和剩余并发名额立即评估补派或等待。这也适用于中断后继续和切换模型后的子任务恢复阶段。主调用串行，已保存的新需求在交接和决策期间均可送达。主模型空闲等待子任务时，群聊正确显示主任务“等待中”；恢复批次交接不丢逐项完成唤醒，活动 `blocked` 子任务继续占用名额。保留原子任务、冲突排序及用户主动停止语义。

## 实施与验证

核对群聊写入、经典主循环和恢复协调器的交接。复用主循环已有的批次与唤醒机制。编译后运行定向 Node 回归与 ontology 校验，并用群聊初始 HTML 和局部刷新断言等待状态展示。

## 结果

- 恢复批次交给主循环前先建立完成事件观察器再释放恢复所有权，修复中断续跑时子任务完成早于订阅造成的丢失唤醒。
- 主模型空闲时将经典 Loop 主任务成员显示为“等待中”，为等待状态复用待处理徽标样式；群聊补充需求仍按已保存的主循环 wake 机制重新决策。
- 活动 ID 对应的 `blocked` 子任务计入运行名额，避免恢复交接阶段重复补派。
- `FEATURE_INVENTORY.md`、`loop-crash-recovery.md` 和 CLI runtime ontology 已记录状态展示与恢复唤醒行为。
- 验证：`npm run build` 通过。运行 `node --test dist/test/extensionHost/loopModelSwitchResume.test.js dist/test/extensionHost/loopCrashRecovery.test.js dist/test/extensionHost/loopWaitWatchdog.test.js dist/test/extensionHost/loopTaskStateMachine.test.js dist/test/extensionHost/loopMainDecisionParsing.test.js dist/test/loop/loopGroupChatCoordinator.test.js dist/test/loop/loopGroupChatPanelState.test.js dist/test/loop/loopGroupChatPanel.test.js dist/test/loop/loopSubtaskLifecycle.test.js`，9 个定向测试文件共 267 项通过，覆盖恢复与崩溃恢复、主任务决策、状态投影、群聊协调、子任务完成及等待看门狗。`python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过，ontology 工具 9 项测试通过。
- Playwright 群聊 Chromium smoke 20 项通过。仓库未安装本地 Playwright，测试使用本机 npm 缓存中的 Playwright 和已安装 Chrome，没有修改依赖清单。另用当前构建产物生成经典 Loop 群聊页面，确认父任务显示“等待中”、活动子任务显示“运行中”，且无页面错误、控制台错误或失败请求。
- `git diff --check` 和空白检查通过。未运行完整 Extension Development Host 端到端流程。
