# 经典 Loop 群聊任务状态面板

- 日期：2026-12-05
- 类型：feature
- 状态：completed
- 负责人：Codex
- 关联计划：无；保留工作区其它任务的已有改动。

## 背景与目标

经典 Loop 群聊的侧栏已有 taskPanelSlot，但 renderTaskPanel 只返回 Loop+ 面板，经典模式为空。本次在左上角补齐任务状态，与 Loop+ 保持视觉一致，按经典 Loop 的真实状态展示。

## 范围与非目标

复用侧栏卡片、状态标签、成员去重与增量补丁。显示任务当前状态及成员最新状态汇总，包含主任务。默认五类子任务状态；中断、待复核、失败、停止按实际出现补充。不增加验收、并行验收或调度流程，不查阅用户运行数据，不发布扩展。

## 验收标准

- [x] 经典 Loop 左上角有“任务状态”，位于成员列表之前。
- [x] 首次与增量渲染一致，重复成员取最新状态，不把主任务等待等同正在生成。
- [x] 覆盖空任务、失败/停止/中断及完成，不出现验收功能。
- [x] 保留 Loop+ 原有面板行为、主题变量及窄屏抽屉行为。

## 影响面与风险

- 实现：src/webview/loopGroupChatPanel.ts。
- 测试：src/test/loop/loopGroupChatPanel.test.ts 与定向 Chromium 验证。
- 文档：FEATURE_INVENTORY.md、loop-group-chat-state-boundaries.md、运行时 ontology。
- 风险：跨轮历史重复计数、主子任务状态类型不同；直接使用成员列表同一份去重结果并覆盖异常状态。

## 验证计划

- npm run build
- node --test dist/test/loop/loopGroupChatPanel.test.js dist/test/loop/loopPlusGroupChatPanel.test.js dist/test/loop/loopGroupChatPanelState.test.js
- 实际生成 HTML 的 headless Chromium 宽窄屏、增量状态切换、抽屉、溢出及浏览器错误检查，产物放 .tmp/。
- ontology 校验、相关文档结构与 diff 校验。

## 任务列表

- [x] 规则、ontology、bounded recall 与 CodeGraph 定位。
- [x] 实现与回归测试。
- [x] 验证、文档同步及归档。

## 测试与清单同步

已通过 `npm run build`；定向 `node --test --test-reporter=dot dist/test/loop/loopGroupChatPanel.test.js dist/test/loop/loopPlusGroupChatPanel.test.js dist/test/loop/loopGroupChatPanelState.test.js`；ontology 校验、空白校验、Impeccable detector 均通过。Chromium 实际 Webview HTML 验证 1280px 与 420px 的状态面板、增量切换、抽屉、无横向溢出和浏览器错误均通过。测试使用合成任务和模拟 VS Code 桥，不等同已安装扩展实测；未运行真实 CLI 或完整宿主回归。

## 决策记录

- 2026-12-05：沿用现有界面体系和成员去重结果；经典 Loop 不展示 Loop+ 验收状态。

## 当前结论

已完成实现。经典 Loop 侧栏 task panel 取状态面板和 roster 的同一份最新成员去重结果，Loop+ 路径保持不变；相关功能清单、状态边界设计和 ontology 已同步。
