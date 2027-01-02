# 经典 Loop 执行失败与决策回执

- 日期：2027-01-02
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景与目标

落实[效率设计](../../../../../docs/loop-loop-plus-efficiency-design.md)中经典 Loop 的阶段一失败数据传递和阶段三回执诊断。共用原生错误分类、短回执读取和宿主实时状态校验。

## 范围与验收

- [x] 已失败的经典子任务在现有结算中保存可选结构化失败，并附受控 attempt 诊断。旧记录继续读取原失败文本。
- [x] 单独的当前回执对象及完整围栏可进入引用、摘要、上下文和实时状态校验。外围文字及其余无效输入给出对应纠错。
- [x] 覆盖真实 helper 与宿主消息身份、失败结算、过期 attempt 和存储归一化。执行定向单测及标准构建。

## 影响面与边界

实现覆盖经典 Loop 编排、回执、任务执行结果和存储映射。保留既有重派和纠错预算。共享失败读取按稳定错误码重新确认类别，模型旁白仅用于识别 envelope 外形。宿主只从已校验的回执文件读取决策。

## 任务列表

- [x] 核对代码图、现有契约及业务事实来源。
- [x] 接入结算和回执校验，更新测试。
- [x] 验证并记录结果。

## 测试与文档

- `npm run build` 通过，包含 TypeScript 编译和规则版本锁生成。
- `node --test dist/test/loop/{loopPlusScheduler,loopPlusSchedulerDependencies,loopMainDecisionReceipt,loopMainDecisionHelperContract,loopTaskStore,loopTaskStoreCoreCoverage,loopTaskStorePersistence,loopSubtaskLifecycle,loopSubtaskFailure}.test.js dist/test/extensionHost/{loopMainDecisionParsing,loopMainDecisionMessageIdentity,loopWaitWatchdog,promptInteractiveRuntime,promptParallelRuntime,promptOneShotRuntime,loopPlusRuntimeWiring,taskRunStoreConcurrency,promptRuntime,promptRuntimeCoreCoverage}.test.js` 通过 589 项。隔离夹具的规则版本锁补齐，并行开发中的 Loop+ 旧快照测试夹具修正后均通过。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过，ontology 单测 9 项通过，`git diff --check` 通过。
- 产品清单、宿主设计和 ontology 已同步提交边界和失败记录契约。回归使用合成运行器、真实 helper、宿主编排和本地存储，未启动外部模型或图形扩展宿主。
