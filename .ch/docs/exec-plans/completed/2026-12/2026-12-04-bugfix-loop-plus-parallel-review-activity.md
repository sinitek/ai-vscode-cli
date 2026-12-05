# Loop+ 并行验收活动状态与准入修复

- 日期：2026-12-04
- 类型：bugfix
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-04-feature-loop-plus-review-batch-queue.md`（共同背景为主任务 `parallel_review` 决策触发 reviewer；本计划修复其准入延迟和活动态投影）
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-04
- claim_ttl：本轮任务结束
- handoff_to：

## 背景

Loop+ 决策返回并行验收后，绑定刷新可能阻塞超过预算并回退到主任务验收。面板也曾把整条冻结验收批次投影为活动验收，即使并行 reviewer 尚未启动或已经回退，造成多项子任务同时显示“验收中”。

## 目标

让并行准入只执行所需的轻量校验，不在决策返回后重复触发慢速 provider/account 刷新。面板仅将真实启动且未回退的 reviewer 事件计为并行验收中，主任务验收仅在本轮主任务 reviewer 正在运行时显示活动。

## 范围

- 修复 Loop+ 并行准入许可签发和绑定刷新时序。
- 修复冻结队列、并行准备、回退和部分 reviewer 启动时的活动事件 ID 投影。
- 增加编排与群聊面板的自动化回归和模拟验证。
- 同步受影响的产品清单、设计说明和 ontology。

## 非目标

- 不改变 `parallel_review` JSON 协议、每批三项与最多三个批次的容量契约。
- 不引入新的并行验收入口或 CLI API。
- 不重写主任务恢复、任务分解或常规验收流程。

## 验收标准

- [x] 主任务 `parallel_review` 决策之前不执行 reviewer 许可签发或慢速 provider/account 刷新。
- [x] 冻结验收事件只有在 reviewer 实际启动后才显示为“并行验收”；未启动和回退后未启动的事件显示待验收。
- [x] reviewer 部分启动、准入超时、创建失败、主任务普通验收尚未启动及回退后的活动事件投影正确，冻结顺序及事件身份不变。
- [x] Codex/Grok 模拟、面板状态回归、相关编排与运行时集成测试和 `npm run build` 通过。
- [x] 产品清单、设计文档和 ontology 对活动/回退状态描述一致。

## 影响面

- 代码目录：`src/extensionHost/loopPlusOrchestration.ts`、并行验收 permit 与绑定适配器、`src/loopPlusPanelProjection.ts`、`src/loopGroupChatPanelState.ts`。
- 测试目录：`src/test/extensionHost/loopPlusOrchestrationCloneReview.test.ts`、`src/test/loop/loopPlusGroupChatPanel.test.ts` 及其必要夹具。
- 文档目录：Loop+ 调度设计、功能清单、并行验收说明、ontology。

## 风险与缓解

- 错误限制活动事件可能掩盖真实运行中的 reviewer。按实际启动事件 ID 与回退事件 ID 的集合交集验证，加入部分启动场景测试。
- 许可签发延迟可能改变 provider 校验行为。通过成功、超时、失败以及 Codex/Grok mock 入口测试确认回退仍保留准确原因。

## 验证计划

- 最小相关验证：`npm run build` 后运行面板和编排定向 Node 测试。
- 单元自测命令：`npm run build`；依次运行 `node --test --test-concurrency=1 dist/test/extensionHost/loopPlusOrchestrationCloneReview.test.js`、`node --test --test-concurrency=1 dist/test/loop/loopPlusGroupChatPanel.test.js`、`node --test --test-concurrency=1 dist/test/extensionHost/loopPlusAcceptanceCompletionGate.test.js`、`node --test --test-concurrency=1 dist/test/extensionHost/loopPlusRuntimeIntegration.test.js`。
- 扩展验证：并行验收模拟 smoke、ontology validate 与 ontology unittest、`npm run validate:whitespace`。

## 测试与清单同步

- 单元测试新增/更新：增加主任务普通验收启动前活动数为零、启动后只计当前请求事件的编排回归；保留 9 项队列、最多 3 个 reviewer、部分启动、创建失败回退和批次推进模拟；增加并核对面板 9 项回退与普通验收分批状态。
- 单元自测结果：`npm run build` 通过；编排 68/68、群聊面板 40/40、完成门禁 8/8、运行时集成 103/103。`node scripts/loop_plus_protocol_regression_smoke.cjs --fixture-only` 的 9 个模拟场景通过。`npm run validate:whitespace`、Ontology validate、Ontology 单测 9/9 通过。
- 失败处理记录：新编排断言首次在主调用返回前观察运行态，触发测试夹具时序误判；在等待主调用登记后再断言，定向重跑通过。无未解决的实现或测试失败。
- 功能清单：已更新 `.ch/docs/product-specs/FEATURE_INVENTORY.md` 的 Loop+ 群聊状态标签说明。
- 相关文档同步：已更新 `.ch/docs/design-docs/loop-group-chat-state-boundaries.md`、`docs/LOOP_PLUS_PARALLEL_CLONE_REVIEW.md` 与 ontology 规则 `plugin.rule.loop_plus_parallel_review_status`。

## 任务列表

- [completed] 复核指定任务日志并定位活动计数与准入延迟
- [completed] 修复并行及普通主任务验收的活动事件投影
- [completed] 补齐编排、面板与 Codex/Grok 模拟回归
- [completed] 运行构建、本体和空白验证并同步文档

## 决策记录

- 2026-12-04：继续现有工作树，因为已有多模块 Loop+ 改动和执行计划尚未提交；本轮只新增本 bug 的独立计划，不覆盖其它未提交文件。

## 当前结论

现有证据确认该任务有九个冻结验收事件，但日志记录为零个已启动 reviewer 槽并回退主任务；面板曾把整批事件显示为活动验收。运行时投影现只接受已启动 reviewer 实际负责的事件，或主任务当前已启动验收请求覆盖的事件；普通主任务验收未启动时活动数为零。Codex/Grok 九项批次模拟、回退、FIFO 后续批次、面板与运行时集成回归均通过，功能清单、状态边界设计、并行验收说明及 ontology 已同步。无待验证项。
