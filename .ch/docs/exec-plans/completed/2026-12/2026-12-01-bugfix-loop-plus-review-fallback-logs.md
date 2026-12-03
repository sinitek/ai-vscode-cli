# Loop+ 并行验收回退诊断

- 日期：2026-12-01
- 类型：bugfix
- 状态：completed
- 归档日期：2026-12-03
- 负责人：Codex
- 关联计划：[Loop+ 克隆验收能力](../2026-11/2026-11-29-feature-loop-plus-clone-review.md)

## 修复范围

- 准入、材料冻结、隔离会话启动、回执核验和主审接手使用同一批次标识。按脱敏任务标识、随机批次和槽位可关联各阶段，保留实际失败原因。
- 准入日志区分关闭设置、路由未验证及主 Tab 或绑定不符合条件。材料失败保留版本变化、超限、读取失败或冲突的原因。清理取消与实际回退原因分别记录。
- 分开记录 `opening`、`reviewer-started`、`verified`、`reports-read` 与主审接手。日志沿用宿主轮转与保留约定。查询字段和原因码见 [本地诊断](../../../../../docs/LOOP_PLUS_PARALLEL_CLONE_REVIEW.md#本地诊断)。

## 验证与归档

- 提交 `419f301a` 纳入批次诊断、Codex transport 和编排回归。回归覆盖绑定刷新失败、材料缺失、回执核验失败、被拒槽位由主任务接手，以及有效报告按冻结顺序交付。
- [Codex 继续后绑定](2026-12-02-bugfix-codex-review-binding-after-continue.md)记录构建和 164 项定向测试通过。真实 macOS VS Code 与原生 Codex 使用本地模拟上游验证同批的槽位启动、有效回执和主审读取，原生 fork 超时也记录了阶段和原因。
- [单项文件交付回归](2026-12-02-bugfix-loop-plus-material-git-deadline.md)在隔离宿主复现旧材料读取失败，并核对修复后该槽的 `verified` 和同批 `reports-read`。
