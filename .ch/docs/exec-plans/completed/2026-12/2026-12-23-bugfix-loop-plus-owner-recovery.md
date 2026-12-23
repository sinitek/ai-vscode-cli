# Loop+ 群聊继续和补充唤醒复用宿主恢复

- 日期：2026-12-23
- 类型：bugfix
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-23-bugfix-classic-loop-owner-exit-wait.md` 提供退出等待与身份复核
- 状态：completed
- 负责人：Codex

## 背景与目标

重启后 Loop+ 残留的执行权会挡住群聊续跑。持久化子任务仍显示运行中时，入口也可能被隐藏。两类任务应共享显式恢复流程。

## 范围、验收与风险

群聊继续及已保存补充触发的唤醒核实原任务、活动调用与原宿主。执行权释放后在原请求内恢复一次，保留 Loop+ 调度器、原 attempt 与消息队列。活动执行、身份变化及等待超时不得越权启动。保留按模式区分的受限日志及重试入口。后台巡检、新建接续和模型切换保持原规则。可单独撤回 Loop+ 的入口接线。

## 验证与进度

已完成通用恢复入口、Loop+ 群聊门禁、补充唤醒和回归测试。验证包括 npm run build、408 项定向 Node 测试、Loop+ 与经典 Loop 隔离 Extension Host 强崩溃恢复、ontology 校验、9 项 Python ontology 测试和 git diff --check。

旧代码上三组新增用例复现入口隐藏、补充跳过核验和状态变化未检查。扩测时一项旧夹具固定等 350 毫秒，在并发运行时早于三次重试结束。改为等待编辑器关闭，保留五秒测试超时。以下命令最终通过。

```sh
npm run build
node --test dist/test/loop/{loopGroupChatCoordinator,loopTaskIdentityLockRecovery}.test.js dist/test/extensionHost/{classicLoopOwnerRecovery,classicLoopStoppedNewSession,loopCrashRecovery,loopPlusRuntimeIntegration,loopPlusHandoffContracts,loopPlusUserMessages,loopPlusInterruptedSubtaskResume}.test.js
node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=group-continue-crash --scenario=classic-group-continue-crash-auto-restore
```

macOS arm64 的 VS Code 1.151.0 使用隔离 HOME 和本地 DSH 替身。经典 Loop 自动恢复群聊，Loop+ 按任务 ID 重开群聊。两者均在原会话续跑一次，重复点击未增加调用，Webview 无错误，末轮宿主正常退出。残留宿主延迟释放与取消由单测覆盖。未调用真实模型，未在 Windows 或 Linux 原生运行。
