# Loop 决策正文完整性与 helper 提交可靠性修复

- 日期：2026-12-11
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Loop+ 主审与 fullstack 子任务
- owner：msg_1796952312577_a4dfa657701988
- claimed_at：2026-12-11

## 背景

经典 Loop 历史任务 msg_1796891591596_510f7ada3e0a08 在第 13 轮三次协议纠错后进入 needs-review。定向调查已确认四次完成快照均为有效 JSON，安装版严格校验均通过。宿主将流式累计正文加上完成快照从最长公共前缀之后的后缀，形成损坏正文。四次最终快照长度分别为 3718、2068、1906、1176，损坏正文长度分别为 5882、3265、3187、1606。原始流式缺段来源仍待确认。

用户要求开始优化、完成完整测试，并用宿主最终 JSON 校验检测 helper 的真实产出。

## 目标与范围

完成同一 Codex assistant item 的最终正文校正与正常宿主入口贯通，完成经典 Loop helper 的已校验正文回执提交、共享本轮校验上下文、自动恢复及精确诊断，补齐 helper 和宿主集成回归，更新事实来源。

## 验收标准

- [ ] 完成快照逐字确定对应 item 的最终正文，消息存储、界面与 Loop 读取一致，重复完成与迟到增量具有确定结果。
- [ ] helper 成功输出经 JSON.parse 和 validateLoopMainDecisionText 严格模式复验，使用与宿主相同的本轮上下文。
- [ ] helper 回执明确选择本次调用的已校验正文，完整 JSON 入口也通过同一校验与提交门禁。
- [ ] 语法错误包含错误码与可取得的行列位置，字段错误指出可操作的路径与原因，状态变化进入重新决策。
- [ ] helper 各状态、参数、输入、字段、上下文、文件 I/O 以及回执拒绝与恢复路径得到测试和覆盖报告。
- [ ] 四次历史故障完成定向只读回放，新增仓库夹具使用合成数据。
- [ ] 所有实现和文档交付验收后另派整体回归，记录构建、全量单测、相关集成与本机真实宿主证据。
- [ ] 完成功能清单、运行时事实源和 ontology 同步，记录维护性、性能和用户体验审查结论及覆盖范围。

## 影响面与写入归属

- fix-codex-final-snapshot 负责 Codex 协议、runner、正文宿主接线及对应回归。
- fix-classic-decision-submission 负责经典决策校验、helper、回执、编排与提示规则及必要集成测试。
- test-classic-decision-helper 负责 helper 完整单测与真实最终验证器契约测试，执行依赖 fix-classic-decision-submission。
- document-loop-decision-integrity 负责产品清单、运行时文档、ontology 和本计划事实同步，执行依赖前三项。
- verify-loop-decision-integration 为整体回归预留 owner，在所有前述交付验收后派发。

## 风险与缓解

快照替换按消息身份定位，通过多 item、跨 turn、重复完成和迟到增量回归核对边界。回执提交与重新决策继续经过宿主最新状态门禁，使用明确选定的回执与本轮上下文。并发测试遵循 TESTING.md 的共享 dist 单构建者规则，各子任务可在 ~/work/tmp/20261211 下独立副本构建测试。当前工作区已有大量用户改动，所有 owner 在自己的写入范围保留现状并记录协作。

## 验证计划

实现 owner 运行最小相关回归及独立构建。helper 单测 owner 逐份成功输出经严格 JSON.parse、真实最终校验器以及必要 round-trip 一致性断言，记录分支覆盖。整体回归 owner 串行执行 npm run build、npm run test:unit、相关 Loop/Codex 入口和最小隔离 Extension Development Host 验证，按问题来源处理失败并给出实际平台覆盖。

## 测试与清单同步

- 单元自测结果：待各 owner 交付。
- 整体回归结果：待前述交付验收后派发。
- 功能清单及 ontology：由 document-loop-decision-integrity 根据当前实现更新并校验。
- 执行记录：主沟通文件维护需求归属及验收证据，本计划收尾时补充实际命令、结果与归档路径。

## 决策记录

- 2026-12-11：先从正文提交语义修复已确认根因，再使 helper 已校验产物通过明确回执交到宿主。复用现有 Loop+ 回执和 JSON 格式诊断实现，维持各入口现有调用契约。

## 当前结论

REQ-04 Round 17 的最终隔离源码回归满足本轮门禁。LP15、LP16 两项返修用例与宿主探针均通过。构建退出 0，helper 定向 23/23、实际六种状态双路径严格校验通过，Codex 定向 256/256（含原失败 12 项）。全量 6,375 通过、21 跳过、0 失败，Loop+ 统一入口 2,292/2,292，三轮 pool 与一次公共 runner 的交接、退出及清理通过，经典群聊重启续跑 1/1。首份快照的失败和独立交接证据保留在 Round 17 记录。历史回放覆盖一组真实累计正文配对和三组合成输入。LP17 独立验收通过，主审逐项核对归属、交付与验证证据后收尾。[Round 17 报告](/Users/fangjiawei/.sinitek_cli/loop-communications/msg_1796952312577_a4dfa657701988/subtasks/round-17-verify-loop-decision-closeout.md)、[统一入口报告](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/loop-plus.json)。

## 2026-12-11 文档 owner 交付与专项审查

同步范围：`.ch/docs/product-specs/FEATURE_INVENTORY.md` 记录严格调用上下文、回执和完整 JSON 提交、错误诊断/重决策，以及 Codex 完成快照行为；`.ch/docs/design-docs/vscode-cli-extension-runtime.md` 记录两条实现调用链；`.ch/docs/references/cli-runtime-reference.md` 记录 helper 协议及提交恢复规则；`.ch/docs/ontology/domains/cli-plugin-runtime.json` 更新 Loop 主任务概念并新增 Codex assistant item 快照业务规则。未改群聊状态边界文档，因为本轮行为保持原群聊消息模型与 JSON 树展示，关键状态事实已在能力清单和 runtime 文档定位。既有 JSON 树能力记录于功能清单通用 JSON 气泡条目。

