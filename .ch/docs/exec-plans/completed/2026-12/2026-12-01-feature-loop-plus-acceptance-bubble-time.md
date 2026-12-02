# Loop+ 群聊验收气泡时间和标题

- 日期：2026-12-01
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 目标与范围

Loop+ 群聊的主任务验收气泡在标题栏右侧显示落盘时间，格式为 `yyyy-MM-dd HH:mm:ss`。正文子任务标题去掉 `子任务：` 前缀。

## 验收标准

- [x] 新反馈首次展示、增量刷新和重开页面使用同一时间，本地时区显示到秒。
- [x] 历史反馈缺少时间时标题栏仅显示发言者，单条和批量反馈正文显示完整的子任务标题，成员仍能定位到相应验收。

## 影响面与验证

- Loop+ 宿主在发送群聊反馈时写入时间注释。Webview 读取注释和显示标题，继续使用反馈原有的事件身份与结构标记。
- 功能清单和群聊气泡设计已记录时间来源、历史反馈和子任务标题显示。业务概念、权限和流程沿用现有定义，Ontology 校验通过。
- `npm run build` 通过。
- `node --test dist/test/loop/loopGroupChatAcceptance.test.js dist/test/loop/loopGroupChatPanel.test.js dist/test/loop/loopPlusGroupChatPanel.test.js dist/test/core/loopPlusAcceptancePlan.test.js dist/test/extensionHost/loopPlusOrchestration.test.js` 通过 432 项。以 `America/Los_Angeles` 时区独立运行时间显示用例也通过。
- `node scripts/loop_plus_acceptance_navigation_smoke.cjs` 使用本机 Chromium 和合成 VS Code Webview 夹具，280px 和 1080px 下验证日期、时间、正文和标题栏对齐，四次成员定位通过，浏览器错误为零。同步了脚本过期的附加审查表断言，当前反馈把基础与附加审查放在同一张表里。截图和报告在 `.tmp/loop-plus-acceptance-bubble-browser.YsRmmM/`。

## 任务列表

- [x] 定位验收气泡及时间来源
- [x] 调整标题栏和子任务文案
- [x] 验证群聊显示和构建
