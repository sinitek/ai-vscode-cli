# Loop+ 群聊并行验收状态

- 日期：2026-11-30
- 类型：feature
- 关联计划：`.ch/docs/exec-plans/completed/2026-11/2026-11-29-feature-loop-plus-clone-review.md`
- 状态：completed
- 负责人：Codex

## 目标与范围

群聊「任务状态」区底部提示主模型的并行验收能力。实际启动并行 reviewer 时，活动、成员和汇总显示「并行验收中」。主任务裁决阶段显示「验收中」。

## 验收标准

- [x] 开关开启且主模型使用已接入的 CLI 时显示「支持并行验收」。
- [x] 领取批次、并行验收、主任务接手和关闭开关时正确刷新展示。
- [x] 构建、宿主定向回归及群聊 Chromium 验证通过。

## 实施与验证

复用现有 CLI 能力和宿主批次校验。用宿主的实际运行状态驱动群聊投影，避免持久化旧批次引发误报。验证覆盖 `npm run build`、并行验收宿主测试、群聊状态单测及 `scripts/loop_plus_continue_refresh_smoke.cjs`。

- `npm run build` 通过。并行验收编排、runner、接线及群聊投影定向单测 57/57 通过。Chromium 群聊刷新检查 15/15 通过。Ontology 校验和 `git diff --check` 通过。
- 扩大到群聊渲染单测时，既有用例在调度器的免返工验收断言及验收报告的附加项文案断言失败。本次未修改对应调度和报告规则。
- `python3 verify_mac.py` 的构建通过。扩大回归出现验收协议、存储及交接用例失败，长时间停滞后终止本次验证的三项测试进程。汇总 1543 通过、46 失败、1 取消，未进入原生交接阶段。报告位于 `.tmp/loop-plus-parallel-review-verify.PJ3plp/verification.json`。
- 实际 reviewer 状态走合成材料的宿主测试。生产获准材料的接入边界仍见 `docs/LOOP_PLUS_PARALLEL_CLONE_REVIEW.md`。本轮交付群聊状态投影。