维护性审查：Codex 身份生成、runner 完成状态和宿主替换分别位于协议、runner、宿主消息层，沿既有 observer、`replaceMessage` 和持久化调用链衔接；classic helper 的字段校验复用 `validateLoopMainDecisionText`，回执与文件原子写入在 `loopMainDecisionReceipt` / `decisionReceiptFile`，JSON 诊断在共享 `jsonFormatDiagnostic`。调用链可由新增契约测试、宿主集成测试和 Codex runtime/host 回归追踪。helper 单测覆盖率为 statements/lines/functions 100%，branches 97.36%（111/114）；三个未覆盖分支是报告记录的防御性 fallback，整体验收仍待执行。

性能审查：Codex 完成状态是 operation 作用域 `Set`，按身份常数时间查找，operation 收尾即释放；宿主只查找并替换目标消息。Classic 每次决策使用受宿主生命周期管理的独立目录，回执只指向已生成正文并作摘要校验；本轮没有观察到无界重试，错误沿当前协议纠错次数上限恢复。实际历史故障回放及长时/大正文压力测量尚未执行，性能结论限于实现结构与定向回归，不视为压力测试结论。

用户体验审查：成功回执最终替换为完整规范 JSON，继续进入既有完整 JSON 树展示；字段问题提供路径、原因和有界实际值，解析问题提供解析器错误码及可取得的行列/附近片段，回执失效区分阶段与原因码，按同轮重新决策。Codex 快照沿现有消息气泡替换事件更新，不增加新控件或布局。无新增键盘操作或响应式布局；窄屏、焦点、真实 Markdown/Webview 视觉以及图形 Extension Development Host 未在前三项 attempt 里验证，须由整体回归 owner 按需核验。

前置验证证据：REQ-01 在隔离副本执行 `npm run build` 退出 0，四个相关测试文件 194/194 通过，`git diff --check` 退出 0；证据在 `~/work/tmp/20261211/codex-final-snapshot/build-final.log` 与 `related-tests-final.log`。REQ-02 独立副本 `npm run build` 退出 0，经典 helper/receipt/orchestration 等定向回归 419/419 通过，日志 `~/work/tmp/20261211/classic-decision-round4/verification.log`。REQ-03 build 退出 0，三文件测试 23/23 通过，helper 覆盖率 100%/100%/100%/97.36%，日志与摘要位于 `~/work/tmp/20261211/classic-helper-tests/`。上述均为隔离副本的已完成 owner 证据，不代表全仓测试或真实宿主。

本次未运行 `npm run build`、全仓 `npm run test:unit` 或 UI 宿主；文档与 ontology 更新不改运行代码，且实现 owner 的隔离构建和定向结果仍覆盖本轮实现。整体验收待补全部回归证据。实际文档校验：`python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 退出 0，2 domains、18 concepts、16 relations、195 rules、2 workflows、3 documents；`python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'` 9/9 通过；`git diff --check -- .ch/docs/product-specs/FEATURE_INVENTORY.md .ch/docs/design-docs/vscode-cli-extension-runtime.md .ch/docs/references/cli-runtime-reference.md .ch/docs/ontology/domains/cli-plugin-runtime.json .ch/docs/exec-plans/active/2026-12-11-bugfix-loop-decision-integrity.md` 退出 0；`python3 -m json.tool .ch/docs/ontology/domains/cli-plugin-runtime.json` 解析通过。日志分别保存在 `/Users/fangjiawei/work/tmp/20261211/document-loop-decision-integrity/ontology-validate.log`、`ontology-unittest.log`、`diff-check.log` 与 `json-parse.log`。

## 2026-12-11 REQ-04 整体回归

本轮只更新本执行计划的回归结果，没有修改生产代码或测试文件。完整命令输出位于 `/Users/fangjiawei/work/tmp/20261211/loop-decision-integration/`，本机为 macOS/darwin arm64、Node v22.22.0。前置 owner 报告及已验收范围见上文证据路径。

