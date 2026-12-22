# Harness 骨架缺项时首次点击补齐

- 日期：2026-12-22
- 类型：bugfix
- 状态：completed
- 负责人：Codex

## 目标与范围

工作区已保存记忆偏好且实际骨架缺项时，首次点击 Harness 复选框即请求补齐确认。覆盖 Webview 显示和派发、宿主取消及确认保存、功能清单与 ontology。

## 验收与验证

- [x] 面板回归复现旧路径发送关闭偏好的消息，并验证新路径首次点击发送初始化请求。
- [x] 宿主和处理器回归覆盖取消后保存偏好、补齐缺失文件及自定义根规则保护。
- [x] TypeScript 构建、相关 Node 测试与 ontology 校验通过。
- [x] 隔离的 macOS Extension Development Host 验证真实弹窗、取消和补齐。
- 合并和清理结果记录在本轮子任务沟通文件。

## 影响与风险

复选框根据磁盘完整性显示，宿主确认完成后刷新。测试保留已有面板字段与旧消息契约，核对完整骨架显示为勾选且禁用。

## 验证结果

- `npm run build` 成功。旧实现上的新增面板回归捕获到 `updateSetting(workspaceMemoryEnabled=false)`，修复后首次点击发送初始化请求。
- `node --test dist/test/webview/{clipagescriptruntimecoverage,cliPageStaticRenderCoverage}.test.js dist/test/{extensionHost,shared}/workspaceHarnessInitialization.test.js dist/test/session/sessionMessageHandlersCoreCoverage.test.js dist/test/extensionHost/architectureInitialization.test.js` 通过 319 项。覆盖空 `.ch`、自定义根规则及补齐前后的 UI 和宿主行为。
- ontology `--validate`、9 项 ontology Python 测试和 Git 差异空白检查通过。
- macOS 15.6.1 / VS Code 1.151.0 隔离开发宿主通过。已安装骨架移除 `.ch/docs/README.md` 并保留工作区偏好后，首次点击显示确认，取消保留原偏好及规则。再次点击确认恢复文件内容并显示勾选及禁用。宿主退出 0，启动的进程组已排空。真实运行范围为 macOS 开发宿主，Windows、Linux 和全量单测未运行。
