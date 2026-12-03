# Loop+ 子任务首泡前逐项启动

- 日期 2026-12-03
- 类型 feature
- 关联计划 无
- 状态 completed
- 负责人 Codex
- owner Codex
- claimed_at 2026-12-03
- claim_ttl 本轮任务完成
- handoff_to 无

## 背景

Loop+ 一次派发多个子任务时，多个子任务 Tab 会立即创建并进入启动准备。配置、会话和 runner 初始化耗时叠加，导致用户看到多个子任务长期处于未运行，且尚未收到 AI 首轮气泡。

## 目标

在同一扩展宿主内，Loop+ 所有父任务共用子任务启动队列。当前 attempt 收到首个非空 assistant 气泡后再启动下一 attempt；失败、停止、结束或启动准备失联也释放队列。首泡后的执行继续遵循原调度并发容量。

## 范围

- 覆盖首次派发、返修、改派、手动中断后的恢复以及不同 Loop+ 父任务。
- 在 interactive、parallel 和 one-shot 输出路径接收当前 invocation 的 assistant 气泡信号，空白内容不算首泡，thinking 气泡算首泡。
- 为尚未进入 runner 的启动准备保留现有五分钟巡检回收路径，并在 attempt 回收后释放队列。
- 保留 attempt 身份、scheduler 的并发准入和验收状态。

## 非目标

- 不改变经典 Loop 的错峰节奏。
- 不降低首泡之后的子任务并发容量。
- 不改变 Loop+ 的验收、依赖判定或调度快照结构。
- 不改造聊天面板布局或新增用户配置。

## 验收标准

- [x] 同一扩展宿主内多个 Loop+ 父任务同时派发时，首个 attempt 未收到首泡前只创建并启动一个子任务 Tab。
- [x] 首个非空 assistant 气泡（包括 thinking）到达后，下一 attempt 才创建并启动；空白气泡不会放行。
- [x] 首泡前失败、同步启动异常、停止、取消和任务结束释放队列，停止后排队项不创建 Tab。
- [x] 尚未进入 runner 的启动准备超过五分钟巡检周期后被回收，后续 attempt 可继续。
- [x] 进入首泡后的 attempt 按原 scheduler 并发容量继续运行。
- [x] 新增或更新测试覆盖上述调度、输出接线和恢复边界。

## 影响面

- 代码目录 `src/extensionHost/`、`src/`
- 测试目录 `src/test/extensionHost/`
- 产品文档 `.ch/docs/product-specs/`
- 设计文档 `.ch/docs/design-docs/loop-plus-scheduling.md`
- 业务语义 `.ch/docs/ontology/domains/cli-plugin-runtime.json`
- 运行时本地数据结构无变化

## 风险与缓解

- 风险 首泡回调漏接会使队列等待到终态。
  缓解 interactive、parallel、one-shot 分别接入输出回调，并用 runtime wiring 与各 runner 测试覆盖。
- 风险 启动准备阶段卡住可能占住队首。
  缓解 attempt 仍由五分钟巡检确认失联并回收，终态同步释放启动闸门。
- 风险 全局启动队列可能误改 scheduler 的准入语义。
  缓解 队列只串行化 Tab/runner 的启动边界，不修改 scheduler 返回的 running、pending 或验收状态。

## 验证计划

- 最小相关验证 `npm run build`，以及六个 Loop+ 与 prompt runtime 定向测试。
- 本体验证 `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 和 ontology 单元测试。
- 差异检查 对本次变更文件执行 `git diff --check`。
- 扩展验证 用模拟 runner 与输出流验证宿主和 runner 接线；本次未启动真实 CLI 或 Extension Development Host。

## 测试与清单同步

- 单元测试新增/更新 覆盖跨父任务首泡排队、空白气泡、首泡后放行、首泡前停止、同步启动失败、启动准备超时回收及 interactive、parallel、one-shot 输出回调。
- 单元自测结果 六个定向测试文件共 508 项通过，无失败、取消或跳过。
- 单元自测命令 `node --test dist/test/extensionHost/loopPlusRuntimeWiring.test.js dist/test/extensionHost/loopPlusOrchestration.test.js dist/test/extensionHost/loopPlusRuntimeIntegration.test.js dist/test/extensionHost/promptInteractiveRuntime.test.js dist/test/extensionHost/promptParallelRuntime.test.js dist/test/extensionHost/promptOneShotRuntime.test.js`
- 构建结果 `npm run build` 通过。
- 本体结果 ontology 校验通过，ontology 单元测试 9 项通过。
- 差异结果 本次变更文件 `git diff --check` 通过。
- 失败处理记录 验证命令均成功，无失败需要分类或隔离。
- 功能清单 已在 `.ch/docs/product-specs/FEATURE_INVENTORY.md` 增加“Loop+ 子任务首泡前逐项启动”。
- 相关文档同步 已更新 Loop+ 能力说明、调度设计及 ontology 事实来源。

## 任务列表

- [x] 核对 Loop+ 调度与 runner 输出事实来源
- [x] 完成共享首泡启动队列和各 runner 输出回调接线
- [x] 补齐队列异常、停止、超时和跨父任务回归测试
- [x] 更新产品能力、功能清单、调度设计和 ontology
- [x] 通过构建、定向测试、本体校验及差异检查
- [x] 记录验证范围并归档计划

## 决策记录

- 2026-12-03 首泡闸门放在 extension host 的启动队列，不写入 scheduler 快照，使容量准入与实际 runner 启动保持独立。
- 2026-12-03 首个非空 assistant 气泡（含 thinking）放行下一项；空白内容、用户消息、工具状态和历史消息不放行。
- 2026-12-03 首泡前启动准备超过现有五分钟巡检周期仍未进入 runner 时按失联 attempt 回收，避免队首长期占用。

## 当前结论

实现、文档和回归测试已完成。构建、508 项 Loop+ 定向测试、ontology 校验、9 项 ontology 单元测试和本次变更文件空白检查均通过。真实 CLI 与 Extension Development Host 未运行，运行时行为由模拟 CLI 输出与宿主集成测试覆盖。
- 使用宿主回归、真实交互入口的模拟 CLI、构建和本体校验，更新功能清单与调度设计。
