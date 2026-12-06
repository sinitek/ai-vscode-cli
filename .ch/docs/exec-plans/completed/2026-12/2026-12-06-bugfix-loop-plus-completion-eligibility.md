# Loop+ 收尾资格与验收结果对齐

- 日期：2026-12-06
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-06
- claim_ttl：本次 Loop+ 主任务结束
- handoff_to：Loop+ 主任务

## 背景

`isCompletionEligible` 仅认可 `completed` 执行结果。独立调查和并行验收确认，当唯一冻结验收事件的执行结果为 `unconfirmed`，但当前审查已经提供通过证据时，helper 仍拒绝生成 `completed`。决策解析器和 scheduler 的收尾门禁可以接受相同事件，导致主审多执行一轮。该缺口源于 helper 的资格判定与 scheduler 对验收结果的分类不一致。

## 目标

在不扩大现有收尾门禁的前提下，让 Loop+ helper 对唯一 `unconfirmed` 事件采用与 scheduler 一致的验收资格判定。

## 范围

- `src/loopPlusDecisionContract.ts` 的收尾资格判定。
- `src/test/loop/loopPlusDecisionContract.test.ts` 的回归覆盖。
- 本计划记录最小相关测试、构建及整体回归结果。

## 非目标

- 不改 scheduler 对执行结果、验收证据、晚到事件或父任务状态的提交门禁。
- 不优化待审历史扫描，也不扩大到会话 Tab、群聊投影或其它 Loop 状态。
- 不改变 CLI、webview 或用户界面。

## 验收标准

- [x] 唯一的匹配 `unconfirmed` 事件在其余现有完成条件满足时允许生成 `completed`。
- [x] `failed`、`stopped`、未知/缺失事件以及晚到工作、未消费消息、待修复项、运行/排队任务、终态父任务仍不能收尾。
- [x] 现有 `completed` 事件和历史协议测试保持通过。
- [x] `npm run build` 与 Loop+ 决策契约定向测试通过。
- [x] 其余只读调查完成后，主任务执行本任务指定的最终回归集合并记录结果。

## 影响面

- 代码目录：`src/loopPlusDecisionContract.ts`、`src/test/loop/loopPlusDecisionContract.test.ts`。
- 文档目录：本执行计划。
- 配置与脚本：无。

## 风险与缓解

- 风险：复用 scheduler 结果分类时意外接受缺失或未知结果。
- 缓解：仅对明确匹配的 `completed` 或 `unconfirmed` 结果调用已有分类，并保留所有快照、冻结批次和晚到工作限制；补充失败与边界回归用例。

## 验证计划

- 最小相关验证：Loop+ 决策契约、helper、decision、scheduler 与 scheduler-dependencies 五个编译后测试文件，覆盖 completed/unconfirmed 成功候选以及失败、停止和已有拒绝条件。
- 单元自测命令：`npm run build`；`node --test dist/test/loop/loopPlusDecisionContract.test.js dist/test/loop/loopplusdecisionhelper.test.js dist/test/loop/loopPlusDecision.test.js dist/test/loop/loopPlusScheduler.test.js dist/test/loop/loopPlusSchedulerDependencies.test.js`。
- 扩展验证：使用当前构建出的 helper、真实 scheduler 冻结事件与 prompt-context builder，分别执行 template、带完整验收证据的 build、冻结输入解析、scheduler 提交验收和 complete；验证缺失证据拒绝与 failed/stopped 拒绝。套件已覆盖邻近门禁，不扩大到全仓测试。

## 测试与清单同步

- 单元测试新增/更新：为唯一 `unconfirmed` 事件添加决策资格回归用例，并保留邻近拒绝场景。
- 单元自测结果：构建通过；指定测试 200 通过、0 失败、0 跳过；completed/unconfirmed 动态探针成功，详见本轮 attempt 报告。
- 失败处理记录：探针首轮误假设 dispatch 回执字段并在夹具断言处失败，随后按实际 scheduler API 校正；模板字段检查首轮误把验收检查路径当作顶层 acceptance 字段，随后按模板真实字段校正。两次均发生在流程断言前，最终探针完整通过。登录 shell 另有 `.zshenv` 对缺失 `/Users/fangjiawei/.cargo/env` 的提示，未影响命令退出码。
- 功能清单：无需同步。此修改使现有 helper 与 parser/scheduler 的收尾契约一致，不增加用户可见能力或工作流。
- 相关文档同步：无需修改 ontology 或调度设计文档。已核对 `plugin.rule.loop_plus_parallel_review_admission` 与 `.ch/docs/design-docs/loop-plus-scheduling.md`，保留了未确认执行由验收证据决定、失败或停止不可通过以及完成提交由既有门禁确认的规则。

## 任务列表

- [x] 调查收尾判定分歧并由独立验收确认。
- [x] 对齐 helper 的唯一事件结果分类并补充回归用例。
- [x] 执行定向测试、构建和最终回归验证。

## 决策记录

- 2026-12-06：选择收益最高且已获独立验收通过的 helper/scheduler 判定漂移；暂不实施第二个重复历史扫描候选，等待会话与标签恢复调查比较收益。

## 当前结论

实现和测试已由主任务交付；本轮最终回归确认唯一 unconfirmed 冻结事件可凭通过证据一次完成，缺失证据、failed 与 stopped 仍被拒绝。构建、指定回归集合及隔离探针全部通过，计划已归档。
