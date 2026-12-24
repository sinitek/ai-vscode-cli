# 经典 Loop 会话续接与改派恢复

- 日期：2026-12-24
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-24
- claim_ttl：本轮
- handoff_to：无

## 背景

经典子任务被巡检补记成功后，来源会话可能一直等待压缩通知。取消等待中的派发后，宿主仍把标签算作启动中，主任务卡在改派前。

## 目标

恢复正常的完成通知和标签生命周期，让原控制器继续处理汇报和派发。

## 范围

经典 Loop 子任务巡检、会话压缩通知、启动取消、改派及相关回归。

## 非目标

不修改用户数据、重启现有任务、变更 Loop+ 调度、调整版本或发布。

## 验收标准

- [x] 成功回执补记后仅放行对应执行的压缩，重复巡检不重复执行。
- [x] 取消等待中的成员能结束改派，真实运行和同会话前驱仍受保护。
- [x] 巡检遇到暂时读取失败保留原批次，后续可继续处理。

## 影响面

- 代码目录：src/extension.ts、src/loopSubtaskLifecycle.ts、src/extensionHost、src/test/extensionHost
- 文档目录：.ch/docs
- 配置与脚本：无运行配置变更

## 风险与缓解

按任务和执行身份核对，保护更新的同 ID 调用。沿用原执行权及真实进程退出检查，不按固定超时强行接管。

## 验证计划

- 最小相关验证：复现巡检补报后会话续接及等待期间改派。
- 单元自测命令：npm run build 后运行 node --test dist/test/extensionHost/loopWaitWatchdog.test.js。
- 扩展验证：相关生命周期、会话、宿主回归及隔离 VS Code 验证。

## 测试与清单同步

- 修复前新增测试分别复现启动标记残留、暂时不可读时整批中止、补报未通知压缩，以及取消后迟到登记未清理。修复后 `npm run build` 成功，`node --test dist/test/extensionHost/loopWaitWatchdog.test.js` 52 项通过。
- 首次扩展回归中两个旧夹具未注入宿主状态接口，导致 130 个用例失败。补齐夹具并核对启动失败通知后，在隔离 HOME 下执行下列命令，24 个文件共 861 项通过，含上述 52 项，无跳过或取消。

```sh
node --test --test-concurrency=3 dist/test/extensionHost/{classicLoop*,loopCrashRecovery,loopOrchestrationClassicRecovery,loopWaitWatchdog,loopSubtaskTabs,loopOrphanNoticeDelivery,subtaskCliExecution,loopMainDecisionParsing,loopPlusAttemptIdentity,loopPlusOrchestration,loopPlusInterruptedSubtaskResume,loopPlusRuntimeWiring,extensionHostExtractionContracts}.test.js dist/test/loop/{classic*,loopSubtask*}.test.js
```

- 隔离并发回放复用编译后的 classicHarness 和真实会话队列。11 个各自等待来源会话的成员中改派一个，连续两次巡检只放行 11 次压缩，压缩前零次启动，放行后每个成员各执行一次，全部结束。
- 在临时副本适配 `scripts/verify_classic_loop_startup_observability_host.js` 的仓库定位、候选版本及日志筛选匹配。macOS 上用 VS Code 1.151.0 的隔离开发宿主和本地 DSH 替身检查派发、停止与继续。首轮功能断言通过且扩展宿主退出码 0，VS Code 应用退出超时，由夹具清理，首轮整体失败。相同构建重跑退出码 0，自然清理完成，两个合成成员均完成，无插件或 Webview 错误。未调用外部模型或开展跨夜、跨平台验证。
- 同步功能清单、会话复用与恢复设计、排查手册、事件索引及本体。运行 `python3 -B .agents/skills/ontology/scripts/search_ontology.py --validate` 和 `python3 -B -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'`，校验通过，9 项测试通过。

## 任务列表

- [x] 核对事实来源和故障路径
- [x] 建立失败回归并修复
- [x] 扩大验证并同步文档

## 决策记录

- 2026-12-24：使用已确认的成功回执和现有宿主结束通知，复用原控制器。

## 当前结论

巡检确认成功后按原 attempt 放行压缩，等待中取消通过宿主更新启动标记。取消后迟到的回调只清理本次登记。短暂读取失败保留批次，确认删除或停止仍按原规则处理。源码已验证，未发布。
