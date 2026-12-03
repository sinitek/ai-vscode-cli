# 三个维护性重构边界

- 日期：2026-12-03
- 类型：refactor
- 状态：completed
- 负责人：Loop+ 主审与三个全栈实现任务
- 父任务：msg_1796268082684_579ba369ab6fe

## 目标

基于 CodeGraph、当前源码、Ontology 与 active plans 选出三项行为保持不变、可独立实施的维护性重构。初始共享工作区状态保存在 .tmp/loop-refactor-msg_1796268082684_579ba369ab6fe/initial-status.txt，本任务不得覆盖已有 Loop+ 变更。

1. DSH 与 Kimi 的 ACP request ID、pending 响应关联、写失败清理及断连拒绝逻辑重复。抽取窄的实例级 Request Broker；原生协议、权限决策、模式、压缩与进程生命周期继续留在各 adapter。
2. sessionLifecycle.ts 同时承担会话迁移与 Lifecycle 门面，并在三个兄弟方法调用中重复构造完整 controller 和 repository。抽取窄端口迁移服务，由兼容 Facade 委托；每个 lifecycle 仅创建一次 repository。
3. configService.ts 把文件服务与 OpenCode 环境/纯模型查询和验证混在一起，CLI 的 variant 查询通过整个配置服务反向依赖。提取纯 OpenCode 查询/校验模块，保留 Facade 上原具名导出以兼容调用方。

decision-model 辅助打分：会话 3.08/4（confidence .62），纯配置 2.82/4（confidence .68），ACP 请求关联 2.48/4（confidence .41，建议人工复核）。主审直接核对 DSH/Kimi request、response、fail 三段对应源码；该选择只抽相同关联算法，不统一原生协议。Loop+ 调度与现存 dirty/active 变更重叠；Webview 模型控件收益不足，均暂不选。

## 范围与非目标

- 三项实现边界独立并行；集中验证 dependsOn 三项执行成功，但不需等待验收。共享 dist 仅集中验证者可操作；实现者使用唯一隔离编译目录。
- 不改扩展入口、Loop+ 计划/决策/持久化、用户可见行为、依赖或技术栈。不发布、不提交、不推送。
- 所有临时文件、日志和构建产物位于唯一 .tmp 子目录。现有 .tmp 已被 .gitignore 忽略。
- 不改变现有调用、序列化或 CLI 协议。Ontology 只在 source_refs 因文件迁移而失效时更新。

## 验收

- ACP broker 只有一个 pending 所有者；保持数值/字符串 ID 区别、正常响应、未知/重复响应、同步写错误、断连拒绝所有及清空状态。保留 DSH/Kimi 权限 handler、Kimi 压缩/用量、runner 释放语义。
- 会话公共 Facade 名称、同步签名、无 this 调用不变；核对迁移顺序、workspace 身份、草稿/消息数组别名、裁剪保留标记、映射、tab/runtime 引用、标签和通知。
- OpenCode 纯模块不导入 fs、VS Code 或 configService；具名兼容导出指向同一实现。校验/诊断顺序、环境优先级、process.env 调用时求值、variants 与禁用规则不变。
- 三项都有成功、边界/空值、失败及回归断言；最小单测和严格类型检查通过。
- 唯一集中验证依次运行实际仓库 npm run build、定向测试与 npm run validate:whitespace；ACP 另以本机 subprocess 假 CLI 证明启动/请求/退出（不使用收费模型），会话和配置做隔离存储往返。所有原生平台、真实 CLI、已安装扩展未测时明确列为边界。
- 主审检查完整 diff、调用影响、维护性、性能、UX。UI 未变化时说明视觉、键盘/焦点、窄屏不适用；不把未测证据称为通过。

## 风险与缓解

Broker 仅统一纯 JSON-RPC 请求生命周期，保留两 adapter 的协议行为。先添加测试再抽取。会话状态转移先补同实例调用回归，避免多次构造 repository。配置调整先明确旧导出/导入图，再迁移 CLI consumer。构建清理共享 dist，只有集中验证执行者可运行。

## 进度

三项实现均已独立验收：ACP Request Broker、Lifecycle-scoped Session Migration Service、OpenCode pure config validation。设计落点与边界已核对当前源码，并同步到 [ARCHITECTURE.md](../../../../../ARCHITECTURE.md) 和 [SessionMessageRepository 设计说明](../../../design-docs/session-message-repository.md)。