| REQ-04 检查 | 实际命令与结果 | 稳定证据 |
| --- | --- | --- |
| 构建 | `npm run build`，退出 0。 | `build.log` |
| 仓库统一全量单测 | `npm run test:unit`，退出 1，6,344 通过、13 失败、21 跳过。失败项包括 OpenCode managed response 超限事件未捕获、Codex handoff acceptance 清理钩子 8 项 `ERR_INVALID_ARG_TYPE`、logger 上游原因断言超时、Loop+ DOM 夹具缺少 `getElementById`、classic helper 旧诊断文案断言，以及 Codex 子 agent 测试观察到 parent final 重复。未把这些失败归并为单一原因。 | `test-unit.log` |
| helper 最终 JSON 合法性 | `node --test dist/test/loop/loopMainDecisionHelper.test.js dist/test/loop/loopMainDecisionHelperContract.test.js dist/test/loop/loopMainDecisionReceipt.test.js`，退出 0，23/23 通过。成功 helper stdout/receipt 正文逐份先 `JSON.parse`，再由 `validateLoopMainDecisionText(requireCurrentFields=true)` 接受。 | `classic-helper-tests.log`；实现测试 `src/test/loop/loopMainDecisionHelperContract.test.ts` |
| Codex 快照合成回归 | `node --test dist/test/interactive/codexAppServerProtocol.test.js dist/test/interactive/codexRunnerRuntime.test.js dist/test/interactive/codexRunnerLifecycle.test.js dist/test/extensionHost/promptInteractiveRuntime.test.js`，退出 0，194/194 通过。合成流式内容和完成快照覆盖进入当前 runner/宿主路径，测试断言最终持久化及 Loop 可见正文逐字等于目标快照，并对合成 JSON 执行解析。 | `codex-snapshot-tests.log`，子项 “Codex item completion snapshot reaches persisted Loop-visible assistant text exactly” |
| 四次历史记录检查 | `python3 /Users/fangjiawei/work/tmp/20261211/loop-decision-integration/history_snapshot_metadata.py`，只读检查 `~/.sinitek_cli/logs/sinitek-cli.codex.2026-12-10.59.log` 第 6749、7740、9403 行及 `.60.log` 第 855 行。四份 `item.completed` 快照长度为 3718、2068、1906、1176，均为 JSON object，状态均为 `continue`。对应消息记录仅找回损坏累计正文长度 1606 的一项；另外三项 5882、3265、3187 字符累计正文及四项原始流式 delta 未在本地消息记录/快照事件中找到，因而不能宣称四份历史流均完成回放。 | `history_snapshot_metadata.py`、`history-snapshot-metadata.json`，仅含 item ID、时间、行号、长度、SHA-256 和解析状态，不含真实正文 |
| Loop+/Codex 隔离检测 | `npm run verify:loop-plus -- --runs 3 --report /Users/fangjiawei/work/tmp/20261211/loop-decision-integration/loop-plus-fix.json`，退出 1。构建与版本/源码检查通过；必要回归 2,264 通过、11 失败、0 跳过，错误涵盖 Codex handoff acceptance 清理钩子、Loop+ DOM 夹具、classic helper 诊断断言和 Codex 子 agent 正文重复。检测在 regression 阶段结束，三轮 pool 和公共 runner handoff 未运行，`runs` 为空。检测环境使用默认路径 Codex 0.174.0。 | `loop-plus-fix-command.log`、`loop-plus-fix.json`、`loop-plus-fix.log` |
| Classic 群聊续跑宿主 | 在独立源码/构建副本中先 `npm run build`，退出 0，再运行 `node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=classic-group-continue-restart`，退出 0，宿主场景 18,181 ms 自然结束。首次从尚未构建的副本调用失败于缺少 `dist/extension.js`，随后在副本内构建并用相同命令重跑成功。该场景使用隔离宿主和本地 DSH stdio 替身。 | `classic-group-continue/build.log`、`classic-group-continue/host.log` |
| 定向失败复核 | `node --test dist/test/interactive/codexRunnerSubagent.test.js dist/test/extensionHost/subtaskCliExecution.test.js dist/test/cli/openCodeManagedPrompt.test.js`，退出 1，150 通过、3 失败，确认以上三个失败可独立复现。 | `focused-unit-failures.log` |
| 计划与历史元数据格式检查 | `npm run validate:whitespace -- --files .ch/docs/exec-plans/active/2026-12-11-bugfix-loop-decision-integrity.md` 退出 0；`python3 -m json.tool /Users/fangjiawei/work/tmp/20261211/loop-decision-integration/history-snapshot-metadata.json` 退出 0。 | `whitespace.log`、`history-snapshot-metadata.json` |

历史元数据检查命令为 `python3 /Users/fangjiawei/work/tmp/20261211/loop-decision-integration/history_snapshot_metadata.py`，只读解析 `~/.sinitek_cli/logs` 中指定的 `item.completed` 事件，输出四个 item ID、时间戳、原始长度、SHA-256、JSON object/状态，不保存正文。检查 `~/.sinitek_cli/messages/sinitek-ai-vscode-cli_9ae6912ed06d/codex/*.json` 仅发现一个 task assistant 消息 `msg_1796897720544_a91cf3044d8df8`，长度 1606；原始增量片段不在对应日志事件中。因此本轮完成四份最终快照定位与解析，但仅有合成输入通过当前 runner/宿主逐字替换回归，四份真实历史流逐项回放仍未验证。

失败分类与边界：全量单测及 `verify:loop-plus` 的失败是真实验证失败；未对跨域测试失败作产品缺陷结论。helper 诊断测试期望旧通用文案，而实际返回新字段路径诊断，需主任务复核测试断言与预期协议。Codex 子 agent 测试得到重复 parent final，需主任务安排独立代码/测试审查。OpenCode、logger、清理钩子和 Loop+ DOM 夹具失败也未在本 attempt 范围修复。Windows 原生运行、已安装扩展、真实模型任务、其他平台与全量验收中未启动的 pool/public runner 均未验证。维护性、性能及用户体验专项审查复用本计划前置文档 owner 与 LP1/LP2/LP3 报告，本轮不新增压力测试或视觉检查。

## 2026-12-11 Round 7 个人审查返工与复验

本轮按个人审查先对照相同 Node v22.22.0 下的干净 `HEAD`，然后修复任务范围内的 Codex 快照消费者问题并复验。当前工作区的 Codex runner 与 helper owner 文件含此前并发交付；只增改下列相关位置，保留其它工作区改动。中间副本、日志和对照结果位于 `/Users/fangjiawei/work/tmp/20261211/loop-decision-integrity-r7/`。

