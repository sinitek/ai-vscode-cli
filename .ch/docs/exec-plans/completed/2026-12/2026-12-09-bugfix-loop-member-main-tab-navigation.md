# Loop 与 Loop+ 主任务成员跳转到对话 Tab

- 日期：2026-12-09
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-09
- claim_ttl：本轮任务
- handoff_to：

## 背景

Loop/Loop+ 群聊成员面板已经支持在部分状态点击子任务跳转到对话 Tab，主任务成员没有相同入口。主任务 Tab 由任务生命周期保证长期存在，关闭后也需要按任务记录恢复。

## 目标

主任务成员行在各任务状态下可点击，切换到对应主任务 Tab。Tab 已关闭时按任务记录重建，再切换可见 Tab。

## 范围

- Loop/Loop+ 群聊主任务成员行及消息协议。
- 群聊宿主处理主任务 Tab 定位、恢复和切换。
- 相关回归测试、功能清单。

## 非目标

- 不改变任务调度、状态机或普通会话 Tab 的关闭策略。

## 验收标准

- [x] 主任务成员行生成可访问的跳转入口。
- [x] 运行中、等待、暂停、停止和完成任务均可跳转。
- [x] 主任务 Tab 关闭时按现有任务会话恢复逻辑重建并跳转。
- [x] 失效任务或无法恢复时给出稳定提示，不启动新任务。

## 影响面

- 代码目录：`src/webview/loopGroupChatPanel.ts`、`src/webview/loopGroupChatPanelTypes.ts`、`src/extensionHost/loopGroupChatPanelCoordinator.ts`
- 文档目录：`.ch/docs/product-specs/FEATURE_INVENTORY.md`
- 验证脚本：`scripts/loop_plus_continue_refresh_smoke.cjs` 增加主任务成员点击与键盘回归。

## 风险与缓解

- 风险：主任务恢复入口可能误匹配其它任务的会话。
- 缓解：复用 `resolveMainPromptTarget(task, { createIfMissing: true })` 的任务、工作区和消息绑定校验。

## 验证计划

- 最小相关验证：面板 HTML/协议单测和宿主协调器单测。
- 单元自测命令：`npm run build`，相关 `node --test`。
- 扩展验证：必要时运行 Loop+ 群聊 Chromium smoke。

## 测试与清单同步

- 单元测试新增/更新：主任务成员 HTML、主任务 Tab 跳转和恢复。
- 单元自测结果：最终当前工作区构建成功，7 个相关测试文件共 337 项通过，失败/取消/跳过均为 0。
- 失败处理记录：首次浏览器检查遇到临时 Playwright 路径失效，改用当前机器现存安装后通过。首轮截图缺少 VS Code 主题变量，在浏览器夹具补入标准主题变量后复核通过。Impeccable 检测器指出已有引用样式 3px 左边框，定位于未修改的主题样式文件。
- 功能清单：已同步主任务成员全状态跳转及显式点击可恢复关闭 Tab 的行为。
- 相关文档同步：更新 `loop-group-chat-state-boundaries.md` 与现有 ontology 成员跳转规则，ontology validate 和 9 项脚本测试通过。

## 任务列表

- [x] 核对现有主任务定位和成员渲染。
- [x] 增加主任务消息协议、宿主处理与恢复。
- [x] 补回归测试并验证构建。
- [x] 同步功能清单并归档计划。

## 决策记录

- 2026-12-09：复用现有 `resolveMainPromptTarget`，允许显式成员点击创建缺失主任务 Tab。

## 当前结论

主任务成员始终使用原生按钮，通过 `openMainConversation` 消息读取当前面板绑定任务，显式调用既有主任务定位/恢复逻辑并切换对话。相关回归涵盖全状态呈现、原会话恢复、复用已有 Tab、关闭后重开、缺失任务及打开失败重试。


## 最终验证记录

- `npm run build` 通过，最终日志为 `~/work/tmp/20261209/loop-member-final-build.log`。
- `node --test dist/test/loop/loopGroupChatPanel.test.js dist/test/loop/loopGroupChatCoordinator.test.js dist/test/loop/loopPlusGroupChatPanel.test.js dist/test/extensionHost/loopMainDecisionParsing.test.js dist/test/session/loopPlusSessionTabs.test.js dist/test/extensionHost/loopSubtaskTabs.test.js dist/test/loop/loopGroupChatAcceptance.test.js`，337/337 通过。日志为 `~/work/tmp/20261209/loop-member-final-unit.log`。
- `PLAYWRIGHT_MODULE=/Users/fangjiawei/work/tmp/20261209/start-test-isolation/snapshot/apps/frontend/node_modules/playwright CHROMIUM_PATH=/Users/fangjiawei/Library/Caches/ms-playwright/chromium-1194/chrome-mac/Chromium.app/Contents/MacOS/Chromium LOOP_MEMBER_NAVIGATION_EVIDENCE_DIR=/Users/fangjiawei/work/tmp/20261209/loop-member-screenshots node --test --test-name-pattern='main member opens its task tab' scripts/loop_plus_continue_refresh_smoke.cjs`，4/4 通过，覆盖 Loop、Loop+、260px/1280px、多状态刷新、鼠标、Enter、窄屏抽屉收起和页面横向溢出检查。设置 `PLAYWRIGHT_MODULE=/Users/fangjiawei/work/tmp/20261209/start-test-isolation/snapshot/apps/frontend/node_modules/playwright`、`CHROMIUM_PATH=/Users/fangjiawei/Library/Caches/ms-playwright/chromium-1194/chrome-mac/Chromium.app/Contents/MacOS/Chromium`、`LOOP_MEMBER_NAVIGATION_EVIDENCE_DIR=/Users/fangjiawei/work/tmp/20261209/loop-member-screenshots`。日志为 `~/work/tmp/20261209/loop-member-final-browser.log`，已复核四张截图。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过，`python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'`，9/9 通过。
- 本次变更文件的 `npm run validate:whitespace -- --files ...` 与 `git diff --check` 通过。
- 浏览器使用真实生成 HTML 和模拟 VS Code 消息桥。宿主恢复原会话由 runtime 单测验证。真实 Extension Development Host、已安装扩展、Windows/Linux 原生及全仓单测待独立验证。
- 使用独立 worktree 进行开发和初验后合回当前工作区，保留当前工作区原有 Loop+ 决策策略修改。当前源码最终构建及相关回归均已重跑。

## 记忆收尾判断

当前变更的稳定行为已进入功能清单、设计文档和 ontology。执行证据保存在本计划，热区记忆无需增加重复记录。
