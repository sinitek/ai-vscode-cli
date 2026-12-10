# Loop+ 混合决策与回执提交恢复

- 日期：2026-12-10
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Loop+ execution attempt R1/R2
- claimed_at：2026-12-10
- claim_ttl：本次 attempt 结束
- handoff_to：已完成并归档

## 背景

主模型可能在同一个 JSON 对象中同时提交完整 Loop+ 决策与 `loopPlusDecisionRef`。当前回执解析仅接受纯短回执，导致这类可核验回复被拒绝。并发工作区已有清单和 ontology 未提交修改，实施时须保留。

## 目标

为单一混合候选增加受限恢复：从当前宿主调用目录读取回执，移除短回执字段，将完整决策与回执正文分别按相同冻结输入校验，并仅在规范化决策一致时继续现有提交链。其它异常给出脱敏、可执行的协议诊断。

## 范围

- `src/loopPlusDecisionReceipt.ts` 及独立回归测试
- `src/loopPlusProtocolDiagnostics.ts`、`src/extensionHost/loopPlusOrchestration.ts` 及相关协议/编排测试
- Loop+ 调度设计、功能清单、`cli-plugin-runtime` ontology

## 非目标

- 不修改 `src/loopPlusDecisionHelper.ts` 及其 helper 单测
- 不改变纯回执、纯内联路径和回执目录生命周期
- 不更改共享 `dist` 或执行依赖它的测试

## 验收标准

- [x] 单一有效混合候选且规范化结果一致时采用回执决策
- [x] 混合项无效、候选不一致、引用缺失/无效/不可读及多个候选均拒绝并提供准确中文纠正提示
- [x] 纯回执、纯内联仍兼容，后续最新状态及提交门禁仍生效
- [x] 更新产品事实、ontology 并通过 ontology 校验
- [x] 类型静态检查通过，新增回归测试可供后续整体构建后执行

## 影响面

- 代码目录：回执读取、Loop+ 主任务协议诊断与宿主编排
- 文档目录：Loop+ 调度设计、功能清单、Ontology、执行计划
- 配置与脚本：无

## 风险与缓解

- 回执正文与 inline 决策必须在同一个宿主捕获的冻结上下文和解析选项下独立校验，再比较规范化结果。
- 回执路径由宿主当前调用目录限定，引用只允许 22 字符短 token；协议日志只允许受控原因码。
- 实现阶段避免并行触碰共享 `dist`；R4 由唯一执行者在两项实现完成后统一构建并运行编译后回归。

## 验证计划

- 最小相关验证：`npx tsc --noEmit`
- 单元测试命令：`node --test dist/test/loop/loopPlusDecisionReceipt.test.js dist/test/loop/loopPlusProtocolRepair.test.js dist/test/extensionHost/loopPlusOrchestration.test.js`（本轮禁止执行，依赖共享 `dist`）
- 扩展验证：`python3 .agents/skills/ontology/scripts/search_ontology.py --validate`；Ontology Python 单测

## 测试与清单同步

- 单元测试新增/更新：回执读取边界、混合一致/不一致、协议诊断与编排门禁
- 单元自测结果：实现阶段 `npx tsc --noEmit` 通过。R4 `npm run build` 退出码 0；回执/协议/编排回归 364/364 通过；helper 回归 41/41 通过；ontology 校验和 9 项 Python 单测通过；`git diff --check` 通过。
- 失败处理记录：首次回执/协议/编排回归 361/364，通过失败定位到纯回执误入混合比较分支及完成状态门禁缺失，修复后重跑 364/364。首次 helper 回归及一次单用例重跑出现 child process 20 秒无状态超时，完整 helper 套件重跑 41/41 通过；超时日志保留在 `~/work/tmp/20261210/r4-loopplus-helper.log` 和 `r4-helper-retry.log`，完整通过日志在 `r4-loopplus-helper-retry-full.log`。
- 功能清单：需追加回执恢复行为
- 相关文档同步：调度设计与 `cli-plugin-runtime` ontology

## 任务列表

- [x] 核对事实源、ontology、CodeGraph 与并发工作区状态
- [x] 实现回执诊断和单一混合候选恢复
- [x] 增加回归测试并更新产品事实与 ontology
- [x] 执行许可验证并记录边界
- [x] 由共享 `dist` 的唯一执行者构建后运行计划中的 Node 回归

## 决策记录

- 2026-12-10：在编排宿主保留回执目录和冻结解析输入；不改变 helper 接口，也不扩大到多候选恢复。

## 当前结论

