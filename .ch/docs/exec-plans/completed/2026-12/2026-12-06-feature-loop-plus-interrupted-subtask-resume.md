# Loop 与 Loop+ 中断子任务就地续跑入口

- 日期：2026-12-06
- 类型：feature
- 关联计划：[Loop+ 冷启动开放 attempt 恢复](2026-12-06-bugfix-loop-plus-cold-runtime.md)。本计划增加 Loop 与 Loop+ 面向用户的显式续跑入口，沿用 Loop+ 持久化恢复与 attempt 身份契约，不改变冷启动判定。
- 状态：completed
- 归档日期：2026-12-06
- 负责人：Codex

## 背景

用户补充要求：当经典 Loop 或 Loop+ 子任务显示“已中断，等待续跑”且原会话仍可恢复时，在状态文字右侧提供一个较小按钮，用户点击后自动续跑该成员。

当前群聊状态投影已能显示中断成员，面板成员状态由 `src/webview/loopGroupChatPanel.ts` 呈现。经典 Loop 使用逻辑子任务与轮次身份，Loop+ 使用持久化逻辑任务和 attempt 身份。群聊已有父任务级“继续执行”及经典整批恢复操作，但没有与单个中断子任务对应的续跑入口。

## 目标

让用户从中断成员行直接恢复该经典 Loop 子任务或 Loop+ 原开放 attempt，并复用兼容会话；提交、执行或失败时提供准确反馈。

## 范围

- 为两种 Loop 的群聊成员投影提供可验证的会话可恢复信息，不向 Webview 暴露本地会话路径或其他私有数据。
- 在“已中断，等待续跑”文字右侧显示紧凑、可键盘操作的按钮；没有兼容可恢复会话时隐藏按钮。
- 增加带父任务及目标成员身份的宿主消息；Loop+ 另携带 attempt 身份。重新读取当前任务和调度快照后只恢复目标成员。
- 经典 Loop 使用现有任务、子任务及轮次/版本身份和原成功汇报流程；Loop+ 复用现有执行权、兼容会话、持久化和调度准入。两者均保留停止、完成、存活 owner 和重复触发保护；Loop+ 另保留冻结验收、管理员阻塞及依赖语义。
- 增加成员投影、消息处理、续跑边界及反馈状态的测试，并同步功能清单和相关设计说明。

## 非目标

- 保持父任务级“继续执行”、经典整批恢复和切模型入口的既有语义。
- 不创建新逻辑子任务或新 attempt，不将开放 attempt 送验收，也不调用主模型生成新派发决策。
- 不恢复已完成、已验收、已停止或身份/会话不匹配的执行。

## 已交付范围

- [x] 仅经典 Loop/Loop+ 当前开放且确认为中断的成员，在原会话可恢复时显示邻接状态文字的小按钮；无会话、非中断、已认领执行、终态、停止及安全阻塞成员不显示或不能触发续跑。
- [x] 点击仅续跑所选成员；Loop+ 精确携带原 subtaskId/attemptId，经典 Loop 使用真实任务、子任务及轮次/版本身份。保留 CLI、兼容会话、返修上下文和沟通文件，并阻止过期请求、重复启动及活动 owner 冲突。
- [x] 续跑状态由持久化提交和宿主执行状态驱动；成功、忙碌、会话不可恢复及写入失败均有可理解的中文反馈，失败后可刷新重试。
- [x] 迷你按钮在已记录的 260px Chromium 验证中与状态文字邻接、无横向溢出，可键盘聚焦并通过 Enter 触发，具有中文可访问名称。

## 影响面

- 代码目录：`src/loopGroupChatPanelState.ts`、`src/loopPlusPanelProjection.ts`、`src/webview/loopGroupChatPanel.ts`、`src/webview/loopGroupChatPanelTypes.ts`、`src/webview/loopGroupChatPanelStyles.ts`、`src/extensionHost/loopGroupChatPanelCoordinator.ts`、`src/extensionHost/loopPlusOrchestration.ts`、必要的 `src/extension.ts` 接线。
- 测试目录：`src/test/loop/` 与 `src/test/extensionHost/` 中不与当前冷恢复测试任务争用的独立用例。
- 文档目录：`.ch/docs/product-specs/FEATURE_INVENTORY.md`、`.ch/docs/design-docs/loop-group-chat-state-boundaries.md`；仅在恢复状态机或概念关系改变时更新 `.ch/docs/ontology/`。
- 配置与脚本：无。

## 风险与缓解

- 风险：成员状态渲染来自投影，而运行所有权、会话兼容性和 attempt 终态只能由宿主权威核验。
- 缓解：按钮只表达宿主当前确认的可恢复条件；消息携带 attempt 身份，执行前重新读取并校验父任务、会话、停止门禁、owner 和终态证据。
- 风险：现有 `resumeInterruptedSubtasks(taskId)` 面向整个父任务，直接复用可能误启动兄弟成员。
- 缓解：新增目标成员级的恢复入口或以等价方式安全限定 scheduler 记录，不因单个按钮点击批量恢复其它成员。

