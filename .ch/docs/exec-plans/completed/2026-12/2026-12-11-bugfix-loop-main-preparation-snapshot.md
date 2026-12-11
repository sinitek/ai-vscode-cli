# 经典 Loop 准备阶段需求快照修复

- 日期：2026-12-11
- 类型：bugfix
- 状态：completed
- 负责人：Codex
- 关联计划：`2026-12-11-bugfix-loop-decision-integrity.md` 提供当前 helper 回执与正文校验接口。

## 背景与目标

经典主调用在进入队列、会话接管、上下文压缩和配置等待之前冻结需求与提示词，等待期间新增需求导致随后执行的旧输入作废并重复调用。修复目标是让准备完成后的首次执行采用当前需求、容量、报告水位及一致的 helper 校验上下文。

## 范围与验收

- [x] 通过真实 `runPrompt` 入口在准备等待结束后刷新经典主调用提示词。
- [x] 等待期间新增需求随本次输入提交，调用返回后可正常采用有效决策。
- [x] 实际调用期间新增需求继续进入同轮重新决策。
- [x] JSON 纠错等待期间发生需求变化时结束过期纠错，交回同轮重新决策。
- [x] 停止及目标失效会阻止调用，相关回归与构建通过。

## 影响面与风险

修改 `src/extension.ts` 的执行前提示词准备钩子和 `src/extensionHost/loopOrchestration.ts` 的经典主输入快照。测试覆盖编排及真实宿主入口函数，文档同步功能清单、runtime 设计与 ontology。修复需要与已有未提交回执实现兼容，采用调用级上下文重建并清理旧目录。报告与 blocked ID 在 JSON 纠错期间继续使用首次实际调用的快照。

## 验证计划

在 `~/work/tmp/20261211/loop-main-preparation/` 使用当前工作区完整源码副本串行执行 `npm run build`，先运行新增测试，再运行 `loopMainDecisionParsing`、`promptSessionHealth`、helper/receipt、队列与入口相关回归。运行 ontology 校验和脚本测试，保留命令及实际输出。原运行数据用于此前只读诊断。

## 当前进展

实现与定向验证已完成。`prepareModelPrompt` 在统一执行入口的准备等待完成后刷新经典首次调用的输入及回执上下文，纠错执行前需求变化交回同轮判断。相关测试已同步延迟准备契约，晚到报告测试通过显式开始信号界定调用期。


## 验证结果

验证使用当前工作区源码的独立副本 `/Users/fangjiawei/work/tmp/20261211/loop-main-preparation/verification/`，副本保留真实 `src`、`media`、`scripts`、构建配置及依赖解析路径。已逐字核对两份产品源码和三份测试与工作区一致。证据目录为 `/Users/fangjiawei/work/tmp/20261211/loop-main-preparation/`。

- `npm run build` 退出 0，见 `build.log`。
- 两份核心回归 81/81 通过，见 `focused-tests.log`。
- 修复前验证使用本轮开始时保存的产品源码及新增回归，5/5 定向用例失败。验证脚本在 finally 中恢复隔离副本，见 `before-fix-regressions.log`。
- 扩大回归首次 268 通过、1 失败，见 `related-tests.log`。失败属于既有 helper 新阶段诊断的旧文案断言，已更新 `subtaskCliExecution.test.ts`，同时核对纠错次数、失败阶段与恢复条件。最终 269/269 通过，见 `related-tests-final.log`。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 退出 0，见 `ontology-validate.log`。
- `python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'` 9/9 通过，见 `ontology-tests.log`。
- `git diff --check` 与相关文件 whitespace 检查通过，见 `whitespace.log`。

最终相关测试命令如下。

```sh
TMPDIR=/Users/fangjiawei/work/tmp/20261211/loop-main-preparation node --test \
  dist/test/extensionHost/loopMainDecisionParsing.test.js \
  dist/test/extensionHost/promptSessionHealth.test.js \
  dist/test/extensionHost/extensionHostExtractionContracts.test.js \
  dist/test/extensionHost/loopPlusEntryRouting.test.js \
  dist/test/extensionHost/subtaskCliExecution.test.js \
  dist/test/loop/loopMainDecisionHelper.test.js \
  dist/test/loop/loopMainDecisionHelperContract.test.js \
  dist/test/loop/loopMainDecisionReceipt.test.js \
  dist/test/loop/loopMainQuestionQueue.test.js \
  dist/test/loop/loopMainAutoCompact.test.js \
  dist/test/loop/loopOrchestrationOwnership.test.js
```

## 交付与覆盖

功能清单、runtime 设计、补充需求 ontology 规则和 PITFALLS 已同步准备阶段与实际调用阶段的处理边界。验证范围为 macOS 上的真实源码入口函数、编排与队列合成回归及独立完整构建。安装环境采用新构建后生效，真实模型及各平台端到端需要对应运行证据。稳定排查经验已进入 runtime 文档和 PITFALLS。
