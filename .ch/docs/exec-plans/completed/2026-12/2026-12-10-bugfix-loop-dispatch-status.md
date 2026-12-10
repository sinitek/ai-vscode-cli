# 经典 Loop 派发状态与冲突队列

- 日期：2026-12-10
- 类型：bugfix
- 状态：completed
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-10-feature-loop-live-tab-patrol.md`。两份计划共同处理经典 Loop 活动状态与真实执行脱节的问题，本计划负责派发、状态和队列根因，关联计划负责 Tab 核验、巡检与恢复。

## 背景与目标

指定任务记录把经典 Loop 子任务在 runner/Tab 登记前写成 `running`。同一任务的沟通记录出现状态为 running、但没有 `lastStartedAt` 或 `communicationFile` 的子任务，之后主任务按原 ID reprompt。`writeFiles` 中“只读审计，不修改工作区文件”也被当作路径参与冲突分组，导致独立只读工作被错误串行。

目标是让持久状态反映真实派发阶段，保留冲突队列的自动推进与依赖说明，并正确归一化无写入声明。

## 范围

- 经典 Loop 新派发和续派状态转换。
- 冲突执行组的队列、前置依赖投影和批次自动推进。
- `writeFiles` 中旧式只读描述的兼容归一化。
- 对应状态机、编排、群聊和写入范围回归测试。

## 非目标

- 不新增经典 Loop 的只读任务类型。
- 不改变 Loop+ event-driven 调度语义。
- 不修改 `~/.sinitek_cli` 用户运行记录。

## 验收标准

- [x] 经典 Loop 派发时先记录 `pending`，仅在实际 runner 登记后转为 `running`。
- [x] 因冲突等待启动的子任务保留在队列中，显示其前置依赖，前置完成后由原批次自动启动。
- [x] 只读审计描述不参与写入路径冲突判定，真实文件和目录冲突仍受原规则控制。
- [x] Loop+ 保留既有事件驱动 `running` 状态语义。

## 影响面

- 实现：`src/extensionHost/loopTaskStateMachine.ts`、`src/extensionHost/loopOrchestration.ts`、`src/shared/writeScope.ts`、群聊状态投影。
- 回归：Loop 状态机、巡检、CLI 执行、群聊投影、提示规则与 `writeScope` 测试。
- 文档：功能清单、Loop 群聊状态边界、CLI runtime 参考、Loop 提示词规则、ontology。

## 风险与缓解

- 旧任务可能在启动阶段保留先前状态字段。实现沿用现有 attempt 身份和启动登记点，UI 按真实 Tab 与 attempt 核验。
- 冲突队列必须和批次执行组一致。测试覆盖依赖展示、前置结束后推进及实际 Tab 状态。

## 验证结果

- 主工作区 `npm run build` 通过。
- 相关 9 个 Node 测试文件共 711 项通过，失败、取消、跳过均为 0。命令为 `node --test dist/test/shared/writeScope.test.js dist/test/core/promptRuleLibrary.test.js dist/test/extensionHost/loopMainDecisionParsing.test.js dist/test/extensionHost/loopPlusOrchestration.test.js dist/test/extensionHost/loopTaskStateMachine.test.js dist/test/extensionHost/loopWaitWatchdog.test.js dist/test/extensionHost/subtaskCliExecution.test.js dist/test/loop/loopGroupChatPanel.test.js dist/test/loop/loopGroupChatPanelState.test.js`。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过。
- `python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'`，9/9 通过。
- `git diff --check` 通过。
- 功能清单和事实来源文档已同步。验证使用合成测试与当前构建，未运行真实 VS Code Extension Development Host。
- 本次只修改仓库文件，没有修改 `~/.sinitek_cli` 用户运行数据。

## 当前结论

经典 Loop 不再把“已派发”提前记为“运行中”。冲突成员以 `pending` 留在批次队列并说明依赖，满足前置后自动启动。无写入声明不会制造假冲突。
