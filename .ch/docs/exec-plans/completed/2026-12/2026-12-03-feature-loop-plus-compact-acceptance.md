# Loop+ 验收细则去重

- 日期：2026-12-03
- 类型：feature
- 状态：completed
- 负责人：Codex

## 范围与验收

同一事件只在一个检查下提交同一验收细则。新事件使用 V3，六项基线共 9 条独立必填细则；已选专项各负责一个增量维度。明确要求、关键行为、范围、安全、数据和必要验证仍需证据。一般润色建议可附在相关说明中。保留六项检查名、附加方案 key、原调度和返工流程。

## 兼容与验证

- [x] 根据冻结版本生成主任务模板、并行报告和校验清单。恢复 V1/V2 时按旧协议提交；不同策略不混批。
- [x] 在策略、解析、调度、并行验收及填表入口验证，覆盖跨组唯一性、缺证、旧回执和版本错配。
- [x] 构建、运行相关回归、同步功能清单、设计和 ontology。

风险在于旧冻结回执误用新清单。以冻结事件的版本同时驱动生成与校验，保留历史策略定义。修改前的隔离基线已通过 npm run build 及 6 项验收策略单测。

## 验证结果

- `npm run build` 通过。九条基线和五条可选专项的 id、名称各自唯一，草稿和手写回执使用事件冻结时的版本。
- 以 `node --test --test-concurrency=1` 运行 52 个 Loop+、群聊验收和任务存储相关测试文件，共 1210 项，1198 通过、12 跳过、0 失败。覆盖缺项、重复提交、适用项失败、旧批次恢复并分版提交，以及 V1/V2/V3 真实 helper 子进程的模板与回执。并行跑测期间两项大输入 helper 用例曾遇到 20 秒超时，串行复验均通过。
- 并行验收定向测试 37/37 通过。`node scripts/loop_plus_protocol_regression_smoke.cjs --fixture-only` 的九个场景通过。实际 VS Code 1.149.0 隔离开发宿主的 `success-baseline-extension-host` 通过，任务进度达到 100%，落盘一份 attempt 报告。
- `node scripts/run_unit_tests.js` 共 5648 项，5630 通过、16 跳过、2 失败。两项均为 `promptSessionHealth` 的 VM 夹具缺少 `loopSubtaskTabStartupTracker`，已在开工前源码上单独复现。`python3 verify_mac.py` 构建通过，其回归阶段被相同两项阻断，后续阶段未执行。
- 扩展宿主的额外场景 `clone-review-extension-host` 在列举诊断字段时遇到 `providerDiagnostic`，与烟测脚本的预期字段不符。使用开工前的源码及编译产物在另一隔离宿主复现同一断言。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过。功能清单、调度设计、并行验收文档及业务规则已同步。
