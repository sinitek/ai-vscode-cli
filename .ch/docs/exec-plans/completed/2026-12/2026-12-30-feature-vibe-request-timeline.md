# Vibe 委派请求与执行时间线

- 日期：2026-12-30
- 类型：feature
- 关联计划：[Grok 委派回执修复](2026-12-30-bugfix-vibe-grok-route.md)。同一比较任务中，界面与编排依赖各子项回报真实状态。
- 状态：completed
- 负责人：Codex

## 背景

普通 Vibe 在混合消息中显示协议原文，提案固定挂在用户消息下，明确的只读委派也要二次确认。

## 目标

按出现顺序阅读委派和进度。明确的只读委派一次发送即可执行。子任务成功时自动关闭标签。

## 范围

普通 Vibe 的消息渲染、提案归属、授权与子 Tab 生命周期。

## 非目标

不修改 Loop、Loop+ 的执行规则，不发布插件。

## 验收标准

- [x] 正文、多帧和流式片段按序呈现，提案在请求下方。
- [x] 明确只读任务自动执行，写目录及普通对话边界不变。
- [x] 成功后关闭所属子 Tab 并保留父卡，失败和停止保留现场。

## 影响面

Webview、父轮宿主、运行时及对应测试和文档。

## 风险与缓解

显示解析和执行校验独立。模型协议字段、旧会话和引文不能替用户授予执行权限。

## 验证计划

构建后运行宿主与页面定向回归，用 Chromium 验证混合消息与顺序，用一轮两项目标验证结果保留和关闭归属。

## 测试与清单同步

更新功能清单、运行时设计、交互说明、业务本体与排障指南。未改动自动记忆日志。

- 运行 `npm run build` 及下列定向回归，606 项通过，零失败、零跳过。环境使用本机 Chromium、Playwright、Grok 和专用的 VIBE_SMOKE_TEST_TMP_ROOT。
- 初次流式测试发现请求被指令组折叠。修正分组与流式重排，保留可见性断言。补齐 OpenCode 测试目录后 9 项通过。一次并发运行中 Chromium 启动未完成，清理该次测试进程后单独及限制并发复跑均通过。
- Chromium 在 320 和 640 像素宽度核对混合正文、模型、可展开共用提示词和结果位置，无横向溢出。验证历史、引用、同一气泡内多组 JSON 和不完整帧，未由显示触发调用。
- 宿主覆盖选项查询、完整分工、提前结束、错误帧丢弃、部分失败、关闭幂等和失败重试。没有重跑完整 VS Code 桌面、Windows 或 Linux。
- 本体 `--validate` 与 9 项本体测试通过。

```sh
node --test --test-concurrency=2 --test-timeout=90000 dist/test/webview/{vibeDelegation*,clipagescriptruntimecoverage,cliPageStaticRenderCoverage,finalAnswerPolicy}.test.js dist/test/{vibeDelegation*,extensionHost/{vibeDelegation*,loopPlusReviewProvider,loopPlusGrokReviewTransport}}.test.js scripts/vibe_cli_delegation_smoke{,_opencode_http}.test.cjs
```

## 任务列表

- [x] 还原委派时间线
- [x] 实施并验证
- [x] 同步文档及本体

## 决策记录

只读执行由宿主按当轮用户输入决定。历史气泡仅供查看。按用户追加要求，成功时沿现有绑定检查关闭子 Tab。

## 当前结论

明确的只读委派可直接执行，要求确认或写入时保留提案。状态卡跟随本轮请求，成功自动关闭子 Tab，失败或中止保留已有会话。
