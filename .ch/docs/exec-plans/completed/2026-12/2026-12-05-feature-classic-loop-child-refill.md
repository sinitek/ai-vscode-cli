# 经典 Loop 子任务完成后补派

- 日期：2026-12-05
- 类型：feature
- 状态：completed
- 负责人：Codex
- 关联计划：无

## 目标与范围

经典 Loop 子任务完成并交回汇报后，唤醒已有主循环。主任务可在配置的剩余并发额度内补派独立工作，有在途工作但无需补派时可继续 waiting。范围包括成功续跑、冲突与容量检查、主任务提示和相关规格。

## 验收与风险

- 同批仍有其它成员运行时，完成一项即可触发下一次决策。
- 已派出待启动成员占用额度。宿主按实际剩余额度准入，并检查写入范围、冲突组和来源会话。
- 等待期间的完成事件可合并。决策进行中最后一项结束仍应重新判断。
- 保留失败续跑、主动停止、批次进度和最终收尾门禁。

## 实施与验证

- [x] 核对主循环、完成汇报、等待控制器与调度配置。
- [x] 实现逐项通知、容量准入、提示与规范。
- [x] 用可控的子任务运行时验证部分完成、等待、增派、最后收尾及手动续跑，执行 npm run build 和定向 Node 测试，校验 ontology。

## 决策与验证结果

- 空余额度按同一父任务的全部未结束派发计算，包含错峰等待和冲突串行的成员。模型提出的独立项超过剩余额度时按原顺序准入，超出的交给下一轮重新评估。
- 使用已有主循环的事件版本。几项汇报同时到达时，主任务串行读取最新状态。若判断等待期间最后一项完成，已到达的事件立即驱动下一轮。
- 当前工作区执行 `npm run build` 成功。回归夹具的 Node mock timer 声明与本机运行时签名不同，已沿用同文件的适配写法并重新构建。
- `node --test dist/test/extensionHost/{subtaskCliExecution,loopCrashRecovery,loopMainDecisionParsing,loopWaitWatchdog,loopTaskStateMachine,loopModelSwitchResume,extensionHostExtractionContracts}.test.js dist/test/loop/{loopSubtaskLifecycle,loopParallel,loopTaskStore,loopTaskStorePersistence}.test.js dist/test/core/promptRuleLibrary.test.js` 在 macOS 完成 344 项，全部通过。可控子任务验证 B 先结束、A 仍运行时派出 C，额度为零时保留已派待启动成员、等待中的最后完成事件及手动续跑与取消结算。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过；ontology 工具的 9 项 Python 测试通过。产品功能清单、能力规格、运行时参考、崩溃恢复设计与提示规则已同步。
- 验证范围为源码宿主调度及存储、协议回归，使用模拟模型回复；已安装扩展与真实模型对话未测试。
