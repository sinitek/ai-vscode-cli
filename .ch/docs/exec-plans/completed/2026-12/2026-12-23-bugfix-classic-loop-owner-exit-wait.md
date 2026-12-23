# 经典 Loop 续跑等待旧宿主退出

- 日期：2026-12-23
- 类型：bugfix
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-23-bugfix-classic-loop-owner-recovery.md` 的后续修复
- 状态：completed
- 负责人：Codex

## 背景与目标

首次继续在 `recover_classic_owner` 失败，下一次收回执行权后正常启动。旧日志未记录具体分支。让同一次请求覆盖旧宿主慢退出和身份核验期间退出，并记录可区分的失败原因。

## 范围与非目标

涉及经典 Loop 继续和补充唤醒共用的宿主核验、群聊日志、回归测试及恢复文档。沿用原确认条件和排他机制，保留 Loop+ 逻辑，不操作用户任务或发布插件。

## 验收标准

- [x] 旧宿主在确认后超过原等待窗口才退出时，同一请求可以恢复，只请求退出一次。
- [x] 身份核验期间退出可以重新检查执行权，用户取消、任务变更、标记被替换或超时均安全停止。
- [x] 日志能区分原因，不写入对话内容或进程参数。

## 影响面与风险

等待期间持续核验原任务状态及执行权。用户确认只对原宿主生效，超时不授权接管。

## 验证计划

先运行 `npm run build` 和 `node --test dist/test/extensionHost/classicLoopOwnerRecovery.test.js dist/test/loop/loopGroupChatCoordinator.test.js`。用隔离宿主回归重启续跑，检查文档及 ontology。

## 任务列表

- [x] 核对日志和恢复入口
- [x] 复现并修复等待与交接问题
- [x] 验证及同步事实来源

## 决策与当前结论

两次操作的总耗时都包含确认等待，无法由阶段耗时反推首次报错具体原因。

原实现对请求退出后的检查只等待约 5 秒。现以单调时钟在同一请求中等待最多 30 秒，间隔逐渐增加到 1 秒。核验期间若宿主退出，复查执行权，避免提示用户再次操作。取消、退出失败、超时和身份变化分别记录原因。

## 测试与清单同步

旧代码上新增的 6 个边界用例均失败。修复后构建成功，上述两组定向测试 148 项通过，覆盖模拟第 25 秒释放、退出超时、用户停止、执行权替换、核验时退出和日志脱敏。

在 macOS arm64 执行 `node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=classic-group-continue-crash-auto-restore`。VS Code 1.151.0 激活了当前构建副本，独立 HOME 中的原群聊自动恢复，续跑及重复点击验证通过，宿主退出码 0，进程组自然排空。此场景使用本地替身，未对真实用户任务模拟慢退出。

功能清单、恢复设计、PITFALLS 和 ontology 已同步。ontology 校验及 9 项 Python 测试通过。