R1–R4 指定实现、事实源更新、构建、定向 Node 回归、helper 回归及 ontology 校验均已完成。本轮回归发现并修复纯短回执误入混合比较分支，以及主调用期间任务已停止时直接完成仍可提交的问题。主任务确认 R1–R4 的交付、验收和整体回归均完成后，于 2026-12-10 将计划归档。

## R4 整体回归记录

- 执行者：integration-regression，唯一共享 `dist` 执行者。构建期间未并发构建或清理 `dist`，构建后按顺序运行依赖 `dist` 的测试。
- 首次 `npm run build` 因会话返回时未保留退出码，又执行了一次以取得明确结果；第二次构建退出码 0。两次均是串行单执行者构建。
- 最终 `npm run build`：退出码 0。执行源码改动后重新构建，Node 测试使用此构建产物。
- 最终 `npm run build`：在并发工作区的 `src/extension.ts`、`src/shared/fileLock.ts`、`src/test/shared/fileLock.test.ts`、`src/extensionHost/loopPlusUserMessages.ts`、`src/extensionHost/scheduledTaskExecution.ts` 等新改动出现后重新串行执行，退出码 0。命令日志：`~/work/tmp/20261210/r4-npm-build-final.log`。
- `node --test dist/test/loop/loopPlusDecisionReceipt.test.js dist/test/loop/loopPlusProtocolRepair.test.js dist/test/extensionHost/loopPlusOrchestration.test.js`：首次退出码 1，364 项中 361 通过、3 失败。根因分别为纯短回执被误判为混合提交、失败重试中的缺失回执诊断断言仍期待旧的通用码，以及停止状态下直接完成没有最新任务状态门禁。修复源码分支和门禁，并将断言更新为 `DecisionReceiptMissing` 后，同一命令退出码 0，364/364 通过，0 跳过。之后因并发工作区新增源文件两度重建并复跑，最终退出码仍为 0，364/364 通过。日志见 `~/work/tmp/20261210/r4-loopplus-regression-failed.log`、`r4-loopplus-regression-passed.log`、`r4-loopplus-regression-final.log` 和 `r4-loopplus-regression-verified.log`。
- `node --test dist/test/loop/loopplusdecisionhelper.test.js`：首次退出码 1，41 项中 40 通过、1 项 helper 子进程 20 秒后无状态返回。单用例重试同样超时。隔离诊断重跑完整命令退出码 0，41/41 通过，0 跳过；最终构建后两次运行仍为 41/41 通过。日志见 `~/work/tmp/20261210/r4-loopplus-helper.log`、`r4-helper-retry.log`、`r4-loopplus-helper-retry-full.log`、`r4-loopplus-helper-final.log` 和 `r4-loopplus-helper-verified.log`。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate`：退出码 0，domains=2、concepts=18、relations=16、rules=191、workflows=2、documents=3。
- `python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'`：退出码 0，9 项通过、0 失败。
- `git diff --check`：退出码 0。
- 覆盖面：R1 原因码、中文提示和正文脱敏；R2 混合一致/不一致、无效/缺失/不可读/多候选拒绝、冻结上下文解析、纯回执与纯内联兼容和完成状态门禁；R3 严格 JSON 语法错误码、行列位置、空/非对象/合法输入和正文脱敏；R4 集成编排回归及 ontology。
- 未验证：Windows、Linux、真实 VS Code Extension Development Host/安装扩展、真实 CLI 与模型任务。本机测试为 Node 合成宿主夹具，不产生模型调用。shell 启动时持续提示 `/Users/fangjiawei/.cargo/env` 不存在，但所有最终命令均成功退出。
- 本轮额外改动：`src/extensionHost/loopPlusOrchestration.ts` 修复纯回执解析分支，并在 `applyDecision` 对 `completed` 决策重新读取父任务，拒绝非 running、已中断或有用户停止来源的状态；`src/test/extensionHost/loopPlusOrchestration.test.ts` 将旧缺失回执诊断断言改为精确的 `DecisionReceiptMissing`。这些根因修复有上述失败与通过日志及回归测试支撑。


## 主任务收尾结论

- R1 与 R2 由 `receipt-recovery` 完成并通过独立验收，R3 由 `helper-json-diagnostics` 完成并通过独立验收，R4 由 `integration-regression` 完成并通过独立验收。
- 最终 `npm run build` 退出码 0；回执、协议和编排测试 364/364 通过；helper 测试 41/41 通过；Ontology 校验及 9 项单测通过；`git diff --check` 通过。
- 主审选定的可维护性、性能和用户体验专项已由整体回归的独立 reviewer 逐项给出结论。UI 审查不适用，因为交付不包含用户界面。
- 未覆盖 Windows、Linux、真实 VS Code 扩展宿主、真实 CLI 或模型任务。
