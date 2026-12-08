# 经典 Loop 群聊重启恢复与原面板续跑

- 日期：2026-12-08
- 类型：bugfix
- 状态：completed
- 负责人：Codex
- 关联计划：无；保留工作区已有 Loop+ 重构改动

## 背景与目标

经典 Loop 中断并重启 VS Code 后，原群聊继续执行无响应，而主任务 Tab 打开的群聊可用。以经典 Loop 为主要验收对象，同时检查 Loop+ 共用路径。原群聊须恢复消息处理与任务定位；点击主任务 Tab 应激活或刷新原群聊。

## 范围与非目标

检查群聊 serializer、面板注册、持久绑定、任务权威读取及继续回执。不改变调度协议、模型策略或任务存储格式，不修改用户运行数据，不发布插件。

## 验收标准

- [x] 经典 Loop 冷启动从原群聊绑定定位任务并续跑，无需先点击主任务 Tab。
- [x] Loop+ 共用路径具有相同的恢复与回执保障。
- [x] 主任务 Tab 与 serializer 并发时保留原群聊并移除临时重复面板。
- [x] 权威记录不可读时可见反馈并结算继续请求，恢复后原面板可重试。
- [x] 定向回归、build 与最小本机 Webview/Extension Host 验证完成。

## 根因与影响面

- `extension.ts` 群聊端口丢弃持久化 binding，只用按 ID 的发现查询；冷启动已知物理来源未传入权威读取。
- `loopGroupChatPanelCoordinator.ts` 的消息入口在任务不可读时静默返回，绕过继续请求 finally 回执。
- serializer 迟于主任务打开群聊时，`present` 关闭恢复的原生面板，保留后来新建面板。
- 旧协调器上的回归复现两种模式关闭恢复面板，以及权威记录不可读时无警告/回执。测试执行当前 `extension.ts` 组合根闭包，覆盖已知来源传递、缓存恢复与跨工作区/任务拒绝。

## 风险与缓解

原面板接管必须释放旧 loading 等待，并使旧面板消息和未完成异步结果失效。已保存快照仅供展示，续跑仍须通过权威身份门禁。跨平台复用 VS Code API 与已有路径构建函数。

## 验证计划

- 构建：`npm run build`。
- 单元：群聊 coordinator/panel、经典恢复、Loop+ 恢复、存储身份相关定向测试。
- 浏览器/真实宿主：复用既有隔离恢复烟测；所有临时目录与证据位于 `~/work/tmp/20261208/loop-group-recovery/`。
- 同步功能清单、崩溃恢复设计及 ontology；按 MEMORY 规则决定 runbook 更新。

## 任务列表

- [x] 读取规则、ontology、bounded recall 与 CodeGraph。
- [x] 编写失败回归，修复恢复来源、消息回执和面板复用。
- [x] 验证并同步事实来源，记录边界后归档。

## 验证记录

全部证据位于 `/Users/fangjiawei/work/tmp/20261208/loop-group-recovery/`，无用户真实运行数据进入仓库。

- `npm run build`：通过，最终记录 `final-build.log`。
- `node --test dist/test/loop/loopGroupChatCoordinator.test.js dist/test/loop/loopGroupChatPanel.test.js dist/test/loop/loopPlusGroupChatPanel.test.js dist/test/loop/loopTaskIdentityCatalog.test.js`：247/247 通过。包含两种模式原面板消息入口、故障回执与重试、迟到 serializer、旧面板失效、跨身份拒绝；同时确认 `ready=false` 和损坏/受控身份仍拒绝读取。
- `node --test dist/test/loop/loopTaskStorePersistence.test.js dist/test/loop/loopTaskStore.test.js dist/test/loop/loopTaskStoreCoreCoverage.test.js dist/test/extensionHost/loopPlusInterruptedSubtaskResume.test.js dist/test/extensionHost/loopOrchestration.test.js dist/test/extensionHost/loopPlusOrchestration.test.js`：477/477 通过。
- `PLAYWRIGHT_MODULE=/Users/fangjiawei/work/tmp/20261208/step1-demo-preflight-r1/npm/node_modules/playwright TMPDIR=/Users/fangjiawei/work/tmp/20261208/loop-group-recovery node --test scripts/loop_plus_continue_refresh_smoke.cjs`：32/32 通过。首次使用另一份 Playwright 时缺少对应 Chromium，属于环境依赖问题；复用与本机已有 Chromium 匹配的 1.56.1 后通过，未安装或修改项目依赖。
- ontology validate 通过，ontology Python 测试 9/9 通过；两份烟测脚本 `node --check`、场景枚举、7 项 fixture 自检、`git diff --check` 通过。

## 真实模拟与失败分类

最终在 macOS / VS Code 1.149.0 的隔离 Extension Development Host 中调用现有 `runGroupContinueHost`，分别传入 `classicLoop: true/false`、`restartApplication: true`、`timeoutMs: 240000` 以及上述临时目录内的独立 evidenceDir。源码命令入口新增 `--scenario=classic-group-continue-restart`，Loop+ 沿用 `--scenario=group-continue-restart`。

最终证据为 `classic-final/group-continue-restart-last.json` 和 `plus-final/group-continue-restart-last.json`：两者 `ok=true`；确认从当前候选激活；先等待真实原生会话落盘，再中止任务、切至无关对话并退出应用；新宿主直接从原群聊继续，恢复前后 CLI 会话 ID 相同；各自只有一次续跑，始终一个群聊编辑器；主任务入口再次打开后页面标记不变；页面与插件错误为空；两个应用 `exitCode=0`、`signal=null`，进程组自然退出，隔离运行根已删除。本地 DSH stdio 替身不调用真实模型。此前 Loop+ 一轮在本地会话尚未转原生会话时中止，通过只证明本地会话迁移；最终两轮补齐原生会话保留证据。

经典 Loop 较早两轮 UI 断言通过，但第一次退出或末次进程退出超过旧的 20/30 秒预算，不能计作完整通过；fixture 将有界自然退出等待改为 60 秒，仍保留原进程归属和禁止把强制清理算成功的门禁，最终两轮通过。

额外硬杀应用场景虽通过原群聊续跑 UI 断言，但产生 `tasks.json.lock` 空锁残留、后续运行记录追加 `EEXIST`，并未自然退出；该轮明确失败，不计作崩溃恢复通过。它属于运行记录锁的独立崩溃恢复问题，已列技术债，本次不修改通用锁协议或删除未知锁。

## ready 线索与事实来源同步

用户截图中的 `catalog.json.ready` 确为身份目录完整提交标记。目录事务先设为 false，再写任务，完成后发布完整索引；中途失败可能保留 false。直接改 true 可能绕过不完整索引，不能作为恢复方案。此次续跑读失败复用现有 `readIssue`，明确提示身份目录未提交或事务锁占用，仍发送结算回执。没有读取或修改用户真实 catalog。

已同步功能清单、群聊状态边界、崩溃恢复设计与 ontology；runbook 记录排查路径。设计与 runbook 已承担稳定事实，不重复写入滚动摘要或事件记忆。未执行全仓单测、真实模型或 Windows/Linux 原生宿主验证；未发布插件，保留工作区原有未提交重构。
