# Loop+ 第五次失败拆分与成员状态

- 日期：2026-12-04
- 类型：feature
- 状态：completed

将同一逻辑任务触发拆分的正式失败次数提前至五次，同步普通及并行验收协议、诊断提示、功能清单和 ontology。对已入队的原 ID 联验任务，在成员列表等待期间显示“已拆分”和实际阻塞项，联验执行后继续显示实时进度。

从快照中的返修来源与替换关系识别联验，避免将独立小项、普通依赖和历史返修误标。通过已有任务快照回放覆盖刷新和旧数据，验证第四、第五次失败的边界、并行转主审、重启后独立执行。执行构建、相关 node:test、群聊 Chromium 验证与 ontology 校验。

## 验证记录

- `npm run build` 通过。调度器、普通和并行验收、决策 helper、群聊及提示构建的七个编译后测试文件共 493 项通过。覆盖四轮原 ID 返修、第五次缺拆分方案退回、已有快照重建、依赖展示及联验启动后的状态更新。
- `node --test scripts/loop_plus_continue_refresh_smoke.cjs` 的 16 个本地 Chromium 群聊场景通过，包括 280px 浅色和 1440px 深色下的成员标签刷新。
- `node scripts/loop_plus_protocol_regression_smoke.cjs --fixture-only` 的 9 个协议场景通过。ontology 校验及 9 项脚本回归通过。
- `python3 verify_mac.py --report .tmp/loop-plus-split-status-verify.json` 退出 0，构建、必要回归、三轮 pool 交接和公共 runner 交接均通过。覆盖 macOS 工作区源码和隔离运行时。
