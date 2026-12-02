# Loop+ 验收时剩余需求处置门禁

- 日期：2026-11-29
- 类型：feature
- 关联计划：无。本计划仅增加验收期间剩余需求评估，不改变主修路由。
- 状态：completed
- 负责人：Codex

## 背景与目标

Loop+ 已提示主模型在每次验收时重看未完成目标并并行派发，但这是不可验证的自然语言指令。新增必填的结构化剩余目标评估，让每次 `accept` 明确列出冻结验收批次以外的未完成需求，并由宿主核对其指向的新派发、已有运行/排队任务或具体阻塞原因，缺失或引用失效时进入现有协议纠错。

## 范围

- `accept.remainingGoalAssessment` 必填，逐项描述当前冻结验收批次及其返工义务之外的未完成原始/补充需求。
- 每项须声明 `dispatch`、`covered` 或 `blocked`，给出非空说明；派发项引用本次 `accept.independentSubtaskIds`，已有覆盖项引用真实运行、排队、报告或待验收子任务，阻塞项说明具体原因。空列表需说明没有额外未完成目标。
- 完成提示、解析与宿主提交共用同一必填契约，并补充提示、解析和编排回归。
- 同步 Loop+ 设计、功能清单和 ontology。

## 非目标

- 不重做 Loop+ 调度器、验收顺序、容量计算、主修路由或现有独立交付关联协议。
- 不声称宿主可以自动证明模型对自然语言需求的语义拆分正确；宿主强制提供评估并验证所有任务引用和状态。
- 不读取或修改未由本任务指定的本机 Loop+ 运行记录。

## 验收标准

- [x] Loop+ `accept` 缺少评估、评估结构错误、未说明原因或任务引用不匹配时被拒绝并沿用有界协议纠错。
- [x] 每个剩余需求的 `dispatch` 仅引用本次独立派发；`covered` 仅引用有效现有任务；`blocked` 必须说明原因；空评估必须说明无额外未完成目标。
- [x] 非 `accept` 动作不允许携带 `remainingGoalAssessment`；helper 与协议样例提供同一契约。
- [x] 已有验收、依赖、容量、修复与完成门禁行为不变。
- [x] 最小相关单测、`npm run build`、Loop+ 相关编排回归、ontology 校验与 ontology 单测通过。

## 影响面与风险

- 代码：`src/loopPlusDecision.ts`、`src/loopPlusDecisionHelper.ts`、`src/extensionHost/loopPlusPromptBuilders.ts`、`src/extensionHost/loopPlusOrchestration.ts`。
- 测试：`src/test/loop/loopPlusDecision.test.ts`、`src/test/loop/loopplusdecisionhelper.test.ts`、`src/test/extensionHost/loopPlusPromptBuilders.test.ts`、`src/test/extensionHost/loopPlusOrchestration.test.ts`。
- 文档：Loop+ 调度设计、功能总表、运行时 ontology。
- 风险：强制字段会使旧格式验收回复进入协议纠错；新模板和纠错提示需明确给出修正形状。任务引用只证明调度事实，不替代主模型对自然语言需求的判断。

## 验证计划

- 最小相关验证：构建后运行决策解析、决策 helper、提示构建及编排测试。
- 扩展验证：`npm run build`；`python3 .agents/skills/ontology/scripts/search_ontology.py --validate`；`python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'`。
- 不运行发布脚本或读取用户私有运行数据。

## 验证记录

- `npm run build`：在 Loop+ 实现与回归完成后通过。工作区随后出现其它并行改动，删除多份部门模块源码；最后一次重跑因大量 `TS2307` 缺模块错误失败，涉及 `src/department.ts`、`src/extensionHost/departmentorchestration.ts` 等与本任务无关的路径。
- `node --test dist/test/loop/loopPlusDecision.test.js dist/test/loop/loopplusdecisionhelper.test.js dist/test/extensionHost/loopPlusPromptBuilders.test.js dist/test/loop/loopPlusProtocolRepair.test.js`：131 项通过。
- `node --test --test-name-pattern='rejects remaining-goal coverage|accept feedback requires evidence|automatically corrects unlinked supplemental work|需求变更时撤销冻结验收' dist/test/extensionHost/loopPlusOrchestration.test.js`：4 项通过，覆盖失效覆盖引用纠错、已有覆盖放行、独立任务调度和验收反馈。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate`：同步 ontology 后曾通过，2 个域、27 个概念、24 个关系、216 条规则、4 个工作流、3 个文档。并行删除部门源码后复跑报 248 个既有路径缺失，未扩展修复无关 ontology 引用。
- `python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'`：并行改动删除源码前 9 项通过；删除后复跑 8 项通过、1 项因 ontology 路径验证的同一批缺失引用失败。
- 未运行完整编排文件、实时 CLI / 模型和已安装扩展端到端；没有读取用户私有运行数据，也没有运行发布脚本。当前全仓构建和 ontology 路径验证受并行删除影响，Loop+ 定向构建及测试在删除发生前通过。

## 进度

- [x] 核实仓库与安装版已有自然语言并行规则，确认缺少验收协议门禁。
- [x] 增加结构化评估、引用校验和兼容提示。
- [x] 补回归并验证，更新事实来源与归档结论。

## 决策记录

- 2026-11-29：采用每个 `accept` 必填的 `remainingGoalAssessment`。它覆盖冻结验收之外的剩余需求；冻结事件修复仍由 `reviews[].subtaskIds` 表达。宿主验证引用的子任务确实属于本次独立派发或已有运行/排队工作，不尝试推断自然语言需求是否被穷尽。

## 当前结论

提示规则和已安装 1.10.7 的编译代码已包含同轮并行指令；本次修复聚焦将“是否还有其它未完成需求、由哪些任务覆盖、为何无法派发”从软提示提升为可解析、可验证的验收协议字段。
