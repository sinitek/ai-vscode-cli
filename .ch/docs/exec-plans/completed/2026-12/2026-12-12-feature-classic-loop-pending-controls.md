# 经典 Loop 孤立待启动成员控制

- 日期：2026-12-12
- 类型：feature
- 关联计划：`.ch/docs/exec-plans/active/2026-12-12-bugfix-classic-loop-child-settlement.md`（共同覆盖子任务异常终态，分别处理结算恢复与主任务处置）
- 状态：in-progress
- 负责人：Codex

## 背景与目标

经典 Loop 的成员记录可能为待启动，但已脱离活动列表及执行批次。主任务需要看到这些成员和已有执行线索，并能决定沿原指令启动或取消。

## 验收标准

- [x] 主决策提示和 helper 接受对应成员 ID，给出最近执行线索。
- [x] 原 ID 启动保留指令和冲突范围，通过正常派发门禁。状态变化或没有名额时保留后续处置机会。
- [x] 可取消孤立成员，且不影响其它成员和 Loop+。
- [ ] 完成构建，并通过经典主决策和决策 helper 回归。

## 验证记录

- 定向回归：经典主决策 7 项、helper 与回执 17 项通过。
- Ontology：python3 .agents/skills/ontology/scripts/search_ontology.py --validate 通过。
- git diff --check 通过。
- npm run build 当前被工作区既有的 src/extension.ts prepareLoopSubtaskTabClose 导入/符号错误阻断，需在该独立改动修复后重跑。
