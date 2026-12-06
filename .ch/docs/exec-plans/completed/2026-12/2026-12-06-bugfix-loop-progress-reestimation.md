# Loop / Loop+ 动态工作量进度重估

- 日期：2026-12-06
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景与目标

进度使用历史最高值和首次交付百分比权重累加，阻止长任务在发现低估、返工或剩余验证变化后修正完成度。统一采用最新有效主任务决策中的整体工作量估算，允许上调和下调，并在提示中要求说明重估依据。用户提供的具体百分比仅为描述问题的例子，规则采用通用原则。

## 范围与验收标准

- [ ] Loop 和 Loop+ 的有效工作量估算可以双向调整，涵盖补派、等待、失败返工、补充需求与并行验收。
- [ ] 完成回调与验收回执不再累加固定百分比，重复汇报和重试保持幂等。
- [ ] 保留最终完成独占 100%、当前冻结输入和持久化提交边界。缺少估算的历史数据保持可恢复。
- [ ] 更新主任务规则、helper 描述、规格和 Ontology，不将用户的具体百分比写成规则。
- [ ] 构建、相关回归及本机运行验证通过。

## 影响面与风险

涉及共享进度计算、经典 Loop 决策与完成回调、Loop+ 决策持久化、规则/helper、相关测试与事实来源。工作区已有其它进行中的改动，保留并在当前文件中作定向编辑。旧权重字段继续兼容读取，停止将其作为进度增量。

风险集中在旧决策重放、并行验收延迟回执覆盖新估算、失败决策提前修改进度。用真实编排入口回归覆盖对应提交时序。回滚通过还原本计划的定向改动完成。

## 验证计划

- 最小范围先构建，再运行进度计算、经典状态机与子任务执行、Loop+ 编排/策略/并行验收、helper/提示、任务存储相关测试。
- 按 `.ch/docs/TESTING.md` 执行实际仓库 `python3 verify_mac.py` 默认三轮隔离运行验证，报告位于 `~/work/tmp/20261206/loop-progress/`。
- 运行 Ontology 校验及其单测、规则构建校验、定向 whitespace 检查。
- 单测失败按实现缺陷、旧断言或环境问题分类并记录。

## 任务列表

- [x] 核对规则、召回与进度调用链
- [x] 实现动态估算及更新通用提示
- [x] 补充并运行回归与本机验证
- [x] 同步事实来源并归档

## 决策记录

- 2026-12-06：保留现有四项工作量模型，以最新有效决策替换历史最高值。通过现有主任务唤醒与冻结输入机制更新进度。
- 2026-12-06：在现有工作区定向实施，以保留当前跨模块未提交修复及其运行状态。临时文件统一写入日期目录。

## 验证结果与当前结论

已完成。进度由最新有效全任务估算双向更新；子任务权重不再由完成回调累加。Loop+ 接受估算与验收/调度状态一并持久化，避免未提交决定泄漏进度，并保留剩余轮数估算的原子提交。

单元自测与结构校验：

- `npm run build`：通过，含 TypeScript 与 prompt rule lock 构建。
- 定向 Node 测试：进度估算、经典状态机、子任务执行、Loop+ 策略/编排/验收提交/并行验收回归通过；修正了旧的累计权重断言及未显式描述返工的夹具。
- 存储测试：`node --test dist/test/loop/loopTaskStore.test.js dist/test/loop/loopTaskStoreCoreCoverage.test.js dist/test/loop/loopTaskStorePersistence.test.js`，119 项通过。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate`：通过（2 domains、18 concepts、16 relations、189 rules、2 workflows、3 documents）。
- `npm run validate:whitespace`：通过。
- `python3 verify_mac.py --report /Users/fangjiawei/work/tmp/20261206/loop-progress/mac-verification-final2.json`：通过，macOS arm64 默认三轮回归均通过，pool 与 public runner handoff 均通过。报告标记 `fullyVerified=false`；已安装扩展、Windows、真实模型端到端及其它 CLI 不在本次覆盖范围。

验证中的失败处理：首次 macOS 回归发现 Loop+ 验收进度曾早于验收事务单独写入，已改为与验收及调度快照同一提交，并将剩余轮次估算纳入同一原子写入；再次发现的旧进度调用顺序断言和权重累加断言已同步更新。最终三轮报告通过。
