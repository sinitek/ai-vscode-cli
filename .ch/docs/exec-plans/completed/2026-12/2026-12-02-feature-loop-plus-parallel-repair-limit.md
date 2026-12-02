# Loop+ 并行验收返修限额

- 日期：2026-12-02
- 类型：feature
- 状态：completed
- 本功能接在回执确认之后，见 `.ch/docs/exec-plans/completed/2026-12/2026-12-02-perf-loop-plus-review-receipt-confirmation.md`。

## 目标与行为

多项并行验收同时失败时，宿主读取工作区生效的“Loop/Loop+ 单次派发上限”。在并发容量内，按冻结顺序分配空余名额。已运行、已排队和已预留的自动返修都占用名额。

调度器在同一次保存中写入失败结论、个人报告和返修归属。超额任务显示“等待返修”。主任务有空槽时可在后续派发中选取原 ID，宿主恢复对应的指令、写入范围和个人报告。等待项持续阻止主任务提前结束。调低上限会重新核对尚未入队的自动返修。名额释放、调高上限或重启均保留已记录的等待状态。

## 验证结果

- `loopPlusSchedulerDependencies` 和 `loopPlusOrchestrationCloneReview` 覆盖已有占用、同批失败、配置升降、重启、释放名额、超额派发被拒绝及按原 ID 选择返修。
- `node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=clone-review-extension-host` 在隔离的 VS Code 群聊使用合成回执。五项失败、上限为二时，显示“修复中 2、等待返修 3”。上限调到三后，主任务显式派发一个等待 ID，群聊更新为“修复中 3、等待返修 2”。
- `scripts/loop_plus_continue_refresh_smoke.cjs` 的 Chromium 检查覆盖暗色宽屏与亮色窄屏，验证成员和汇总在同一页面更新。功能清单、群聊状态设计、调度设计与业务本体已同步。`search_ontology.py --validate` 通过。
