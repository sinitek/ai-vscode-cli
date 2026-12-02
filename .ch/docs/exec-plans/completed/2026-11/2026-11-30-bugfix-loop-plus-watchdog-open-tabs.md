# Loop+ 巡检只处理已打开的主标签

- 日期：2026-11-30
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景与范围

宿主重启后的巡检枚举了工作区历史任务文件，恢复入口允许为缺少主标签的任务建标签。将巡检候选改为当前窗口 AI 助手面板打开的主任务标签，同一宿主内的巡检也使用这个范围。保留显式继续、手动中止、跨宿主执行权和会话核验的语义。

## 验收与验证

- [x] 巡检候选来自当前窗口已打开的主任务 Tab。关闭主 Tab 或仅保留子 Tab 时，历史任务保持原状。
- [x] 后台主 Tab 和选中的主 Tab 遵守同一规则。首次中断恰好一小时允许自动恢复，超期、未来时间或缺少可靠时间均保留进度供手动继续。宿主崩溃且记录仍为 `running` 时用持久化的最后活动时间估算。自动重试跨宿主沿用原期限。
- [x] 已同步功能清单、恢复设计、诊断手册与 ontology。`npm run build`、ontology 校验与 `git diff --check` 通过。

## 验证记录

- 巡检、恢复及连续 CLI / 协议重试的定向测试 38/38 通过。任务持久化、共享巡检和崩溃恢复三个测试文件 95/95 通过。真实子进程退出和适配器冷恢复两个用例通过。
- `node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=group-watchdog-crash` 在隔离的 macOS VS Code 宿主中通过。重启后约 181 秒，未选中的主 Tab 使用原会话恢复一次，关闭的对照任务即使在时间窗口内也保持原记录和关闭状态。报告位于 `.tmp/loop-plus-protocol-regression/group-watchdog-crash-last.json`。
- 扩大运行 `loopPlusOrchestration.test.js`、`loopPlusRuntimeIntegration.test.js` 共 378 项，353 项通过，14 项失败，11 项取消。全部 25 项在改动前的本地构建 `.tmp/loop-plus-final-delivery/lp10/tree` 以相同的 10 秒单项超时复现，包含验收、FIFO、上下文和子任务续跑用例。两次输出分别位于 `.tmp/watchdog-open-hour/broader.log` 和 `.tmp/watchdog-open-hour/compare-before.log`。
