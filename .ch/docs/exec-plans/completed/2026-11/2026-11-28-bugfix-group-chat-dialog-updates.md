# 群聊更新保留正在编辑的弹窗

- 日期：2026-11-28
- 类型：bugfix
- 状态：completed
- 负责人：Codex

## 目标与验收

同一群聊收到新消息或进度时，后台内容及时更新，正在编辑的弹窗保留原控件、草稿、选区和焦点。用户提交或关闭后能继续处理最新的有效澄清。覆盖 Loop、Loop+ 及复用同一页面的部门群聊。

## 范围与风险

沿用现有宿主内容补丁，核对弹窗入口、模型选择和澄清表单的 DOM 生命周期。保留任务身份、提交校验、过期澄清撤销及模型配置变动的处理。

## 任务与验证

- [x] 在 Chromium 中复现新澄清遮住补充需求、进度更新打断按钮点击、消息更新重建模型选择框。
- [x] 独立更新进度，沿用原输入控件，待当前弹窗关闭后再挂载仍有效的澄清。页面可见时继续接收定时更新，同一条澄清保持原表单。
- [x] 同步功能清单、群聊 Webview 踩坑条目和主任务澄清本体规则。

## 验证结果

- `npm run build` 通过。串行运行 `dist/test/loop/` 的 `loopGroupChatPanel`、`loopGroupChatCoordinator`、`departmentGroupChatPanel`、`departmentGroupChatHost`、`loopPlusGroupChatPanel`、`loopModelSwitch`，以及 `dist/test/webview/` 的 `humanInteractionOtherChoice`、`cliPageStaticRenderCoverage`，共 306 项通过。部门额度回执的单个时序断言曾在并发验证时失败，串行复核通过。
- `node --test scripts/loop_plus_continue_refresh_smoke.cjs` 在 headless Chromium 中 11/11 通过。检查了后台消息、实际 5 秒定时请求、输入节点身份、点击命中、焦点、选区、提交次数，以及有效、替换和过期的澄清。部门嵌套群聊的 `DEPARTMENT_UI_FOCUS_LIFECYCLE_ONLY=1` 浏览器场景也通过。
- macOS 隔离 VS Code 1.144.0 加载当前构建，从正常入口打开合成 Loop+ 群聊。在补充需求中编辑多行并反向选中文字，向夹具的沟通记录追加一条消息。最终观察到两次宿主补丁，新消息出现在时间线，原输入节点仍可点击并持有焦点，文本及选区均保留。宿主自然退出，隔离目录已清理。该专项采用 `scripts/fixtures/loop_plus_group_continue_ui.cjs` 的启动与清理流程，在原始窗口尺寸核验。标准续跑脚本的额外窄屏步骤在本机遇到不支持的 `Browser.getWindowForTarget`。
- 额外运行 `loopPlusAcceptancePlanDialog.test.js` 有 24/26 通过。两个主面板发送提示词的 VM 夹具缺少 `isLoopMainTab`。在独立编译的基线 `65b3eec9` 上重现同样两处异常。
- Ontology 校验、对应 9 项 Python 单测及本次差异空白检查通过。
