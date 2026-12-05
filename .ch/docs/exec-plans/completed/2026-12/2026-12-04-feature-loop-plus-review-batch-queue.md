# Loop+ 决策驱动的并行验收

- 日期：2026-12-04
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex
- 归档日期：2026-12-05
- owner：
- claimed_at：
- claim_ttl：
- handoff_to：

## 背景

Loop+ 需要在主任务明确选择并行验收后才创建 Codex/Grok reviewer，并在无法创建或启动时把相同冻结批次交回主任务普通验收。并行容量按 reviewer 批次划分，每批最多三项，单次最多三个批次。

## 目标

主任务通过 `{"status":"parallel_review","reviewEventIds":[...]}` 触发 reviewer 创建；宿主验证冻结事件身份与能力，失败时给主任务提供准确原因并要求使用 `accept`。

## 范围

- 保持一个主任务决策驱动的入口，决策前不启动 reviewer。
- 一次最多创建三个 reviewer 批次，每批最多验收三个子任务。
- 创建或启动失败时保留冻结事件及顺序，清除并行选项并让主任务直接验收。
- 成功结算当前批次后按 FIFO 处理下一批，保持停止、恢复和迟到回执的身份校验。
- 同步设计文档、功能清单和 ontology，加入 Codex/Grok 模拟回归。

## 非目标

- 不新增并行验收脚本 API。
- 不增加 CLI 支持种类，不调整 reviewer 沙箱、材料权限或 UI 布局。
- 不改变普通验收协议、返工策略或全局 Loop+ 派发并发配置。

## 验收标准

- [x] 主任务返回有效 `parallel_review` JSON 前 reviewer 数量为零，恢复批次也必须重新取得该 JSON 决策。
- [x] Codex 与 Grok 均可按冻结顺序创建最多三个 reviewer 批次，每批最多三项。
- [x] reviewer 创建或启动失败时，冻结事件及顺序不变，主任务提示带具体原因并强制使用 `accept`。
- [x] 普通 `accept`、`dispatch`、队列唤醒和任务恢复不能创建 reviewer；普通验收与并行验收分别由同一冻结批次的主任务决策处理。
- [x] 当前批次结算后再推进 FIFO 后续批次，迟到或过期回执不能重复结算。
- [x] 设计文档、功能清单和 ontology 均描述上述决策与回退契约。

## 影响面

- 代码目录：`src/extensionHost/loopPlusOrchestration.ts`、Loop+ prompt builder、决策解析及测试。
- 文档目录：Loop+ 调度设计、功能清单、并行验收技术说明、ontology。
- 配置与脚本：不新增配置或脚本 API。

## 风险与缓解

- reviewer 会话已创建但未能形成可用回执时，可能造成冻结批次状态与主审提示不一致。保留原冻结前缀，并用 reviewer 阶段原因触发主审 `accept` 回退。
- 多事件和后到事件可能导致事件身份错配。仅允许决策事件 ID 与冻结顺序完全一致，并在每批结算和恢复时复核身份。

## 验证计划

- 最小相关验证：`npm run build`，随后运行决策合同、编排、提示构造、helper 和解析定向测试。
- 单元自测命令：`node --test dist/test/loop/loopPlusDecisionContract.test.js dist/test/extensionHost/loopPlusOrchestrationCloneReview.test.js dist/test/extensionHost/loopPlusPromptBuilders.test.js dist/test/loop/loopplusdecisionhelper.test.js dist/test/loop/loopPlusDecision.test.js`。
- 面板状态回归：`node --test dist/test/loop/loopPlusGroupChatPanel.test.js`，覆盖一个 reviewer 批次内三个交付均显示为并行验收中。
- 扩展验证：Ontology validate 和本体 unittest；原生 Codex 安装包 smoke 需要设置 `CODEX_REVIEW_TEST_EXECUTABLE`，本轮用 mock-based Loop+ 测试验证两种 CLI 的决策与失败回退。

## 测试与清单同步

- 单元测试新增/更新：增加 `parallel_review` 合同示例、决策前零启动，以及 Codex/Grok 创建失败后原批次回退测试，断言原因码进入主任务提示。
- 单元自测结果：`npm run build` 通过；定向 Node 测试 205/205、`loopPlusOrchestration.test.js` 312/312、`loopPlusGroupChatPanel.test.js` 36/36 通过。面板回归确认同一批次三个子任务均显示为并行验收中。`loopplusdecisionhelper.test.js` 单独 30/30 通过，先前记录的内部错误未复现。
- 失败处理记录：第一次扩展回归发现并行启动失败原因未进入回退提示，已从 reviewer fallback 阶段写回 `parallelReviewFailure` 并用回归断言覆盖。添加提示时曾影响普通自动验收路径，按 `parallelReviewAttempted` 收窄处理范围后定向测试全部通过。
- 功能清单：已更新 `.ch/docs/product-specs/FEATURE_INVENTORY.md`。
- 相关文档同步：已更新 `.ch/docs/design-docs/loop-plus-scheduling.md`、`docs/LOOP_PLUS_PARALLEL_CLONE_REVIEW.md` 与 `.ch/docs/ontology/domains/cli-plugin-runtime.json`。
- 本体验证：`search_ontology.py --validate` 通过；ontology unittest 9 项通过。
- 空白检查：`npm run validate:whitespace` 通过。
- 未运行：原生 Codex 安装包 smoke 未运行，因为环境未设置 `CODEX_REVIEW_TEST_EXECUTABLE`；当前模拟覆盖决策门控与失败回退。

## 任务列表

- [completed] 修复并行验收创建失败后的主任务回退提示
- [completed] 同步并行验收的设计、功能清单与 ontology
- [completed] 运行模拟测试、构建和本体校验

## 决策记录

- 2026-12-04：统一由主任务 `parallel_review` 决策创建 reviewer；创建或启动失败后原冻结批次由主任务 `accept` 验收。

## 当前结论

目标已完成。主任务决策前不会创建 reviewer；创建失败后的同批普通验收提示包含可诊断原因。构建、定向模拟 205 项、helper 单测 30 项、Ontology validate、ontology unittest 9 项及空白检查通过。原生 Codex 安装包 smoke 因缺少可执行文件环境变量未执行。