## 测试与清单同步

- 单元测试新增/更新：成员投影、渲染/消息、宿主目标续跑与保护分支。
- 单元自测结果：新增 `src/test/extensionHost/loopPlusHandoffContracts.test.ts` 四项单成员宿主用例，验证同一 `subtaskId + attemptId` 经原启动管线续跑、只启动目标成员、保留 CLI/config、prompt、沟通文件、会话绑定和 repairSource；覆盖重复点击、兄弟隔离、活动 owner、匹配回执、过期 attempt、完成/用户停止/管理员及验收阻塞/澄清、冻结验收和提交失败后重试。四项均通过。完整 handoff 套件 62 项中 60 通过、2 失败，见 round-20 attempt 报告。
- 失败处理记录：审查发现单成员入口未置位 `coldAttemptRecovery`，会走新启动语义。本轮在启动前先持久化原 attempt 恢复状态和 waiting reservation；提交失败时拒绝启动。个人审查还发现提交失败被通用路径转成 `autoPaused`，使同一 reservation 无法重试；单成员路径现保留原运行门禁并恢复原 reservation，确认写盘恢复后可重试。handoff fixture 缺少 `progressWeightPercent`，导致旧测试在派发阶段重试而未触达成员入口；补齐协议字段后可完整执行，剩余两项失败为冷恢复未确认摘要与 durable-batch 验收断言。
- 功能清单：已在 `.ch/docs/product-specs/FEATURE_INVENTORY.md` 同步成员行迷你续跑入口及拒绝条件。
- 相关文档同步：已更新群聊状态边界设计和 ontology 恢复规则。

## 任务列表

- [completed] 核对两种 Loop 的会话来源、恢复入口和宿主执行权边界；会话经 executionSession、消息内父任务/子任务/轮次（Loop+ 含 attempt）与路由身份核验。
- [completed] 实现迷你按钮、会话绑定摘要和经典单子任务/Loop+ 同 attempt 的恢复路径；过期请求、重复点击、活动 owner、停止、澄清、管理员阻塞、存储失败和会话失效均有拒绝路径。
- [completed] 更新功能清单、群聊状态边界和 ontology；经典恢复及 UI 定向测试通过。Loop+ 有效开放 attempt 宿主用例现已补齐并通过。

## 决策记录

- 2026-12-06：把用户补充的显式续跑入口作为独立 feature 管理；单次点击必须绑定当前成员，Loop+ 还必须绑定 attempt，不能通过父任务级批量恢复扩大作用范围。

## 当前结论

经典 Loop 单成员续跑使用现有 `runClassicSubtask`，保留逻辑子任务、轮次、prompt 和原成功汇报流程，不进入父任务批次或主模型派发。Loop+ 按 `subtaskId + attemptId` 核对 scheduler 中开放 attempt，并把原 scheduler 记录交回现有 launch pipeline；持久化 `resumeAttempt` 标志用于沿用原沟通文件和返修上下文。Webview 仅持有宿主生成的 session 绑定摘要，不暴露 sessionId 或路径。

隔离 TypeScript 编译、`npm run build`、`git diff --check`、ontology validate 与 ontology 单测通过。定向经典恢复/状态边界/协调器/会话测试 123/123，Loop+ 单成员宿主用例 4/4 通过。完整面板套件 74 项中 73 通过、1 失败，失败为 Markdown `user: h2` 断言。完整 Loop+ handoff 套件 62 项中 60 通过、2 失败：冷恢复未确认执行摘要断言和验收 `durable-batch` 场景；本轮复跑仍见相同断言，不能据此断定其首次引入轮次。

round-20 的宿主用例证明单成员入口先持久化原 attempt 恢复状态，再复用现有启动管线，发送 `resumeAttempt` 并保留同一 CLI/config、prompt、communicationFile、会话绑定和 repairSource，且仅启动目标成员；匹配回执、活动 owner、过期身份、完成/用户停止/澄清/管理员或验收阻塞、冻结验收和续跑写盘失败均零启动。写盘失败后持久化恢复可再次启动同一原 attempt。失败断言不在本轮改动的单成员恢复路径中。

Chromium 以 260px viewport 渲染实际生成 HTML/CSS，并用 stub `acquireVsCodeApi` 运行生成脚本。观察按钮 20px 宽、紧邻状态、无横向溢出；打开窄屏侧栏后按钮可聚焦，Enter 发送精确父任务/子任务/轮次/attempt/token 消息并进入禁用省略号态；模拟宿主 settled 消息后恢复原按钮标题、aria-label 与可点击状态。未验证 VS Code 安装扩展内的视觉呈现和真实 CLI 执行。

2026-12-06 按已完成的单成员续跑入口及上述定向验证收口归档，移除主审复核和整体冷启动回归待办。上文三项完整套件失败保留为原执行记录，本轮文档整理未重跑运行时测试。
