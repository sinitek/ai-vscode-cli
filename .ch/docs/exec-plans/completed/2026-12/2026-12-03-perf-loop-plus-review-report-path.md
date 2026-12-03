# Loop+ 并行验收按路径读取报告

- 日期：2026-12-03
- 类型：perf
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-03
- claim_ttl：本轮
- handoff_to：无

## 背景

Loop+ 的独立 reviewer 首轮材料同时包含每个子任务沟通报告的正文和路径，重复占用 reviewer 输入。返工交接会重新写入同一验收事件的个人审查报告。

## 目标

首轮材料只包含本次 attempt 的沟通报告相对路径。Codex 和 Grok reviewer 按路径请求读取正文。返工使用已写好的事件个人审查报告。

## 范围

- 并行审查的材料构造和按需读取。
- reviewer 对话提示及 Codex、Grok 共享的证据读取流程。
- Loop+ 个人审查报告按事件路径只创建一次，恢复或返工时复用。
- 功能清单、调度设计及 ontology。

## 非目标

- 不改变工作区证据读取、版本复核和验收结论规则。
- 不改派发顺序、权限、路由或普通主任务提示。

## 验收标准

- [x] reviewer 首轮材料中的沟通报告只含相对路径。
- [x] reviewer 请求后按路径读取报告，再检查其指出的工作区证据。
- [x] Codex 和 Grok 共用按需读取流程。
- [x] 同一事件再次交接时复用已有个人审查报告，避免覆盖。
- [x] 沟通报告不进行版本复查，工作区证据保留原复核。

## 影响面

- 代码目录：src/extensionHost/、src/loopTaskStore.ts、src/extension.ts
- 测试目录：src/test/extensionHost/、src/test/loop/
- 配置与脚本：scripts/fixtures/loop_plus_installed_review.cjs
- 文档目录：.ch/docs/product-specs/、.ch/docs/design-docs/、.ch/docs/ontology/

## 风险与缓解

- reviewer 可能漏读给定报告。提示词要求先读取每项 delivery-report，共享读取流程把正文放到后续取证轮次。
- 读取失败时宿主返回逐项缺口，reviewer 将缺口写入该项结论。
- 个人报告只创建一次，沿用事件 ID 计算的固定路径。

## 验证计划与结果

- npm run build：通过。
- node --test dist/test/extensionHost/loopPlusReviewMaterials.test.js dist/test/loop/loopTaskStorePersistence.test.js dist/test/extensionHost/loopPlusOrchestration.test.js dist/test/extensionHost/loopPlusOrchestrationCloneReview.test.js dist/test/loop/loopplusclonereviewrunner.test.js dist/test/extensionHost/loopplusclonereviewproductionwiring.test.js：426/426 通过。
- CODEX_REVIEW_TEST_EXECUTABLE="$(command -v codex)" GROK_REVIEW_TEST_EXECUTABLE="$(command -v grok)" node --test dist/test/loop/loopplusclonereviewcodextransport.test.js dist/test/extensionHost/loopPlusGrokReviewTransport.test.js：15/15 通过，包含 Codex app-server 与 Grok 原生 CLI 合成模型回归。
- python3 .agents/skills/ontology/scripts/search_ontology.py --validate：通过。
- python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'：9/9 通过。
- node --check scripts/fixtures/loop_plus_installed_review.cjs、git diff --check：通过。

## 任务清单

- [x] 修改并行 reviewer 的材料和提示词。
- [x] 复用个人审查报告的固定路径。
- [x] 更新测试、功能清单、调度设计和 ontology。
- [x] 执行构建、相关回归和 ontology 校验。

## 当前结论

完成。reviewer 首轮收到路径，按需读取沟通报告。工作区证据仍沿用现有复核。Codex 与 Grok 的传输回归、426 项定向单测、9 项 ontology 单测及 ontology 校验均通过。隔离 VS Code 安装宿主 fixture 做了语法检查，没有运行图形 Extension Host。
