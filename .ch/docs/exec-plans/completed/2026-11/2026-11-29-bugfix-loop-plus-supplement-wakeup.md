# Loop+ 补充需求未唤醒等待中的主任务

- 日期：2026-11-29
- 类型：bugfix
- 关联计划：`.ch/docs/exec-plans/completed/2026-11/2026-11-29-bugfix-loop-plus-consumer-failed.md`（共用 Loop+ 编排文件；本计划处理群聊补充需求的提交与唤醒，不改变消费者失败恢复范围）
- 状态：completed
- 负责人：Codex
- 后续状态：本计划完结时保留主任务失败上限；该门槛已由 2026-11-29 的 Loop+ 主任务无限恢复策略取代，现行规则见 `.ch/docs/design-docs/loop-crash-recovery.md`。
- owner：Codex
- claimed_at：2026-11-29
- claim_ttl：本轮任务结束
- handoff_to：-

## 背景

Loop+ 群聊补充需求先由面板协调器单独写入 `supplementalRequirements`，再由编排器写用户消息队列。若当前宿主没有该任务的活动编排器，消息仅写入调度快照，不启动显式恢复；UI 仍只刷新状态，主任务不会立刻处理补充需求。拆分提交也让需求与调度队列不能作为同一事实提交。

## 目标

将 Loop+ 群聊补充需求及主任务用户消息队列合并为单次任务记录提交；活动编排器存在时立即唤醒，缺失时在提交成功后由用户本次操作显式恢复主任务。保留停止、完成、失败上限和真实会话忙碌门禁。

## 范围

- `src/extensionHost/loopPlusOrchestration.ts`、`src/extensionHost/loopGroupChatPanelCoordinator.ts` 与扩展宿主接线。
- 补充需求共享规范化逻辑、定向回归测试、调度设计、功能清单及对应 Ontology 规则。

## 非目标

- 不修改或恢复 `~/.sinitek_cli` 中的任务、会话、消息、提示词历史或日志。
- 不改变经典 Loop、子任务验收排序、停止/完成门禁或历史任务启动策略。
- 不清理当前工作区已有用户修改，不覆盖相关活动计划中的消费者失败修复。

## 验收标准

- [x] 补充需求和 `userMessageQueue` 在同一次持久化任务更新中提交；提交失败时不追加成功沟通记录、不启动恢复。
- [x] 活动编排器等待时，补充需求入队后立即请求主任务消费。
- [x] 无活动编排器时，补充需求成功落盘后显式恢复 Loop+ 主任务，不重复入队通用“继续”消息。
- [x] 停止、完成、主任务失败上限及真实 Tab 忙碌时不绕过现有门禁。
- [x] 回归覆盖活动/无活动编排器、提交失败与拒绝路径；设计、功能清单和 Ontology 描述与行为一致。

## 影响面

- 代码：`src/extensionHost/loopPlusOrchestration.ts`、`src/extensionHost/loopGroupChatPanelCoordinator.ts`、`src/extensionHost/loopOrchestration.ts`、`src/extension.ts`
- 测试：`src/test/extensionHost/loopPlusOrchestration.test.ts`、`src/test/loop/loopGroupChatCoordinator.test.ts`
- 文档：`.ch/docs/design-docs/loop-plus-scheduling.md`、`.ch/docs/product-specs/FEATURE_INVENTORY.md`、`.ch/docs/ontology/domains/cli-plugin-runtime.json`

## 风险与缓解

- 风险：无活动编排器的任务仍有真实主 CLI 调用，恢复可能造成重入。
- 缓解：复用群聊既有恢复流程与原会话忙碌检查；仅在消息和需求原子落盘后请求恢复。
- 工作区已有大量未提交修改且目标源码、测试和文档已有差异；逐块增量修改，仅保留并兼容这些既有改动。

## 验证计划

- 最小相关验证：`npm run build` 后运行编排器与群聊协调器定向单测；如工作区基线阻断构建，使用临时 TypeScript transpile loader 限定运行新增/相关用例，不代替类型检查。
- 单元自测命令：`node --test --test-name-pattern='failed supplemental persistence closes|stored supplement when its atomic task update fails|reads user messages that arrived|keeps a stopped or failed-limit|resumes a stored Loop\+ supplement|does not record or resume a rejected Loop\+ supplement|stored Loop\+ supplement queued when the real main Tab is busy' .tmp/loop-plus-supplement-tests.cjs`
- 扩展验证：`python3 .agents/skills/ontology/scripts/search_ontology.py --validate`；按本体技能要求运行本体单测。

## 测试与清单同步

- 单元测试新增/更新：主任务等待时的即时消费、无活动编排器的显式恢复、单次提交失败与恢复门禁。
- 单元自测结果：临时 transpile loader 下 7 项定向 Node 测试通过；`python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过；Ontology 单测 9 项通过；`git diff --check` 通过。
- 失败处理记录：`npm run build` 失败，现有工作区缺失 `src/department*.ts` 等被 `loopPlusRuntimeAdapter.ts` 引用的模块，且存在既有 `LoopTaskRecord`/产研部类型漂移。构建输出未指向本次新增代码行；不能用临时转译测试替代构建证据。未扩展修复范围。
- 功能清单：已更新 `.ch/docs/product-specs/FEATURE_INVENTORY.md` 的“Loop / Loop+ 随时补充需求”。
- 相关文档同步：已更新 `.ch/docs/design-docs/loop-plus-scheduling.md` 与 `plugin.rule.loop_plus_user_message_wake`。

## 任务列表

- [x] 读取当前规则、Ontology 来源、调度设计、相关实现和测试。
- [x] 将补充需求与消息队列纳入同一任务快照提交。
- [x] 让无活动编排器分支在显式补充后恢复主任务且避免重复消息。
- [x] 补回归测试并同步设计、功能清单和 Ontology。
- [x] 执行构建、定向测试及 Ontology 校验，并记录当前工作区构建阻塞。

## 决策记录

- 2026-11-29：不读取本地运行数据；现有代码和测试已定位到群聊协调器对持久队列与运行恢复分离处理的根因。
- 2026-11-29：无活动编排器分支复用群聊显式继续路径，恢复请求不再额外排入通用“继续”文本。

## 当前结论

修复范围限于群聊补充入口、Loop+ 编排器提交与既有显式恢复路径。当前工作区其它未提交差异视为用户内容并保留。已验证活动等待即时消费、无活动控制器显式恢复、重复“继续”消息抑制、提交失败不启动、停止/失败上限拒绝及真实主 Tab 忙碌门禁。全量构建仍受工作区已有模块缺失与类型漂移阻断，已如实记录，未触碰无关范围。
