# Grok 主任务 Loop+ 并行验收

- 日期 2026-12-02
- 类型 bugfix
- 状态 completed
- 关联计划 `.ch/docs/exec-plans/completed/2026-11/2026-11-29-feature-loop-plus-clone-review.md` 定义共享验收协议。

## 背景与范围

修复前群聊、调度器、材料授权与实际 reviewer 启动仅接入 Codex。本机 Grok 1.0.97 有命令行分叉参数，ACP 的 session/fork 返回 -32601。已用真实 CLI 验证 --resume 与 --fork-session 产生继承父历史的独立 ID。宿主从隔离种子原生分叉，绑定原主任务路由并只转发本批冻结材料，最终裁决属于主任务。

## 验收与风险

验证 Grok 主任务的主 Tab、原生会话、配置、模型与思考档绑定，独立进程使用临时目录与纯文本权限。取消、回执错误、路由或材料变化按原批次回退。范围覆盖群聊已有能力标记、宿主与运行时适配器、协议和回归，保留普通主任务中断恢复的 CLI 边界。

## 实施与验证

- 群聊能力判断、批次准入、冻结材料、恢复和主审交接共用 Codex/Grok 能力判断。Grok 将主 Tab 绑定至实际 ACP 会话、模型路由、配置摘要和思考档。每个 reviewer 在隔离目录初始化种子，执行命令行原生分叉，验证继承的历史和新 ID 后领取冻结材料。
- 本机 Grok 1.0.97 的 ACP `session/fork` 返回 -32601。命令行分叉与父子 export 验证通过。主模型配置别名 `grok`、请求模型 `grok-4.7` 与供应商回报 `grok-4.7-build` 的对应关系由当前主会话的 ACP usage 核实。
- macOS 的 VS Code 1.144.0 隔离宿主从群聊点击「继续」恢复九项待审交付，面板显示「并行验收中 9」。三个原生 reviewer 每路审三项，真实供应商回执全部核验通过。主审收到原序九项记录并完成提交。该场景使用预置交付和固定主审答复。开发宿主验证记录在 `.tmp/grok-host-final/installed-continue.json` 和同目录日志，仓库源码被加载为开发扩展。另用真实 ACP 主模型产生响应后验证三个真实 reviewer，及最终构建的本地供应商恢复场景。
- 原生回归 `src/test/extensionHost/loopPlusGrokReviewTransport.test.ts` 在三个并行槽位均到达供应商后才释放回执，验证冻结输入、原序核验、配置与取消边界。三个协议分别校验请求模型、思考档及对工具回复和模型漂移的拒绝。
- `npm run build` 成功。运行 `node scripts/run_unit_tests.js` 并设置 `GROK_REVIEW_TEST_EXECUTABLE` 后，最终全量 5,573 项通过、14 项跳过、0 项失败。前一轮有一个 Codex 过期续跑候选的测试偶发失败，单独复测和最终全量均通过。定向运行 53 项通过，群聊 Chromium 回归 16 项通过，ontology 校验及其 9 项单测通过。
- 本机实测平台为 macOS。用户已安装的扩展未更新，未执行发布脚本。
