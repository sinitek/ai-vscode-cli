# Loop 五分钟巡检恢复缺口

- 日期：2026-12-10
- 类型：bugfix
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-10-feature-loop-live-tab-patrol.md` 与 `.ch/docs/exec-plans/completed/2026-12/2026-12-10-bugfix-loop-dispatch-status.md`。本计划补齐已归档实现中主 Tab 忙碌时跳过核对、无内存批次时待启动任务无法可靠唤醒主任务的恢复缺口。
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-10
- claim_ttl：本轮任务完成
- handoff_to：

## 背景

五分钟巡检在主任务 Tab 忙碌时直接跳过子任务核对，可能让持久状态长期保留 `running`，即使对应 attempt 已无运行 Tab。巡检发现丢失的待启动队列项后会恢复 `pending` 并清理活动子任务索引，但没有可靠的跨宿主通知来让主任务重新派发。

## 目标

让经典 Loop 五分钟巡检在主任务执行期间仍核对实际子任务 Tab。失联的已启动 attempt 进入原主任务修复流程，失联的未启动排队项恢复为 `pending` 并可靠触发主任务重新派发。

## 范围

- 修复主任务 Tab 忙碌时跳过持久子任务巡检的条件。
- 为未启动队列项生成语义准确且可重试的持久恢复通知。
- 保留真实冲突队列、launch/finish 状态、运行 Tab、回执、停止状态和任务所有权门禁。
- 覆盖重启后的通知重试、待启动状态及 Loop/Loop+ 运行 Tab 查询路径。
- 同步执行状态事实来源与功能清单。

## 非目标

- Loop+ 调度器内部状态转换。
- Loop 群聊面板布局调整。
- `~/.sinitek_cli` 用户运行数据迁移或修改。

## 验收标准

- [x] 主任务 Tab 忙碌时，五分钟巡检仍识别没有匹配运行 Tab 的经典 Loop attempt。
- [x] 已启动但失联的 attempt 通过主任务收到可重试恢复通知。
- [x] 没有启动的派发恢复为 `pending`，提示主任务重新评估和派发，不显示未知结果。
- [x] 通知持久化或唤醒失败后，宿主重建及后续巡检可以重试。
- [x] 冲突队列保持待启动状态并显示前置子任务，前置完成后自动启动。
- [x] 经典 Loop 只将匹配当前运行 Tab 的子任务显示为 `running`，Loop 与 Loop+ 主任务及群聊均能查询活动 Tab 对应的子任务与 attempt。

## 影响面

- 代码目录：`src/extensionHost/loopOrchestration.ts`、`src/loopOrphanNotice.ts`、`src/extension.ts`、Loop 任务投影。
- 测试目录：`src/test/extensionHost/loopWaitWatchdog.test.ts`、相关 Loop/Loop+ 状态投影测试。
- 文档目录：`.ch/docs/ontology/`、`.ch/docs/product-specs/FEATURE_INVENTORY.md`、相关运行事实来源。

## 风险与缓解

- 活跃的批次队列项可能被误识别为失联。使用内存批次、runner、Tab、launch/finish、回执和所有权状态进行二次核验。
- 主任务忙碌时无法立即处理通知。先持久化通知与消息，继续由五分钟巡检重试唤醒。

## 验证计划

- 最小相关验证：`node --test dist/test/extensionHost/loopWaitWatchdog.test.js`。
- 单元自测命令：`npm run build` 后执行 Loop watchdog 与相关编排、面板状态测试。
- 扩展验证：Ontology 状态报告、`--validate`、Ontology 单测、`git diff --check`。

## 测试与清单同步

- 单元测试新增/更新：覆盖主任务忙碌巡检、失联 attempt 通知重试、未启动派发恢复、冲突依赖展示及 Loop/Loop+ 活动 Tab 查询。
- 单元自测结果：下方验证记录中的 263 项 Loop 定向测试全部通过。
- 失败处理记录：定向测试、Ontology 校验及其单测均通过，无失败项。
- 功能清单：已更新五分钟巡检、真实运行 Tab 匹配、待启动依赖与活动子任务查询语义。
- 相关文档同步：已更新 Loop 恢复设计、群聊状态边界、CLI runtime reference、运行手册及 Ontology。

## 验证记录

- `npm run build`：通过。复用实现阶段已有结果，本轮没有修改源码。
- `node --test dist/test/extensionHost/loopWaitWatchdog.test.js dist/test/extensionHost/loopPlusEntryRouting.test.js dist/test/loop/loopGroupChatPanel.test.js dist/test/loop/loopGroupChatPanelState.test.js dist/test/loop/loopGroupChatCoordinator.test.js`：263 项通过，0 失败。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate`：通过，2 个 domains、18 个 concepts、16 个 relations、193 个 rules、2 个 workflows、3 个 documents。
- `python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'`：9 项通过。
- `git diff --check`：通过。
- 本机补充验证通过。环境为 macOS 15.6.1 arm64、VS Code 1.149.0、Node v24.22.2。通过 `scripts/fixtures/loop_plus_group_continue_ui.cjs` 的 `runGroupContinueHost` 运行经典 Loop 重启续跑场景，参数为 `classicLoop: true`、`restartApplication: true`、`timeoutMs: 210000`，`temporaryRoot` 与 `evidenceDir` 均位于 `~/work/tmp/20261210/loop-patrol-host-smoke/`。当前构建副本在隔离 HOME 的真实 Extension Development Host 中激活，重启前后保持原主任务 session 和消息，群聊继续执行只调用主任务一次，保留另一对话 Tab 与原群聊页。Webview 错误和插件错误均为空，前后两次宿主正常退出 0，进程组自然退出，临时运行目录清理完成。五分钟巡检、失联补发和冲突依赖仍以对应定向回归测试作为验证范围。
- `~/.sinitek_cli` 保持只读。给定任务 ID 的当前持久记录不能还原用户报告的原始“4 个运行中、面板 1 个”时刻，因此该瞬时差异未作为已验证事实；代码回归验证覆盖状态与实际 Tab 不一致、恢复通知和冲突队列语义。

## 任务列表

- [x] 确认主任务忙碌跳过巡检及无 attempt 队列恢复路径。
- [x] 实现巡检与持久待启动恢复通知。
- [x] 补充并运行回归测试和构建。
- [x] 核实 Loop、Loop+ 活动 Tab 查询与文档状态。

## 决策记录

- 2026-12-10：冲突等待保持 `pending` 并沿用依赖展示。巡检发现未启动的持久队列项时使用独立的待派发提示，避免把未开始的工作报告成结果未知。
- 2026-12-10：按用户澄清，经典 Loop 派发成功即应存在子任务 Tab；只有写入冲突等待前置任务的成员处于待启动队列并显示依赖。状态投影依据 task、subtask、attempt 与实际活动 Tab 匹配，不以持久 `running` 标签替代运行事实。

## 当前结论

已修复经典 Loop 主任务忙碌时跳过五分钟巡检、未启动派发无法可靠唤醒主任务，以及状态投影未以实际运行 Tab 为准的问题。持久恢复通知可在宿主重建和后续巡检中重试。真实冲突队列显示 `pending` 和前置子任务，完成前置后自动派发。Loop、Loop+ 通过共享查询路径读取当前运行 Tab 对应的子任务和 attempt。代码、文档、Ontology 与回归验证均完成，计划进入归档。
