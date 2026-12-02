# Loop+ 克隆验收能力

- 日期 2026-11-29
- 类型 feature
- 状态 in-progress
- 负责人 Loop+ 主审与全栈执行者
- 父任务 msg_1795913840992_6fa919ddc14a48
- 事实来源 `docs/LOOP_PLUS_PARALLEL_CLONE_REVIEW.md`
- 关联计划按本任务实际影响逐项核对，保留现有普通 Loop+ 依赖、恢复、协议诊断和验收派发门禁的有效改动。

## 背景与目标

用户授权废弃产研部模式，删除对应功能、代码、测试夹具、提示词、设计与计划文档。同时交付 Loop+ 克隆验收，工具设置默认开启，执行器具备已验证能力时使用独立审核会话。关闭开关或执行器不具备能力时沿用现有主任务验收。

## 范围

- 清理产研部的组合根、状态、持久化投影、会话、群聊、设置、提示词规则、专用脚本与测试。
- 保留普通会话、Loop、Loop+、CLI 执行与通用进程清理。通用能力移到中性模块，删除其部门依赖。
- 工具设置采用全局 `loopPlusCloneReviewEnabled`，缺失或无效值按开启处理，显式 `false` 持久化生效。
- 克隆审核采用主任务 CLI、配置档案、模型与思考档位的冻结快照，使用独立会话、冻结材料、可验证的只读权限与结构化结果。工具设置开关默认开启；仅当当前实际 CLI 路由的身份与隔离能力均已验证时，新冻结批次最多 3 项、每项分配一个独立 reviewer。开关关闭或身份/隔离能力未验证时，新批次沿用原主任务验收、最多 4 项。已冻结批次不重排、不截断、不补项；克隆失败时主任务审查原批次。
- 新冻结批次使用验收策略 V2：六项基线与每个已选附加审查逐项输出完整分级 criteria；明确要求、契约、安全授权、数据版本完整性、必要验证/可用性及 FIFO/恢复回退为高优先级，高优先级全通过才通过；中低优先级失败仅作建议。既有冻结 V1 批次保留旧语义及原顺序。
- 主任务继续负责派发、核对 reviewer 报告并逐项作最终裁决；宿主保持冻结批次、FIFO、前置依赖及最终提交门禁。工具设置提供「并行验收」开关；群聊明确显示 CLI 能力，reviewer 实际启动时显示「并行验收中」，主任务接手时显示「验收中」。Reviewer 输入明确标注 Loop+ 并行验收；状态不暴露冻结材料、诊断或回执正文，也不授予 reviewer 提交权限。
- 区分 CLI 原生 fork、适配器合成的协议证据和携宁生产接入。任一层的局部证据不自动证明下一层能力，不宣称端到端支持；生产支持须有当前实际路由、身份/隔离和集成验收证据。
- 同步功能清单、运行时设计与 ontology，清理废弃计划及其入口引用。

## 验收标准

- 产研部入口和运行装配移除，专属源文件、规则、夹具和计划删除，混合文件保留有效通用内容。
- 旧设置和旧任务记录加载安全，用户本地历史数据保持可读取，不重新激活废弃模式。
- 开关默认开启，关闭、保存、重开与失败恢复可验证。
- 新冻结批次仅在开关开启且当前实际 CLI 路由身份与隔离能力均已验证时使用克隆路径：最多 3 项，每项一个独立 reviewer；开关关闭或任一能力未验证时，新批次沿用原主任务验收、最多 4 项。已冻结批次不重排、不截断、不补项；克隆失败时主任务审查原批次。
- 验收证据分别标明 CLI 原生 fork、适配器合成协议证据和生产接入状态；不得把前两者表述为生产或端到端支持。主任务负责派发、核对报告及逐项最终裁决。
- 支持路径产生独立 reviewer 会话并回传有效证据，审核者无法修改工作区或提交调度状态。
- 冻结输入关联父任务、事件、attempt 和 reviewRunId，过期、重复、取消、超时、恢复与部分失败不会误提交通过。
- 每个实际 `thread/fork` 前强制复核当前主会话 `config/read` 与 `account/read`；仅安全补齐缺失的用户层 `wire_api="responses"`，配置/身份漂移时 fail closed 并由主任务按原 FIFO 接手。
- 新证据保持当前有序验收批次和验收方案，主任务最终裁决与完成门禁有效。
- 完成相关单元测试、`npm run build`、约定本机 Loop+/Codex 检测、全新扩展宿主启动与 headless Chromium 工具设置验证。
- 复核可维护性、性能与用户体验，记录覆盖范围和未覆盖项。

