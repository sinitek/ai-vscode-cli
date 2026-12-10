# Loop 与 Loop+ 执行 Tab 核验与五分钟巡检恢复

- 日期：2026-12-10
- 类型：feature
- 状态：completed
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-10-bugfix-loop-dispatch-status.md`。两份计划共同处理经典 Loop 活动状态与真实执行脱节的问题，本计划负责实际 Tab 可见性、周期核对和失联恢复，关联计划负责派发状态及冲突队列。

## 背景与目标

活动任务面板和 AI 主任务提示需要以宿主中实际运行的子任务 Tab 为依据。Loop 与 Loop+ 的主任务都需要看到任务、子任务、attempt 与 Tab 的对应关系。已登记执行若在巡检时找不到匹配 Tab，应把结果交给原主任务决策并沿原子任务身份恢复。

目标是让 UI、主任务决策上下文和五分钟巡检共享真实执行身份，并沿各自任务模式已有的恢复协议自动续派。

## 范围

- 从宿主运行表和 Tab 任务绑定生成活动子任务 Tab 清单。
- 将真实 Tab 清单注入 Loop 与 Loop+ 主任务决策及群聊提问上下文。
- 经典 Loop 与 Loop+ 群聊的运行状态按 task、subtask、attempt 对应关系投影。
- 复用五分钟 watchdog 核对已登记执行；经典 Loop 将失联情况通知原主任务，Loop+ 按其持久化 attempt 恢复与主任务决策协议处理。
- 对应巡检、主任务提示和群聊状态回归测试。

## 非目标

- 不创建经典 Loop 的“只读任务”类别。
- 不把因冲突等待的 `pending` 子任务视为已启动执行或失联执行。
- 不绕过原主任务所有权、attempt 回执、用户停止和恢复门禁。
- 不修改 `~/.sinitek_cli` 用户运行记录。

## 验收标准

- [x] Loop 与 Loop+ 的主任务能查询当前真实运行 Tab 中的子任务及其 attempt 身份。
- [x] 已登记的活动任务没有匹配 Tab 时，群聊不继续显示为实际运行中。
- [x] 五分钟巡检比较持久任务身份与实际活动 Tab，使用原任务的主任务恢复和续派流程。
- [x] 经典 Loop 冲突队列维持 `pending` 并显示所依赖的前置子任务，满足前置后自动启动。
- [x] 主任务恢复沿原子任务 ID 延续，遵守现有所有权、结果核对和停止状态门禁。

## 影响面

- 实现：`src/extension.ts`、`src/extensionHost/loopOrchestration.ts`、`src/extensionHost/loopPlusOrchestration.ts`、`src/extensionHost/loopPlusRuntimeAdapter.ts`、Loop 群聊状态投影与 Webview。
- 回归：watchdog、Loop/Loop+ 编排、状态机、CLI 执行和群聊状态投影测试。
- 文档：功能清单、Loop 群聊状态边界、CLI runtime 参考、Loop 提示词规则、ontology。

## 风险与缓解

- 旧或相邻 attempt 的 Tab 可能造成错误匹配。清单按 task、subtask、attempt 身份核验，面板沿用同一匹配函数。
- 巡检不应打断正在启动或收尾的调用。实现保留 launch、finish、回执、活动执行和用户停止检查，失联仅进入现有主任务恢复路径。

## 验证结果

- 主工作区 `npm run build` 通过。
- 相关 9 个 Node 测试文件共 711 项通过，失败、取消、跳过均为 0。命令为 `node --test dist/test/shared/writeScope.test.js dist/test/core/promptRuleLibrary.test.js dist/test/extensionHost/loopMainDecisionParsing.test.js dist/test/extensionHost/loopPlusOrchestration.test.js dist/test/extensionHost/loopTaskStateMachine.test.js dist/test/extensionHost/loopWaitWatchdog.test.js dist/test/extensionHost/subtaskCliExecution.test.js dist/test/loop/loopGroupChatPanel.test.js dist/test/loop/loopGroupChatPanelState.test.js`。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过。
- `python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'`，9/9 通过。
- `git diff --check` 通过。
- 功能清单和事实来源文档已同步。验证使用合成测试与当前构建，未运行真实 VS Code Extension Development Host。
- 本次只修改仓库文件，没有修改 `~/.sinitek_cli` 用户运行数据。

## 当前结论

主任务提示、群聊状态和 watchdog 都可沿真实 Tab 追踪子任务。经典 Loop 与 Loop+ 保持各自的状态机和恢复流程，经典冲突队列以明确的待启动及依赖状态运行。
