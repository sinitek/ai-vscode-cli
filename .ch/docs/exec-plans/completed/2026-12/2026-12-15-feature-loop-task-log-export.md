# Loop / Loop+ 中止任务日志导出

- 日期：2026-12-15
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景与目标

用户需要从已中止的 Loop 或 Loop+ 群聊保存当前任务的诊断 ZIP，包含可用回放。

## 范围

群聊按钮、宿主任务校验与保存、任务日志归档、回放事件持久化和相关文档。沿用现有运行时、调度、历史留存和 VS Code 主题。

## 验收标准

- [x] 两种模式仅在已中止状态显示「导出日志」。支持键盘、窄屏、取消和失败后重试。
- [x] 宿主按群聊绑定核验任务。ZIP 包含该任务记录、沟通与群聊记录、可关联诊断和可用回放。混合日志按结构化身份与执行窗口过滤。
- [x] 新采集的回放可在记录进程退出后从存档导出。旧任务提供可关联的历史 CLI 日志，无可用回放时显示缺失说明。

## 影响面与风险

- 回放写入沿用日志分段和清理。保存采用同目录临时文件后原子落盘。
- 共享日志和历史复用会话可能夹有其它任务数据。归档输入拒绝跟随符号链接，日志关联只用可信日志封装字段。
- 在临时 worktree 保留共享工作区的既有代码改动，验证完成后仅应用本功能差异。

## 验证计划

- 编译与 Loop 群聊、协调器、日志归档定向单测。
- 使用实际生成群聊页面的本地 Chromium 夹具，覆盖 260px、1280px、两种模式和操作回执。
- 校验 ontology 与功能清单，检查 ZIP 内容及其它任务排除断言。

## 验证结果

- `npm run build` 成功。
- `node --test dist/test/loop/loopTaskLogExport.test.js dist/test/loop/loopGroupChatCoordinator.test.js dist/test/loop/loopGroupChatPanel.test.js dist/test/loop/loopGroupChatPanelState.test.js dist/test/loop/loopPlusGroupChatPanel.test.js dist/test/core/logger.test.js` 通过 288 项。初次运行识别到群聊 VM 夹具截取的脚本缺少新增按钮同步依赖，补齐夹具后通过。
- `node --test scripts/loop_plus_continue_refresh_smoke.cjs` 在 headless Chromium 通过 51 项。最终确认的四个导出用例覆盖 Loop 和 Loop+、260px 与 1280px、键盘触发、禁用、回执和状态变化。
- macOS VS Code 1.149.0 隔离 Extension Development Host 复用 `runGroupContinueHost`、本地 DSH 替身和 VS Code 简单保存框。运行任务时没有导出按钮。中止同一任务后完成取消、重选保存、解压核对任务文件和实际转发的回放事件。扩展及 Webview 无报错，进程自然退出 0 且已收尾。原生 GUI 验证覆盖 macOS Loop+。
- 本体结构校验和 9 项本体单测通过。功能清单与群聊状态边界已同步。

## 当前结论

代码和文档已合入当前工作区。历史回放范围取决于本地现有记录，后续 Loop 与 Loop+ 回放随日志留存策略保存。
