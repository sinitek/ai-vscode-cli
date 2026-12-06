# Loop+ 默认验收合并为两项

- 日期：2026-12-05
- 类型：feature
- 状态：completed
- 负责人：Codex
- 关联计划：无；保留工作区已有并行任务改动。

## 背景与目标

用户要求去掉默认验收中的“产物可运行性”，测试验证已覆盖实际运行。新验收仅保留实现完整性和测试验证，避免重复要求运行证据。

## 范围与非目标

修改共享验收策略、方案弹窗标题、协议提示和反馈表格，补回归并同步规格、设计与 ontology。不改附加审查、任务调度或用户运行数据，不执行发布脚本。

## 验收标准

- [x] 新验收 V5 只要求 dispatched work、tests；缺失测试证据仍拒绝通过。
- [x] V1–V4 冻结事件按原版本解析，V4 三项反馈仍可展示。
- [x] 弹窗、主模型提示及新验收报告只显示两项。
- [x] build、相关单测、ontology 校验及最小 Chromium 页面检查通过。

## 影响面与风险

影响 src/loopPlusAcceptancePolicy.ts、src/loopPlusAcceptancePlan.ts、Webview 文案与相关测试。主要风险是历史 V4 被误当作新版；通过增加 V5 并保留 V4 检查表缓解。代码不涉及平台路径变更。

## 验证计划

先 npm run build，再执行验收策略、方案、提示词、决策、调度、并行回执、存储和弹窗相关 node:test；浏览器检查真实生成弹窗的两项基线与窄屏布局。ontology 使用 --validate 及其 Python 单测。

## 当前进展

- 已完成 ontology/CodeGraph 定位；定向 memory-recall 输出在 .tmp/recall-loop-plus-baseline/，无 anchor，命中的是其它活动计划，验收规则以当前代码及 loop-plus-scheduling.md 为准。
- V5 两项基线、历史格式兼容、普通与并行验收及持久化回归已完成。
- 子任务自检把必要运行检查纳入测试验证，不再为重复取证单独启动；新沟通报告不再列产物可运行性。

## 测试与清单同步

已同步 FEATURE_INVENTORY.md、能力说明、调度设计与 ontology。无新增长期热区记忆或事件记录的必要。保留其它会话的全部未提交改动。

### 实际验证

`npm run build` 通过；日志 `.tmp/loop-plus-two-check-build.log`。

以下最终相关回归 18 个文件、619/619 通过，无跳过或取消，日志 `.tmp/loop-plus-two-check-final-tests.log`：

```sh
node --test --test-concurrency=1 --test-reporter=tap --test-timeout=15000 --test-force-exit \
  dist/test/loop/loopPlusAcceptancePolicy.test.js \
  dist/test/core/loopPlusAcceptancePlan.test.js \
  dist/test/extensionHost/loopPlusPromptBuilders.test.js \
  dist/test/webview/loopPlusAcceptancePlanDialog.test.js \
  dist/test/loop/loopPlusDecision.test.js \
  dist/test/loop/loopPlusDecisionContract.test.js \
  dist/test/loop/loopPlusScheduler.test.js \
  dist/test/loop/loopPlusSchedulerDependencies.test.js \
  dist/test/loop/loopplusclonereview.test.js \
  dist/test/loop/loopplusdecisionhelper.test.js \
  dist/test/extensionHost/loopPlusReviewMaterials.test.js \
  dist/test/extensionHost/loopPlusOrchestrationCloneReview.test.js \
  dist/test/extensionHost/loopPlusDecisionStrategies.test.js \
  dist/test/loop/loopTaskStore.test.js \
  dist/test/loop/loopTaskStorePersistence.test.js \
  dist/test/loop/loopPlusGroupChatPanel.test.js \
  dist/test/loop/loopPlusPanelState.test.js \
  dist/test/loop/loopGroupChatAcceptance.test.js
```

- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过；`python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'` 9/9 通过。
- `node .tmp/loop-plus-two-check-browser.cjs` 使用本机缓存 Playwright/Chromium，渲染真实生成的静态 Webview；1280×800、360×800 均显示两项固定必选基线，附加安全复选可操作，弹窗无横向溢出，浏览器错误为零。截图已人工查看，结果在 `.tmp/loop-plus-two-check-browser/result.json`；这是静态 Webview 检查，不是 Extension Development Host 或真实 CLI 验证。
- `git diff --check` 通过。

### 失败分流与覆盖边界

首轮旧断言仍预期三项，按新需求更新数量、反馈和当前版本夹具；并行报告夹具不再写死 V4。辅助进程首轮有一次 20 秒超时，串行最终回归全部通过，未修改超时或产品逻辑迎合该失败。

扩大宿主验证时发现已有失败，未扩大修复范围：

- `loopPlusAcceptanceCompletionGate.test.js` 的 `failed supplemental completion is corrected, repaired, and remains behind host completion gates` 报 `Cannot read properties of undefined (reading 'gate')`。
- `loopPlusRuntimeIntegration.test.js` 的 `冷启动后子任务完成重建编排并经真实适配器验收至父任务完成` 报 `timed out: 恢复后的父任务完成验收`。

当前代码定向命令：`node --test --test-reporter=tap --test-timeout=10000 --test-force-exit --test-name-pattern='failed supplemental completion|冷启动后子任务完成重建编排并经真实适配器验收至父任务完成' dist/test/extensionHost/loopPlusAcceptanceCompletionGate.test.js dist/test/extensionHost/loopPlusRuntimeIntegration.test.js`。证据在 `.tmp/loop-plus-two-check-existing-host-failures.log`。

为确认归因，将 dist 复制到 `.tmp/loop-plus-two-check-baseline/dist`，仅把本次修改的六个后端模块（acceptancePolicy、acceptancePlan、decisionHelper、promptBuilders、reviewPrompt、loopTaskStore）以 HEAD 源码重新转译，保留工作区其它宿主改动；两项定向用例分别重现相同错误。证据为 `.tmp/loop-plus-two-check-baseline-failure.log` 和 `.tmp/loop-plus-two-check-baseline-runtime-failure.log`。该对照证明两项失败不由本次验收变更引入，不代表整仓 HEAD 验证。此前较大宿主运行因失败后的残留等待中止，不能算完整通过；最终 619 项范围明确不包含这两个宿主文件。

未执行付费模型、已安装扩展、Windows 原生验证或发布脚本；本次改动不新增路径或平台依赖。
