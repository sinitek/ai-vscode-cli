# Loop 群聊崩溃后自动恢复

- 日期：2026-12-28
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：
- claimed_at：
- claim_ttl：
- handoff_to：

## 背景

VS Code 在 Loop 或 Loop+ 群聊显示任务运行时崩溃后，重新打开时群聊可能继续显示运行中，但旧宿主和 CLI 执行已经不存在。群聊编辑器恢复当前只展示持久化任务，没有通过已有失联对账触发自动续跑。

## 目标

在绑定身份匹配的群聊编辑器恢复时，对持久化为运行中的任务执行现有失联对账。对账确认宿主已失联、成功提交中断状态且没有用户中止/完成门禁时，自动调用与群聊“继续执行”相同的恢复协调器，避免留下虚假的运行中状态。

## 范围

- Loop 与 Loop+ 群聊编辑器恢复入口。
- 复用当前工作区、任务 ID、CLI、会话、执行权、任务版本及用户停止门禁。
- 补充冷启动恢复单测或集成回归，并更新产品规格、恢复设计和 Ontology。

## 非目标

- 不接管仍由其他 VS Code 窗口持有的任务。
- 不绕过停止、完成、澄清、管理员介入、身份冲突或无效快照门禁。
- 不重构 Loop 调度器、CLI 运行器或持久化格式。

## 验收标准

- [x] 群聊恢复时，确认失联的运行任务被安全对账并自动沿既有续跑路径恢复。
- [x] Loop 和 Loop+ 均保留原任务身份与执行会话，且不会重复启动。
- [x] 活动宿主、无法确认身份、用户中止、任务已完成和不可恢复的 Loop+ 阻塞均不会被自动续跑。
- [x] 补充回归测试通过，`npm run build` 通过。
- [x] 产品清单、恢复设计和 Ontology 与实现保持一致。

## 影响面

- 代码目录：`src/extensionHost/loopGroupChatPanelCoordinator.ts`
- 文档目录：`.ch/docs/design-docs/loop-crash-recovery.md`、`.ch/docs/product-specs/FEATURE_INVENTORY.md`、`.ch/docs/ontology/domains/cli-plugin-runtime.json`
- 测试与脚本：`src/test/loop/loopGroupChatCoordinator.test.ts`、`scripts/fixtures/loop_plus_group_continue_ui.cjs`、`scripts/loop_plus_protocol_regression_smoke.cjs`

## 风险与缓解

- 风险：跨 VS Code 窗口任务可能仍在运行。
- 缓解：只在现有对账确认原宿主已失联后自动恢复；保留执行权竞争与身份核验，无法确认时延后或拒绝自动续跑。
- 风险：恢复面板重复触发会造成重复调用。
- 缓解：沿用群聊 coordinator 的 task 级去重和现有调度器 attempt/执行权幂等门禁。

## 验证计划

- 定向单测：`TMPDIR="$HOME/work/tmp/20261228" node --test dist/test/loop/loopGroupChatCoordinator.test.js`。
- 构建：`TMPDIR="$HOME/work/tmp/20261228" npm run build`。
- 夹具自检：`node scripts/fixtures/loop_plus_group_continue_ui.cjs`。
- 真实宿主验证：在短路径源码副本中运行单一强崩溃自动恢复场景，临时根和证据目录限定在 `~/work/tmp/20261228/loopcrash-final/`。
- Ontology：`python3 .agents/skills/ontology/scripts/search_ontology.py --validate`。

## 测试与清单同步

- 单元测试新增/更新：`src/test/loop/loopGroupChatCoordinator.test.ts` 覆盖经典 Loop、Loop+ 安全门禁与身份不确定场景。
- 单元自测结果：`TMPDIR="$HOME/work/tmp/20261228" npm run build` 通过；`TMPDIR="$HOME/work/tmp/20261228" node --test dist/test/loop/loopGroupChatCoordinator.test.js` 通过，148/148。
- 夹具自检结果：`node scripts/fixtures/loop_plus_group_continue_ui.cjs` 通过，26 项。
- 强崩溃 smoke 命令：`cd "$HOME/work/tmp/20261228/loopcrash-final/source" && SINITEK_LOOP_CONTINUE_TEMP_ROOT="$HOME/work/tmp/20261228/loopcrash-final/r" SINITEK_LOOP_CONTINUE_EVIDENCE_DIR="$HOME/work/tmp/20261228/loopcrash-final/e" TMPDIR="$HOME/work/tmp/20261228" node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=classic-group-continue-crash-auto-restore`。
- 强崩溃 smoke 结果：通过，耗时 72,392 ms；恢复路径 `vscode-auto-restore`；原任务和原主会话保持一致；自动续跑恰好一次；随后显式中止落为 `stopped` 且 `userStopSource=ai-panel`；无 Webview 错误；宿主以退出码 0 自然排空。
- 失败处理记录：首次 smoke 汇总误把自动恢复当成手动重复点击场景，因缺少手动 UI 字段产生假失败。现已分流为自动恢复专用验收并补充重复调用、会话身份和停止收尾自检，复跑通过。此前证据目录现已不存在，最终通过证据在本次隔离目录生成并核对。
- Ontology 校验：通过，domains=2、concepts=18、relations=16、rules=208、workflows=3、documents=3。
- 功能清单：已同步 `.ch/docs/product-specs/FEATURE_INVENTORY.md`。
- 相关文档同步：已更新恢复设计、测试说明和 Ontology。
- 覆盖边界：真实宿主 smoke 在 macOS arm64 隔离环境运行，未覆盖 Windows/Linux 原生宿主和真实模型调用。

## 任务列表

- [x] 核对外部规则、Ontology、执行计划和测试事实来源。
- [x] 使用 CodeGraph 定位群聊恢复、失联对账和 Loop+ 冷恢复调用链。
- [x] 实现群聊恢复后自动对账与安全续跑。
- [x] 添加覆盖成功与拒绝门禁的回归测试。
- [x] 同步设计、产品清单和 Ontology，并完成验证。
- [x] 修正自动崩溃恢复 smoke 的独立验收分支并完成隔离 Extension Development Host 验证。

## 决策记录

- 2026-12-28：通过群聊绑定任务执行已存在的失联对账后，再调用与显式继续相同的 coordinator。仅针对对账成功确认已中断的任务自动续跑，不从陈旧 `running` 字段本身推断崩溃。Loop+ 继续校验可靠中断时间、原主 Tab 和调度阻塞门禁。自动续跑钩子覆盖 serializer 页面首次权威渲染，以处理旧显示快照。

## 当前结论

群聊 serializer 恢复对运行记录执行现有失联对账。仅当本次权威对账将运行任务提交为 `stopped + runtimeInterrupted`，且 Loop+ 的中断窗口、原主 Tab 和调度阻塞门禁通过时，沿现有 `continueTask` 续跑。用户停止、身份不确定和已终结任务保留原有状态。

隔离强崩溃 smoke 已确认自动恢复沿原任务和原主会话启动一次，运行态清除 `runtimeInterrupted`，随后可由用户中止并正常排空。自动恢复验收不再依赖手动继续按钮的重复点击字段。
