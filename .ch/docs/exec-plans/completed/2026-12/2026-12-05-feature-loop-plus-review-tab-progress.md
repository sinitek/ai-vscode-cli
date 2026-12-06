# Loop+ 并行验收标签消息链路核对

- 日期：2026-12-05
- 类型：feature
- 状态：completed
- 归档日期：2026-12-06
- 关联计划：无

## 归档范围

本记录按已完成的事件来源和验收标签消息链路核对收口。原计划中的实时消息实现、规格同步和运行验证已移出范围。

## 已完成的核对

- `src/extensionHost/loopplusclonereviewrunner.ts` 的 `VerifiedCloneReviewSession.finalResponse` 提供响应字节流，`onReviewerStarted` 负责启动验收标签，`CloneReviewTab.checkingReceipt` 提供逐项核对回执提示。
- `src/extensionHost/loopplusclonereviewintegration.ts` 向编排层传递标签回调；`src/extensionHost/loopPlusOrchestration.ts` 在父任务身份仍有效时调用 `openReviewerTab`。
- 材料补读和回执诊断在现有链路中进入 diagnostics；标签消息与正式回执解析分别由各自入口承接。

## 任务列表

- [x] 确认事件来源与现有验收标签消息路径。

## 核对记录

2026-12-06 归档时对照 CodeGraph 定位结果与当前源码核对上述接口和接线。此归档范围仅包含已有链路核对，不涉及运行时代码变更；本轮未执行 build、运行时单测或界面验证。功能清单和 ontology 无需同步业务语义。
