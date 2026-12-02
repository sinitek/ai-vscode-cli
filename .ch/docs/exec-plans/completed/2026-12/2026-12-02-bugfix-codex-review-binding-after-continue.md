# Loop+ 继续后 Codex 并行验收启动失败

- 日期：2026-12-02
- 类型：bugfix
- 状态：completed
- 负责人：Codex
- 关联计划：[并行验收容量与长任务准入](2026-12-02-bugfix-loop-plus-review-capacity.md)提供已有恢复语义和真实宿主夹具。[并行验收回退诊断](../../active/2026-12-01-bugfix-loop-plus-review-fallback-logs.md)提供批次和槽位的诊断约定。

## 缺陷与证据

1.10.8 的一次手动继续成功恢复了原主会话，主模型回复“已就绪”。原冻结的四项通过准入，三个槽位按 2、1、1 分配。三个槽位分别记录了 `binding-refresh-failed` 和 `route-refresh-failed`，都在原生 fork 前退出。它们在 `opening` 后约 11.5、24 和 35 秒失败，未出现 `reviewer-started`。主任务接回相同四项。

生产接线在恢复选批次、批次启动和每槽位打开时刷新绑定。每个槽位打开路径会再次调用强制刷新；Codex runner 对带身份 guard 的刷新共享一个 Promise 并串行启动，每次实际探测限时 10 秒。此队列与单次限时能解释三个槽位错峰失败，但现有日志未记录刷新内的阶段耗时，尚不能确认等待具体消耗于任务读取、Codex RPC、配置来源校验或可执行文件摘要。真实 `thread/fork` 前另有独立的 `beforeFork` 校验，必须保留并使其完整受 30 秒刷新预算保护。

## 实施步骤

1. **补全阶段诊断。** 在现有脱敏 Loop+ 诊断事件上记录绑定刷新排队等待、任务/会话身份与任务记录读取、配置路径与来源检查、`config/read`、`account/read`、必要的 `getAuthStatus` / `config/value/write` 以及可执行文件摘要各自的调用数和耗时。超时时同时记录当时尚未结束的阶段；主动取消、身份变化和 30 秒预算耗尽分开记录。不得记录路径、配置/账户内容、密钥或原始异常文本。
2. **调整有界刷新窗口。** 将每次 Codex 绑定刷新超时提高到 30 秒，并将隔离 app-server 的种子启动窗口从 8 秒调为 30 秒并仅用于建立种子会话，避免它提前取消 `beforeFork`。解除 Codex 每槽位 `openVerifiedSession` 中与强制 fork 检查重复的刷新；保留恢复选批次与批次开始校验，并继续让每个槽位在发送 `thread/fork` 前各自读取并核对当前配置、账户、来源、模型、任务身份和可执行文件。Grok 的路由刷新行为不变。
3. **回归恢复与失败隔离。** 已安装扩展夹具增加四项冻结批次，模拟关闭活动会话后从群聊继续并按 2、1、1 启动三个 reviewer。再覆盖超过 10 秒但未超过 30 秒的单次绑定检查、配置或账户变化拒绝 fork、单个 RPC 超时的阶段日志，以及停止后迟到结果无法复用。保留现有九项按 3、3、3 的恢复用例。

## 验收标准

- [x] 待审预览和已冻结前缀各覆盖首项执行未确认、后三项独立完成的冷恢复。沿原 FIFO 冻结四项，只给三个已完成且可验证的事件发材料；不可独立验收的依赖留给主审。群聊只将参与 reviewer 的成员计入并行数。材料或路由失效时主审接回原前缀。

- [x] 使用真实 macOS VS Code、候选 VSIX、原生 Codex 和隔离数据目录，关闭活动会话后点击群聊“继续”，四项冻结交付按 2、1、1 启动三个不同的原生 reviewer，并在首份回执前显示并行验收中。
- [x] 三个槽位均有 `reviewer-started` 和 `verified`，同批主审记录 `reports-read`，按原顺序收到四份结果；晚到项保留给后续批次。已有九项按 3、3、3 分组的恢复用例继续通过。
- [x] 超过 10 秒但在 30 秒内的刷新成功；在准备完成与 fork 之间切换账户或 Provider 时拒绝受影响的 fork；RPC 超时日志带有可定位阶段和耗时；中途停止后迟到结果不能启动 reviewer 或提交回执。

