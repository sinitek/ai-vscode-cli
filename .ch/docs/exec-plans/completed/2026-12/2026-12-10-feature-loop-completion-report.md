# Loop / Loop+ 完成报告查看入口

- 日期：2026-12-10
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-10
- claim_ttl：本轮任务结束
- handoff_to：无

## 背景

Loop 与 Loop+ 任务完成后，群聊顶部不再显示运行操作按钮。最终结论和完成摘要已经由任务记录生成并追加到群聊收束内容，用户需要一个完成态入口查看这份报告。

当前工作区在 `src/webview/loopGroupChatPanel.ts`、`src/webview/loopGroupChatPanelStyles.ts` 和 `src/test/loop/loopGroupChatPanel.test.ts` 有未提交的补充需求历史修改。本计划要求在这些现有修改上增量实现并保留其行为。

## 目标

为已完成的 Loop / Loop+ 任务提供“查看完成报告”按钮，打开可访问的弹窗并使用现有群聊 Markdown 渲染器展示该任务最终结论和完成摘要。

## 范围

- 将已完成任务的完成结论 Markdown 投影到群聊面板状态。
- 在完成态顶部操作区显示查看按钮，点击后打开报告弹窗。
- 初始渲染和内容补丁均更新报告内容，并复用群聊 Markdown 渲染器。
- 增加面板测试并更新功能清单。

## 验收标准

- [x] Loop 和 Loop+ 仅在任务状态为 `completed` 时显示“查看完成报告”。
- [x] 点击按钮打开弹窗，使用现有 Markdown 渲染报告，支持 Escape、点击遮罩和关闭按钮。
- [x] 内容刷新后，按钮和报告正文与任务状态、最终结论同步。
- [x] 报告正文按 HTML 属性规则转义，群聊补充需求历史回归通过。
- [x] 功能清单记录该用户可见能力。

## 影响面

- 代码目录：`src/loopGroupChatPanelState.ts`、`src/webview/loopGroupChatPanelTypes.ts`、`src/webview/loopGroupChatPanel.ts`、`src/webview/loopGroupChatPanelStyles.ts`、`src/test/loop/loopGroupChatPanel.test.ts`、`src/test/loop/loopGroupChatPanelState.test.ts`。
- 文档目录：功能清单、群聊状态边界设计、运行时本体及本计划。
- 配置与脚本：无。

## 风险与缓解

- 风险：任务完成状态和报告内容经面板内容补丁更新，初次加载可用但后续补丁遗漏会导致弹窗展示旧内容。
- 缓解：初始 HTML 与内容补丁共用报告 HTML 生成路径，并分别测试。
- 风险：最终结论包含 Markdown 或 HTML 特殊字符。
- 缓解：复用已有 Markdown source 属性约定并安全转义，使用项目既有渲染器。

## 验证计划

- `npm run build` 通过。
- `node --test dist/test/loop/loopGroupChatPanel.test.js dist/test/loop/loopGroupChatPanelState.test.js dist/test/loop/loopGroupChatCoordinator.test.js dist/test/loop/loopPlusGroupChatPanel.test.js dist/test/loop/loopPlusPanelState.test.js dist/test/webview/chatMarkdown.test.js`，295 项通过。
- macOS headless Chromium 使用真实生成的 Webview HTML、内容补丁与模拟 VS Code 消息桥。经典 Loop 与 Loop+ 均通过 280px 和 1080px 的报告打开、Markdown 标题/列表/表格、滚动、内容增量更新、三种关闭方式及焦点恢复检查。临时脚本和截图保存在 `~/work/tmp/20261210/loop-finish-report/`。
- `node scripts/loop_plus_acceptance_navigation_smoke.cjs` 通过两种模式、两种宽度的子任务折叠与 Loop+ 验收定位回归。
- `python3 -B .agents/skills/ontology/scripts/search_ontology.py --validate` 和 `python3 -B -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'` 通过，后者 9 项。
- 浏览器证据范围是 macOS 上生成的 Webview 和合成任务，实际 VS Code 扩展宿主、真实模型及其它操作系统未覆盖。

## 测试与清单同步

- 单元测试覆盖完成态按钮、报告内容转义、内容补丁和状态投影。
- 功能清单、群聊设计和现有 Markdown 本体规则已同步。
- 界面检测定位到既有的 Markdown 引用边线样式。本次新增样式沿用共享弹窗外壳。

## 任务列表

- [x] 核对已有完成结论生成器、群聊状态和 Markdown 渲染入口。
- [x] 实现完成态报告按钮、弹窗及动态内容更新。
- [x] 增加测试并更新功能清单。
- [x] 运行相关测试、构建和页面验证，归档计划。

## 决策记录

- 2026-12-10：复用 `buildLoopCompletedConclusionAndSummaryMarkdown` 作为报告内容来源，不新增持久化字段或完成状态规则。
- 2026-12-10：工作区已存在补充需求历史的未提交修改，本次保留并在同一面板实现上增量修改。

## 当前结论

完成报告从父任务记录投影，独立于群聊历史加载和气泡显示窗口。共享弹窗样式与群聊 Markdown 渲染的代码位置由 CodeGraph 定位，并核对当前工作区源码。功能规格和验证证据已记录，当前任务无需新增热区记忆条目。