补充验收约束：克隆验收只在工具设置显示开关，不在群聊或普通验收界面展示克隆状态。三项上限仅适用于能力已验证且设置开启的新冻结批次，且一项对应一个独立 reviewer；关闭或能力未验证的新批次仍走主任务验收、最多四项。任何冻结批次的内容和顺序都不因此规则改变。

## 写入归属与阶段

1. `remove-department-runtime` 拥有部门领域/ExtensionHost 模块和 CLI cleanup 中性契约迁移；`remove-department-runtime-workers` 拥有部门专属 runtime 模块。
2. `remove-department-host-tests` 与 `remove-department-other-tests` 分别维护互不重叠的 ExtensionHost 测试和其它非 Webview 部门测试/夹具。
3. `remove-department-ui-settings` 清理 Webview，拥有 `src/toolSettings.ts`、相关 Webview 文件与设置测试，交付新开关。
4. `clone-review-runner` 拥有新克隆审核契约与执行器模块及其测试，并拥有 `src/interactive/claudeRunner.ts` 的必要权限扩展。既有 Codex 只读 runner 可直接复用。
5. `remove-department-design-docs` 删除部门专属设计、runbook 与角色提示词；`remove-department-plans` 删除部门专属 active/completed 历史计划。不触碰混合规格及本轮克隆审核计划。
6. `integrate-clone-review` 等六项最新尝试执行成功后接入剩余共享宿主引用、冻结批次、恢复与文档支持矩阵。
7. `validate-clone-review` 等集成完成后负责共享 `dist/` 的最终串行验证、扩展启动与浏览器证据。

## 影响面与风险处理

- 当前工作区已有大量未提交改动，初始补丁、文件状态和内容指纹保存在 `.tmp/msg_1795913840992_6fa919ddc14a48-initial*`。执行者以磁盘最新内容为基础保留无关改动。
- 通用 `CleanupResult` 当前来自 `src/runtime/departmentexecutionidentity.ts`。宿主清理执行者将其移入中性共享模块并维持现有结果语义，避免删除通用 CLI 清理能力。
- 设置、宿主、执行器和文档写入分开，跨界小改动由负责人协调并重新读取最新文件。
- 调度助手对子任务可描述集合上限为 64；部门源模块、测试和历史资料已按不重叠写入路径切分。并行实现使用任务独立的 `.tmp/<subtask>/dist` 编译输出与定向测试。共享 `dist/` 留给集成阶段及后续串行验收。
- 用户本地运行数据只按任务定向读取，废弃功能清理覆盖仓库产物。

## 验证计划与当前证据

- 已核对初始请求、主沟通文件、安装版调度规则和克隆审核方案。
- 初始快照无 running、pending、报告或冻结验收事件。
- 指定任务记录文件尚未生成，定向查找同父任务未发现替代文件，当前以宿主提供快照为调度事实。
- CodeGraph 可用，部分索引已过期，已按提示直接读取当前宿主、设置和 runner 来源。
- memory-recall 焦点为 department、产研部、Loop+、clone review、克隆验收，anchor 为空。
- ontology 状态 ready，已核对相关业务概念及当前代码来源。
- Codex 配置补齐已有带版本写入与漂移保护；本轮新增逐 `thread/fork` 强制刷新和任务/会话/路由复核，最终回归待执行。

## 测试与清单同步

稳定配置、能力判断、结果关联、取消恢复和兼容回退均需回归。克隆审核方案、功能清单、运行设计及 ontology 已按当前 Codex-only 生产接线更新；最终验证记录真实供应商和 Extension Development Host 的覆盖边界，不把合成证据写成真实供应商回执。

## 当前结论

