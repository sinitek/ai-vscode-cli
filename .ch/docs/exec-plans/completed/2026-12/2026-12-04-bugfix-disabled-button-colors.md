# Webview 禁用按钮配色

- 日期：2026-12-04
- 类型：bugfix
- 状态：completed
- 负责人：Codex

## 目标与范围

聊天、Loop 群聊和配置中心的按钮进入禁用或阻止重复提交的加载状态时，文字与底色均切换为随主题变化的中性色。保留现有操作条件、加载反馈和启用配色。

## 验收与风险

- 普通按钮、主操作、危险操作和图标入口共用禁用样式，悬停时继续显示中性色。
- 核对配置页 Ant Design 的内联和高优先级样式，以及使用 ARIA 的 SVG 按钮。
- Chromium 渲染 Dark Modern 和 Light Modern，检查文字对比度及继续执行按钮在提交前后、悬停和恢复可用后的实际样式。
- 运行 npm run build、相关 Webview 与配置单测和浏览器回归，随后同步功能清单。

## 验证与结论

- `npm run build`：通过。
- 定向 Webview / 配置单测：通过，318/318。命令为 `node --test dist/test/webview/cliPageStaticRenderCoverage.test.js dist/test/webview/clipagescriptruntimecoverage.test.js dist/test/webview/conversationTabClose.test.js dist/test/webview/tabRunStatus.test.js dist/test/config/cliPageConfigCoverage.test.js dist/test/config/configappcompactlayoutstyles.test.js`。
- Chromium Playwright：Dark Modern / Light Modern 下检查聊天发送图标、历史分页、群聊继续执行和配置导出禁用态，共 8 场景。禁用文字对比度为 6.06:1 / 5.27:1。继续执行与新建会话按钮提交等待时禁用，悬停颜色保持中性，完成事件后恢复主题强调色。另运行 `node --test --test-name-pattern='继续执行进入禁用|a resumable patch restores' scripts/loop_plus_continue_refresh_smoke.cjs`，2/2 通过。
- Impeccable detector：报告 `src/webview/loopGroupChatPanelStyles.ts:911` 的侧边强调边框提示。该处是其他群聊布局样式，未纳入禁用按钮配色范围。
- 功能清单：已新增“Webview 按钮禁用状态”。
- 通过 Light / Dark Modern 内置主题采集，不代表其他自定义主题或高对比主题的人工观测覆盖。系统高对比语义色仍优先作为禁用边框使用。

## 结果

聊天主面板、Loop 群聊和配置中心共用主题中性色禁用按钮样式。移除原有半透明、主题强调色及高优先级旧禁用覆盖。禁用但运行中的继续执行按钮仍显示加载指示。新建会话 SVG 按钮使用 `aria-disabled` 表达创建等待状态，等价保留重复创建门禁。