| 需求 ID/审查项 | 实现或调查位置 | 实际命令与观察结果 | 稳定证据 |
| --- | --- | --- | --- |
| REQ-04 · parent final 重复 | `src/interactive/codexRunnerCore.ts#CodexInteractiveRunner.runForText`；`src/interactive/codexRunnerRuntime.ts#CodexAssistantDeltaMeta`；`src/test/interactive/codexRunnerSubagent.test.ts` | 增加按 assistant item 身份维护输出片段的聚合：常规 delta 合并到对应片段，完成快照替换该片段，无身份的普通输出继续追加；thinking 仍走原有普通片段路径。Codex 子 agent 测试现在按 runner 元数据应用快照替换并断言身份、正文；新 `runForText` 合成测试验证最终值为 `parent final`，不会重复追加。 | `src/interactive/codexRunnerCore.ts`、`src/interactive/codexRunnerRuntime.ts`、`src/test/interactive/codexRunnerSubagent.test.ts`；`focused-fixed.log`、`codex-subagent-tests.log` |
| REQ-04 · classic helper 诊断断言 | `src/test/extensionHost/subtaskCliExecution.test.ts#classic Loop uses helper diagnostics to correct invalid decisions before applying them` | 当前并发工作区断言已从旧通用错误文案更新为三次纠错终态、决策内容校验阶段及恢复条件。本轮通过 `node --test --test-name-pattern='classic Loop uses helper diagnostics to correct invalid decisions before applying them' dist/test/extensionHost/subtaskCliExecution.test.js`，1/1 通过。该断言修改在本轮前已存在于工作区，未覆盖或回退。 | `helper-diagnostics-test.log`；文件为 `src/test/extensionHost/subtaskCliExecution.test.ts` |
| REQ-04 · 干净 HEAD 基线归因 | 干净归档副本 `/Users/fangjiawei/work/tmp/20261211/loop-decision-integrity-r7/baseline`，来源 `git archive HEAD`；固定 Node v22.22.0 | 在副本中 `npm run build` 退出 0，`npm run test:unit` 退出 1，6,305 通过、10 失败、21 跳过；`node --test dist/test/interactive/codexRunnerSubagent.test.js dist/test/extensionHost/subtaskCliExecution.test.js dist/test/cli/openCodeManagedPrompt.test.js` 为 152 通过、1 失败。基线失败为 OpenCode 超限处理 1 项、Codex handoff acceptance 清理钩子 8 项、logger 上游原因 1 项。基线 `node --test dist/test/extensionHost/subtaskCliExecution.test.js` 为 130/130 通过。Codex parent final 重复和 helper 旧诊断断言均未在干净基线复现，属于当前工作区回归/断言漂移。 | `baseline-build.log`、`baseline-focused.log`、`baseline-test-unit.log`、`baseline-subtask-cli-rerun.log` |
| REQ-04 · 修复后重点回归 | 上述 Codex runner、宿主 helper 调用测试 | `npm run build` 退出 0；`node --test dist/test/interactive/codexRunnerSubagent.test.js dist/test/extensionHost/subtaskCliExecution.test.js` 首轮 133/133 通过。最后一次扩大文件组运行中，`subtaskCliExecution.test.js` 两项进度/状态时序断言失败，单独重跑仍为 128/130 通过；干净基线该文件 130/130 通过。随后将 helper 诊断目标单项隔离复验为 1/1 通过，Codex 子 agent 文件单独复验为 3/3 通过。该两项时序失败不由 Codex `runForText` 改动触及，属当前工作区剩余失败，尚未定位根因。 | `build.log`、`focused-fixed.log`、`helper-diagnostics-test.log`、`codex-subagent-tests.log`、`subtask-cli-rerun.log`、`subtask-cli-rerun-2.log` |
| REQ-04 · helper 输出严格 JSON 和 Codex 最终快照集成 | `src/loopMainDecisionHelper.ts`、`src/loopMainDecisionReceipt.ts`、`src/loopMainDecision.ts#validateLoopMainDecisionText`；Codex runner/宿主最终快照路径 | `node --test dist/test/loop/loopMainDecisionHelper.test.js dist/test/loop/loopMainDecisionHelperContract.test.js dist/test/loop/loopMainDecisionReceipt.test.js`，23/23 通过；每种成功 helper stdout/receipt 正文逐份 `JSON.parse` 并由生产严格 validator 接受。`node --test dist/test/interactive/codexAppServerProtocol.test.js dist/test/interactive/codexRunnerRuntime.test.js dist/test/interactive/codexRunnerLifecycle.test.js dist/test/extensionHost/promptInteractiveRuntime.test.js`，194/194 通过。 | `classic-helper-tests.log`、`codex-snapshot-tests.log` |
| REQ-04 · 全量与统一隔离入口复验 | `npm run test:unit`、`scripts/verify_loop_plus_fix.js` regression 阶段 | 当前 `npm run test:unit` 退出 1，6,353 通过、11 失败、21 跳过。相比干净 HEAD 10 项失败，多出的 1 项是当前工作区 `loopPlusRuntimeIntegration.test.ts` 旧 needs-review 群聊夹具运行时缺 `document.getElementById`，不涉及 Codex/helper 文件。指定 `npm run verify:loop-plus -- --runs 3 --report /Users/fangjiawei/work/tmp/20261211/loop-decision-integrity-r7/loop-plus-fix.json` 退出 1，必要 regression 2,273 通过、9 失败、0 跳过，失败为 Codex handoff 清理钩子 8 项及 Loop+ DOM 夹具 1 项，报告 `runs=[]`，pool/public runner 三轮交接未启动。当前 Mac/darwin arm64、Node v22.22.0、Codex 0.174.0。 | `test-unit.log`、`loop-plus-fix-command.log`、`loop-plus-fix.json`、`loop-plus-fix.log` |
| REQ-04 · classic 群聊续跑隔离 Extension Development Host | `scripts/loop_plus_protocol_regression_smoke.cjs --scenario=classic-group-continue-restart` | 本轮独立副本 `/Users/fangjiawei/work/tmp/20261211/loop-decision-integrity-r7/classic-group-continue/source` 内 `npm run build` 退出 0，随后指定场景退出 0，19,645 ms 自然结束，使用隔离宿主和本地 DSH stdio 替身。两次首次尝试分别因构建从仓库目录运行、而非副本目录导致副本缺少 `dist/extension.js`，未进入场景；在副本内构建后同命令通过。 | `classic-group-continue/build.log`、`classic-group-continue/host.log` |
| REQ-04 · 格式检查 | 相关源码与测试文件 | `npm run validate:whitespace -- --files src/interactive/codexRunnerCore.ts src/interactive/codexRunnerRuntime.ts src/test/interactive/codexRunnerSubagent.test.ts src/test/extensionHost/subtaskCliExecution.test.ts` 退出 0；`git diff --check -- <同四文件>` 退出 0。 | `whitespace.log` |

