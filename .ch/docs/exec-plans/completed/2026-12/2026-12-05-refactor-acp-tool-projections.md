# DSH 与 Kimi ACP 工具输出归并重构

- 日期：2026-12-05
- 类型：refactor
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：codex
- claimed_at：2026-12-05
- claim_ttl：本轮任务结束
- handoff_to：Loop+ 子任务

## 背景

当前项目有三个可核对的维护候选方向：

1. DSH 与 Kimi ACP 工具调用进度归并在 `src/interactive/dshAppServerProtocol.ts` 和 `src/interactive/kimiAppServerProtocol.ts` 重复实现状态合并与增量文本追加，仅最终工具 trace 展示规则不同。
2. `src/extensionHost/modelSettings.ts` 同时承载模型选择、OpenCode 思考状态、工作区设置、Harness 初始化和提示词历史等职责。它已有依赖注入与 Facade 写回机制，拆分需维护广泛宿主契约，适合单独计划。
3. `src/config/cliRuntimeConfigStrategies.ts` 将各 CLI 配置写回集中在策略工厂中。现有 Strategy 接口已保留平台差异与主要职责；更多拆分应等待新增平台或更明确的模块边界。

本次选择第一项。调查开始时，两个 ACP 协议文件和对应单测均为干净文件，两个协议都有独立的既有测试入口。共享纯函数可以集中归并规则，并让两种 CLI 继续通过各自的 trace formatter 展示结果。

## 目标

提取 DSH 和 Kimi 工具调用共同的 ACP 输出归并流程，使用 formatter 策略保留 CLI 特有 trace 内容，减少重复状态归并逻辑，并保持可读、可测试。

## 范围

- 仅修改 ACP 工具输出归并所需的公共辅助、DSH/Kimi 协议适配器及其协议单测。
- 保持既有导出名、状态默认值、空/重复增量行为、Kimi kind 保留、trace 格式和状态变化时的 trace 重发规则。
- 保持会话、模型选择、权限语义、工作区设置及用户可见流程不变。

## 非目标

- 本次只实施已选候选，不拆分模型设置宿主或 CLI 配置策略模块。
- 不改变 Webview 或 CLI 输出格式，不改 ACP 协议解析与权限处理。
- 不运行发布脚本。

## 验收标准

- [x] 共同投影状态归并只有一份可测试的算法实现，CLI trace 格式继续由 DSH/Kimi 各自策略决定。
- [x] 两种协议原有投影行为及所有公开入口保持兼容。
- [x] DSH 和 Kimi 协议单测通过，项目构建通过。
- [x] 整体回归验证及维护性、性能和适用的用户体验评审有具体证据记录。

## 影响面

- 代码目录：`src/interactive/acpSessionProtocol.ts`、`src/interactive/dshAppServerProtocol.ts`、`src/interactive/kimiAppServerProtocol.ts`。
- 测试目录：`src/test/interactive/dshAppServerProtocol.test.ts`、`src/test/interactive/kimiAppServerProtocol.test.ts`。
- 文档目录：本计划；此纯实现重构未改变业务概念或功能行为，不更新 ontology 与功能清单。
- 配置与脚本：无。

## 风险与缓解

- 风险：通用归并遗漏 Kimi 的 `kind` 或压平两种工具 trace 差异。
- 缓解：公共 reducer 只负责投影状态，formatter 以 Strategy 函数参数注入；现有协议测试覆盖成功、重复和失败 trace。
- 风险：已存在的工作区改动与本任务争用共享测试构建目录。
- 缓解：只写入上述干净的文件，构建和编译产物测试由唯一执行者串行运行。

## 验证计划

- 最小相关验证：`npm run build`，随后运行编译后的 DSH 与 Kimi ACP 协议测试。
- 单元自测命令：`node --test dist/test/interactive/dshAppServerProtocol.test.js dist/test/interactive/kimiAppServerProtocol.test.js`。
- 扩展验证：`npm run test:unit` 作为整体验证，按测试规则串行执行。

## 测试与清单同步

- 单元测试新增/更新：在两个既有协议测试中通过公开入口覆盖共享归并逻辑和各自的格式化策略。
- 第二轮验收通过。交付报告附两端协议测试块；`npm run build` 成功，协议测试 39/39 通过。
- 第二轮全量测试为 5821 通过、4 失败、20 跳过。失败集中在 Loop+ 群聊文案、重试发言人、返修分析状态和 Webview 验收表格。独立对照结果见下文。
- 功能清单：功能与外部行为不变，无需更新。
- 相关文档同步：不涉及业务事实、运行接口或架构边界变更，无需同步 ontology、架构和产品规格。

## 任务列表

- [completed] 分析并选定具有直接证据的三个候选重构方向。
- [completed] 使用 formatter 策略提取 DSH/Kimi 共用工具状态归并，并更新相关单测。
- [completed] 在验收通过后的工作树上验证协议、runner、宿主接线和全量测试结果。

## 决策记录

- 2026-12-05：优先重构两份协议中逐句一致的工具状态归并代码，只共享投影算法，不统一不同 CLI 的 trace 文案与信息范围。结构分析参考 CodeGraph，最终规则以本地协议实现及单测为准。

## 当前结论

独立回归在 macOS 上依次运行以下命令。

1. `npm run build` 退出 0。
2. `node --test dist/test/interactive/dshAppServerProtocol.test.js dist/test/interactive/kimiAppServerProtocol.test.js dist/test/interactive/dshRunner.test.js dist/test/interactive/kimiRunner.test.js dist/test/extensionHost/dshInteractiveHostWire.test.js dist/test/extensionHost/kimiInteractiveHostWire.test.js` 通过 140/140 项。协议层 39 项，runner 层 64 项，宿主接线 37 项。
3. `npm run test:unit` 退出 1。5821 项通过、4 项失败、20 项跳过。在保留其它工作区改动的隔离副本中，将三份 ACP 实现恢复为 `918eb642` 的版本并重新编译，四项均在同一断言处复现。群聊 HTML 消除随机 CSP nonce 后一致，其余三项的期望值和实际值在对照中分别一致。四项具体根因仍待定位。

**维护性。** 两个协议适配器共同调用 `mergeAcpToolProjection`，并将各自的格式化函数传给 `formatAcpToolTrace`。处理重复快照或追加文本的规则可以在共享层单处修改，Kimi 的 `kind` 与摘要规则可从适配器直接追踪。

**性能。** 代码检查确认空文本和重复快照直接复用已有文本，每次更新最多各格式化一次当前及前一状态。公共层没有新增历史队列、缓存或等待操作。未执行耗时基准。

**用户体验。** 协议测试断言 DSH 显示工具输入和完整输出，Kimi 隐藏成功输出，失败时显示至多两条非空行、600 个字符。两端都抑制重复反馈。宿主接线使用替身，真实 CLI、图形 Extension Host 和 Windows/Linux 本机未测。本次没有界面组件或布局改动，键盘焦点和窄屏可读性未做图形验收。