验收策略 V2 续跑记录（2026-12-01）：修正回归契约测试，使 V2 示例使用与宿主一致的冻结解析选项（版本、事件 ID/顺序及 outcome），而非让 V1 parser 尝试猜版本；补充断言确保同 ID 失败返工及通过回执确实被 scheduler 接受；修正已过期/未知冻结事件仍错误显示 `accept` 的契约；主机持久化附加验收 key 时取自任务冻结方案，不从模型回执反向授权。隔离候选 14/14；集成后 `npm run build` 与九个定向套件 273/273 通过。真实主 Tab/供应商回执仍是独立未完成门禁。

2026-12-01 续跑父任务 `msg_1796003093976_d3c3b559b99608`。Codex reviewer adapter、普通宿主材料许可及原生 `thread/fork` 已接通；本轮补上每次 fork 前强制刷新当前主 Tab 配置/账户并复核任务、会话、路由。全量单测 5,479 通过、0 失败、7 跳过；三轮 macOS `verify_mac.py` 通过；上述均早于本轮逐 fork 闸门变更，需重跑最终门禁。之前同构建 Extension Development Host 合成链验证了三项独立 reviewer 启动和回执交主会话，但不是真实供应商验收。当前 Codex 配置默认模型为 `gpt-6.1-sol`，Loop+ 冻结路由为 `gpt-6.2-sol-jw`；真实代理 HTTP 200 响应返回的模型标识不匹配，严格拒收且未形成有效回执。其它 CLI 不在本机默认 PATH，且当前无已接入 adapter；不得宣称其生产支持，也不自动改写用户模型/密钥。最终须重跑本轮改动后的定向与全量验证，并保留真实供应商及普通主 Tab 端到端缺口。

2026-12-01 本轮续跑收尾证据：恢复的普通 Loop+ 原线程现在保留 Codex runner，主 Tab 空闲准入可在同一连接上刷新绑定；启动 reviewer 前仍按 30 秒有效期、当前账户修订和任务/会话/路由身份复核。混合冻结批次若含 `stopped` attempt，会按原事件顺序交给主任务，不启动 reviewer。修复 `verify:loop-plus` 未向回归子进程传递已解析 Codex 路径的问题，新增检测器契约断言，避免真实 app-server 配置修复回归被静默 skip。最终默认 `npm run verify:loop-plus` 在 macOS arm64 / Node 24.22.2 / Codex 0.172.0 下通过，必要回归 1,866/1,866、0 skip，三轮 native handoff、public runner 和清理证据均通过；`npm run test:unit` 5,506 通过、0 失败、10 条件跳过。定向 Clone Review 与恢复 runner 测试 72/72、Loop 群聊面板 66/66、Extension Development Host clone-review 场景通过，含三项 eligible、三个独立 reviewer/fork 子线程 ID、FIFO 报告交主任务及能力关闭/不支持/材料缺失/代码漂移回退；Chromium 刷新/UI smoke 15/15，活动状态文案断言为“并行验收中”。Ontology 校验、9 项 ontology 单测与 whitespace 校验通过。

真实供应商路径仍未形成可接受回执。隔离真实 Codex app-server 能读到当前用户层 Provider，且原生 fork 成功；旧任务冻结模型 `gpt-6.2-sol-jw` 的真实响应模型标识不匹配。用当前激活模型 `gpt-6.1-sol` 探测时，一次请求返回 HTTP 400，后续请求虽返回 HTTP 200 completed，模型标识仍不匹配，因此严格校验拒绝该报告。未修改用户任务记录、冻结路由或 API 凭据。该真实模型/普通主 Tab 续跑缺口仍是计划的未完成验收门禁，不能将合成 Extension Host 和 Chromium 证据表述为真实供应商端到端通过。

2026-12-01 并行状态复现诊断补强：runner 在已验证隔离会话开始消费响应流时记录 `reviewer-started`；编排记录活动标志开关；群聊 Webview 在内容生成/发送时记录脱敏投影状态、活动事件数量和发送结果。reviewer event、任务 ID、材料、异常正文与凭据不会进入这些日志。材料校验补充 drift、limit、read failure 和 conflict 原因码。修复旧任务缺少可选 `subTasks` 时材料扫描抛错并静默回退的问题，未知写入范围仍拒绝隔离验收。定向构建及测试结果待本轮完成后补记。
