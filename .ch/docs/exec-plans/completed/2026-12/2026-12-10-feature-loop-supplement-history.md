# Loop 补充需求历史

- 日期：2026-12-10
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景与目标

Loop 和 Loop+ 群聊的补充需求弹窗增加提交、历史两个标签，查看当前任务的补充需求。

## 范围与验收

- [x] 复用当前任务群聊转录，按最近提交在前展示完整补充需求和有效时间，覆盖旧记录、空记录、加载及读取失败状态。
- [x] 标签支持键盘操作，切换保留草稿，历史随局部刷新更新，保留提交和附件流程。
- [x] 更新功能清单及 ontology，补充单测和 Chromium 回归。

## 影响面与风险

群聊 Webview 复用已有转录解析，历史不受群聊气泡分页限制。用户既有群聊转录是历史来源。

## 验证结果

- `npm run build` 通过。期间共享工作区的并行 OpenCode 改动造成一次临时类型错误，完成后重跑通过。
- `node --test dist/test/loop/loopGroupChatPanel.test.js dist/test/loop/loopGroupChat.test.js dist/test/loop/loopPlusGroupChatPanel.test.js`，167 项通过。首次测试的独立执行夹具缺少新函数，更新夹具后重跑通过。
- `PLAYWRIGHT_MODULE=... LOOP_SUPPLEMENT_HISTORY_EVIDENCE_DIR=... node --test --test-name-pattern='supplement history tabs' scripts/loop_plus_continue_refresh_smoke.cjs`，Loop 和 Loop+ 在 260px、1280px 共 4 项通过，覆盖切换、草稿、刷新及提交，并检查截图。浏览器使用合成任务与 VS Code Webview API 替身。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过，ontology 单测 9 项通过。
- `git diff --check` 通过。未运行真实 VS Code 扩展宿主及 Windows/Linux 原生环境。
- Impeccable 检测报告一项已有的 Markdown 引用块左边框提示，位置不属于本次改动。

## 当前结论

功能、测试与事实来源同步完成。