Round 7 的实现缺陷为 `runForText` 忽略 `assistantItemSnapshot` 标志，将完整正文接在累计增量后，且 Codex 子 agent 回归聚合器也按旧增量语义断言。两项现已分别由生产消费者修复和测试消费者按契约更新，并通过相应回归。helper failure 原因是共享工作区测试仍保留旧通用文案断言，现有精确诊断为新协议输出；新断言已由并发 helper 实现工作区更新，本轮单项验收通过。全量单测剩余 10 项在干净 HEAD 复现，属于既有测试/环境失败；额外 DOM fixture 失败属于并发范围，不据此推断 Codex/helper 实现缺陷。历史中一组流与快照已完成真实隔离回放，其余三组累计流及四组原始 delta 仍缺失，不能据此宣称四组历史回放全部完成。Windows、已安装扩展端到端、真实模型任务未验证；Loop+/Codex 检测未进入三轮 handoff。计划状态仍为 `in-progress`。

## 2026-12-11 Round 8 个人审查返工与复验

Round 7 超出 REQ-04 原派发的计划与回归记录写入边界，新增的 `runForText` 输出聚合、快照注释和对应测试改动已在本轮撤回。撤回范围仅限 Round 7 自己增加的片段，保留 Codex 协议和宿主快照 owner 的并发实现。当前 attempt 未修改产品代码或产品测试。构建和复验结果仍显示 parent final 会重复追加，此缺陷需由主任务另行派发 owner 修复。逐项命令和证据见 [Round 8 attempt 报告](/Users/fangjiawei/.sinitek_cli/loop-communications/msg_1796952312577_a4dfa657701988/subtasks/round-8-verify-loop-decision-integration.md)。

| REQ-04 子项 | 文件及相关区域 | 本轮操作与观察结果 | 稳定证据 |
| --- | --- | --- | --- |
| 修正派发写入边界 | `src/interactive/codexRunnerCore.ts#CodexInteractiveRunner.runForText`、`src/interactive/codexRunnerRuntime.ts#CodexAssistantDeltaMeta`、`src/test/interactive/codexRunnerSubagent.test.ts` | 移除 Round 7 新增的 `runForText` item 聚合器、注释、消费器快照断言和新增测试，恢复既有 delta 收集行为；保留同文件的 Codex snapshot protocol owner 修改。`npm run build` 退出 0。 | `/Users/fangjiawei/work/tmp/20261211/loop-decision-integrity-r8/build.log` |
| helper 严格 JSON | `src/loopMainDecisionHelper.ts`、`src/loopMainDecisionReceipt.ts`、`src/loopMainDecision.ts#validateLoopMainDecisionText` | `node --test dist/test/loop/loopMainDecisionHelper.test.js dist/test/loop/loopMainDecisionHelperContract.test.js dist/test/loop/loopMainDecisionReceipt.test.js`，23 通过、0 失败。测试逐项用 `JSON.parse` 后交由生产严格 validator 接受。 | `/Users/fangjiawei/work/tmp/20261211/loop-decision-integrity-r8/helper-tests.log` |
| Codex snapshot 与宿主持久化 | `src/interactive/codexAppServerProtocol.ts`、`src/interactive/codexRunnerRuntime.ts`、`src/interactive/codexRunnerLifecycle.ts`、`src/extensionHost/promptInteractiveRuntime.ts` | `node --test dist/test/interactive/codexAppServerProtocol.test.js dist/test/interactive/codexRunnerRuntime.test.js dist/test/interactive/codexRunnerLifecycle.test.js dist/test/extensionHost/promptInteractiveRuntime.test.js`，194 通过、0 失败。 | `/Users/fangjiawei/work/tmp/20261211/loop-decision-integrity-r8/codex-snapshot-tests.log` |
| Codex parent 正文回归 | `src/test/interactive/codexRunnerSubagent.test.ts` | `node --test dist/test/interactive/codexRunnerSubagent.test.js`，1 通过、1 失败。失败断言观察到 `parent finalparent final`，目标为 `parent final`，确认快照消费者缺陷仍存在；本 attempt 按派发边界未在产品代码中修复。 | `/Users/fangjiawei/work/tmp/20261211/loop-decision-integrity-r8/codex-subagent-tests.log` |
| 仓库统一全量单测 | `npm run test:unit` | 退出 1，6,362 通过、3 失败、21 跳过。失败为已有 logger upstream 原因断言、并发 Loop+ `document.getElementById` 夹具和 Codex parent final 重复。logger 同 Node 干净 HEAD 基线记录见 Round 7 对照；DOM 与 parent final 失败属于当前工作区观察，不由缺失证据推断为本轮实现缺陷。 | `/Users/fangjiawei/work/tmp/20261211/loop-decision-integrity-r8/test-unit.log` |
| Loop+/Codex 必要回归及三轮入口 | `npm run verify:loop-plus` 的 build、source check、regression、pool/public runner stages | `npm run verify:loop-plus -- --runs 3 --report /Users/fangjiawei/work/tmp/20261211/loop-decision-integrity-r8/loop-plus.json` 退出 1；build、Codex version、source commit/status 通过。regression 2,283 项中 2,281 通过、2 失败、0 跳过，失败为 DOM 夹具和 Codex parent final 重复。`runs=[]`，pool 与 public runner handoff 未启动。 | `/Users/fangjiawei/work/tmp/20261211/loop-decision-integrity-r8/loop-plus-command.log`、`loop-plus.json`、`loop-plus.log` |
| 经典群聊隔离宿主续跑 | `scripts/loop_plus_protocol_regression_smoke.cjs --scenario=classic-group-continue-restart` | 新建本轮源码副本并在副本中运行 `npm run build`，退出 0；同一副本执行场景，退出 0，20,264 ms 完成，平台 macOS arm64、Node v24.22.2，使用本地 DSH 替身。 | `/Users/fangjiawei/work/tmp/20261211/loop-decision-integrity-r8/classic-group-continue/build.log`、`classic-group-continue/host.log` |
| 历史故障回放证据边界 | Round 7 的临时回放脚本和消息配对记录 | 本轮没有修改 event replay 路径，沿用一条可读累计消息配一份历史快照的已记录回放；其余三组仍是合成输入。四份原始 delta 仍缺失，不计为真实回放通过。 | `/Users/fangjiawei/work/tmp/20261211/loop-decision-integrity-r7/historical-single-and-synthetic-replay.log` |
| 格式检查 | 本执行计划及 Round 8 attempt 报告 | `npm run validate:whitespace -- --files .ch/docs/exec-plans/active/2026-12-11-bugfix-loop-decision-integrity.md` 与 `node scripts/check_trailing_whitespace.js --files /Users/fangjiawei/.sinitek_cli/loop-communications/msg_1796952312577_a4dfa657701988/subtasks/round-8-verify-loop-decision-integration.md` 均退出 0；`git diff --check -- .ch/docs/exec-plans/active/2026-12-11-bugfix-loop-decision-integrity.md` 退出 0。 | `/Users/fangjiawei/work/tmp/20261211/loop-decision-integrity-r8/whitespace.log`、`git-diff-check.log`、`report-whitespace.log` |

