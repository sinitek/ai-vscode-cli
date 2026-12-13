# 计划标题

- 日期：2026-12-13
- 类型：perf
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-13
- claim_ttl：本轮
- handoff_to：无

## 背景

当前工作区 Pi 本地运行日志中，88 条 `tool_execution_end` 回放事件合计约 381 KB，最大单条约 157 KB。工具输出在 `content`、`structuredContent.output`、`details` 等字段重复出现；逐字符串截断未限制对象整体输出，导致回放和调试日志仍然偏大。

## 目标

限制 Pi 回放中单个参数/结果投影的规模，优先保留工具完成状态及小型结果元数据，压缩大型正文。实时聊天和工具执行不变。

## 范围

- `src/interactive/piReplay.ts` 的回放值投影及 `tool_execution_end` 结果。
- Pi 回放单测。
- Pi 回放产品规格、Ontology 与运行时参考。

## 非目标

- 不改动用户本地历史日志、原生 Pi session 文件或工具执行结果。
- 不改其它 CLI 的回放策略，不改变实时聊天气泡及工具参数气泡。
- 不修改共享日志基础设施。

## 验收标准

- [ ] Pi 回放仍保留工具完成状态与退出/耗时等小型元数据。
- [ ] 对包含重复大文本、超长集合和敏感字段的结果施加总量上限，正文明确标记截断且敏感值不泄漏。
- [ ] 普通小型结果保持原形；回归测试覆盖边界与保留行为。
- [ ] 产品清单、Ontology 和运行时参考描述新契约。

## 影响面

- 代码目录：`src/interactive/`
- 文档目录：`.ch/docs/product-specs/`、`.ch/docs/ontology/`、`.ch/docs/references/`
- 配置与脚本：无

## 风险与缓解

- 风险：摘要化可能减少查看工具输出的上下文。
- 缓解：优先保留完成状态和结构化元数据，正文只做有限预览；原始工具结果仍由 Pi 原生会话保留，不修改用户数据。

## 验证计划

- 最小相关验证：Pi replay 单测、Pi interactive turn 回归。
- 单元自测命令：`npm run build && node --test dist/test/interactive/piReplay.test.js dist/test/extensionHost/interactiveTurnPi.test.js`
- 扩展验证：Ontology validate；检查 whitespace。

## 测试与清单同步

- 单元测试新增/更新：新增大结果投影上限、元数据保留和敏感字段过滤断言。
- 单元自测结果：`npm run build` 成功；随后 `node --test dist/test/interactive/piReplay.test.js dist/test/extensionHost/interactiveTurnPi.test.js dist/test/interactive/piRunner.test.js` 23/23 通过。`python3 .agents/skills/ontology/scripts/search_ontology.py --validate`、`npm run validate:whitespace` 和 `git diff --check` 均通过。
- 失败处理记录：初次测试夹具编辑漏掉原测试的 `type: "message_update"`，测试发现后修正；新边界用例另验证多字节 UTF-8 截断。构建通过。
- 功能清单：已同步 `.ch/docs/product-specs/FEATURE_INVENTORY.md`。
- 相关文档同步：已同步 Ontology 规则和 `.ch/docs/design-docs/vscode-cli-extension-runtime.md`。

## 任务列表

- [x] 加入总量有界的 Pi 回放结果投影及回归测试。
- [x] 同步功能清单、Ontology 和运行时参考。
- [x] 运行定向测试、构建与文档校验。

## 决策记录

- 2026-12-13：工具结果不整段丢弃；保留成功/失败状态及小型元数据，对正文、字段和集合实施总预算并添加截断标记。日志证据显示重复大型正文是主要体积来源。

## 当前结论

已完成。工具结果递归投影共享约 6 KiB 预算，先保留小型元数据，敏感字段丢弃，长文本截短并标记；字段数与数组项受限。回放保留工具状态/退出信息，原生 session、实时聊天与执行不变。本机日志现有 631 条工具完成事件模拟投影由约 4.55 MB 降至约 2.24 MB（减少 51%），单条最大由约 156.7 KB 降至约 6.4 KB。此为只读日志上的投影对比，不修改原始文件。
