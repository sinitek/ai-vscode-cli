# Loop 与 Loop+ 群聊主任务阶段

- 日期：2026-12-15
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景与目标

群聊主要依赖主标签忙碌信号，用户难以区分拆解和后续决策。主任务成员和任务状态行应优先展示可确认的当前阶段。

## 范围与非目标

从两种编排的当前调用获取只读阶段，在群聊展示。保留调度、持久化、成员计数、操作权限及已有验收和终态语义。

## 验收标准

- [x] 首轮拆解、后续决策和已有明确阶段均可区分，缺少证据时保留兜底。
- [x] 初次渲染与刷新一致，调用结束后清除阶段，不干扰子任务和汇总。

## 影响面与风险

涉及 `src/extensionHost/`、`src/extension.ts`、群聊投影及 Webview。仅按任务和当前主调用读取阶段，避免将排队或旧调用识别为新的决策。

## 验证计划

执行 `npm run build` 和 `node --test dist/test/loop/loopGroupChatPanel*.test.js dist/test/loop/loopPlusGroupChatPanel.test.js`，补充编排及浏览器验证。

## 测试与清单同步

- `npm run build` 通过。`node --test dist/test/loop/loopGroupChatPanel*.test.js dist/test/loop/loopPlusGroupChatPanel.test.js dist/test/extensionHost/loopMainDecisionParsing.test.js dist/test/extensionHost/loopPlusOrchestration.test.js dist/test/loop/loopGroupChatCoordinator.test.js` 共 691 项，通过 690 项，新增主调用生命周期、活动优先级及渲染回归均通过。
- 单独复跑「缺少主会话时拒绝重复候选、子任务记录和子任务消息」仍失败。工作区已有的恢复测试预先加入验收标签，在拒绝恢复后断言标签总数为零，实际为一。本次保留原夹具及恢复逻辑。
- Chromium 使用编译后的 Webview 和模拟任务，在 260px 与 1280px 验证两种模式的拆解、决策、汇报、补充、收尾及兜底，状态行和成员行一致，计数稳定且无横向溢出。`node --test --test-name-pattern='main member' scripts/loop_plus_continue_refresh_smoke.cjs` 的四项鼠标和键盘入口检查通过。未连接真实 CLI。
- 功能清单、群聊状态边界和 ontology 已同步。`search_ontology.py --validate`、9 项 ontology 单测与 `git diff --check` 均通过。

## 任务列表

- [x] 核对当前调用、任务状态及群聊展示入口
- [x] 接入主任务阶段
- [x] 完成验证和文档同步

## 决策记录

- 2026-12-15：将细分活动作为临时展示信息，汇总和思考气泡仍使用现有成员状态。

## 当前结论

两种模式已接入只读活动信号，阶段显示与窄屏验证完成。未修改任务存储、调度状态或操作权限。