经典 Extension Development Host 隔离场景通过。统一单测与 Loop+/Codex 必要 regression 仍失败，三轮交接没有启动，整体验收不通过。Windows 原生、已安装扩展、真实模型完整任务及其他平台未验证。计划保持 `in-progress`，parent snapshot 消费者实现需主任务安排独立 owner。

### Round 7 历史样本配对复核补充

个人审查要求可读取的历史累计正文与快照实际回放。历史 message `msg_1796897720544_a91cf3044d8df8` 创建时间 2026-12-10T10:15:20.544Z、长度 1606；第四个完整快照在 10:15:30.533Z、长度 1176，且此前调查记录该快照对应损坏累计正文也为 1606 字符，故作为配对样本。命令 `node /Users/fangjiawei/work/tmp/20261211/loop-decision-integrity-r7/historical-single-and-synthetic-replay.cjs` 经生产 `handleCodexItemEvent` 运行，输出只保留长度、哈希和断言状态；回放结果正文与真实最终快照逐字相等，`JSON.parse` 通过，生产严格 `validateLoopMainDecisionText(requireCurrentFields=true)` 通过。其余三组历史累计正文和四项流式 delta 仍不在本地记录中，使用三个独立合成 delta/snapshot 样本经同一生产函数验证逐字替换及 JSON 解析。命令输出为 `/Users/fangjiawei/work/tmp/20261211/loop-decision-integrity-r7/historical-single-and-synthetic-replay.log`，没有把私有历史正文复制到仓库或日志。

### Round 13 更新前的当前结论

REQ-01、REQ-02、REQ-03 的 owner 最新 attempt 均为 completed 且整体验收通过。文档 owner 已同步功能清单、运行时文档、CLI 参考和 runtime ontology；REQ-05 的 ontology 校验及脚本单测见本节下方记录。REQ-04 的 Round 6 检查和 Round 7 个人审查返工均已执行。Round 7 修复了 `CodexInteractiveRunner.runForText` 将完整完成快照误当增量追加的问题，并复验 helper 新诊断断言。Round 7 全量结果为 6,353 通过、11 失败、21 跳过，其中 10 项在同 Node 版本干净 HEAD 基线也失败，另 1 项为当前并发 Loop+ DOM 测试夹具缺少 `getElementById`。Loop+/Codex 隔离入口仍在 regression 阶段失败，未启动三轮 handoff。历史四份流式正文仍不能完整重建。计划继续保持 `in-progress`，整体验收失败和历史证据缺口待主任务复核与后续处理。

## 2026-12-11 Round 13 最终整体回归

在隔离副本串行运行，基准包含 LP12 的 Codex 正文与 final 状态返修、LP10 的 DOM 和 logger 夹具及前置交付。macOS 15.6.1 arm64，Node v24.22.2，npm 11.19.1，默认解析到 Codex CLI 0.174.0（`unix-user-bin`）。源码为 1.10.23、`6900429f90a2d96b6939fc36b59c607c9e3fee05`，含工作树变更。安装登记为 1.10.23。宿主使用 VS Code 1.149.0 与候选源码构建副本。交付目录与副本对照抽取的 999 个源码、配置、测试、脚本及事实源文件一致。逐项命令和原始证据见 [Round 13 报告](/Users/fangjiawei/.sinitek_cli/loop-communications/msg_1796952312577_a4dfa657701988/subtasks/round-13-verify-loop-decision-closeout.md)、[环境](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/environment.log)和[源码对照](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/delivery-snapshot-compare.log)。

| 需求 | 交付实现 | 本轮验证与证据 |
| --- | --- | --- |
| REQ-01 | `src/interactive/codexAppServerProtocol.ts#codexAssistantItemIdentity`、`src/interactive/codexRunnerRuntime.ts#handleCodexItemEvent`、`src/interactive/codexRunnerCore.ts#runForText`、`src/extensionHost/promptInteractiveRuntime.ts#appendAssistantChunkForTab` | runner 层无 itemId 正文、等文 final 标记、不同正文逐字替换、child/parent 隔离通过。普通合成快照的消息替换与持久化通过。生命周期断言与宿主完整身份两个探针仍有失败，见下文。[定向回归](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/codex-snapshot.log)、[宿主探针](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/host-snapshot-probe.log) |
| REQ-02 | `src/loopMainDecision.ts#validateLoopMainDecisionText`、`src/loopMainDecisionReceipt.ts#inspectClassicDecisionSubmission`、`src/extensionHost/loopOrchestration.ts#runClassicLoopMainDecisionImpl`、`media/prompt-rules/loop/main.md` | 真实回执经过最新任务状态门禁、读取/写入锁中断后同轮恢复、诊断纠错与失效回执回退的相关测试通过。语法错误有解析错码与可用行列，字段诊断包含字段路径与原因。[定向回归](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/codex-snapshot.log)、[全量原始输出](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/test-unit.log) |
| REQ-03 | `src/loopMainDecisionHelper.ts#runLoopMainDecisionHelper`、`src/test/loop/loopMainDecisionHelper*.test.ts`、`src/test/loop/loopMainDecisionReceipt.test.ts` | 三文件 23/23。另以打包入口的 18 次 Node 子进程调用实跑六种状态，每种 build 的 stdout 与回执正文分别通过 `JSON.parse` 和生产 validator 严格复验。c8 本轮只统计 helper 文件，语句/行/函数 100%，分支 111/114（97.36%）。[helper 测试](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/helper.log)、[真实 CLI 复验](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/helper-cli-roundtrip.log)、[覆盖率](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/helper-coverage.log) |
| REQ-04 | 本节与本轮报告。验证入口为 npm 构建/全量单测、`scripts/verify_loop_plus_fix.js`、经典群聊宿主及历史回放。 | 构建退出 0。全量单测退出 1，6,359 通过、12 失败、21 跳过。统一入口必要回归 83 文件，2,276 通过、12 失败、0 跳过，pool 与公共 runner 未启动。经典宿主场景 1/1 通过，18,357 ms。[构建](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/build.log)、[统一入口报告](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/loop-plus.json)、[阶段日志](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/loop-plus.log)、[宿主运行](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/classic-host.log)、[历史回放](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/historical-replay.log) |
| REQ-05 | `.ch/docs/product-specs/FEATURE_INVENTORY.md`、`.ch/docs/design-docs/vscode-cli-extension-runtime.md`、`.ch/docs/references/cli-runtime-reference.md`、`.ch/docs/ontology/domains/cli-plugin-runtime.json` | 前置同步范围见上文。当前 ontology 校验退出 0，Python 单测 9/9，文档保留按身份替换的预期契约，实际宿主偏差见本轮探针。[ontology 校验](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/ontology-validate.log)、[ontology 单测](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/ontology-unittest.log) |

