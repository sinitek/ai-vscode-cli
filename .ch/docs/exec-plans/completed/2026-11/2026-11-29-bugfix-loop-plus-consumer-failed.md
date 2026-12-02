# Loop+ consumer failure 与暂停状态写回

- 日期：2026-11-29
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-11-29
- claim_ttl：本轮任务结束
- handoff_to：-

## 背景

用户报告 Loop+ 主任务仍显示运行，但没有活动子任务；运行日志显示消费者异常后调度暂停，暂停状态写回又遇到 `identity-lock-present`。本地运行数据已按父任务授权只读核对；不在计划中复制任务正文或客户数据。

代码证据确认暂停写回可能在短重试预算耗尽后仍留在内存 `pendingPause`，但不再安排重试，导致磁盘状态仍为 `running`。首次消费者提交抛出 `LoopPlusUpdateUnconfirmedError`，其具体提交阶段尚不能从现有日志确定；暂停写回的锁冲突是已确认事实，需补充阶段诊断以区分未来复现中的提交边界。

## 目标

- 确保身份锁短暂持续超过初始退避时，暂停状态仍会安全重试并在持久化确认后通知/结算。
- 对消费者及调度关键写入记录可关联、脱敏的阶段与提交快照诊断。
- 增加长于当前重试窗口的锁冲突回归测试，避免重新出现“内存暂停、磁盘运行”。

## 范围

- `src/extensionHost/loopPlusOrchestration.ts` 的消费者持久化诊断与暂停重试。
- `src/test/extensionHost/loopPlusOrchestration.test.ts` 的身份锁回归覆盖。
- Loop+ 调度设计、运行手册、功能清单及对应本体规则。

## 非目标

- 不恢复或修改 `~/.sinitek_cli` 中的任务、会话、消息或日志。
- 不改变验收结果、队列排序、子任务派发或 CLI 执行语义。
- 不自动清理锁文件，不覆盖身份/版本/调度快照已变化的父任务。

## 验收标准

- [x] 暂停写回持续遇到锁时不会静默耗尽重试并保持磁盘 `running`；父任务停止、完成或身份变化时不再提交旧状态。
- [x] 消费者失败日志提供决策阶段、持久化阶段、错误类型、锁原因及调度快照摘要，不包含提示词、回复正文或本地路径。
- [x] 回归测试覆盖跨越原重试预算后锁释放的情形，且只在成功持久化后通知暂停。
- [x] 设计、功能清单、本体规则同步反映新的暂停重试与观测行为。

## 影响面

- 代码目录：`src/extensionHost/loopPlusOrchestration.ts`
- 测试目录：`src/test/extensionHost/loopPlusOrchestration.test.ts`
- 文档目录：`.ch/docs/design-docs/`、`.ch/docs/runbooks/`、`.ch/docs/product-specs/`、`.ch/docs/ontology/`
- 配置与脚本：无

## 风险与缓解

- 风险：锁长期不释放时后台重试可能持续存在。
- 缓解：使用递增且有上限的退避；每次重试检查生命周期、停止状态及父任务身份/状态，日志限频；只有提交成功后通知和结算。
- 工作区隔离：现有工作树包含大量并行未提交修改，按 worktree 技能的 clean-status 前置条件不能安全创建隔离 worktree。本计划仅对明确列出的文件做小范围增量，不清理或覆盖现有差异。

## 验证计划

- 最小相关验证：Loop+ 编排定向测试，包括新增长锁回归与既有暂停/完成锁用例。
- 单元自测命令：`npm run build` 后运行 `node --test dist/test/extensionHost/loopPlusOrchestration.test.js`。
- 扩展验证：`python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 及本体技能单测；若当前工作树仍有历史 TypeScript 错误，记录与本次差异的分离证据。

## 测试与清单同步

- 单元测试新增/更新：长于初始重试窗口的暂停写回身份锁回归。
- 单元自测结果：`npm run build` 因当前工作树缺失的产研部源文件/字段失败（299 个 TypeScript 诊断）；本次修改文件无 TypeScript 诊断。重跑 `node --test --test-name-pattern='consumer failure persists execution-error through pause|pause retry recognizes a write that committed before its result became unconfirmed|pause retry does not overwrite a newer scheduler snapshot' .tmp/loop-plus-test-dist/test/extensionHost/loopPlusOrchestration.test.js`，2 项通过、1 项在 `normalizeLoopTaskRecord` 后置断言因转译产物缺少 `CLI_LIST` 失败；该失败发生于本次行为断言之后。此前临时转译的较大 Loop+ 定向集为 262/263，唯一失败同样位于归一化后置断言的缺失辅助符号。暂停长锁退避、已提交写回识别与快照隔离行为均已执行验证。
- 失败处理记录：改动前基线约 358 个 TypeScript 错误，详见 `.tmp/consumer-lock-baseline-build.log`；当前错误数量减少但仍由工作树中既有部门文件/字段缺失触发。Ontology 校验有 455 个已存在来源路径缺失，覆盖大量产研部删除文件；Ontology 测试 8 项通过，1 项因当前 Ontology 校验失败。不得为本 Loop+ 修复清理这些无关删除。
- 功能清单：更新 Loop+ 验收提交与暂停恢复行为说明。
- 相关文档同步：更新调度设计、排障 runbook 与 `plugin.rule.loop_plus_accept_commit_and_pause_resume`。

## 任务列表

- [x] 读取指定规则、本体规则与现有诊断/调度事实来源。
- [x] 确认暂停写回遇到身份锁且初始消费者提交缺少准确阶段信息。
- [x] 补充阶段诊断并修复暂停写回重试耗尽。
- [x] 补充长锁回归并同步事实来源。
- [x] 执行定向测试、本体校验与构建分流并记录工作树基线失败。

## 决策记录

- 2026-11-29：不重读本地运行数据；暂停状态只在持久化确认后通知和结算。锁等待期间通过递增且有上限的退避重试保留待提交暂停；只有核实原调度快照已持久化后才续接队列，不重放原派发。

## 当前结论

已确认消费者异常后，暂停写回可遭遇身份锁；旧重试会静默停止，使父任务仍显示 `running` 而其队列未获推进。现已改为持续退避写回、核验父身份与快照，并补上脱敏阶段诊断。首次消费者失败的精确提交阶段仍不确定，日志已记录 `decisionKind`、`stage`、原因类别和快照摘要供下次复现定位。定向行为回归已执行；构建、本体来源校验及一项归一化后置断言受当前工作树已有的产研部文件/符号缺失影响，结果已分类记录，未扩展修复无关文件。
