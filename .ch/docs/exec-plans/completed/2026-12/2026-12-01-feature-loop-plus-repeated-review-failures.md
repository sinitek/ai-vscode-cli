# Loop+ 子任务反复验收失败后的主审排查

- 日期：2026-12-01
- 类型：feature
- 状态：completed
- 负责人：Codex
- 关联计划：无

## 目标与边界

同一逻辑子任务前三次正式验收失败沿用普通反馈。累计已有四次正式验收失败后，后续每次主审都结合历次审查和实际产物，向该次自动返工交付具体诊断、修复步骤和复验标准。经典 Loop、派发并发和验收标准沿用现有约定。

## 实现与验收标准

- [x] 从 scheduler 已提交的逐 attempt 结论派生次数，按逻辑子任务隔离并排除中断、重复请求和未提交结果。
- [x] 主审提示路径获得本事件历史依据；阈值后 failed 决策强制补充差异、失效修复方向和复验方法，并通过个人报告交给原子任务。
- [x] 构建并运行定向回归，覆盖阈值、跨子任务隔离、长轮次返工和报告交接。

## 影响面与验证

宿主主审上下文、决策反馈、自动返工规则、产品清单和 ontology。复用已持久化的验收快照与个人报告，避免新增计数器造成重试或恢复时重复累计。用独立任务夹具验证编排和报告，无需访问用户运行数据。执行 npm run build 和 Node 定向单测，完成后记录结果。

## 验证记录

- `npm run build` 通过。
- `node --test --test-reporter=dot dist/test/loop/loopPlusRepairAnalysis.test.js dist/test/loop/loopplusdecisionhelper.test.js dist/test/loop/loopGroupChatAcceptance.test.js dist/test/extensionHost/loopPlusPromptBuilders.test.js dist/test/extensionHost/loopPlusOrchestration.test.js` 通过。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过；Ontology 单测 9 项通过。
- 定向回归首次发现原有 51 轮返工夹具在累计四次失败后仍省略必需 `repairAnalysis`，已更新该夹具为第 5 次起提供完整诊断并断言历史计数，复跑通过。
- 首次复建还发现相邻群聊诊断日志对可选 `activeReviewEventIds` 少做了一层空值检查；增加可选链后构建通过。此处不改变诊断计数行为。
- 功能清单、Loop+ 提示规则、调度设计和 ontology 已记录四次正式失败后的逐子任务诊断规则；Ontology 校验及单测通过。
- 未读取 `~/.sinitek_cli`，也未依赖用户运行数据。

## 当前结论

按已提交的 scheduler attempt 结论逐子任务累计失败次数，不新增持久计数器。累计四次正式失败后，后续主审必须核对要求、历次个人报告和实际产物；如仍失败，字段校验要求具体差异证据、此前方向及根因、直接修复步骤和精确复验标准，并合并进仅交给对应子任务的个人报告。构建、定向回归和 ontology 验证全部通过。
