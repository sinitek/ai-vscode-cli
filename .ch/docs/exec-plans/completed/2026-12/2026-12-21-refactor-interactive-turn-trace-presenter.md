# 抽取交互轮次的 CLI 事件展示 Presenter

- 日期：2026-12-21
- 类型：refactor
- 关联计划：无
- 状态：completed
- 负责人：Loop+ 子任务
- owner：refactor-interactive-turn-trace-presenter

## 背景与目标

DSH、Grok、Kimi Code 三个交互轮次策略分别实现同一套工具调用 trace 消息 ID 复用和原始 ACP event 展示。仅提取一致的展示责任，以显式 presenter 组合进既有 CLI Strategy。目标是让重复映射只维护一份，同时保留每个 runner 的协议和终态行为。

## 范围与非目标

- 范围：`src/extensionHost/interactiveTurnDsh.ts`、`interactiveTurnGrok.ts`、`interactiveTurnKimi.ts`、一个纯 `src/extensionHost/interactiveTurnTracePresenter.ts`、其定向测试及 `ARCHITECTURE.md`。
- Presenter 只承接共享 `onTrace` 与 `onEvent` 的工具 ID、thinking trace、原始事件映射。
- 非目标：改变 runner 生命周期、取消流程、session 恢复、token usage 来源、Kimi compaction 与 mode 通知、模型/思考设置或任何面板协议。

## 验收、风险与验证

- [x] Presenter 依赖最小 `InteractiveTurnAttemptPort` 投影与调用方提供的 run-ownership 谓词；CLI Strategy 仍只保留可见的 runner 特有职责。
- [x] 现有工具调用 ID 稳定复用、thinking 展示、消息落盘路径、事件换行及 stopped/late-event 拦截语义不变。
- [x] DSH 的 `adapter-fallback`、Kimi 的 `kimi-config-window`、Kimi late compaction 通知和 Grok 的终态处理仍由各自 Strategy 保留。
- [x] 测试 presenter 的事件转换、工具 ID 复用和不可展示时不发消息；既有 DSH/Kimi/Grok 测试持续通过。
- [x] `ARCHITECTURE.md` 写清 presenter 仅负责这两条共享展示映射，不扩展为公共运行时或协议抽象。

风险为 stopped run 或跨 runner assistant 终态条件被意外泛化。只移出三处逐字相同的消息映射，并在调用前运行原有 ownership gate。不得修改其它未提交文件。

## 测试和收尾

- 定向：`npm run build`，再使用 Node 内置 runner 执行 presenter、`dist/test/extensionHost/dshInteractiveHostWire.test.js`、`dist/test/extensionHost/kimiInteractiveHostWire.test.js` 与 `dist/test/extensionHost/interactiveTurnGrok.test.js`。
- 无产品可见行为、权限、流程或验收变化，FEATURE_INVENTORY 无需修改。代码与本计划不改变 ontology 概念、关系或规则，主任务在合并后核对。
- 收尾结论列明精简情况、定向验证和 Windows/native host 未覆盖范围。

## 完成交付与验证

- `src/extensionHost/interactiveTurnTracePresenter.ts` 将工具 trace ID 复用、thinking 展示和原始 ACP event 映射集中在纯 presenter；三种 CLI Strategy 负责 ownership gate 和各自 runner/终态。架构边界见 `ARCHITECTURE.md` 的扩展运行时 Host 层。
- 已执行 `npm run build`，退出码 0。
- 已执行 `node --test dist/test/extensionHost/interactiveTurnTracePresenter.test.js dist/test/extensionHost/modelSettingsStateOwnership.test.js dist/test/cli/openCodeRunOutput.test.js`，31/31 通过。
- 已执行 `node --test dist/test/extensionHost/cliModelSelectionStrategies.test.js dist/test/extensionHost/opencodethinkingrefreshstate.test.js dist/test/extensionHost/opencodethinkingintegration.test.js dist/test/extensionHost/interactiveTurnGrok.test.js dist/test/extensionHost/interactiveTurnStrategy.test.js dist/test/cli/commandRunnerCoreBranches.test.js`，45/45 通过。
- 已执行 `node --test dist/test/extensionHost/dshInteractiveHostWire.test.js dist/test/extensionHost/kimiInteractiveHostWire.test.js`，37/37 通过。
- 整体回归 `npm run test:unit` 退出码 1，6818 通过、15 失败、21 跳过。15 项均为范围外 `promptSessionHealth` vm 夹具缺少 `workspaceSettings`，复现命令 `node --test dist/test/extensionHost/promptSessionHealth.test.js` 为 12 通过、15 失败。
- 未执行真实 VS Code Extension Host、Windows、真实 CLI/provider、浏览器或发布脚本验证。当前无产品可见行为变化，计划据此将 `FEATURE_INVENTORY` 记为无需同步。
