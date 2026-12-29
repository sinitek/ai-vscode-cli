# 经典 Loop 主会话恢复判定整理

- 日期：2026-12-29
- 类型：refactor
- 关联计划：无
- 状态：completed
- 负责人：Loop+ 主审与子任务
- owner：classic-main-session-recovery
- claimed_at：2026-12-29
- claim_ttl：本任务完成或停止
- handoff_to：Loop+ 主审

## 背景

`src/extensionHost/promptRunRuntime.ts` 的经典 Loop 主会话恢复把会话消息身份、普通用户回合接管识别、Tab 候选过滤和新空白会话创建交错处理。多个候选 Tab 会重复加载同一 session 消息，接管判断又重新加载该 session。恢复门禁已有高风险边界，优化必须保持原行为。

## 目标

在不改变恢复准入行为的前提下，减少一次恢复准备中的同一会话重复读取，并把可纯函数化的消息归属判断整理为清晰、可测试的边界。

## 范围

- 仅处理经典 Loop 主会话恢复相关的消息身份与普通用户回合判断，以及该路径的调用接线。
- 在 `promptRunRuntime.ts` 保留依赖工作区、Tab、运行状态、停止任务记录和创建目标的宿主编排职责。
- 更新或新增对应回归测试，检查会话快照复用及既有安全门禁。

## 非目标

- 不改 Loop+ 会话恢复规则。
- 不改产品可见行为、Tab 持久化格式、任务记录格式、CLI/session 兼容协议或恢复设计契约。
- 不重构 one-shot / parallel runner 或大型 Loop+ 编排器。
- 不按文件行数或历史修复数量继续拆分。

## 验收标准

- [ ] 同一次经典 Loop 恢复准备对同一 session 复用已加载的消息，不因候选 Tab 数量重复读盘。
- [ ] 消息归属与普通用户回合判断具有独立、可读、可单测的边界，环境状态门禁仍留在 runtime。
- [ ] 保留精确 task/workspace/CLI/session 身份、停止状态、用户停止拒绝、空闲状态必须明确为 idle、活动 Tab 拒绝、重复 Tab 拒绝、他任务或子任务占有拒绝、空白任务标签复用等现有行为。
- [ ] 对用户普通回合接管的会话仍保留原对话，并让中断的经典 Loop 任务使用唯一任务绑定的空白会话。
- [ ] `npm run build` 与整体指定恢复回归通过。

## 影响面

- 代码目录：`src/extensionHost/promptRunRuntime.ts`；如需纯策略模块，可新增 `src/loopMainSessionRecovery.ts`。
- 测试目录：`src/test/extensionHost/loopCrashRecovery.test.ts`；如新增纯策略模块，补充 `src/test/loop/` 对应测试。
- 文档目录：本执行计划。若实现证明稳定架构契约发生变化，再核对设计文档；保持现有行为时无需改产品功能清单。
- 配置与脚本：无。

## 风险与缓解

- 风险：恢复门禁含多种身份和运行时证据，改变读取顺序可能误借用普通对话或重复创建主 Tab。
- 缓解：只复用同一准备操作中的消息快照，不缓存跨调用状态；通过现有恢复矩阵和新增读取次数断言验证。
- 回滚：局部回退新纯策略边界和调用接线，保留既有恢复测试。

## 验证计划

- 最小相关验证：运行经典 Loop 主会话恢复测试，重点覆盖 `src/test/extensionHost/loopCrashRecovery.test.ts` 中的显式恢复、用户回合接管、空白会话复用、身份错误、活跃/未知占用、工作区错配和重复 Tab 场景。
- 单元自测命令：`npm test -- --runInBand src/test/extensionHost/loopCrashRecovery.test.ts`（按仓库实际测试脚本调整参数）；随后按 `.ch/docs/TESTING.md` 执行 `npm run build` 与必要的相关回归。
- 扩展验证：没有 UI 变化，不做浏览器验证。若自动化不能覆盖真实 VS Code 恢复链，说明未覆盖范围。

