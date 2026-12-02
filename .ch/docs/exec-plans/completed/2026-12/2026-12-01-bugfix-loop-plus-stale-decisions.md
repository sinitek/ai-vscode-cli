# Loop+ 过期决策与验收填表

- 日期：2026-12-01
- 类型：bugfix
- 状态：completed
- 关联计划：`../../active/2026-11-25-bugfix-loop-plus-decision-json-diagnostics.md`（协议分类与诊断）

## 目标与边界

区分模型犯错和调用期间新到的验收。对发出时合法、返回时已过期的普通 wait/dispatch 不执行、不消耗纠错，重新选择验收。保留报告 FIFO、已有冻结批次和派发窗口的严格验证。

降低 helper 的验收输入错误：提供可编辑的真实数组结构，不预填任何通过、失败或证据。保持旧 template 字段说明及 build 的验证契约。

## 验证与风险

以调度夹具复现晚到事件，核实没有派发、消费消息或产生协议拒绝；已有冻结批次选错动作仍须纠错。以真实 helper 子进程验证 V1/V2 草稿、未填拒绝和据实填入后成功。执行构建和相关测试。长 JSON 回传不能靠容错补括号或读取全局日志来修复。

## 实施与验证记录

- 已核对本地任务日志中的闭合符遗漏：helper 生成合法 JSON 后，最终主模型回复少一个 `}`，触发 `format.CloseBraceExpected`。在 helper 指令中要求逐字核对 stdout 至最外层闭合符；如果工具展示截断，先取回完整 stdout。解析器仍按严格 JSON 校验。
- 已落实调用期间状态更新的过期决策分支。普通 `wait` / `dispatch` 在原快照合法、提交时因新验收失效时重新选步；非法动作和原本已有冻结批次继续经过协议纠错。
- `multi-failure-line-correlation` 原先用共享 `withLoopPlusAcceptReviews` 夹具构造失败行，该夹具自动补了被测的 `repairGuidance`，实际提交成为合法返工，导致 smoke 等待拒绝而超时。场景现在直接提交原始 wire JSON，先后断言第 0、1 行的缺失字段诊断，再断言合法指导触发同 ID 返工。
- `npm run build`：通过。
- `node --test dist/test/extensionHost/loopPlusPromptBuilders.test.js dist/test/extensionHost/promptRuleIndex.test.js dist/test/extensionHost/loopPlusOrchestration.test.js dist/test/extensionHost/loopPlusDecisionStrategies.test.js dist/test/loop/loopPlusDecisionContract.test.js dist/test/loop/loopplusdecisionhelper.test.js`：406 项通过。
- `node scripts/loop_plus_protocol_regression_smoke.cjs --fixture-only`：9 个确定性场景通过。
- `node scripts/verify_prompt_rule_index.cjs` 与 Ontology `--validate`：通过。
- Indexed / inline prompt 均已加完整 stdout 核对指令；修改不改变 JSON 字段、解析容错或完成门禁。