**实现缺陷与门禁。** 干净 HEAD 对照为 12/12，当前定向、全量和必要回归重现相同 12 项生命周期失败。运行时探针显示无任何正文的独立 item 新增了空 final 通知，同一非空正文的 final 通知在两边均正常。修复该边界后应复跑两条 `completed` 用例，当前测试仍期望额外快照正文，与 LP12 的等文元事件预期存在差异。宿主复用现有测试夹具的探针另确认 `ensureAssistantMessage` 入参遗漏完整身份，导致非空等文 final 标志未持久化、跨 turn 同 item ID 的后到快照覆盖先前正文。主任务应将 runner 空 item 与宿主身份传递交相应 owner 并保留两类行为断言，修复后串行重跑完整门禁。[HEAD 基线](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/baseline-final-boundaries.log)、[最小生命周期复现](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/lifecycle-minimal.log)、[运行时复现](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/final-marker-current.log)、[宿主复现](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/host-snapshot-probe.log)。

**维护性、性能与体验。** helper 与提交门禁复用严格校验，本轮通过实际回执、诊断与恢复测试。runner 的 operation 级 Map/Set 和宿主已有消息持久化链路限制作用域，宿主命中身份后仍需在消息列表定位，完整快照仍需传输和持久化。经典群聊宿主实际确认续跑对话框、启动中禁用及文字提示、重复请求抑制、原群聊及原会话恢复。两次进程自然退出、隔离目录清理。DSH 本地替身在任务停止后释放被挂起的回复，协议纠错和回执应用由定向测试覆盖。长时/大正文、内存、布局、焦点、窄屏、Windows/Linux、已安装扩展运行及真实模型端到端未验证。[真实宿主证据](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/source/.tmp/loop-plus-protocol-regression/group-continue-restart-last.json)。

**历史证据。** 四份历史完成快照长度和 SHA-256 与既有记录一致，均可解析，状态均为 `continue`。本轮以真实累计正文 1606 字符和第四份 1176 字符快照，经当前生产函数用完整身份作缓冲键回放，逐字替换及严格校验通过。前三项分别以合成累计正文和合成快照通过逐字替换与 JSON 解析。前三份历史累计正文与四组原始 delta 仍缺失，可核对的逐 item 矩阵在本轮报告。[历史回放](/Users/fangjiawei/work/tmp/20261211/loop-decision-closeout-r13.DFiCsR/historical-replay.log)。

### Round 17 更新前的当前结论

REQ-04 Round 13 已执行最终回归，整体验收未通过。LP12 所覆盖的 Codex 非空正文聚合与 final 元事件、LP10 的 DOM 与 logger、helper 严格校验及经典群聊隔离宿主均有通过证据。当前实现新增空正文 item 的 final 通知，使全量单测和统一必要回归分别出现 12 项相同失败。统一入口停在 regression，三轮 pool 和公共 runner 均未启动。宿主探针另复现等文 final 标记丢失及跨 turn 同 item ID 的消息覆盖。历史可复核一组真实累计正文配对及三组合成回放，四组原始 delta 仍缺失。计划保持 `in-progress`，待主任务安排 Codex runner 和宿主身份修复并复验。REQ-01 至 REQ-05 交付、命令、证据与覆盖边界见 [Round 13 报告](/Users/fangjiawei/.sinitek_cli/loop-communications/msg_1796952312577_a4dfa657701988/subtasks/round-13-verify-loop-decision-closeout.md) 和本计划 Round 13 记录。

## 2026-12-11 Round 17 最终回归

前置 LP10、LP12、LP15 和 LP16 已验收的交付与真实 helper 测试同时存在于隔离编译副本。第一次捕获后，工作树并发交付更新了 Loop+ 父任务中断路径。保留第一次运行的原始失败与交接补测，重新捕获当前工作树后在同一副本串行完成所有入口。两份快照在源码、测试、脚本与构建配置中有四处差异，最终副本与交付目录抽取的 999 个文件一致。环境为 macOS 15.6.1 arm64、Node v24.22.2、npm 11.19.1，扩展源码和安装登记均为 1.10.23，默认 Codex 0.174.0，源码基于 `6900429f90a2d96b6939fc36b59c607c9e3fee05` 并包含工作树改动。[版本与来源](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/environment.log)、[两份快照差异](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/snapshot-delta.log)、[交付对照](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/delivery-compare.log)。

