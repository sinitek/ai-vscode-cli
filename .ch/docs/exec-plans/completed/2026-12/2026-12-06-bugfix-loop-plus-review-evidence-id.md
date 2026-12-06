# Loop+ 验收材料重复标识导致并行验收回退

- 日期：2026-12-06
- 类型：bugfix
- 状态：completed
- 归档日期：2026-12-06
- 负责人：Codex
- 关联计划：[并行验收缺失与回执恢复](2026-12-06-bugfix-loop-plus-parallel-review.md)

## 背景与目标

单项交付的并行验收授权和补签均成功，宿主冻结材料时报告 `invalid-request`，在启动 reviewer 前将事件交回主任务。通过安装包回放核对未提交的材料构建改动与验收标签展示的调用顺序。

## 范围与验收

- [x] 对照运行日志、安装包和 HEAD，定位验收材料的生产与消费边界。
- [x] 材料生产端使用唯一的 `execution-result` 标识承载执行终态及说明，成功和失败交付使用相同字段规则。
- [x] 材料测试分别将成功和失败交付送入真实 `freezeCloneReviewRequest` 入口，断言材料可冻结及执行终态说明正确。

## 完成证据与验证边界

2026-12-06 归档时核对当前实现：`src/extensionHost/loopPlusReviewMaterials.ts` 以单条 `execution-result` 同时保存 `row.outcome` 和可用的 `row.detail`，与 `dispatch`、`delivery-report` 等证据标识区分；`src/loopplusclonereview.ts` 的冻结校验继续约束证据标识。

`src/test/extensionHost/loopPlusReviewMaterials.test.ts` 已覆盖成功交付和失败交付的材料冻结准入，分别核对 `completed`、`failed` 及其执行说明。原计划没有记录这些用例的执行结果，本轮仅核对源码和断言，不新增通过结论，也未重跑编排、标签或 macOS 本机验证。

本记录按已实现的材料标识修复和已存在的回归覆盖收口。产品规格已要求可核验的单项交付在授权后走并行验收，此处恢复既有契约，未新增用户可见能力；功能清单与 ontology 无需新增业务语义。
