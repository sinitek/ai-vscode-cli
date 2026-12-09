# Loop+ 第三次验收失败拆分

- 日期：2026-12-09
- 类型：feature
- 状态：completed
- 负责人：Codex
- 关联计划：无

## 背景与目标

用户要求同一逻辑子任务第一次普通验收，第二、三次详细验收，第三次正式失败当次拆成至少两个独立修复子任务。

## 范围与验收标准

- [x] 失败历史按同一逻辑 ID 的正式已提交结论统计，第 1 次普通验收，第 2、3 次详细验收；第 3 次失败须附 repairAnalysis、repairGuidance 和至少两项 repairParts。
- [x] 普通主审、决策 helper、并行验收回退及遗留义务恢复使用新阈值。
- [x] 冷启动保留第三次详细验收机会，已有三次失败的显式义务或遗留返修进入拆分规划。
- [x] 更新提示规则、设计文档、功能清单与 ontology，相关构建和回归通过。

## 影响面与风险缓解

共享阈值位于 src/loopPlusRepairAnalysis.ts，调用方覆盖 scheduler、主审解析、helper、并行验收和恢复。现有工作区包含其它未提交工作，本任务按文件局部修改，并从当前源码复制到日期临时目录独立构建。旧快照只处理显式义务或已排队返修，历史计数继续按已提交事件读取。

## 决策记录

- 2026-12-09 冷启动待验收轮次阈值由 x4 改为 x3。x2 对应第三次验收，交回正常详细验收，以第三次正式失败为拆分条件。

## 验证计划

在 ~/work/tmp/20261209 下建立验证副本，执行 npm run build，再运行 repairAnalysis、决策 helper、prompt builders、scheduler dependencies、并行验收与编排恢复相关 Node 单测。执行结果：验证副本中 `npm run build` 通过；定向 Node 回归 563 项通过、0 失败、0 跳过；`python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过（domains=2、concepts=18、relations=16、rules=191、workflows=2、documents=3）；ontology Python 单测 9 项通过；`git diff --check` 通过。门槛残留检查未发现运行时代码或规则文档仍使用第五次拆分阈值。剩余验证边界为未运行全仓单测、真实 CLI 和 VS Code UI。

## 当前进展

已更新共享阈值、主审与 helper 提示、Loop+ 规则、设计文档、功能清单和 ontology。新增第三次失败解析边界用例，调整并行验收、冷启动恢复和 scheduler 夹具。初次回归发现一个原来覆盖连续四次同 ID 返修的测试跨越了新拆分门槛，已将该测试改为连续两次失败并增加其证据交互数量以维持决策预算覆盖。
