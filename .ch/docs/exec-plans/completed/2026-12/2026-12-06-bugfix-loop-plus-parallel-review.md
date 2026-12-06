# Loop+ 并行验收缺失与回执恢复

- 日期：2026-12-06
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-06
- claim_ttl：本轮任务结束
- handoff_to：

## 背景

现场 `msg_1796477985990_5b6bb7d6364fd` 中，并行 reviewer 的 JSON 回执损坏后直接转主审，另有失败交付在没有系统环境原因时未进入并行验收。旧 attempt 的异步标签清理还可能关闭新 attempt 复用的标签页。

## 目标

让正式 reviewer 通过固定 helper 生成回执，校验失败时向原 reviewer 提供具体反馈并定向补交。持久化失败终态进入并行验收且不能被判为通过。隔离不同 attempt 的标签清理与标签复用。

## 范围

- 回执解析、helper 校验与同 reviewer 补正。
- 并行候选、冻结材料和回执结算的失败终态支持。
- Loop+ attempt 标签页的占用与异步清理身份校验。
- 单元回归、功能清单、设计文档和 ontology 同步。

## 非目标

- 修改 CLI 运行时协议或发布插件。
- 改变主任务普通 JSON 决策 helper 的协议。

## 验收标准

- [x] 损坏、缺失或字段错误的回执会把字段、原因、位置及模板反馈给原 reviewer，成功补交后保留合法兄弟回执。
- [x] 持久化失败交付获得并行验收材料，failed/stopped 不能以 passed 结算；unconfirmed 按冻结证据验收，通过时才晋升为 completed。
- [x] 旧 attempt 清理延迟期间，新 attempt 不复用其标签页，普通后续仍可复用会话。
- [x] 相关测试、`npm run build`、ontology validate 与 `git diff --check` 通过。

## 影响面

- 代码目录：`src/extensionHost/`、`src/loopPlusScheduler.ts`、相关测试。
- 文档目录：Loop+ 调度设计、功能清单、ontology。
- 配置与脚本：无。

## 风险与缓解

- 失败终态材料需严格绑定任务、子任务、attempt 和冻结事件。继续复用 scheduler 的持久化记录和主任务 reviewer permit。
- 迟到清理不可关闭新 attempt 标签。按 attempt 单独跟踪占用并在关闭时复核身份。

## 验证计划

- 最小相关验证：回执 relay/materials、scheduler、orchestration clone review、runtime integration 测试。
- 单元自测命令：`npm run build` 后对上述 `dist/test` 执行 `node --test`。
- 扩展验证：ontology validate、`git diff --check`。

## 测试与清单同步

- 单元测试新增/更新：覆盖定向补正、失败终态验收、非通过约束和清理竞态。
- 单元自测结果：`npm run build` 通过；4 个定向测试文件共 264 项测试通过，0 失败。
- 失败处理记录：首次定向测试暴露了旧断言、错误反馈提示位置、attempt 清理记录过早释放及失败终态候选预期问题。更新实现和回归后，4 个目标测试文件全部通过。未发现系统环境导致的验收跳过。
- 功能清单：已同步并行验收材料、回执纠正与执行终态约束。
- 相关文档同步：已更新调度设计和 runtime ontology；ontology validate 与 `git diff --check` 通过。

## 任务列表

- [x] 修复 helper 回执补正及诊断反馈。
- [x] 允许持久化失败终态进入并行验收并阻止误通过。
- [x] 隔离并行 attempt 标签与迟到清理。
- [x] 更新回归测试、用户能力文档和 ontology 并验证。

## 决策记录

- 2026-12-06：正式报告继续使用逐字段回执模板，由固定 Node helper 生成 JSON；模型只需看到可修复的校验反馈。

## 当前结论

实现、文档同步和定向验证均已完成，计划按日期归档。