| 需求及 owner | 实现与本轮结果 |
| --- | --- |
| REQ-01 · fix-codex-final-snapshot | `codexAppServerProtocol.ts#codexAssistantItemIdentity`、`codexRunnerCore.ts#runForText` 及 runtime/宿主接线。六文件定向 256/256，覆盖完整快照逐字替换、无 itemId 正文、child/parent 隔离及 Loop 可见持久化。[定向命令与结果](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/codex-focused.log) |
| REQ-01A · fix-codex-final-lifecycle | `codexRunnerRuntime.ts#handleCodexItemEvent`、`createCodexTurnAssistantObserver`。原失败的 12 个 native/marker 用例全过，空 item 的 final 通知为 0，已有非空等文只传播 final，重复完成与迟到事件隔离。[定向结果](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/codex-focused.log)、[运行时探针](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/final-marker.log) |
| REQ-01B · fix-codex-host-item-identity | `interactiveTurnCodex.ts`、`promptInteractiveRuntime.ts#appendAssistantChunkForTab/ensureAssistantMessage`。等文 final 更新原消息并持久化，跨 turn 重用 raw item ID 时两条正文逐字保留，面板事件按目标 ID 更新。探针两项均为 true。[宿主探针](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/host-snapshot-probe.log)、[持久化测试](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/codex-focused.log) |
| REQ-02 · fix-classic-decision-submission | `loopMainDecision.ts#validateLoopMainDecisionText`、`loopMainDecisionReceipt.ts#inspectClassicDecisionSubmission`、`loopOrchestration.ts#runClassicLoopMainDecisionImpl`、`media/prompt-rules/loop/main.md`。真实回执、最新任务状态门禁、字段与语法诊断及同轮恢复通过。[经典编排定向](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/codex-focused.log)、[helper 和回执验证](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/helper.log) |
| REQ-03 · test-classic-decision-helper | `loopMainDecisionHelper.ts#runLoopMainDecisionHelper` 及相关三测试文件 23/23。六种状态的完整 stdout 和真实回执正文分别通过 `JSON.parse` 及生产严格校验，拒绝与回退用例通过。单文件 c8 覆盖语句、行、函数 100%，分支 111/114（97.36%）。[三文件日志](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/helper.log)、[CLI 回执实跑](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/helper-cli-roundtrip.log)、[覆盖率](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/coverage/coverage-summary.json) |
| REQ-04 · verify-loop-decision-closeout | 最终副本 `npm run build`、`npm run test:unit` 及统一隔离入口均退出 0。全量 6,375 通过、21 跳过。统一入口 83 文件、2,292/2,292，含五个必跑文件。独占兼容策略下三轮 pool 用时 47/40/43 ms，公共 runner 50 ms，四组均确认原进程退出后恢复同会话、其它会话保留、stdio 与临时目录清理。经典宿主续跑 1/1、18,163 ms。[全量日志](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/test-unit.log)、[统一报告](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/loop-plus.json)、[阶段输出](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/loop-plus.log)、[runner 报告](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/loop-plus.runner.json)、[审计](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/report-audit.log)、[经典宿主](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/classic-host.log) |
| REQ-05 · document-loop-decision-integrity | 功能清单、VS Code 运行时设计、CLI 参考、runtime ontology 与本计划。ontology 校验退出 0，脚本单测 9/9。当前实现与按完整身份持久化的事实源一致。[校验](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/ontology-validate.log)、[单测](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/ontology-unittest.log) |

首份快照全量 6,373 通过、2 失败、21 跳过，统一回归 2,291 通过、1 失败。冻结停止用例失败可单独复现，快照中的 `applyFinishResult` 将测试标注 `lost-process` 的续跑结果仍留在中断保留路径。并发交付更新该路径，第二份快照最小用例与完整门禁均通过。另一个 Loop+ helper 回执用例在首份全量约 20.4 秒后缺 stderr，单独运行通过，第二份全量也通过。首份退出 1 的报告、单项复现和独立 3+1 交接均保留。[首份全量](/Users/fangjiawei/work/tmp/20261211/lp17.Hj62RX/test-unit.log)、[首份统一报告](/Users/fangjiawei/work/tmp/20261211/lp17.Hj62RX/loop-plus.json)、[冻结停止复现](/Users/fangjiawei/work/tmp/20261211/lp17.Hj62RX/stopped-minimal.log)、[回执单项重跑](/Users/fangjiawei/work/tmp/20261211/lp17.Hj62RX/loopplus-helper-minimal.log)、[独立交接](/Users/fangjiawei/work/tmp/20261211/lp17.Hj62RX/independent-handoffs.json)。

维护性证据覆盖共享 validator 和完整身份贯通 runner、宿主消息映射及持久化。性能证据覆盖 operation 范围的 Map/Set 查找、按目标替换和四组实际交接清理。全量快照仍需发送和持久化，长时、大正文及峰值内存未测。体验证据覆盖经典群聊续跑忙碌/禁用提示、重复操作抑制、原会话恢复、自然退出及 Webview 零错误。真实 VS Code 1.149.0 宿主使用本地 DSH stdio 替身。布局、键盘焦点、窄屏、真实 Codex 快照视觉、Windows/Linux、安装版运行和真实模型端到端未验证。[真实宿主报告](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/source/.tmp/loop-plus-protocol-regression/group-continue-restart-last.json)。

按四份历史完成快照的元数据与摘要复验。第四项 1606 字符的真实累计正文配对 1176 字符快照，当前生产函数逐字替换并通过 JSON 与严格决策校验。其余三项各有一组合成输入回放通过。前三份真实累计正文与四组原始 delta 仍缺失。完整命令、逐项样本及覆盖边界见 [Round 17 报告](/Users/fangjiawei/.sinitek_cli/loop-communications/msg_1796952312577_a4dfa657701988/subtasks/round-17-verify-loop-decision-closeout.md)、[历史回放日志](/Users/fangjiawei/work/tmp/20261211/lp17-retry.309OMZ/historical-replay.log)。
