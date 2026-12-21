# 将 OpenCode 导出记录解码与共享终态累计分层

- 日期：2026-12-21
- 类型：refactor
- 关联计划：无
- 状态：completed
- 负责人：Loop+ 子任务
- owner：refactor-opencode-export-decoder

## 背景与目标

`openCodeRunOutput.ts` 已让 JSONL 和 `opencode export` 共享终态累计器，但导出消息解析、assistant 歧义选择及 parts 转事件仍与普通 JSONL 解析和活动跟踪同处一个文件。目标是让导出格式成为显式的输入 Adapter，选定消息后向现有 accumulator 提供受控 records。

## 范围与非目标

- 范围：`src/cli/openCodeRunOutput.ts`、纯 `src/cli/openCodeExportDecoder.ts` 和 `src/test/cli/openCodeRunOutput.test.ts`。
- 保持 `parseOpenCodeExportStdout` 公开签名/导出、commandRunner recovery facade 及普通 stdout 解析路径。
- 非目标：重写 accumulator、session/message id 提取、错误优先级、隐藏重试、export I/O 或 watchdog。

## 验收、风险与验证

- [x] Format Adapter 负责导出 envelope 校验、assistant 消息唯一选择和所选 message/parts 到 accumulator records 的转换。
- [x] 无 message IDs 时多 assistant 导出仍拒绝猜测；给定 ID 时保留当前 last-known 和 later-stop 回退顺序，不建立全量 assistant 快照。
- [x] parts 归一化、synthetic stop 与 JSONL accumulator 的 final-answer 认定继续共用现有规则。
- [x] existing parser source purity 和 ambiguous 1,500-message 测试保持通过；补充针对格式 Decoder 输入拒绝/选择边界的定向验证。
- [x] 纯 Decoder 不依赖 `commandRunner`、文件系统或 runner；导出仍在 façade 之外无副作用。

风险为错误配对旧历史 assistant 答复或新增无界缓存。保留按 ID Set 和有限遍历设计，不缓存整个导出文档的可见消息索引。

## 测试和收尾

- 定向：`npm run build`，之后执行 `dist/test/cli/openCodeRunOutput.test.js`、`dist/test/cli/opencodeCommandRunner.test.js`。
- 用户可见行为、协议及验收不变，FEATURE_INVENTORY 无需修改。主任务合并后核对现有 ontology source_refs。
- 收尾记录仍在 facade 上可观察的全部行为回归结果。

## 完成交付与验证

- `src/cli/openCodeExportDecoder.ts` 负责 export envelope、assistant 选择和 message/parts 到 accumulator records 的适配；`openCodeRunOutput.ts` 负责 JSONL 与共用终态累计。设计边界见 `.ch/docs/design-docs/vscode-cli-extension-runtime.md` 中 `openCodeExportDecoder 导出格式边界`。
- 已执行 `npm run build`，退出码 0。
- 已执行 `node --test dist/test/extensionHost/interactiveTurnTracePresenter.test.js dist/test/extensionHost/modelSettingsStateOwnership.test.js dist/test/cli/openCodeRunOutput.test.js`，31/31 通过。日志含 decoder 纯解析加载、selected export assistant、歧义拒绝、共享 JSONL 最终答复规则、message/tool ID 及 parser purity 覆盖。
- 已执行 `node --test dist/test/extensionHost/cliModelSelectionStrategies.test.js dist/test/extensionHost/opencodethinkingrefreshstate.test.js dist/test/extensionHost/opencodethinkingintegration.test.js dist/test/extensionHost/interactiveTurnGrok.test.js dist/test/extensionHost/interactiveTurnStrategy.test.js dist/test/cli/commandRunnerCoreBranches.test.js`，45/45 通过。
- 整体回归 `npm run test:unit` 退出码 1，6818 通过、15 失败、21 跳过。15 项均为范围外 `promptSessionHealth` vm 夹具缺少 `workspaceSettings`，复现命令 `node --test dist/test/extensionHost/promptSessionHealth.test.js` 为 12 通过、15 失败。
- 未执行真实 VS Code Extension Host、Windows、真实 CLI/provider、浏览器或发布脚本验证。当前无产品可见行为变化，计划据此将 `FEATURE_INVENTORY` 记为无需同步。
