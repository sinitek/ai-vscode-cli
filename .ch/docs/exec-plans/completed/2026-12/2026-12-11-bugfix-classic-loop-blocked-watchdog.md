# 经典 Loop 熔断任务五分钟自动恢复

- 日期：2026-12-11
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景与目标

经典 Loop 主任务返回业务 blocked 后会持久化为 needs-review，当前五分钟巡检仅选择 running 主任务，因而不会重新唤醒该主任务。让低于连续主模型失败上限的经典 Loop 熔断任务在满足身份和运行状态核验后由五分钟巡检恢复。连续失败达到 5 次时继续保持人工恢复门槛。

## 范围与非目标

范围包括经典 Loop 主 Tab 巡检候选、needs-review 安全恢复、失败上限边界回归测试，以及恢复行为事实来源同步。Loop+、用户主动停止任务及跨工作区恢复不在范围内。

## 验收标准

- [x] 熔断摘要以 `### 当前结论` 开头，且原主 Tab 仍打开、身份匹配并空闲时，巡检恢复低于 5 次连续主模型失败的经典 Loop 任务。
- [x] 主 Tab 忙、用户停止、等待澄清、runtimeInterrupted、普通暂停/澄清拒绝、Loop+ 及连续失败达 5 次均不会自动唤醒。
- [x] 并发与重复巡检经原任务文件、版本 CAS 和单宿主恢复集合防止重复启动。
- [x] 新增巡检准入/拒绝与持久化 CAS 回归。
- [x] 已同步功能清单、运行时恢复设计与 ontology。

## 影响面

- 代码：经典 Loop 持久巡检、扩展宿主恢复入口、定向测试。
- 文档：功能清单、宿主恢复设计、Loop ontology 规则。
- 配置：无。

## 风险与缓解

风险是过期 needs-review 或手动继续中的任务被重复启动。只枚举当前工作区中仍打开且任务/会话/CLI 匹配的主 Tab，校验失败计数、忙闲状态与任务版本；恢复失败不改状态。

## 验证计划

- `npm run build`
- `node --test dist/test/extensionHost/loopWaitWatchdog.test.js`
- `node --test dist/test/extensionHost/loopCrashRecovery.test.js`
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate`

## 单元测试和清单同步

- 新增巡检准入、恢复提交及失效条件回归。
- 用户可见的自动恢复行为变化，更新 FEATURE_INVENTORY。
- 更新 Loop 宿主恢复设计及对应 ontology 规则。

## 任务列表

- [x] 核对经典 Loop 熔断、失败计数、巡检和恢复入口
- [x] 实现业务熔断任务五分钟巡检恢复及 CAS
- [x] 增加回归测试并同步事实来源
- [x] 执行隔离构建和定向验证

## 单元自测结果

- 隔离副本 `npm run build` 退出 0。
- 隔离副本 `node --test dist/test/extensionHost/loopWaitWatchdog.test.js dist/test/loop/loopTaskStorePersistence.test.js dist/test/extensionHost/loopCrashRecovery.test.js`，134/134 通过。
- 当前根工作区 `npm run build` 被 `src/test/interactive/codexRunnerRuntime.test.ts:447` 类型错误阻断，该错误为该对象缺少 `final` 字段，与本次文件范围无关。根工作区构建错误集合还包含并行工作区依赖与接口不一致，未在本计划范围内修改。
- Ontology 校验及 `git diff --check` 通过。未运行全量单测。

## 当前结论

实现和回归已写入共享根工作区。经典 Loop 业务熔断摘要可在仍打开且空闲的原主 Tab 中由五分钟巡检重新唤醒；主模型连续失败达到 5 次、澄清拒绝、用户停止、宿主中断、普通暂停、身份或权限核验失败时不自动恢复。主 Tab 是否选中无关。Loop+ 未改变。当前根工作区完整构建受其它并行未完成修改阻断，修复计划外类型错误不属于本交付范围。
