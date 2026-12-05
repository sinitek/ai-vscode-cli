# Loop+ 精简逐项审核并提示收尾回归

- 日期：2026-12-05
- 类型：feature
- 状态：completed
- 负责人：Codex
- 关联计划：无

## 背景与目标

用户要求移除 Loop+ 默认的改动合理性、契约一致性、回归与边界检查。逐任务仅保留实现完整性、测试验证、产物可运行性。全部交付、验收和报告处理完成后，主任务提示须要求在结束前对整体交付做回归并记录实际命令、覆盖范围与结果。

## 范围与验收标准

- [x] 主模型、helper、并行审核、界面共用三项默认检查。
- [x] 旧 V1–V3 六项验收快照按冻结版本继续可读与提交，已审历史保留，新事件采用 V4 三项清单。
- [x] 只通过纯文字规则要求主任务在最后做整体回归，不增加结构化字段或完成门禁。
- [x] 回归失败时继续修复并复验后再结束任务。
- [x] 相关单测、构建、界面文案与交互单测和 ontology 校验通过。

## 影响面与风险

共享验收清单与反馈、验收策略版本兼容、主模型提示及事实文档。仓库已有大量未提交修改，按当前文件保留式修改。旧 V1–V3 快照继续按原六项规则读取，新任务使用 V4 三项清单。整体回归仅作为主任务文字要求，不增加运行时结构或门禁。

## 验证计划

先执行 npm run build，再运行验收方案、策略解析、决策/helper、提示词及 reviewer 相关定向单测。同步 FEATURE_INVENTORY、能力规格、设计文档及 ontology，执行 ontology validate 和 Python 单测。

## 进展

已使用 ontology 与 CodeGraph 定位共享定义和快照读取。新任务验收策略提升为 V4，旧 V1–V3 保留原语义；删除结构化回归门禁，只在主任务提示和 closeout 规则保留文字要求。

## 验证记录

- `npm run build`：最终退出 0，TypeScript 和提示规则锁构建通过。中间两次构建曾被经典 Loop 并行工作中的 `parseLoopMainDecision` 依赖类型错误阻挡，未修改这些范围外文件；最终正常构建已通过。
- `node --test --test-concurrency=1 --test-timeout=30000 dist/test/loop/loopPlusDecision.test.js dist/test/extensionHost/loopPlusDecisionStrategies.test.js dist/test/extensionHost/loopPlusOrchestration.test.js dist/test/extensionHost/loopPlusOrchestrationCloneReview.test.js dist/test/extensionHost/loopPlusHandoffContracts.test.js`：533/533，无失败、取消或跳过。
- `node --test --test-concurrency=1 dist/test/core/loopPlusAcceptancePlan.test.js dist/test/loop/loopPlusAcceptancePolicy.test.js dist/test/loop/loopPlusDecisionContract.test.js dist/test/loop/loopPlusScheduler.test.js dist/test/extensionHost/loopPlusPromptBuilders.test.js dist/test/extensionHost/loopPlusReviewMaterials.test.js dist/test/loop/loopplusdecisionhelper.test.js dist/test/loop/loopplusclonereview.test.js dist/test/loop/loopPlusSchedulerDependencies.test.js dist/test/webview/loopPlusAcceptancePlanDialog.test.js dist/test/extensionHost/loopPlusAcceptanceCompletionGate.test.js`：279/279，无失败、取消或跳过。
- 合计 16 个测试文件、812 项通过，覆盖新三项基线、旧 V1–V3 协议、helper、并行裁决、调度恢复、收尾完成以及验收弹窗。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate`：通过；`python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'`：9/9。
- `git diff --check`：通过。最终产物日志为 `.tmp/loopplus-three-checks-build.log`、`.tmp/loopplus-integration-final.log`、`.tmp/loopplus-final-focused.log`，均为本地忽略文件。
- 失败分类：旧清单/版本夹具与表格断言过期，按冻结版本更新；发现普通收尾未指定当前策略会要求旧六项，已从 plainStep 统一传入当前版本并通过完成链路验证。一次 helper 子进程达到 20 秒限制，独立重跑 31/31，最终串行 279 项也通过。
- 界面只修改默认审核说明与结果内容，没有布局或交互实现变化，因此使用已有弹窗交互单测，未运行 Chromium 或 Extension Development Host。未运行真实模型、Windows 本机和全仓测试，不发布、不提交。
- 稳定行为已同步调度设计、产品清单、能力规格及 ontology；无需另写热区记忆或事件流水。