## 测试与清单同步

- 单元测试新增/更新：验证相同 session 的消息快照复用与已有接管门禁。
- 单元自测结果：`npm run build && node --test dist/test/loop/loopMainSessionRecovery.test.js dist/test/extensionHost/loopCrashRecovery.test.js dist/test/extensionHost/loopMainDecisionParsing.test.js dist/test/extensionHost/subtaskCliExecution.test.js` 退出码 0；构建成功，252 项通过、0 失败、0 取消、0 跳过。
- 失败处理记录：实现阶段新增消息读取次数回归曾发现同一 session 读取 6 次，补传快照后复测为 1 次；子任务 focused recovery tests 为 34/34 通过，主任务四文件整体回归为 252/252 通过。
- 功能清单：无需更新，改动保持原有外部恢复行为与契约，增加同次恢复的读取复用。
- 相关文档同步：已记录主沟通归属表与完整回归结果。恢复契约未变，无需修改 `.ch/docs/design-docs/loop-crash-recovery.md`。

## 专项复核

- 维护性：`src/loopMainSessionRecovery.ts` 仅承载纯消息序列判断；workspace、停止记录、忙闲证据和 Tab 创建仍由 `promptRunRuntime.ts` 编排。调用方测试与新纯策略测试均通过，模块边界可从函数参数直接理解。
- 性能：一次恢复准备中的同 CLI/session 消息加载从候选路径多次读取收敛到一次；`loopCrashRecovery.test.ts` 的多个候选 Tab 回归直接断言读取计数为 1。没有跨调用缓存、等待或无界数据结构。
- 用户体验：没有 UI、文案、布局或交互改变。视觉一致性、键盘焦点、窄屏、加载/禁用/错误反馈对本次代码不适用，未执行浏览器验证。

## 最终验证与覆盖限制

- 主任务实际执行：`npm run build && node --test dist/test/loop/loopMainSessionRecovery.test.js dist/test/extensionHost/loopCrashRecovery.test.js dist/test/extensionHost/loopMainDecisionParsing.test.js dist/test/extensionHost/subtaskCliExecution.test.js`，构建成功，252/252 通过，无失败、取消、跳过。
- 子任务还执行 `git diff --check -- src/extensionHost/promptRunRuntime.ts src/test/extensionHost/loopCrashRecovery.test.ts`，退出码 0。
- 未执行全仓 `npm run test:unit`、原生 VS Code Extension Development Host 和 Windows/Linux 原生验证。此次改动未改变 UI；端到端宿主及跨平台覆盖不属于本轮已执行证据。

## 任务列表

- [x] 调查经典 Loop 主会话恢复的消息归属与调用链。
- [x] 重构消息快照复用及纯消息判定边界。
- [x] 补充回归覆盖并执行构建和整体恢复验证。
- [x] 完成维护性、性能、用户体验专项复核并收尾归档。

## 决策记录

- 2026-12-29：只选择一个高收益候选。CodeGraph 调用链和源码显示同一恢复流程可能按候选 Tab 多次加载同一 session，用户回合接管判断还会再次加载；现有恢复测试已具备身份、停止、运行和重复标签的门禁基线。其它候选没有足够证据证明新增抽象有收益，暂不派发。
- 2026-12-29：实现与回归测试放在同一 owner 内，避免共享恢复规则的并发写冲突。子任务完成后由主任务独立验收，并执行整体回归。

## 当前结论

R1 已由 `classic-main-session-recovery` 完成并通过并行验收。经典恢复准备复用一次 CLI/session 消息快照，纯消息身份与用户回合归属逻辑已拆入 `src/loopMainSessionRecovery.ts`，既有恢复门禁保持。主任务运行构建及四个相关测试文件，252/252 通过。维护性与性能专项通过，用户体验专项确认无 UI 改动且视觉/键盘/窄屏检查不适用。整体完成，计划按本日期归档。
