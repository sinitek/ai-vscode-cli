# 用 Gateway 收敛会话双存储与保留清理

- 日期：2026-12-21
- 类型：refactor
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：refactor-session-store-gateway
- claimed_at：2026-12-21
- claim_ttl：本子任务
- handoff_to：主任务汇合验证

## 背景

`createSessionLifecycleController` 同时承载会话采用、标签与运行态引用、消息面板投递，以及磁盘文件和 VS Code `globalState` 双存储的快照恢复与保留清理。双存储一致性规则需要从生命周期大闭包中抽离，降低无关修改对破坏性清理路径的影响。

## 目标

以窄接口 `SessionStoreGateway` 集中会话索引快照读取、分叉合并和保留提交；以独立 `SessionRetentionService` 编排跨工作区保留清理。`SessionLifecycleController` 保持现有 Facade 公开签名与外部行为。

## 范围

- 抽取会话索引加载恢复、磁盘/globalState 校验、分叉合并和保留提交。
- 抽取保留清理的工作区枚举、过期会话元数据与消息产物删除。
- 新增 Gateway 聚焦测试，并复用现有生命周期和存储回归。
- 保持文件路径、JSON 结构、日志事件、错误兜底、缓存与剪枝来源不变。

## 非目标

- 不修改 `adoptSessionId`、运行态引用、Loop 分支或面板消息注册表。
- 不修改 `src/extension.ts` 组合根，不改变控制器公开依赖和返回签名。
- 不调整保留策略、会话格式、消息格式或用户可见功能。
- 本轮不执行 `npm run build` 或 `node --test`，避免与其他实施子任务共享 `dist` 的并发竞争。

## 验收标准

- [x] Gateway 集中快照读取、分叉合并与保留提交，RetentionService 独立编排清理。
- [x] 生命周期 Facade 签名不变，`src/extension.ts` 未修改。
- [x] 不可信或分叉快照仍跳过破坏性清理，至少一个索引提交成功后才删除过期产物。
- [x] 新增 Gateway 聚焦测试，覆盖加载恢复、损坏索引、分叉合并、保留提交和失败路径。
- [x] 测试交接、行为不变量与风险记录完整。

## 影响面

- 代码目录：`src/sessionLifecycle.ts`、`src/sessionStoreGateway.ts`、`src/sessionRetentionService.ts`。
- 测试目录：`src/test/session/`。
- 文档目录：仅本执行计划；用户可见行为不变。
- 配置与脚本：不变。

## 风险与缓解

- 风险：双存储恢复与提交顺序变化可能导致错误覆盖索引或提前删除消息。
- 缓解：逐行搬迁既有分支，Gateway 只暴露加载、保留快照读取和保留提交；保留现有日志与提交门槛，补充聚焦回归。
- 风险：本轮不能运行编译与单测，类型或集成问题需汇合验证发现。
- 缓解：进行静态导入/引用核对和 diff 审核，明确交接 build 与最小测试命令。

## 验证计划

- 最小相关验证：已完成静态引用、日志事件、删除顺序和 diff 核对；四个 TypeScript 改动文件通过内存 `transpileModule` 语法检查，无共享 `dist` 写入。
- 单元自测命令（隔离副本执行）：`npm run build`，随后 `node --test dist/test/session/sessionStoreGateway.test.js dist/test/session/sessionLifecycleCoreCoverage.test.js dist/test/session/sessionStoreCoreCoverage.test.js`。
- 扩展验证：如新增 RetentionService 独立测试文件，将其一并加入 `node --test`；无需真实 CLI 或 Webview 验证。

## 测试与清单同步

- 单元测试新增/更新：新增 `src/test/session/sessionStoreGateway.test.ts` 7 个聚焦用例；复用现有生命周期保留清理与提交失败回归，未重复新增 RetentionService 独立测试。
- 单元自测结果：在 `~/work/tmp/20261221/session-store-gateway` 隔离副本运行 `npm run build` 通过；指定三项编译后测试共 59 项通过，0 失败、0 跳过。副本基于 `git archive HEAD`，只覆盖本计划的会话源码、测试和计划文件，未混入其他模块的未提交改动。验证完成后已清理临时副本。
- 失败处理记录：暂无。
- 功能清单：无需更新 `.ch/docs/product-specs/FEATURE_INVENTORY.md`；仅内部实现边界变化，无用户可见功能、行为、权限、流程或验收变化。
- ontology：预计无需更新；稳定概念、关系、恢复/保留语义不变，且 `src/sessionLifecycle.ts#loadSessionStore` Facade 锚点继续存在。完成后复核该锚点与事实来源有效性。
- 相关文档同步：无需更新架构或运行手册；不引入新的外部架构契约。

## 任务列表

- [x] 读取规则、ontology 与现有实现证据。
- [x] 建立 active execution plan。
- [x] 抽取 SessionStoreGateway 与 SessionRetentionService。
- [x] 新增 Gateway 聚焦回归测试。
- [x] 静态核对行为不变量、引用和 diff。
- [x] 记录测试交接并完成子任务报告。

## 决策记录

- 2026-12-21：保留 `createSessionLifecycleController` 的依赖与返回签名，仅在内部构造 Gateway 和 RetentionService，避免组合根及调用方扩散修改。
- 2026-12-21：保留加载与保留读取的不同分叉策略；加载可合并恢复，保留清理遇到可信磁盘/globalState 分叉仍跳过，不能复用成同一种恢复语义。

## 当前结论

实现与聚焦测试已完成，生命周期从 1021 行降为 804 行，Facade 签名及组合根不变。隔离构建成功，Gateway、生命周期与存储测试共 59 项通过。执行计划状态为 completed，待按日期归档到 `.ch/docs/exec-plans/completed/2026-12/2026-12-21-refactor-session-store-gateway.md`。
