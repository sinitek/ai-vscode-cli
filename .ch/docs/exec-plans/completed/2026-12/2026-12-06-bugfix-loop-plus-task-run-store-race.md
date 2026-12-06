# Loop+ 并行验收前运行记录丢失

- 日期：2026-12-06
- 类型：bugfix
- 状态：completed
- 负责人：Codex
- 关联计划：[并行验收缺失与回执恢复](../completed/2026-12/2026-12-06-bugfix-loop-plus-parallel-review.md)

## 背景与目标

任务 `msg_1796522079760_a4e5f478c56e68` 的 Codex 子任务有原生最终答复，主任务也重新签发了验收材料许可，但准入检查因找不到子任务的完成凭据而将交付交回普通验收。共享的 `~/.sinitek_cli/tasks.json` 存在多扩展宿主并发读改写，进程间运行记录追加会互相覆盖。

## 范围与验收

- [x] 按指定任务日志确认准入回退原因及运行记录缺失。
- [x] 对共享运行记录追加和 retention 清理实施跨进程串行化及原子文件替换。
- [x] 覆盖多个进程并发追加及 retention 清理，确认所有原生完成凭据保留。验收仍使用原精确匹配与原生最终答复门禁。

## 验证计划

并发测试使用隔离临时任务记录文件；运行定向测试、`npm run build`、Ontology validate 和 `git diff --check`。不修改 `~/.sinitek_cli` 数据，也不运行超过 11 分钟的测试。

## 调查结论

指定日志记录子任务 lp1-java-bubble-sort 于 01:57:24.036Z 正常结束并观察到原生最终答复。主任务成功签发验收许可后，材料冻结因 completion-unobserved 拒绝，startedSlots=0，随后进入普通验收。紧接着 01:57:24.039Z，另一工作区的主任务 msg_1796432319906_a1ac1e16c1c7a（workspaceKey sinitek_spread2_74adedc1fc9b，宿主 PID 2850）结束运行。指定任务由 PID 92009 持有，两个扩展宿主共享全局 tasks.json；磁盘上保留了前一条主任务记录，却缺少子任务的完成凭据。根因是 appendTaskRun 在无锁条件下分别读取、追加并重写整份运行记录文件，并行读改写会互相覆盖。回退不是 parallel_review 决策、冻结材料或 reviewer 供应商失败。

## 修复与验证

- appendTaskRunToStore 在共享文件锁内重新读取最新任务记录、追加本次运行并原子替换文件；retention 清理与公开写入入口使用同一把跨进程锁。
- 并行工作区及主运行记录现在都会被保留，许可恢复可以读取正确的子任务完成凭据。并行验收的决策形状、成功凭据要求及普通验收回退条件均未改变。
- npm run build 通过。定向的 5 个测试文件共 127 项通过，0 失败，约 11 秒；多进程测试由 12 个进程共追加 96 条记录，并与同时清理交错，所有记录及原生最终凭据均保留。
- Ontology validate 与 git diff --check 通过。未修改 ~/.sinitek_cli 现场记录，也未运行全量测试。
