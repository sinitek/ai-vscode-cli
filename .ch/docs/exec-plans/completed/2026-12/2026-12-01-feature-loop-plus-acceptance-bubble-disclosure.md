# Loop+ 验收通过气泡默认折叠

- 日期：2026-12-01
- 类型：feature
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-01-feature-loop-plus-acceptance-bubble-time.md`（同一验收气泡的时间和标题显示）
- 状态：completed
- 负责人：Codex
- owner：
- claimed_at：
- claim_ttl：
- handoff_to：

## 背景

Loop+ 群聊验收结果含有多行审查明细。用户希望通过验收的气泡默认简洁显示通过项和子任务名称，需要时再展开完整报告。

## 目标

整体验收通过的 Loop+ 验收气泡默认折叠，显示哪些子任务验收通过；点击或键盘激活后展开完整气泡，再次激活收起。失败验收保持原来的完整展开内容。

## 范围

- 在气泡摘要中展示通过状态及通过的子任务名称。
- 仅对明确整体通过且有可显示子任务标题的 Loop+ 反馈折叠。
- 增量内容刷新保留用户展开状态，成员定位能够展开目标气泡。
- 更新功能清单、气泡设计说明和回归测试。

## 非目标

- 不改验收判定、群聊 transcript、调度状态或经典 Loop 气泡。
- 不折叠失败、部分撤销或结果不明确的气泡。

## 验收标准

- [x] 通过气泡初次显示时折叠，摘要列出通过的子任务。
- [x] 点击或键盘激活可展开和再次收起；内容补丁保留现有状态。
- [x] 失败及结果不明确的气泡仍完整展示，经典 Loop 不受影响。
- [x] 侧栏成员定位能展开对应的验收气泡。

## 影响面

- 代码目录：`src/webview/loopGroupChatPanel.ts`、`src/webview/loopGroupChatPanelStyles.ts`、`src/test/loop/loopGroupChatAcceptance.test.ts`、`scripts/loop_plus_acceptance_navigation_smoke.cjs`
- 文档目录：`.ch/docs/product-specs/FEATURE_INVENTORY.md`、`.ch/docs/design-docs/loop-group-chat-bubble-limit.md`
- 配置与脚本：无

## 风险与缓解

- 风险：窄屏摘要挤压、内容补丁重建 DOM 后丢失展开状态，或侧栏定位聚焦隐藏的锚点。
- 缓解：使用原生 `details/summary` 键盘交互，保留补丁前状态；以 280px 和 1080px Chromium 视口及成员跳转检查实际页面。

## 验证计划

- 最小相关验证：`npm run build` 和验收气泡定向单测。
- 单元自测命令：`node --test --test-reporter=dot dist/test/loop/loopPlusRepairAnalysis.test.js dist/test/loop/loopplusdecisionhelper.test.js dist/test/loop/loopGroupChatAcceptance.test.js dist/test/extensionHost/loopPlusPromptBuilders.test.js dist/test/extensionHost/loopPlusOrchestration.test.js`
- 扩展验证：`LOOP_PLUS_UI_EVIDENCE=.tmp/loop-plus-acceptance-collapse-final node scripts/loop_plus_acceptance_navigation_smoke.cjs`

## 测试与清单同步

- 单元测试新增/更新：`loopGroupChatAcceptance.test.ts` 覆盖通过折叠、失败/不明确结果和补丁；浏览器 smoke 覆盖点击展开收起及成员定位。
- 单元自测结果：五个定向测试文件通过。
- 失败处理记录：首次浏览器 smoke 缺少隔离 Playwright 模块及 Chromium，按本地 smoke 约定安装于 `/tmp/zq-playwright-smoke` 与 Playwright 用户缓存后重跑通过，未修改项目依赖。
- 功能清单：已在 `FEATURE_INVENTORY.md` 的“Loop+ 成员验收气泡定位”记录摘要、展开、刷新状态和定位行为。
- 相关文档同步：`.ch/docs/design-docs/loop-group-chat-bubble-limit.md` 已记录默认折叠和通过条件。

## 任务列表

- [x] 核对验收摘要与折叠条件
- [x] 核对刷新、键盘和成员定位路径
- [x] 构建、定向测试和 Chromium 冒烟验证

## 决策记录

- 2026-12-01：只有明确的整体通过结果及可识别的子任务标题才折叠，避免通过状态不完整时隐藏验收细节。

## 当前结论

气泡交互已由单测和本机 Chromium 合成 VS Code Webview 验证。280px 和 1080px 视口下四次成员定位通过，浏览器错误为零。截图及结果保存在 `.tmp/loop-plus-acceptance-collapse-final/`。
