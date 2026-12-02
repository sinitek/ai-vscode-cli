# Loop+ 主任务标签的运行生命周期

- 日期：2026-11-28
- 类型：bugfix
- 状态：completed
- 负责人：Codex
- 关联计划：[后台主任务运行校准](2026-11-25-bugfix-loop-main-tab-running-state.md)

## 背景与范围

在隔离的 Webview 消息处理器中复现了后台主任务熄灭、激活刷新后恢复。宿主校准把仍有归属但暂时读不到记录的主任务列为停止。校准恢复父任务时又使用了单轮 CLI 的计时标记，之后一轮 `end` 就能清除它。前台停止按钮也会在标签仍显示运行时失效。

## 验收与验证计划

- 后台主任务在轮次交接和等待员工期间持续显示运行。激活前后标签与停止按钮一致。
- 记录读取短暂失败时依据宿主已有运行证据。确认完成、停止、失败后及时退出运行。
- 验证普通会话、空闲子任务、产研部归属及会话换绑，保留各自的运行和重试语义。
- 用 `npm run build`、运行状态及相邻单测和真实 Webview 的 Chromium 测试验证。使用隔离的消息和任务夹具。

## 进度

- [x] 复现后台校准、单轮收尾及点击刷新之间的差异。
- [x] 修正宿主投影与 Webview 消费路径，同步契约及相关规格。
- [x] 执行构建、回归和浏览器验证，记录结果。

## 修复与验证结果

- CodeGraph 定位到标签运行投影。直接读取宿主和 Webview 源码，并用原版消息处理器重放“后台校准 → 单轮结束 → 激活刷新”，确认标签依次显示运行、空闲、运行。
- 全量状态和后台校准复用主任务运行判定。活动普通 Loop+ 的工作区、标签、CLI 与会话绑定同时用于显示、关闭保护和停止路由。Webview 按标签、角色与任务 ID 接受校准，仅用实际 CLI 轮次更新计时。
- `npm run build` 通过。`node --test` 运行 `dist/test/session`、`dist/test/webview`、`dist/test/loop`、`dist/test/extensionHost` 中的 17 个相关测试文件，共 767 项，764 项通过。`loopPromptQueue.test.js` 的三个既有用例缺少 `isLoopMainTab` 模拟函数，在干净基线 `65b3eec9` 重现相同失败。与此次消息处理入口相关的测试夹具已同步。
- Chromium 加载本次构建的 Webview，依次验证后台轮次结束、读取空记录、活跃选择、空闲子任务、停止按钮、四种父任务终态及普通会话，浏览器错误为零。场景脚本为 `.tmp/loop-plus-main-tab-lifecycle.cjs`。
- `node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=group-continue-panel` 在隔离的 macOS VS Code 扩展宿主通过，使用本地模拟 CLI 实测停止和续跑，宿主退出码为 0。验证范围为该平台和模拟 CLI。
- 功能清单、运行时设计、排障手册与 ontology 已同步。`python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过。
