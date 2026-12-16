# Loop+ 群聊并行验收开关

- 日期：2026-12-10
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 目标与范围

Loop+ 群聊的「任务状态」提供「并行验收」开关，与工具设置共用持久化字段 `loopPlusCloneReviewEnabled`。开关默认开启。关闭后新触发的批次由主任务验收，已触发批次沿用原设置。重新开启后，新批次按当前 CLI 能力进入并行验收。

## 验收标准

- [x] 群聊与工具设置共用开关，刷新和重新读取设置后恢复保存值，旧设置默认开启。群聊保存失败时恢复已保存状态并提示重试。
- [x] 宿主在触发批次时固化开关值。群聊仅为支持并行验收的主任务 CLI 显示开关；其他 CLI 由主任务照常验收。
- [x] 构建、定向单测和实际生成的 Webview HTML 浏览器交互验证通过。

## 影响面与风险

- 群聊面板、全局设置、Loop+ 验收准入和运行期绑定。
- 已触发批次以 `CloneReviewOwner.reviewEnabledAtTrigger` 保留触发时的决定，继续校验身份、路由、任务状态和回执。

## 验证记录

- 按 `4ebff1e9` 的隔离源码运行 `npm run build`，通过。`toolSettings`、`loopGroupChatCoordinator`、`loopPlusReviewPermit`、`loopPlusOrchestrationCloneReview` 和 `loopplusclonereviewproductionwiring` 五份单测共 271 项通过。
- `node --test --test-name-pattern='并行验收开关支持' scripts/loop_plus_continue_refresh_smoke.cjs` 在 260px 和 1280px 下共 2 项通过。测试使用生成的 Webview HTML 和模拟宿主消息桥，覆盖点击、键盘、刷新和保存失败恢复。
- 现行契约已记录在[功能清单](../../../product-specs/FEATURE_INVENTORY.md)和[调度设计](../../../design-docs/loop-plus-scheduling.md)。[两批流水线验收](2026-12-10-perf-loop-plus-review-pipeline.md)记录了原先的 ontology 校验结果。
