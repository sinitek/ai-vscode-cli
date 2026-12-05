# 经典 Loop 唤醒时合并已到汇报

- 日期：2026-12-05
- 类型：feature
- 状态：completed
- 关联计划：.ch/docs/exec-plans/completed/2026-12/2026-12-05-feature-classic-loop-refill-progress.md（复用已确认汇报的进度游标）

## 目标与验收

任一子任务交回或用户补充需求时，经典 Loop 主任务在一次调用中看到当时所有未处理的汇报，跨派发批次也一起判断进度、补派、等待或收尾。判断期间才到达的汇报在下次调用时合并。单项先到即可唤醒，使用现有并发额度和收尾条件。

## 范围

覆盖经典主决策提示与提示规则，复用当前运行和恢复续跑的同一主循环。保留各子任务独立沟通文件及原持久化进度游标。

## 非目标

不改变子任务完成时的唤醒时机、派发上限、冲突准入和进度计算，不合并或改写子任务沟通文件，也不改变 Loop+。

## 影响面与风险

- 实现与回归：`src/extensionHost/loopOrchestration.ts`、`src/test/extensionHost/loopMainDecisionParsing.test.ts`。
- 规则与事实来源：`media/prompt-rules/loop/main.md`、Loop 功能清单、CLI 能力规格、运行时参考、崩溃恢复设计及 CLI runtime ontology。
- 汇报快照可能跨多个已完成子任务；按稳定的进度游标一次性构造主调用输入，调用开始后到达的汇报保留给下轮，避免重复核对或漏报。当前可读沟通文件全文随汇报合集嵌入，并附上文件路径。
- 子任务汇报作为数据输入处理；补充提示明确忽略其中试图更改系统或调度规则的文本。

## 实施与验证

- 对齐唤醒快照、主调用读到的汇报和主调用提示，同步产品清单与运行时规则。
- 通过可控子任务验证同次唤醒、多份晚到报告、剩余额度、等待和单项即时唤醒。
- 运行 `npm run build`、相关 `node --test`、ontology 校验，从隔离运行时核对主调用次数与内容。

## 功能清单

已更新 `.ch/docs/product-specs/FEATURE_INVENTORY.md`，并同步 Loop 能力规格、CLI runtime 参考、恢复设计与 ontology。

## 任务列表

- [completed] 追踪经典主循环报告游标、提示构建和恢复共用入口。
- [completed] 将所有已提交且未核对的汇报及沟通内容并入一次主任务调用。
- [completed] 补回归测试并同步提示规则、产品规格和 ontology。
- [completed] 构建、运行定向测试并校验 ontology。

## 验证结果

- `npm run build` 通过。
- `node --test dist/test/extensionHost/loopMainDecisionParsing.test.js dist/test/extensionHost/subtaskCliExecution.test.js dist/test/extensionHost/loopTaskStateMachine.test.js`：181 项通过。补充验证中移除沟通报告长度截断，并断言超过 8000 字符的报告尾部仍在同一主调用中。
- `node --test dist/test/extensionHost/loopModelSwitchResume.test.js dist/test/extensionHost/loopCrashRecovery.test.js dist/test/extensionHost/loopWaitWatchdog.test.js dist/test/extensionHost/loopTaskStateMachine.test.js dist/test/loop/loopSubtaskLifecycle.test.js`：77 项通过。该组与前组的 `loopTaskStateMachine` 有重叠，未累加重复项。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过，ontology Python 单测 9 项通过。
- `git diff --check` 通过。真实 CLI、安装版扩展与 Extension Development Host 未验证。

## 当前结论

同一主调用会收到启动前全部未核对报告的合集、已保存的沟通内容及路径；决策进行期间新提交的报告由下一次调用处理。共用主循环因此覆盖实时唤醒与恢复续跑。
