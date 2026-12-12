# 经典 Loop 子任务成功结算恢复

- 日期：2026-12-12
- 类型：bugfix
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-12-bugfix-loop-persisted-wake-recovery.md`（此前已有运行后回执恢复和主任务唤醒实现，本计划补充原案中的触发条件与交接缺口）
- 状态：completed
- 负责人：Codex

## 背景与目标

已安装的 1.10.25 增加了成功回执补结算。原故障的运行回执比宿主登记早 13 毫秒，现有时间门禁仍会拒绝；收尾阶段和已空闲的完成 Tab 也未覆盖。补齐经典 Loop 的等待、结算、关页和唤醒链路。

## 范围与验收

- [x] 暂时无法读取父记录时保留原批次，确认任务消失或停止时按既有规则处理。
- [x] 用当前 attempt 的成功终态恢复子任务，兼容运行与收尾阶段，并保护写入及旧 Tab 身份。
- [x] 补结算后能关掉空闲 Tab、唤醒原主任务，继续保护主动停止和其它宿主执行权。
- [x] 确认失去执行所有权时保留中文诊断，覆盖实际复现条件并通过构建。

## 影响面与风险

经典 Loop 编排、任务收尾和扩展宿主状态对账。以 task/subtask/attempt 身份约束恢复，以现有完成 Tab 关闭门禁保护后续运行。Loop+ 调度保持原有语义。

## 验证结果

- `npm run build`：通过。
- `node --test dist/test/extensionHost/loopWaitWatchdog.test.js dist/test/extensionHost/loopCrashRecovery.test.js dist/test/extensionHost/loopSubtaskTabs.test.js dist/test/loop/loopSubtaskLifecycle.test.js`：91 项通过。
- `python3 -B .agents/skills/ontology/scripts/search_ontology.py --validate`：通过。
- `git diff --check`：通过。
- 回归覆盖收尾阶段的精确成功回执、13 毫秒启动时间偏差、空闲 Tab 清理、主循环唤醒、临时任务存储不可读和中断摘要。
- 原案的 1.10.25 回执筛选用 `receipt.startedAt >= lastStartedAt`，忽略相同 attempt 且结束成功的回执。实际任务 CLI 的最终成功已写入 `~/.sinitek_cli/tasks.json`，但其启动时间早于父任务登记值约 13 毫秒，自动清理与主循环唤醒因此一并未发生。