- ACP：`AcpRequestBroker` 是 DSH/Kimi runner 实例级共享算法和唯一 pending 所有者；协议错误格式、server request/通知分流、权限 handler、Kimi 压缩/用量和进程释放仍由各 adapter/runner 持有。`src/interactive/acpRequestBroker.ts`、两个 runner 和相关测试通过隔离 TypeScript 编译，定向测试 66 项通过。
- 会话：`createSessionLifecycleController` 作为原 Facade 一次构造 repository 和 migration service，保留公开同步方法签名。service 用显式窄端口拥有目标查找、local→target 迁移与单/批量 repair；复用当前 lifecycle 的 repository/cache/pruning provenance 和操作时 workspace getter。隔离编译通过，定向测试 38 项通过。迁移顺序与存储、当前会话、Tab/runtime、artifacts、持久化和通知边界见设计说明。
- OpenCode：`openCodeConfigValidation.ts` 承载纯解析/variant/environment/校验；`configService.ts` 具名兼容导出保持旧调用，`openCodeModelCapabilities.ts` 改为依赖纯模块。该纯模块不依赖 fs、VS Code 或 `configService`。隔离编译通过，定向测试 27 项通过。
- 集成证据：round-4 集成时源码隔离编译后，三项合并定向测试共 131 项通过，假 ACP 子进程 smoke 2 项通过，whitespace 检查通过；测试未覆盖真实供应商 CLI。round-6 在固定 HEAD 的受控 overlay 又通过同一 131 项测试与 2 项 smoke。各自范围与边界见 Loop+ communications 的三份独立验收记录、`round-4-refactor_integration_verify.md` 及 `round-6-refactor_standard_build_recovery.md`。
- 构建证据需区分受控组合与共享工作区：round-6 `refactor_standard_build_recovery` 已完成，在 HEAD `9e35d7b11206880b01630b321d0d78c93914d7d4` 的隔离副本先运行基线 `npm run build` 通过，再叠加三项已验收重构的 13 个差异文件后运行同一标准 build 通过；该副本的七文件定向测试为 131/131，ACP 假子进程 smoke 为 2/2。两次 build 均包含 TypeScript 与 prompt-rule-lock 步骤。它支持这三项重构在该固定 HEAD 上的组合兼容性，不代表当前共享工作区 build 通过。
- round-4 共享构建曾因 first-reply-launch 当时新增的必填 `startupFinished` 与五个旧测试夹具不匹配而报 5 个 TS2322；该历史失败不可当作当前状态。当前 `src/extensionHost/loopPlusOrchestration.ts:283` 将字段声明为可选；相较 round-6 共享指纹，`loopPlusOrchestration.ts`、`loopPlusOrchestration.test.ts` 与 `loopPlusRuntimeWiring.test.ts` 的哈希已变化，另三份相关夹具哈希保持一致，因此此前“指纹未变、无需复验”的理由失效。
- 维护性审查：三项都把单一职责与兼容调用面分开，并只注入窄端口；没有增加 DI 容器、继承层级或重复业务状态。性能审查：ACP pending 仍由一个 broker map 管理；会话迁移继续使用原 repository/cache，不额外复制/扫描持久化状态；OpenCode 抽取未增加 I/O 或缓存，未做基准测试，也不声称性能提升。
- UX 审查：没有改用户可见行为、能力/权限/流程或界面，因此视觉状态、键盘路径、焦点管理、窄屏布局均不适用；无需更新 Feature Inventory。未覆盖 Windows/Linux、真实 OpenCode CLI、真实 ACP 供应商和 VS Code Extension Host。
- Ontology 收尾：已运行 `--status-report`（ready），查询并打开 `plugin.cli_session`、`plugin.config_profile` 的 source_refs。抽取仅改变内部职责边界；两项概念、关系和现有 source_refs 仍准确有效，未新增或改变语义，因此无需更新 Ontology。
- round-9 `refactor_shared_build_refresh` 已完成并写入执行报告；其 `post-change-standard-build/execution-summary.json` 与原始 `build.log` 记录 2026-12-03 05:01:34–05:01:48 UTC 的共享 `npm run build` 退出 1，9 个 TypeScript 诊断集中在并发 Loop+ review 源码（`loopplusclonereviewcodextransport.ts` 的 `payload.input`/implicit-any，`loopPlusReviewProvider.ts` 的 `errorType` 类型和参数）。build 失败后未运行五文件 Loop+ 测试或七文件 refactor 测试，两组均为 0 项。该 attempt 的 `fingerprint-comparison.json` 显示验证期间 `loopplusclonereviewcodextransport.ts` 从 `51af562c5cbd9e9e7cec3440e2b9c4bc47b08219727cd9913949d5ff9da587f2` 变为 `7d71ab7dcfed5d77ee69cb67c629a7e34b561c8a86bf8004182621586419d9a3`，`coreUnchanged=false`；refactor 七文件在该次验证期间保持不变。因此该结果是一次真实失败但源码变动中的共享 build，不证明错误仍存在于结束快照或后续源码。完整取证在 `.tmp/loop-refactor-msg_1796268082684_579ba369ab6fe/post-change-standard-build.txt` 与其 `post-change-standard-build/`。
- round-10 `refactor_shared_build_refresh` 在真实共享工作区执行 `npm run build`，2026-12-03 05:16:47–05:16:58 UTC 退出 0；随后五个 Loop+ 测试文件 413/413、七个 refactor 测试文件 131/131 通过，失败/取消/跳过/TODO 均为 0。验证阶段记录 1502 个非 ignored 文件稳定。round-10 测试结束至报告前，两个 transport 源文件、一个 transport 测试和两份 Loop+ 文档发生变化，因此 round-10 成功只适用于其验证快照。日志和边界记录在 `.tmp/loop-refactor-msg_1796268082684_579ba369ab6fe/post-change-standard-build/round-10/` 及 `round-10-refactor_shared_build_refresh.md`。
- round-12 `refactor_post_report_stable_validation` 针对 round-10 后变化重新在真实共享工作区验证：`npm run build` 于 05:32:01–05:32:15 UTC 退出 0；五文件 Loop+ 测试 413/413、七文件 refactor 测试 131/131 均通过，失败/取消/跳过/TODO 为 0。验证记录 1503 个非 ignored 文件、13888 个 node_modules 常规文件和构建后的 1588 个 dist 文件；构建与测试阶段源码及依赖指纹稳定，构建生成 dist 变化，之后测试未改变 dist。测试结束至 05:34:00 UTC 报告快照间，源码、依赖、HEAD 与 dist 指纹均未变化。round-10 报告时已记录的五项后续变化因此被 round-12 快照纳入验证；build 对源码做了标准编译，但其规定运行的测试集合未包含 `loopplusclonereviewcodextransport.test.js`，不得将该测试写成已执行通过。原始证据位于 `.tmp/loop-refactor-msg_1796268082684_579ba369ab6fe/post-change-standard-build-round11/`，报告为 `round-12-refactor_post_report_stable_validation.md`。
- round-12 同步时对照其 05:34:00 UTC 报告快照，发现 HEAD、node_modules 与 dist 指纹相同，另有五个 Loop+ review 源码/测试文件变化，所以当时正确地将最新共享工作区 build 标为待复验。该结论由后续 round-14 限定快照验证更新。
- round-14 `refactor_final_snapshot_validation` 于 2026-12-03 05:52:15–05:52:26 UTC 在真实共享仓库执行标准 `npm run build`，退出 0、TypeScript 诊断为 0；随后五个 Loop+ 测试文件 413/413、七个 refactor 测试文件 131/131 通过，失败/取消/跳过/TODO 均为 0。15 个重构源码/测试与 round-12 哈希完全一致。构建、两组测试期间 HEAD、枚举的代码/构建输入、已安装依赖和 dist 稳定；报告截止快照为 05:54:53 UTC。round-10、round-12、round-14 是不同共享工作区快照上的独立成功证据，不相加计数；round-6 固定 HEAD overlay 仍是隔离副本证据。
- round-14 快照后当前只读对照发现 `src/extensionHost/loopPlusReviewProvider.ts`、`src/test/extensionHost/loopPlusReviewProvider.test.ts`、`src/test/loop/loopplusclonereviewrunner.test.ts` 三个源码/测试文件变动，均属于并行 Loop+ review 工作，不属于这三项重构。该轮验证不外推到这三个后续改动，也不要求为无关并发工作追求全仓永久静止。15 个重构文件、HEAD、已安装依赖及 `package-lock.json` 当前哈希与报告记录一致；但 ignored `package-lock.json` 没有构建前阶段哈希，报告时只记录其摘要和元数据。标准 build 不安装依赖，安装树逐阶段一致。完整边界见 round-14 报告及 `.tmp/loop-refactor-msg_1796268082684_579ba369ab6fe/final-snapshot-validation/`。
- round-4 的 `startupFinished` 五个 TS2322 与 round-9 的 9 个 Loop+ review 诊断均为各自时点的历史失败，不外推为当前问题。round-14 限定快照覆盖了原重构范围与依赖，build 和规定的指定回归均成功，三项计划交付已完成。本计划状态置为 `completed` 并归档；这一结论不替父任务主审宣称整项父任务完成，也不把未运行的额外专项测试、真实 CLI、Extension Host 或跨平台验证写成通过。
- MEMORY 收尾：当前任务进度和证据留在本计划；无需改 `ROLLING_SUMMARY.md`。没有应上提的长期项目事实或新通用操作流程，不改 `EVENT_MEMORY.md`、其它 memory 热区、runbook 或 skill。历史共享 build 失败及有时间边界的成功证据均由本计划和对应执行报告记录，不另造长期事件。
- 本轮收尾将本计划状态更新为 `completed` 并移入 `.ch/docs/exec-plans/completed/2026-12/2026-12-03-refactor-maintainability-boundaries.md`。round-14 最终限定快照门禁适用于原三项重构范围；其后变动的三个 Loop+ review 源码/测试文件不在该快照内，未声称通过。维护性/性能审查、UX 不适用、跨平台/供应商 CLI/Extension Host 未覆盖，以及 Feature Inventory、Ontology、MEMORY 无需更新的依据沿用前述记录。只读保留状态不明的 `.local` 文件，未清理或恢复。