## 影响面与风险

主要入口为 `src/extension.ts`、`src/interactive/codexRunnerCore.ts` 和 `src/extensionHost/loopplusclonereviewintegration.ts`。计时涉及 `src/interactive/codexReviewProvider.ts` 及现有诊断模块。复用范围过大可能让另一次恢复或另一账户消费旧绑定，验证以原生 fork 次数、对应轮次和主审实际收到的结果为准。若候选复用了失效绑定，撤回该处复用，保留分段诊断重新核对。业务范围限于 Codex 续跑和共享验收路径的回归。

## 验证与文档

在实现阶段执行以下定向验证。

```sh
npm run build
node --test dist/test/interactive/codexRunnerLifecycle.test.js dist/test/interactive/codexReviewProvider.test.js dist/test/extensionHost/loopPlusMainReviewBinding.test.js
node --test dist/test/extensionHost/loopplusclonereviewproductionwiring.test.js dist/test/extensionHost/loopPlusOrchestrationCloneReview.test.js dist/test/loop/loopplusclonereviewcodextransport.test.js
```

使用 [已安装扩展的恢复夹具](../../../../../scripts/fixtures/loop_plus_installed_review.cjs)运行新增四项场景和已有九项场景。向夹具传入本地候选 VSIX、证据目录和原生 Codex 路径。默认使用可控本地上游，保存原生分叉、面板状态和主审交接证据。若出现失败，按首次失败的阶段区分候选代码、夹具和环境，再用相同输入复核。

功能清单已有手动恢复与每次 fork 前复核的行为约定。实现改变可见行为或验收约定时同步功能清单及对应 ontology，新增诊断查询方式记入运行手册。

## 当前状态

已实现单次 30 秒预算和分阶段诊断。最新复测在 1.196 秒内结束批次绑定检查，原因是 `runner-unavailable`。原冻结四项中首项未确认，只有后三项是已完成的最新 attempt。此前的全批完成门槛跳过恢复回合，材料许可也要求整个前缀已完成。现按冻结前缀内的可独立验收事件准备材料，保留主审的完整提交边界。回归增加冷启动混合批次和真实原生会话场景。


## 长会话计时与最终验证

Codex 的已验证绑定由当前连接、线程所有权、模型配置与账户版本约束，随实际身份变化失效。单次刷新允许 30 秒，原生 fork 从发出 RPC 起单独等待 60 秒。Codex 批次随取消信号和冻结输入生命周期运行。活动批次的材料许可在等待回执期间继续绑定对应批次，确认回执时再次核对身份、配置和材料。

- 本机 Codex 0.172.0 对 2.46 GB 历史会话的隔离副本做三次原生分叉，逐次校验子线程的父 ID，耗时 4.227、0.113、0.143 秒。基准仅测 RPC，子线程使用 ephemeral 和 excludeTurns。产品 reviewer 从隔离种子 fork。
- 将真实 app-server 的 fork 请求延迟 35 秒后正常返回，延迟 65 秒时约 60 秒以 thread-fork 和 timeout 结束。用户停止另由取消信号处理。
- 实际运行 npm run build，使用本机 Codex 跑十份定向测试，164 项全通过。时钟推进 24 小时覆盖活跃主连接绑定和冻结材料，强制刷新失败仍撤销凭据。
- macOS VS Code 安装候选包后，使用原生 Codex 和本地 Responses 测试服务运行恢复夹具。四项全部完成按 2、1、1 分组，九项按 3、3、3 分组。混合批次覆盖待审队列和已冻结前缀。在已冻结场景中止、关闭主会话并点击继续，面板显示「并行验收中 3」，三个 reviewer 各等待 125 秒后返回，三条 verified 与同批 reports-read 均出现，四项按原序提交。可用 --mixed --close-and-continue --slow-receipts 复现。
- 功能清单、调度设计、并行验收说明、ontology 已同步并校验。验证覆盖本地 macOS、隔离数据和原生 Codex 协议，模型回答使用本地服务。候选包只安装在验证宿主。
