# 经典 Loop 历史待启动记录的完成回执恢复

- 日期为 2026-12-16
- 类型为 bugfix
- 状态：completed
- 负责人为 Codex
- 关联计划为无

## 背景与目标

已完成子任务的成员快照可能被旧版本存储写回为派发时的 pending，丢失 attempt、启动时间和活动索引。日志、结束回合和持久运行回执仍存在。现有巡检只恢复有 attempt 的成员，或处理仍在活动索引中的待启动派发，无法对账这种历史快照。

目标是基于相互印证的持久事实恢复完成状态，避免重复执行已交付工作。存储合并已有独立修复，本次不重写该实现。

## 范围与非目标

- 在经典 Loop 原有巡检和所有权门禁内恢复缺少执行身份的 inactive pending 成员。
- 使用派发时间、最新结束回合及含 attempt 的成功运行回执建立关联，重读并按父版本 CAS 恢复 finishing 身份，再复用正常完成结算。
- 保持停止、活动执行、同 ID 再派发和证据缺失的保护。
- 不手工修改真实运行数据，不重新派发已完成任务，不安装或发布扩展，不处理其它在途改动。

## 验收标准

- [x] 无 attempt 的历史 pending 在匹配结束回合及成功回执时恢复为 completed，保留原成功 attempt，重复巡检幂等且不启动 CLI。
- [x] 报告文本、单独回合、过期或不匹配回执不能产生完成结论。
- [x] 同 ID 新派发、当前执行、停止状态、身份及版本竞争均保护当前工作。
- [x] 构建、相关回归和 Ontology 校验通过，事实来源同步。

## 影响面与风险

- 代码涉及经典 Loop 编排巡检及对应测试。
- 文档涉及恢复设计、功能清单、业务本体及排障手册。
- 主要风险是旧成功误结算新派发，通过派发时间、最新回合、回执身份、活动检查和父版本 CAS 限定。
- 身份恢复提交后若正常结算失败，成员留在现有 finishing 恢复路径，后续巡检复用同一回执，不重复执行。

## 验证计划

- 增加生产巡检入口的成功、拒绝、竞争及幂等回归，先验证旧实现失败。
- 使用隔离磁盘夹具验证实际 finishing 与终态 helper 的组合，不复制用户运行数据到仓库。
- 执行 npm run build 和最小相关 node --test，再扩大至存储、状态机及巡检相关测试。
- 执行 Ontology validate、其单元测试及 git diff --check。
- 用户任务、日志及安装产物仅定向只读核对，不更改当前运行状态。

## 进展

- [x] 核对目标任务的派发成员、成功回合、TaskRunRecord 与自动关闭日志。
- [x] 确认安装产物与当前源码在存储返回值的来源追踪修复上存在差异。
- [x] 补充回归并实现有证据的历史记录恢复。
- [x] 完成验证、文档同步与归档。

## 验证结果

- `npm run build` 通过。
- `TMPDIR=~/work/tmp/20261216/loop-pending-subtask34/tmp node --test dist/test/extensionHost/loopOrchestrationClassicRecovery.test.js dist/test/loop/classicSubtaskStuckRecoveryRegression.test.js dist/test/extensionHost/loopWaitWatchdog.test.js dist/test/extensionHost/loopTaskStateMachine.test.js dist/test/loop/loopSubtaskLifecycle.test.js dist/test/loop/loopTaskStorePersistence.test.js dist/test/loop/loopTaskSubtaskArrayMerge.test.js dist/test/loop/loopTaskStoreIdentityTransactionSafety.test.js dist/test/loop/loopTaskStore.test.js dist/test/loop/loopTaskStoreCoreCoverage.test.js dist/test/extensionHost/loopOrphanNoticeDelivery.test.js dist/test/loop/loopGroupChatPanelState.test.js` 通过，262/262。
- 初次扩大测试发现 5 个现有 `loopWaitWatchdog` 用例的 mock 时间停留在五分钟，而实现采用十分钟巡检周期。修正测试时钟推进后重跑，全部通过。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过，domains=2、concepts=18、relations=16、rules=201、workflows=3、documents=3。
- `python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'` 通过，9/9。
- `git diff --check`、本次修改文件的 trailing-whitespace 检查及 Ontology JSON 解析通过。
- 未在本轮安装扩展、启动新的真实 CLI 或修改目标任务记录。目标 VS Code 宿主加载的绝对模块路径仍未独立确认。

## 当前结论

现场属于已执行成功但成员状态回退。没有证据表明该子任务从未启动。历史回执对账缺口需要修复，真实数据保持只读。

修复已由本地源码和构建产物覆盖；恢复会在符合条件的后续巡检中执行。现有活宿主若仍加载旧安装产物，需要重新加载新构建后才会运行新增路径。此前回退的任务快照不会仅因更新版本号自动变化。
