# 回放长期无消息时标记任务标签

- 日期：2026-12-19
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-19
- claim_ttl：本轮
- handoff_to：无

## 背景

AI 对话面板在回放消息等待 45 秒后显示“慢”，等待 180 秒后显示“极慢”。用户希望等待超过“慢”阈值 3 倍时，对应任务 tab 显示红框，并在收到下一条回放消息时清除。

## 目标

在回放停滞 135 秒后，为对应任务 tab 显示现有主题语义红框；收到下一条非空回放记录后清除。前后台 tab 独立跟踪。

## 范围

- 扩展 Webview 每 tab 回放状态、阈值计时和标签渲染。
- 复用现有 `.errored` 红框主题样式。
- 补充回归测试并同步产品功能清单。

## 非目标

- 不改变“慢”和“极慢”文字及阈值。
- 不把回放停滞记作任务错误或改变真实运行态。

## 验收标准

- [x] 等待超过 135 秒后对应运行 tab 显示红框，未超时不显示。
- [x] 下条非空回放记录到达时立即清除，前后台 tab 互不影响。
- [x] 运行结束/重置、既有错误/完成状态和非回放状态不发生回归。

## 影响面

- 代码目录：`src/webview/viewContentScript/`
- 测试目录：`src/test/webview/`
- 文档目录：`.ch/docs/product-specs/FEATURE_INVENTORY.md`

## 风险与缓解

- 风险：只轮询活动 tab 会漏掉后台任务的停滞状态。
- 缓解：定时检查全部运行中的会话 tab，并用每 tab 运行时状态独立记录。

## 验证计划

- 最小相关验证：`node --test dist/test/webview/clipagescriptruntimecoverage.test.js`，228 项通过。
- 单元自测命令：`npm run build`，通过。
- 扩展验证：`npm run validate:whitespace`、`git diff --check` 和 ontology `--validate` 均通过。

## 测试与清单同步

- 单元测试新增/更新：覆盖阈值前后、非回放 activity 不重置阈值、下一条回放记录清除、后台 tab 独立状态。
- 单元自测结果：构建通过；定向 Webview 测试 228/228 通过。
- 失败处理记录：修正测试间隔阈值的时间余量和 timer 筛选；保留 Loop 主任务原有“不显示慢提示”的边界。
- 功能清单：已同步 `.ch/docs/product-specs/FEATURE_INVENTORY.md`。
- 相关文档同步：已同步 ontology `plugin.chat_panel` 概念及来源引用。

## 任务列表

- [x] 核对现有回放停滞阈值及红框状态样式。
- [x] 实现每 tab 停滞红框与收到回放记录后清除。
- [x] 更新回归测试、功能清单与 ontology。
- [x] 运行构建、相关测试、空白及 ontology 校验。

## 决策记录

- 2026-12-19：按现有“慢”阈值 45 秒的 3 倍计算红框触发阈值为 135 秒；沿用 `.errored` 主题红框表现，但使用独立运行时状态，避免将停滞误记为错误。

## 当前结论

回放停滞阈值为现有“慢”阈值的 3 倍，即 135 秒。每 tab 独立显示红框，并在下一条非空回放记录到达时清除；过滤的活动事件不重置回放时间。红框沿用主题错误色边框样式但不进入错误状态。Loop 主任务沿用原有不显示慢提示的范围。

验证：`npm run build` 通过；`node --test dist/test/webview/clipagescriptruntimecoverage.test.js` 228/228 通过；`npm run validate:whitespace`、`git diff --check` 和 `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过。
