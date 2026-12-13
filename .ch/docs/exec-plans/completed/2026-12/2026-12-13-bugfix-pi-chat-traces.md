# Pi 对话面板执行气泡

- 日期：2026-12-13
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景与目标

本机 Pi 事件日志含有工具调用参数、执行开始/结束及 thinking 生命周期事件。交互层只消费文本增量，其余事件仅进入调试回放，导致 Pi 任务只看到最后答复。目标是在面板展示 Pi 实际提供的思考文本和有用的工具指令/完成状态。

## 范围、非目标和影响面

- 范围：Pi native event projection、交互 turn strategy、回归测试、Pi 运行时和功能清单说明。
- 非目标：合成或展示模型没有返回的 reasoning 文本；流式工具参数片段、原始完整工具结果和无用 RPC 快照不作为对话气泡。
- 影响面：`src/interactive/piReplay.ts`、`src/extensionHost/interactiveTurnPi.ts`、对应测试与 `.ch/docs/` 事实来源。

## 验收标准与任务列表

- [x] 只把 Pi 返回的非空 thinking 正文显示为 thinking 气泡。
- [x] 工具指令在执行前进入面板 trace，执行状态更新同一个气泡；过滤字段片段和敏感输入。
- [x] `npm run build`、Pi 定向测试、Ontology 校验通过。
- [x] 使用本机 Pi 1.10.0 在隔离会话真实调用，观察 thinking/tool trace 与最终正文；无非空 reasoning 时不伪造思考内容。

## 风险与验证计划

- thinking 事件可能只有空内容，Pi 原生日志可作为是否能显示 reasoning 正文的事实依据。
- 工具参数可能包含密钥或很长的文件内容；仅显示筛选后的指令数据并限制长度，不显示工具结果正文。
- 验证：Pi 事件投影与 turn strategy 测试、本机日志事件类型复核、隔离 VS Code Extension Host 真实面板请求。

## 测试与清单同步

- 单元测试新增/更新：Pi replay 与 `interactiveTurnPi` 回归。
- 单元自测：`npm run build` 通过；`node --test dist/test/interactive/piReplay.test.js dist/test/extensionHost/interactiveTurnPi.test.js dist/test/interactive/piRunner.test.js` 通过 20 项；`npm run test:page` 中的构建通过且页面测试 584 项全部通过。
- Ontology：`python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 与 Ontology 单测 9 项通过；`git diff --check` 通过。
- 真实宿主：隔离 VS Code 1.149.0 Extension Development Host，Pi 1.10.0，`codex-proxy/gpt-6.1-sol`。真实模型调用执行 `printf` 命令并返回 `[final_answer]` 标记。面板先显示工具指令，完成后同一气泡展开可见 `status: completed` 和耗时；本次请求无非空 thinking，未生成占位气泡。另一次请求有一条非空 thinking 增量通过面板 assistant thinking 通道。页面错误 0、宿主退出码 0、进程组自然排空且隔离档案被移除。
- 功能清单：已更新 Pi 面板的思考与命令气泡行为。
- 相关文档：已更新运行时设计和 Ontology Pi 回放规则。

## 当前结论

本机日志已证实 Pi 发出 `toolcall_end`、`tool_execution_start/end`；extension turn 之前没有将其转成 `appendTraceMessageForTab`。隔离 VS Code Extension Development Host 的真实 Pi 1.10.0 模型请求已通过，面板先显示 bash 指令，结束后原 trace 显示 completed 和耗时，最终答复渲染，页面错误为 0，宿主自然退出且隔离数据清理完成。调用期间另有一次非空 thinking 增量经面板 assistant thinking 通道送出。历史 Pi 日志和本轮另一次调用中的空 thinking 保持不显示占位气泡。Pi 定向测试 20 项、页面测试 584 项、Ontology 测试 9 项及校验均通过。
