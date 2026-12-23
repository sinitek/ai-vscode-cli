# Webview 提交后保护当前草稿

- 日期：2026-12-22
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景与目标

运行冲突弹窗保存旧提交内容，后到的路径插入仍可能被成功入队清掉。普通发送、暂停和追加也各自判断何时清正文或标签。统一比较提交时的 Tab、会话、正文、文件与选区引用以及手动移除状态。

## 范围与验收

- Webview 直接发送、冲突入队、暂停就绪、追加成功和 Loop+ 验收确认清除对应草稿。
- 新输入、不同会话、引用变化、失败与取消保留当前输入。后台出队不清当前输入。
- 沿用既有各分支的提交内容、成功时机、宿主消息与队列结构。

## 影响面与风险

输入快照放在 Webview 的本地待确认和在途状态。回归覆盖异步路径插入、相同正文改变引用或会话、拒绝和重复回执。

## 验证与文档

执行构建、相关 Webview 单测和生成 Webview 的实际 Chromium 交互。同步功能清单、运行时设计和本体。

## 验证结果

- `npm run build` 通过。首次编译发现测试用了高于项目 ES 目标的数组 API，已改用既有写法。
- `node --test --test-reporter=spec dist/test/webview/{promptQueuePolicy,loopPlusAcceptancePlanDialog,loopPlusModeEntry,looppluswebviewintegration,clipagescriptruntimecoverage,cliPageStaticRenderCoverage}.test.js` 通过 308 项。已补齐抽取函数的测试夹具与实际运行状态信号。
- Chromium 141.0.7390.37 加载构建产物生成的完整 Webview，Playwright 驱动实际输入、点击、Enter 及关闭按钮，模拟宿主状态与回执。直接发送、冲突入队及后续出队、暂停、追加、Loop+ 取消及确认五组通过，无页面、控制台或网络错误。首轮 Escape 关闭等待超时，复验覆盖关闭按钮。VS Code 扩展宿主、真实 CLI 和其它操作系统未运行。
- 本体验证通过，ontology 单测 9 项通过，`git diff --check` 通过。

草稿清理使用本地状态，不扩展通信或落盘格式。功能清单、运行时设计及本体已同步。
