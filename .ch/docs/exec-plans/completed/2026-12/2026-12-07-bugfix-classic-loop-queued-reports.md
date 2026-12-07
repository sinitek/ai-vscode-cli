# 经典 Loop 晚到汇报按轮次排队

- 日期：2026-12-07
- 类型：bugfix
- 状态：completed
- 负责人：Codex
- 关联计划：无

## 背景与目标

经典 Loop 将新需求与调用期间晚到的子任务汇报合并为回复失效条件，导致有效 JSON 被移除并重问。按用户要求，晚到汇报沿用持久化报告水位与原主循环排队，本轮有效决策正常提交，下一轮汇总处理。

## 范围与非目标

调整经典 Loop 的汇报快照、协议纠错及提交门禁；同步相关测试、功能清单、设计和 ontology。不改变 Loop+、用户停止、新需求失效检查、并发/冲突限制或真实 CLI 协议。不读取或写入用户运行数据，不发布插件。

## 验收标准

- [x] 主调用及 JSON 纠错期间的晚到汇报不撤销有效回复，不额外重问。
- [x] 本轮只消费冻结汇报，下一轮汇总读取晚到成功/失败报告；新增 blocked 项不污染本轮字段校验。
- [x] 最后成员在调用期间结束时，waiting 不误暂停，completed/blocked 不越过未处理汇报，唤醒不会丢失。
- [x] blocked 处置生成的报告不吞掉同期其它成员的晚到报告，重派不覆盖未读结果。
- [x] 原有新需求、用户停止、容量与冲突门禁保持有效，相关构建与测试通过。

## 影响面与风险

- 代码：`src/extensionHost/loopOrchestration.ts`；回归位于 `src/test/extensionHost/loopMainDecisionParsing.test.ts` 和 `src/test/extensionHost/subtaskCliExecution.test.ts`。
- 风险：报告水位推进过快导致丢报告；末项完成后误进入暂停或过早结束；通过真实宿主函数的延迟 Promise 测试验证。
- 不新增队列或存储格式，复用 `progressReportedAt`、`loopProgressReportAt`、`observeClassicLoop`；可通过回退本次局部改动恢复原行为。

## 验证计划与清单同步

- `npm run build`。
- 定向运行主决策、状态机、等待巡检、子任务执行和 Loop+ 编排测试。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 与 ontology 单测。
- 修改行为事实同步到 `FEATURE_INVENTORY.md`、`loop-plus-scheduling.md`、`media/prompt-rules/loop/main.md` 和 `cli-plugin-runtime.json`。
- 本次不依赖真实供应商、Webview 或 Extension Development Host，不启动付费 CLI。

## 当前进展

已实现并完成约定范围验证。冻结汇报、blocked ID 及其处置义务，提交时仍检查实时容量和执行权；晚到结果只唤醒现有控制器。没有新增存储格式，用户停止和新需求检查保持原边界。

## 验证结果与失败分类

- `npm run build`：通过（包含更新后的提示规则锁）。
- `TMPDIR=~/work/tmp/20261207/loop-decision-check node --test --test-reporter=spec dist/test/extensionHost/loopMainDecisionParsing.test.js dist/test/extensionHost/loopTaskStateMachine.test.js dist/test/extensionHost/loopWaitWatchdog.test.js dist/test/extensionHost/subtaskCliExecution.test.js dist/test/extensionHost/loopPlusOrchestration.test.js dist/test/extensionHost/promptRuleIndex.test.js`：554/554 通过，无失败或跳过。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate`：通过；`python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'`：9/9 通过。
- `git diff --check`：通过。
- 初次定向运行遇到提示规则修改后构建锁未刷新的夹具失败，重新构建后通过。首次扩展回归 552/553；唯一失败是旧测试明确期待晚到 A 汇报使回复失效，属于随行为调整过期的断言，已更新为本轮提交 C 的 70% 估算、下一轮只读取 A，并核对报告水位，最终通过。
- 未启动真实供应商、已安装扩展或图形宿主；本次为纯编排逻辑，验证使用真实宿主函数和模拟 CLI 生命周期。未执行全仓单测或发布脚本。
- 功能清单、设计文档、主任务规则和 ontology 已同步。稳定行为已写入对应事实来源，本次无需重复写入记忆热区。
- 临时构建与测试日志：`~/work/tmp/20261207/loop-decision-check/`。

## 用户要求的模拟测试复核

- 2026-12-07 按“做完后做好模拟测试”的补充要求，重新执行 `npm run build`，退出 0；随后以 `TMPDIR=~/work/tmp/20261207/loop-queued-simulation-confirm` 执行上文相同的六文件 `node --test --test-reporter=spec` 命令，554/554 通过，无失败、取消、跳过或 TODO。
- 模拟覆盖主决策延迟返回、JSON 纠错期间晚到 blocked 汇报、多个结果排队、末项完成时等待或结束门禁、独立派发与同 ID 未读结果保护、blocked 处置与晚到兄弟汇报并发，以及补充需求和用户停止。
- 本轮未修改产品代码；构建与模拟回归日志保存在 `~/work/tmp/20261207/loop-queued-simulation-confirm/build.log` 和 `regression.log`。验证边界仍为真实宿主函数与模拟 CLI 生命周期，未启动已安装扩展、图形宿主或真实模型。
