# OpenCode 最终输出输入适配

- 日期：2026-11-30
- 类型：refactor
- 关联计划：`.ch/docs/exec-plans/completed/2026-10/2026-10-18-refactor-opencode-output-parser-facade.md`（保留纯解析外观与进程边界）、`.ch/docs/exec-plans/completed/2026-11/2026-11-22-refactor-patch-debt-cleanup.md`（保留每条 stdout JSONL 仅解码一次的约定）
- 状态：in-progress
- 负责人：Loop+ 主审与全栈执行者

## 背景与目标

`openCodeRunOutput.ts` 同时处理实时 JSONL 的最终输出和会话导出恢复。CodeGraph 与当前源码都显示：`parseOpenCodeExportStdout` 解析一份导出 JSON，然后把选中消息的 parts 序列化为临时 JSONL，再调用 `parseOpenCodeRunOutput` 解码这些刚生成的行。恢复要复用的是同一条正文及终态规则，却也依赖了只属于 stdout 的文本传输和回退链路。

采用 Adapter 模式：JSONL 解码和导出消息选择与映射分别适配到 OpenCode 事件记录；共享的内部归约器只处理事件证据。保持公开外观、调用方和输出不变，减少未来调整字段与终态时要理解的层数。

## 范围与非目标

- 生产代码归属 `src/cli/openCodeRunOutput.ts`；确有边界收益时可拆 `src/cli/openCodeExportOutput.ts`、`src/cli/openCodeOutputRecords.ts` 纯模块。测试归属 `src/test/cli/openCodeRunOutput.test.ts`。
- 保留 `commandRunner.ts` 的重新导出、启动、会话选择调用、超时和重试策略，不改 stream activity、可见事件、其他 CLI、配置、进程或 Webview。内部适配无需跨 CLI 框架、继承层或依赖变更。

## 验收标准

- [ ] 导出候选选择与文本解码从共同的事件终态归约中隔离；不再把已解码的 export parts 序列化再解析；不复制终态规则。
- [ ] 公开签名、空结果与无效导出区分、消息 ID 归属、当前候选选择、非 thinking 文本和同 ID stop、带 time.end 时的例外均等价。
- [ ] stdout ANSI 降级只提供文本，不进入错误或终态证据；忽略无效或不完整行，维持 stderr 清理与错误、状态优先级；不增加热路径重复解码或完整副本。
- [ ] 现有输出与恢复用例继续通过，新增或强化输入等价和边界用例；标准构建及定向验证保留可复核结果。

## 影响面、风险与验证

通过纯解析外观影响 `commandRunner` 的 OpenCode 恢复以及 one-shot、parallel 共用模板的结果消费。主要风险是将其他会话的旧正文或非最终正文误当本轮结论、错误处理优先级漂移、隐藏 thinking 泄到最终正文。保持导出选择和适配顺序，比较两个来源的等价输入，并用跨 ID、歧义历史及 malformed 输入守住负向条件。回滚只涉及本次纯模块与关联测试，无数据迁移。

- `npm run build`，然后串行执行 `node --test dist/test/cli/openCodeRunOutput.test.js dist/test/cli/opencodeCommandRunner.test.js dist/test/cli/commandRunnerCoverage.test.js dist/test/extensionHost/openCodePromptRunTemplate.test.js`；共享 dist 如有构建所有权冲突，使用 .tmp 中同一当前源码的私有构建快照。
- 记录实际命令、用例计数、未覆盖范围，及失败分类与复跑。纯输出解析不改启动或 UI 入口；进程侧用现有恢复夹具、普通 Node 模块加载验证。另执行约束范围的 diff 空白检查。
- 外部能力、流程和事实来源路径保留，预计无需变更功能清单或 ontology；审查时据实际 diff 再确认。

## 任务列表

Tasklist:
- [completed] 比较候选并核对 OpenCode 适配边界、在途工作和既有测试
- [in_progress] 实现输入适配与共享终态归约并验证输出等价
- [pending] 独立复核交付、验证和四项专项并归档

## 决策记录

- 2026-11-30：模型存储近期已抽出归一化，模板安装已有局部边界，大型 Loop+ 和宿主代码正在并行变更。匿名结构化排序将双输入适配列为首选（0.70）；以当前源码中可消除的序列化往返、既有调用兼容层及定向用例确认范围。保留已有 JSONL 单次解析成果，不重做进程 Facade。
