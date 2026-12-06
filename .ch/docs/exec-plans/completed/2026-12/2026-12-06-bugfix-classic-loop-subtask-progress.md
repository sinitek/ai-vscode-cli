# 经典 Loop 子任务关联总体进度

- 日期：2026-12-06
- 类型：bugfix
- 关联计划：[群聊首次打开刷新](2026-12-06-bugfix-classic-loop-group-progress.md)
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-06
- claim_ttl：本轮
- handoff_to：无

## 背景

指定任务的派发决策及持久化子任务均缺少 progressWeightPercent。子任务成功后只更新成员状态，进度等到主任务下一次决策才变化。前次修复覆盖了群聊首屏刷新竞态，本次按用户确认的规则补齐子任务和总体进度的关联。

## 目标与范围

经典 Loop 派发时声明并持久化子任务进度权重，首次成功完成时与完成状态同次提交总体进度。复用 Loop+ 权重字段、校验和累计计算。稳定 ID 续跑和重复完成只记一次，保留已有主任务估算和旧记录兼容。

## 验收标准

- [x] 当前派发协议要求有效 progressWeightPercent，helper 模板及主任务提示同步。
- [x] 成功完成立即增加关联权重，失败、停止、重复成功不会重复加分。
- [x] 同一子任务重新派发保留原权重及记账标志，存储重读后仍生效。
- [x] 群聊在主任务收束前显示已推进的百分比，未收束最高 99%，收束后 100%。
- [x] 旧记录兼容、Loop+ 权重相关回归及指定 Codex 配置的真实扩展宿主验证完成。

## 影响面

派发校验与 helper、经典状态机、子任务完成提交、共用进度计算和持久化、群聊状态读取及产品规格和 ontology。

## 风险与缓解

重复回报或续跑可能重复加分，通过与完成状态同次持久化的单次记账标志防止。小数权重沿用 Loop+ 精度，旧整数进度继续有效。运行数据只按指定任务定向只读查阅，真实验证使用隔离 HOME 和工作区。

## 验证计划

- `npm run build`：通过。
- 派发解析、helper、状态机、完成提交、持久化、群聊和 Loop+ 权重定向测试：通过；经典成功记账集成测试通过。
- 真实 VS Code Extension Development Host 使用原提示词，主子均 Codex / gpt-6.1-sol / low：子任务完成时父任务仍为 `running`，任务存储与群聊页均为 99%；主任务完成后均为 100%；`QuickSort.java` 编译通过。
- Ontology 校验及 9 项单测通过；`git diff --check` 收尾复核。

### 验证记录

- 真实任务 ID：`msg_1796529176796_71da6bd09853f`。15 个模型请求均使用 `gpt-6.1-sol` / low 并返回 HTTP 200；子任务执行会话为 Codex。隔离宿主进程组已清空，临时 HOME 和认证文件已删除。
- `node --test --test-reporter=dot` 覆盖经典决策解析、状态机、进度累计、任务存储、群聊面板/状态/协调器、Helper，以及 Loop+ 编排、运行时、调度和进度测试：通过。
- `node --test --test-reporter=dot --test-name-pattern='classic Loop refills the configured capacity' dist/test/extensionHost/subtaskCliExecution.test.js`：通过，确认子任务成功后同次持久化进度并刷新群聊。
- Loop+ 跨字段拒绝用例的旧通用错误码断言已更新为既定的 `validation.progress.estimate_invalid` / `progressEstimate`，对应的定向 Loop+ 回归集合重跑通过。
- 额外筛选的 Loop+ “directly handles initial and supplemental work without child sessions” 在 `codex`、`claude`、`opencode`、`grok`、`dsh`、`kimi-code`、`zcode` 七个变体上均出现未完成 Promise；加 `--test-timeout=10000` 后七项分别超时。该路径不包含子任务权重记账，未在本次进度修复中改动；这是当前工作区中单独的 Loop+ direct-completion 测试失败，后续需独立排查。

## 测试与清单同步

已同步 `.ch/docs/product-specs/FEATURE_INVENTORY.md`、Loop 调度设计与 `cli-plugin-runtime` Ontology 规则；Ontology 校验与单测通过。

## 任务列表

- [completed] 核对指定任务及 Loop / Loop+ 根因。
- [completed] 补齐派发权重和成功记账，增加回归测试。
- [completed] 构建、定向回归和真实宿主验证。
- [completed] 同步事实来源、Ontology 并归档计划。

## 决策记录

- 2026-12-06：按用户要求，在经典子任务首次成功时推进进度。Loop+ 仍按首次正式验收通过记账。两者复用权重精度及累计计算。
- 2026-12-06：沿用完成门禁，未收束最高 99%，最终 completed 为 100%。

## 当前结论

根因是经典 Loop 派发没有把子任务工作量权重关联到总体进度，因此成功回报只能更新成员状态，主任务收束时才变为 100%。现已在派发时保存权重、首次成功时一次记账并刷新群聊。真实 Codex / gpt-6.1-sol / low 复测确认子任务完成后即时显示 99%，最终完成显示 100%。单独的 Loop+ direct-completion fixture 挂起已记录，未并入本次范围。
