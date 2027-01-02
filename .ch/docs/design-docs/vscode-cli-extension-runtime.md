# VS Code CLI 运行时：配置模型与 Tab 任务摘要边界

- 状态：配置模型仓储已实施，行为保持不变；Tab 任务摘要已实现并经主审，验证边界见下文
- 更新日期：2026-11-13
- 事实来源：`src/extensionHost/modelSettings.ts`、`src/config/configuredModelRepository.ts`、`src/extensionHost/cliModelSelectionStrategies.ts`

## Vibe 澄清与最终答复

人工交互开启时，模型应优先调用结构化 user-input / elicitation，并等待回答后继续任务。这个约束同时适用于单个澄清问题和用户没有主动要求“先问我”的任务。

`src/humanInteraction.ts` 为交互式及 OpenCode one-shot/parallel 入口提供共享自然语言兜底：整段回复为明确向用户请求决策的 1–3 题时，允许直接转换现有人工交互表单。支持单个无编号问题及其无编号、项目符号、数字或字母选项；每个独立选项行保留全文，不按逗号、斜杠或“或”拆开。原有显式询问需求的解析保持兼容。结果正文、引用、代码围栏和文档示例不作为新路径的澄清依据。

运行时在最终结论收口前转换问题气泡，提交后把答案写为用户消息并继续原会话；拒绝仍停止当前任务。人工交互开关关闭以及 Loop/Loop+ 仍由原边界处理。本次不改变 Webview 表单、CLI 协议或持久化格式。

## 按需查阅本地运行记录

`src/promptRuntime.ts` 在 Vibe、Loop、Loop+ 发给模型的执行提示中统一注明 `~/.sinitek_cli/` 及可查内容，包括 Loop 系列任务记录、任务沟通与群聊、会话与消息、提示词历史和日志。Windows 使用当前用户主目录下的实际路径。模型仅在当前任务需要时，按工作区、任务 ID 或会话 ID 定向只读查阅，当前轮次仍以任务指定的文件为准。宿主只拼接目录说明，用户消息保留原文。

## 工具设置打开时刷新

Webview 每次打开工具设置时发送 `refreshToolSettings`，宿主绕过缓存读取 `~/.sinitek_cli/settings.json` 与当前工作区对应的 `~/.sinitek_cli/workspace-settings/<workspaceKey>.json`，再通过现有 `PanelState` 回传。刷新不写回配置，工作区覆盖继续独立解析；全局配置保存以磁盘最新文档为基础合并字段，在跨进程锁内原子替换，避免不同 VS Code 窗口的旧缓存覆盖其他字段。工作区偏好更新同样在锁内重读并按字段合并；设置消息按到达顺序完成保存和状态回传。旧 VS Code 应用级通知开关仅在对应全局文件字段缺失时迁移一次。异步状态回包不改写当前聚焦中的设置输入。

面板 provider 在生产组合根创建并持有一个 `createPanelMessageDispatcher` 实例，其单个 Promise tail 仅串行 `updateSetting` 与 `refreshToolSettings`，覆盖动作保存、CLI 切换及状态发布的完成顺序。原动作拒绝仍交回调用者，内部 tail 消费拒绝后继续处理下一项；不同面板实例互不等待，发送、停止、人工回答和状态请求仍独立推进。每条消息保留新建 deps/registry，排队动作启动时才通过 getter 读取当前 CLI、工作区与配置，不保存这些上下文快照。registry 不再维护第二条队列；两参数异步 `handlePanelMessageWithDeps` 保留为单次兼容入口，长期接收方使用显式 dispatcher。

### Worktree 写入任务选项

聊天输入区 `worktreeEnabled` 复选框属于工作区设置，默认关闭。设置沿用 `workspaceSettingsStore` 按工作区键读写并通过 PanelState 恢复。Vibe 每轮在发送模型提示前读取当前工作区设置并选择写入规则。Loop / Loop+ 任务记录保留父任务创建时的 `worktreeEnabled` 值作为历史元数据。每次派发或续跑子任务时，宿主按任务所属的当前工作区设置生成 Worktree 或直接写入规则，父任务运行期间的切换即刻作用于之后提交给 CLI 的子任务提示。已经发出的提示不受后续切换影响。旧任务记录也使用当前设置；这不会要求它们预先包含历史快照字段。

普通 Vibe 主对话由 `runPrompt` 调用 `appendWorkspaceWriteRule`。开启时仍由执行模型判断能否直接进行简单、局部且无冲突的小改动。Vibe 写入委派、经典 Loop 和 Loop+ 的写入子任务在 `runPromptNow` 完成提示准备后统一经过 [createSubtaskWorkspacePolicy](../../../src/extensionHost/subtaskWorkspace.ts)。宿主仅追加到本次尝试的 `modelPrompt`，保留 `displayPrompt`、原任务文本、CLI 启动目录和会话绑定。Loop+ 的临时执行根用于项目指令隔离，真实工作区仍为文件交付位置。Vibe 只读委派、Loop+ 通用只读任务和验收调用不接收子任务写入规则。

开关开启时，宿主按写入冲突选择规则，复杂度和任务规模均不参与。判据如下。

- 同批 Vibe 委派由 [hasSiblingWriteConflict](../../../src/vibeDelegationRuntime.ts) 比较已批准的调用，覆盖尚未启动和因授权目录重叠而串行的调用。补充执行只比较未结束的同伴。两项均有预计路径时按声明比较，否则再比较宿主核验的授权目录。Loop 和 Loop+ 从当前任务记录取得同一父任务中其他待执行或运行中的写入成员。
- [getWriteScopeConflict](../../../src/shared/writeScope.ts) 比较规范化后的非空冲突组和写入路径，组相同、路径相同或目录包含均命中。宿主同时按工作区比对正在执行的其他父任务和其他模式的子任务，每次尝试在 `finally` 释放登记。开关关闭时仍登记本次范围，便于之后开启时判断重叠。现有调度互斥和写权限校验保持独立。
- 可信工作区还会对工作区内声明的路径执行只读 `git status`，使用字面路径、禁用可选锁和文件监控，超时为 3 秒。目标上的暂存、未暂存、未跟踪改动均为冲突证据。没有可用路径或 Git 未返回改动时，仍按其他证据判定。

命中任一条件时，`appendSubtaskWriteRule` 明确要求模型先基于原工作区 HEAD 创建独立 worktree，默认使用 `git worktree add --detach`。授权范围或工具能力不允许时停止写入并报告。其余子任务只能直接在当前工作区修改，写入前复核目标和 Git 状态，发现覆盖风险时停写并报告。宿主不创建、切换、回写或清理工作树。关闭时使用本轮直接写入规则，保留用户明确要求 Git worktree 的例外。

原工作区路径标明文件回写目标。将其称为“合并目标”容易使模型主动提交并执行 `git merge --ff-only`，推进当前分支。共享规则对直接修改和隔离开发均要求默认保留未暂存、未提交的变更，授权范围按具体 Git 操作区分。模型清理临时工作树前须核对文件差异、HEAD 和暂存区，遇冲突或无法核实时保留现场。详见[功能清单](../product-specs/FEATURE_INVENTORY.md#当前清单)。

复选框与标签共用悬停区域。说明气泡使用现有的 Webview 浮层主题样式，定位在控件上方，窄面板内自动换行并限制在视口宽度内。键盘焦点也可触发，按 Escape 可关闭。

## 对话草稿提交快照

Webview 初次提交时捕获当前 Tab、CLI、会话、原始正文、输入修订号、实际参与提交的文件与选区标识，以及自动上下文的手动移除状态。冲突弹窗、Loop+ 验收弹窗和暂停、追加请求的本地在途状态沿用该快照。直接发送及入队成功、暂停就绪、追加确认分别调用同一比较和清理逻辑。清理时对比当前草稿，匹配后同时清除正文和引用。宿主消息、队列和持久化格式沿用既有契约。回归见 `src/test/webview/clipagescriptruntimecoverage.test.ts` 与 `src/test/webview/promptQueuePolicy.test.ts`。

## Webview 弹窗关闭控件

`renderChatModal`、`renderPanelDialog` 和原生 `dialog` 使用的 `renderModalHeader` 都要求提供关闭控件的 ID 和读屏名称，由共享标题栏生成右上角按钮及 SVG。CLI 配置管理把同一 SVG 路径接入 Ant Design 的 `ConfigProvider` 和确认弹窗入口。只负责退出的操作由关闭控件统一承接，适用的 Escape、焦点恢复和正在提交时的关闭限制由各弹窗处理。

## Loop 任务内模型切换

群聊「切模型」是独立于继续执行的任务内路由变更。`src/loopModelSwitch.ts` 按各角色绑定 CLI 当前配置复用现有下拉选项，分别选择模型与思考力度，整体校验后保存 `modelRouting`、配置身份及 `originProfile` 对应角色的 `*ThinkingMode`，不修改全局模型偏好、CLI 或任务模式。力度选项随所选模型更新，DSH 使用配置声明的模型能力，无支持时禁用；旧消息省略 `thinkingModes` 时保留原力度。群聊继续执行仅提交继续说明，沿用任务最新路由；主任务 Tab 直接继续仍接受已有下拉选择，并先更新任务路由与显式提交的角色力度，未提交的角色设置保持不变，避免后续调用读回旧快照。

模型路由及思考力度在调用启动边界读取，而不是在循环启动时永久缓存。经典 Loop 每轮、子任务重试和 Loop+ 角色适配器读取最新持久化路由与 `originProfile`；最终 `runPromptNow` 在配置队列就绪后再次刷新本次角色模型与 `thinkingModeOverride`，避免排队期间旧 prompt 覆盖新选择。前端、后端、全栈与通用分析使用各自已有角色解析，通用分析沿用主模型力度；普通对话与独立群聊提问不受影响。已开始的调用不打断。

Pi 的 Loop 角色在配置快照中读取档案模型及逐模型思考档位。普通会话仍读取原生 RPC 的当前模型，Loop 使用各角色的档案标识及完整模型引用，并在启动边界将界面的 `ultra` 转为原生 `max`。

新任务从 `handleSendPromptMessage` 保存面板提交的角色配置。Pi 担任主任务时沿用主子模型快照，保留经典 Loop 的子路由及 Loop+ 的全栈、分离模式和对应角色。跨 CLI 前端角色使用其绑定 CLI 解析思考力度，该规则也适用于 Pi 执行前端任务。

`src/extensionHost/loopModelSwitchResume.ts` 恢复停止的未完成执行。经典 Loop 仅启动不在执行的开放子任务，复用原子会话和现有重试/收尾链路，等待原控制器退出后按活跃子任务门禁唤醒主任务；Loop+ 复用调度器的开放 attempt，不重启活跃同级。冷宿主通过显式恢复重建控制器，必须从子任务记录保留 `taskType` 和 `codingDelivery`，避免分离模式的前端任务恢复成后端路由；群聊“继续执行”在恢复原配置后也调用同一协调器，自动恢复中断开放项，保持已保存的模型与思考力度；经典子任务完成后的回调仅继续主任务，不重复恢复子任务，Loop+ 的继续说明进入现有用户消息队列。

## Codex thread 写入者所有权

连接池 key 是进程配置身份，不是会话写入锁。配置指纹、cwd 或启动参数变化可让同一扩展宿主同时保有多个 app-server。runner 的单实例操作队列不足以保护同一 HOME 下同一 thread 在不同 runner / 连接之间迁移。

`CodexAppServerConnection.withThread` 为完整 turn / compact 提供宿主内 HOME + threadId 互斥，重复请求直接拒绝；加载缓存、未完成 resume 和已关闭但尚未退出的进程共同作为交接事实来源。放弃请求后仍跟踪迟到的 start / resume 结果，不能因为 listener 删除就遗失真实持锁者。首次新建会话用活动 owner 保护，获得 ID 后也不能被另一 runner 抢占。

交接保留旧进程的其它 listener，只 unsubscribe 目标 thread；回包成功不提前清缓存，等待 closed / notLoaded 或实际进程退出，75 秒有界等待且检查用户取消。逻辑 shutdown 只释放路由/请求，不提前释放进程所有权。无法确认、旧 owner 活动及未知外部 writer 都明确失败，不隐藏重试，也不扩展为跨宿主强制锁恢复。Windows 进程树终止请求与退出确认分开处理。

压缩和普通轮次共享配置身份，压缩沿用已建立的提问 capability，仍重新计算真实 key。没有新增跨窗口业务锁、持久化会话格式或用户设置；其它 CLI 和 Loop 调度边界不变。详细协议、错误码、诊断与真实验证见 `../references/cli-runtime-reference.md` 的“Codex 会话跨连接交接”。

## AI 对话输入框高度

- Webview 用指针捕获实时调整多行输入框，松手或键盘调整完成后通过 `updateSetting` 持久化 `promptInputHeight`（CSS 像素）；取消拖拽还原原值。宿主拒绝无效更新，保存失败时提示。
- 创建和重载 Webview 时，宿主从 `~/.sinitek_cli/settings.json` 取值并随初始 HTML 渲染；不依赖会话 `PanelState`，切换标签不影响高度。显示高度至少为原来的三行，通常至多为面板高度的一半；面板尺寸变化不写回设置。

## Tab 运行状态与配置协调

- `createExtensionSessionTabsHost` 是状态端口上的薄 Facade。组合根继续拥有当前 CLI/session store，controller/lifecycle 分别拥有标签和会话生命周期；宿主不保存这些值的跨调用镜像，也不在公开方法返回或 Promise 收尾时统一回写。查询及跨工作区 retention cleanup 通过现有 getter 访问当前状态，清理成功或失败都不能覆盖等待期间的新选择/存储；`loadSessionStore` 只返回 lifecycle 结果，由调用者决定是否接管。同步历史投影和明确的 session 更新使用函数内局部 store，CLI 只有明确切换路径才提交。保留原工厂端口及组合根接线，异步关闭/恢复仍按目标标签校验，沿用正文、配置恢复和面板校准顺序。回归见 `src/test/session/sessionTabCliSwitch.test.ts`。

- 普通 `runPrompt` 在会话接管和健康检查后读取复用会话的消息，使用当前预加载用户消息之前的历史判断上一任务是否为 Loop 或 Loop+。切换时仅在 `modelPrompt` 末尾补充 Vibe 模式说明，原始用户消息照常展示。新会话、连续 Vibe、Loop 问答和带 Loop 任务归属的调用沿用各自的提示词。

- Webview 为每个 Tab 保留当前 CLI 的显式 `interactiveModeSelection`，模式下拉变更时更新；同 CLI 的后续状态快照和自动历史推断优先使用该选择。未选择的 Tab 保持原有主任务 Loop / Loop+、其它 coding 的推断。CLI 不同的旧选择不复用，关闭 Tab 随运行态清除；该字段只存在于当前页面，不扩展持久化格式。发送处理器不重新激活当前 Tab，已完成 Loop / Loop+ 选择 Vibe 后复用原会话走普通 `runPrompt`。
- 普通发送与 Loop 系列共用即时提示词预览和等待反馈，细节见[发送与启动反馈](loop-plus-scheduling.md#发送与启动反馈)。完整面板配置/模型刷新仅在后台展示，真实用户消息先发布；配置校验、会话交接与压缩仍按实际状态等待。

- 同一 CLI + session 在启动时自动归属当前目标 Tab：公共执行入口先停止其它占用任务并关闭重复 Tab（含空闲旧 Tab），交互宿主在异步配置/会话准备前后再次接管，非交互执行也在启动前复核。实际运行绑定与标签绑定同时参与检查；不同 CLI 或会话保持并行，不删除会话历史。同 Tab 的交互重入仍拒绝；停止或关闭未完成则不启动替代调用，保留 `SESSION_RUN_ACTIVE` 门禁。此接管不替代 Codex 底层 HOME + thread 写锁交接。
- 接管期间复核工作区、目标标签对象与会话绑定；已取消、换绑或被关闭目标的准备流程不能迟到启动。停止旧任务后重新加载消息，保留旧轮停止记录和新轮输入。回归见 `src/test/extensionHost/sessionTabOwnership.test.ts`、`src/test/extensionHost/promptInteractiveRuntime.test.ts` 和 `src/test/session/sessionTabCliSwitch.test.ts`。
- 运行收尾及 Codex 的迟到 thread/taskList 回调只操作所属 runId。宿主发布完整面板状态后立即校准运行态，并响应 Webview 每分钟的复核。校准按标签和任务身份分别传递主任务运行状态和该标签的 CLI 轮次状态。普通 Loop+ 优先按工作区、标签、CLI 和会话匹配活动主任务，其余沿用现有标签上下文。单轮收尾只清理该轮计时，前台控件与后台标签共同读取主任务运行状态。子任务依据自身执行恢复，迟到的旧任务校准会在标签换绑后被忽略。
- 新创建的 Loop / Loop+ 子任务标签在启动准备期间保留带父任务/子任务身份的临时运行归属。首次完整面板状态据此投影子任务角色、运行标签和关闭保护；终态消息或调用收尾清理临时归属，实际 runner 接手期间运行状态连续。
- 轮询响应回传该次请求的 `requestedAt`，避免过期停止结果清除后来启动的运行；完整面板状态随后的宿主主动校准不继承旧轮询时间戳，可以立即清理真实终态。
- 历史完成摘要只能从最近用户消息之后恢复；新用户消息立即清空旧摘要，新任务运行时清除历史完成状态。完成后的上下文压缩保留 Vibe 完成标记，压缩运行态结束后重新显示完成绿底。正常完成仍由 Loop+ adapter 自动关闭子任务 Tab；失败或中断保留诊断，同会话被新 Tab 接管时关闭旧 Tab，诊断仍保存在会话历史。回归见 `src/test/extensionHost/promptInteractiveRuntime.test.ts`、`src/test/webview/tabRunStatus.test.ts`、`src/test/extensionHost/loopPlusRuntimeIntegration.test.ts`。
- 手动关闭先由 Webview 隐藏标签并屏蔽仍包含该标签的旧快照。宿主接受后发送轻量 `conversationTabClosed`，运行态缓存此时才回收；若拒绝则通过 `conversationTabCloseRejected` 恢复标签。手动关闭把 runner 清理延后到独立事件循环回合，释放时复查引用；自动关闭、所有权接管和重置仍沿用原收尾语义。后台关闭不重选当前会话、不重放正文；活动关闭立即切到回退标签，仍由配置恢复和全量状态校准。运行锁、最后标签保护与磁盘会话保留不变。
- 手动新建在 Webview 插入加载中的标签，以临时生成的 `tabId` 关联请求。宿主验证标识格式和唯一性，由宿主创建并持久化真实标签，以同一 ID 发送 `state`、目标 `setMessages` 和 `conversationTabCreateSettled`。完成前保留本地选中项并阻止向加载标签发送，旧全量快照不能吞掉占位标签；关闭加载标签后忽略迟到的创建回执。
- 手动新建时，宿主将当前 CLI 最近使用的 `interactiveMode` 应用到新标签，Webview 占位标签同步沿用当前活动模式。成功重置时，宿主读取当前标签的 CLI 模式并应用到空会话，不改变模式。已有标签的模式推断和历史恢复规则不变。
- 手动切换与活动关闭后的回退先发送带目标 `tabId` 的消息快照，再等待配置恢复及全量状态。Webview 区分尚未收到快照与已加载空会话，等待时展示可访问的中文加载状态；长历史以每批 48 条异步创建，连续指令跨批保留同一组，代际检查禁止旧批次提交到新标签。未完成视图不进入缓存，原有消息清理、折叠与滚动规则继续适用。
- 重置会话先创建新标签再关闭旧标签，不能套用普通关闭的轻量确认：客户端尚无新标签，提前确认会暂时选中邻居并破坏待提交配置的保留判断。重置显式禁用提前确认，并在新标签仍活动时发布完整状态和空会话消息。回归见 `src/test/session/sessionTabCliSwitch.test.ts`、`src/test/webview/conversationTabClose.test.ts`。

- Tab 展示先判断 `isConversationTabRunning`，再判断错误标记。运行中的 trace/system 错误可能来自可恢复工具失败，不直接判定任务终止；终态仍由宿主 `runStatus` 驱动。保留错误气泡和原有成功、重试、输出恢复逻辑。
- 回放按钮和 Tab 红框共用每个 Tab 的回放速度分级。已有回放的运行中普通任务和 Loop 子任务，以最近一条非空 `rawStreamDelta` 或 `runActivity` 为准，静默满 45 秒显示“慢”，满 5 分钟显示“极慢”并加红框。前后台独立计时，恢复活动、结束运行或重置回放时清除停滞标记。回归见 `src/test/webview/clipagescriptruntimecoverage.test.ts`。
- Loop 和 Loop+ 的非运行中主任务 Tab 从宿主快照的 `loopTaskStatus` 读取整体状态。`completed` 显示主题绿色背景，`needs-review` 复用现有红色边框，两个状态都有屏幕阅读器描述。回归见 `src/test/webview/clipagescriptruntimecoverage.test.ts`。
- Webview 每 Tab 的 `lastRunStatus` 仅保存在内存，宿主 `runStatus` 事件更新后，消息推断不得覆盖明确的成功终态 `end`，自动重试排队提示同样遵守此保护。新用户消息、新运行和会话重置释放上一轮成功保护；明确的 `error` 始终可标记失败，未收到成功终态的空闲错误仍可展示。关闭/工作区切换复用运行态回收，不新增持久化字段；回归见 `src/test/webview/tabRunStatus.test.ts`。
- `SharedRuntimeConfig` 仅以原子快照同步当前档案选择，不提供跨窗口互斥锁或执行租约。各窗口独立执行操作，最后完成的共享选择写入生效；任务按启动准备时读取到的当前配置运行。
- 回归覆盖无锁并发读写、剩余配置校验、陈旧档案快照不再进入派发、会话交接及压缩按当前配置运行。
- Vibe 的显式暂停发送使用 `sendPrompt.pauseBeforeSend`。宿主 `PromptRunHandoff` 按 Tab 跟踪完整调用，先取消仍在准备的旧调用并请求停止，再等待调用收尾与原生停止确认；不会用 UI `stopped` 事件或 Map 删除推断完整停止。Codex 先等待 `turn/interrupt` 应答，再复用 `releaseThreadForHandoff` 的卸载/实际退出证据，使用同一 HOME + thread 门禁阻止确认期间重入，保留其它会话。90 秒超时后中止确认资格，不迟到提交；会话/工作区变化与重复提交均拒绝发送。Webview 收到确认后才清空匹配的输入；Loop 主任务仍走既有排队路径。

## 对话 Markdown 链接边界

`chatMarkdown.ts` 用共享的 `normalizeChatLinkSource` 校验链接并渲染带 `data-chat-link` 的锚点；普通消息区与群聊点击委托发送 `openChatLink`，阻止 Webview 默认导航。图片按钮及下载已处理的点击不再触发外围链接。`viewProvider.ts` 和 `loopGroupChatPanel.ts` 在业务消息路由前调用 `chatLinkHost.ts`；打开操作只由点击触发，宿主重复校验来源。

本地路径复用现有图片资源路径解析（首个工作区、home、file URI、Windows/UNC），不复制另一套平台规则；允许 sandbox 绝对路径，但不为缺失文件猜测映射。宿主检查存在性后分流图片预览、Markdown 内置预览、目录定位和 `vscode.open` 默认/扩展编辑器；代码位置转换为零基 selection，其他片段保留。HTTP(S) 仅用 `env.openExternal`，禁止任意命令或脚本协议。PDF/Office 的可视化依赖已安装的预览扩展，无法打开时给出中文提示及需要用户显式选择的系统打开方式，不引入新依赖或在 Webview 执行文档脚本。

PDF/Office 在打开前检查已安装扩展的 `contributes.customEditors` 文件类型声明，命中后通过 `vscode.openWith` 打开对应预览器；没有预览器时直接显示选择打开方式、系统应用或查找预览扩展的中文恢复入口，避免默认二进制文本编辑器虽然返回成功却无法预览的假成功。

## 分工与设计选择

`ConfiguredModelRepository` 是小型、显式、实例级 Repository，不是新的选择策略框架。原宿主混合了配置 I/O、解析、五类缓存、异常降级和选择/角色编排；现在前四项归仓储，后者继续归宿主与已有策略。五个 Map 只有一份，按原来的 `string | null` 档案键分开存储，各宿主创建独立仓储。`undefined` 仍表示没有指定/未加载，不等价于合法的 `null` 原生配置缓存键。

仓储的 `ConfiguredModelReadPort` 从 ConfigService 的真实返回签名提炼 `content` / `configContent`，只暴露当前配置、DSH 档案和 Grok 原生 TOML 三个读取能力。`configService` 只作 type-only 引用；运行时读取函数和非等待式错误报告函数由宿主注入。不传全量宿主 deps，不引入配置单例、VS Code、Webview 或 extension 组合根。保存、路径规范化、互斥/租约、配置应用与凭据处理仍属于既有服务。

宿主提交 `loadedConfigStates` 时同时提交该批配置派生模型。选择策略的 getter 每次读取仓储的当前值。历史 Tab 恢复的 Grok、Kimi 校验按历史路由的明确档案 ID 读取，Kimi 编辑保存后用编辑目标的 ID 更新候选。两处继续复用同一个仓储。

## CLI 共享核心与平台策略边界

`src/cli/types.ts#CliCapabilityResult` 是跨平台复用的判别联合，结果带 `supported`、`cli`、`feature`，不支持时还带 `reason`。运行参数、模型导入、模型选择和全局 Skills 等策略直接复用该形状；运行配置、压缩和 Loop+ route 需要附带策略或领域诊断，因此保留字段收窄的同类判别联合。它们只表示当前代码和回归已经核对的功能边界，不表示各 CLI 使用同一种原生协议。共享核心保留编排顺序、状态持有、取消/收口、身份校验和错误投影；平台策略保留启动参数、协议帧、配置字段、模型 wire、原生会话 ID 及平台特有的终态语义。策略表是唯一注册入口，Facade 负责校验输入和把能力结果交给调用方，不在共享层复制平台条件分支。

| 能力边界 | 共享入口与当前策略事实 | unsupported 的处理位置 |
| --- | --- | --- |
| 运行模式与参数 | `cliExecutionPolicy.ts` 统一查询模式。Codex、Claude、Grok、DSH、Kimi Code、ZCode、Pi 只注册 `interactive`，OpenCode 注册 `one-shot` 与 `parallel`，首个主任务仍要求 interactive。`cliRunArgStrategies.ts` 按 CLI 生成参数和 prompt 投递，DSH、Kimi Code、ZCode 的 one-shot prompt argument 仍是未验证能力。 | 运行入口通过 `CLI_CAPABILITY_UNSUPPORTED` 拒绝不支持的模式或参数，先于 CLI 启动。模式可用不替代参数和原生协议检查。 |
| 交互会话 | `InteractiveRunnerManager` 共享 runner 查找、复用、登记、释放和 idle timer。`interactiveTurnStrategy.ts` 目前注册 Codex、Claude、Grok、DSH、Kimi Code、ZCode、Pi，OpenCode 没有交互回合策略。Codex app-server、Claude SDK、Grok app-server、DSH/Kimi ACP、ZCode Protocol 和 Pi RPC 的事件、会话恢复和终态仍由各自 adapter 负责。 | 回合入口返回带 CLI 和 feature 的结构化 unsupported 错误，不创建 runner，也不把另一协议的回执当作当前 CLI 的会话证据。 |
| 配置与模型 | `cliRuntimeConfigStrategies.ts` 按 profile、外部配置读写/备份、独立 MCP 文档和 profile skills 分项查询。`cliModelSelectionStrategies.ts` 区分普通模型选择与 Loop 角色模型选择，Claude 没有模型选择，OpenCode 和 Pi 仅提供 Loop 角色模型选择，其余策略按各自原生配置来源解析。模型导入策略为每个已注册平台提供统一 Facade，但 provider 协议未知时单独禁用该 provider。 | 调用方在配置或模型操作前查询对应策略能力，模型导入 Facade 在 discovery/import 前复核并抛出带原因的错误。未知 provider 协议被标为 provider 级不可用，缺少凭据不被误报为 CLI 能力缺失。 |
| 上下文压缩 | `contextCompactionRunner.ts` 先选能力，再调用 `contextCompaction/*` 的 CLI 策略。当前 DSH 没有压缩策略，其他已注册 CLI 由各自 native 或 fallback 实现处理，另须满足交互 host 条件。 | 不支持或 host 不满足时返回 `false`，非静默调用才追加压缩不可用消息，不启动压缩 prompt。每个策略仍保留自己的原生命令、回执和恢复语义。 |
| Vibe 委派 | `vibeDelegationCapabilities.ts` 共享目标身份、模型和 thinking 选项的查询与修订校验。原生会话公告为 `unknown`、明确不支持或可用时分别保留状态，执行权限、工作区边界和会话来源仍由委派准入层独立核验。 | 不支持的 thinking 选项在 `validateRun` 返回 `UNSUPPORTED_CAPABILITY`，目标不可用返回 `TARGET_UNAVAILABLE`，均在登记子任务或启动 CLI 前结束。 |
| Loop+ review | `supportsLoopPlusCloneReview` 与 `loopPlusReviewRoutes.ts` 只为 Codex、Grok、Pi 建立可验证的主会话绑定、模型/思考复核和 fork/clone 路由。它们分别沿 Codex thread、Grok ACP 和 Pi session file 的原生身份工作。 | 其它 CLI 的 `readCapability` 返回 `unverified-cli`，review runner/调度器将该槽回退主任务验收；普通交互策略的存在不能推导 clone review 支持。 |

能力查询只在调用边界报告已核对的功能。参数与运行模式由执行入口拒绝，交互回合由 strategy facade 返回结构化错误，配置/模型由 Facade 复核并保留原因，压缩返回布尔失败并按静默规则展示，委派返回协议化拒绝，Loop+ review 记录 `unverified-cli` 并沿既有 fallback。相关回归集中在 `src/test/cli/cliExecutionPolicy.test.ts`、`src/test/cli/cliRunArgStrategies.test.ts`、`src/test/config/cliruntimeconfigstrategies.test.ts`、`src/test/config/modelimportplatformstrategies.test.ts`、`src/test/core/contextCompactionRunner.test.ts`、`src/test/extensionHost/cliModelSelectionStrategies.test.ts`、`src/test/extensionHost/interactiveTurnStrategy.test.ts`、`src/test/extensionHost/loopPlusReviewRoutes.test.ts` 和 `src/test/extensionHost/vibeDelegationCapabilities.test.ts`。

## 手工管理模型的档案引用

`modelSettings` 将模型改名和删除交给 `modelSelectionStore`，再保存返回的 store。两种操作共用档案内的引用更新，涵盖普通对话选择、经典主子角色标记和选择、旧前端槽、Loop+ 前端与全栈显式模型及各角色按模型保存的思考力度。改名按大小写不敏感的模型名匹配，删除移除命中的引用。显式默认空串、全栈 seed 标记及其他档案独立保留。CLI 共享思考力度在改名时可补到尚无记录的新名，原名和已有新名值继续供其他档案使用。

## 刷新契约

主动刷新与心跳共用 `createConfigHeartbeatCoordinator` 的发布入口。每次请求捕获工作区、CLI 和窗口内序号。全量读取取得各 CLI 的档案 ID 和共享修订号，模型读取直接使用对应 CLI 的 ID。Codex、Grok、Kimi Code、ZCode、DSH 与 OpenCode 的角色数据先暂存。提交前复核共享档案 ID、修订号和本地配置写入代次，若变化则丢弃本批并重新读取一次。提交时核对窗口内请求仍有效，再同步提交工作区档案偏好、模型仓储和 OpenCode 角色状态，更新心跳基线并向 Webview 发布。心跳同时比较非当前 CLI 的共享修订号，同档案保存亦会刷新候选。聊天面板先收到新状态，再收到应用成功消息。

### 普通 Vibe 与委派查询的选项投影

- **单次委派的规则交付。** [交互运行时](../../../src/extensionHost/promptInteractiveRuntime.ts) 对 Vibe 子任务的初始和重试提示均传入 `vibeChild`。[提示构造](../../../src/promptRuntime.ts) 在生成规则索引时直接内联所选正文，避免在没有文件工具或补发机会的子会话中请求读取安装目录。隔离 Grok 不要求使用 `todo_write`。普通父轮仍按原配置投递规则。子任务只返回规则补发标记时，[委派运行时](../../../src/vibeDelegationRuntime.ts) 在发布完成和自动关闭前将任务标为失败。
- **目标身份与只读查询。** 父 Vibe 的 `vibe_list_clis`、`vibe_get_options` 接到同一套宿主能力服务。`modelSettings.ts` 通过目标 CLI 的 `readSharedConfigSelection` 取得已确认的激活档案 ID 和共享修订，结合当前工作区、档案读取结果、CLI 启用设置及命令解析构造目标身份。`listClis()` 按 `CLI_LIST` 顺序返回目录，保留不可用及待核验条目。停用、命令无法解析或激活档案无效时为 `unavailable`，其余目标在没有已确认的全授权限制时为 `pending_verification`。此状态允许继续校验选项，执行权限由本轮准入核验。`getOptions({ cli, model? })` 按目标身份读取并解析激活档案，复核工作区、档案 ID 与共享修订后，结合普通 Vibe 的已保存偏好和适用的会话快照，返回模型、对应力度、来源和 `revision`。修订由工作区、档案 ID、档案修订、适用的会话修订、目录状态和选项内容共同生成。查询只读，不应用配置、不写模型偏好。配置草稿和父 Tab 的模型选择均不参与目标解析，查询也不启动目标 CLI 或发送模型请求。[宿主入口](../../../src/extensionHost/vibeDelegationHost.ts) · [档案与模型来源](../../../src/extensionHost/modelSettings.ts) · [能力服务](../../../src/extensionHost/vibeDelegationCapabilities.ts)
- **共享模型与力度规则。** 宿主从模型仓储和选择策略生成 `PanelState`，其中含候选、标签、当前值、配置默认值及按模型索引的 DSH 力度。普通面板的 `updateModelSelectOptions` 和宿主查询复用 `cliModelStrategies.ts` 中的 `projectVibeModelSelection`，`syncGenericThinkingOptions` 和宿主查询复用 `projectVibeThinkingSelection`。OpenCode 另共用主模型引用投影，普通 Pi 模型下拉直接使用绑定会话的模型列表。OpenCode 普通 Vibe 使用独立主模型及力度控件，主模型保留完整引用，力度缺省为 `medium`。Claude 跟随档案，普通模型下拉隐藏。Codex 档案未指定模型且沿用默认时，普通下拉中的「默认」取值为空串，查询在 `selected` 和 `defaultValue` 中保留空串作为继承元数据。委派省略 `model` 时，该默认解析为 `null`，显式传入空串返回 `INVALID_OPTION`。管理项 `__manage__` 及加载或空列表占位由控件补上，管理操作打开对话框，显式模型覆盖须匹配已启用的非空候选。普通选择继续通过 `selectCliModel`、`updateSetting` 或 OpenCode 对应设置提交，Pi 的控件通过匹配 Tab、会话和档案的消息修改原生会话。[Webview 投影](../../../src/webview/viewContentScript/cliModelStrategies.ts) · [模型控件](../../../src/webview/viewContentScript/modelManager.ts) · [力度控件](../../../src/webview/viewContentScript/modelAndPanelState.ts) · [宿主模型消息](../../../src/panelMessageHandlers/session.ts)
- **模型切换与一次性参数。** DSH 的普通下拉与查询都按所选模型的档案声明筛选力度，优先使用普通 Vibe 的按模型偏好，缺省时读取工作区力度，再按有效候选投影。普通 Vibe 换模型后，DSH 按新模型刷新候选，等待宿主回传新模型的偏好，避免用旧模型的值触发回写。ZCode 和 Kimi Code 先清除旧公告，再等待原生更新。输入区只通过普通发送提交用户原文，不生成额外的表单授权。父轮通过 `vibe_get_options` 查询选项，再通过 `vibe_run` 提交当前修订及一次性参数。留空表示沿用目标的当前值或默认行为，显式 `off` 须在可选列表中。委派覆盖随执行配置传入子调用，普通下拉的偏好由设置入口持久化。[委派卡片](../../../src/webview/viewContentScript/vibeDelegation.ts) · [选项数据契约](../../../src/vibeDelegationTypes.ts) · [子调用参数](../../../src/extensionHost/vibeDelegationChild.ts)
- **原生公告与有效候选。** Kimi Code、ZCode 和 Pi 查询可复用当前宿主内仍有效的普通原生会话公告。快照按 CLI、工作区、档案 ID 和档案修订匹配，力度还按目标模型匹配，会话代次参与选项修订。尚无匹配公告时，力度状态为 `unknown`，候选禁用，当前力度为空。明确公告空列表时，力度状态为 `ready`，有效候选为空。原生公告只影响选项依据，不能把执行状态升级为可执行，也不能覆盖既有的 `unavailable`。Kimi Code 仅公告 `off`、`on` 时，这两个开关值均不进入普通力度候选。Pi 保留原生 `provider/model`，公告 `max` 时允许 `ultra` 映射为原生 `max`。保存过的偏好只有在当前启用候选中才可作为查询选中值。显式力度须命中启用候选，省略力度且无有效选中值时，`validateRun` 返回 `thinkingMode: null`，原生目标仍须在子会话内复核。[原生快照与发送核验](../../../src/extensionHost/vibeDelegationNativeOptions.ts) · [宿主能力测试](../../../src/test/extensionHost/vibeDelegationCapabilities.test.ts) · [实际能力服务与生成 Webview 对照](../../../src/test/webview/vibeDelegationOptions.test.ts)

### Vibe 委派在扩展宿主重启后的恢复

委派运行时只在当前扩展宿主进程内持有授权、提案和活动任务。`vibeDelegationStatus` 优先发布当前 Tab 和所查回合的运行时状态，查不到对应状态才读取历史快照。宿主在持久化时把展示快照附到原父用户消息，并绑定工作区、父 CLI、父会话、原消息 ID 和回合 ID。写入快照和读取旧快照均剥离状态级 `grant`、`proposal`、`writeScopes` 和 `taskWriteRoots`，并剥离每个任务上的 `writeScopes` 和 `taskWriteRoots`。恢复只读取当前工作区、已登记父会话中与原用户消息关联的快照，标记 `recovery: "restarted"` 和 `revoked: true`。历史卡片只提供展示和查看已核验子会话的入口。未消费授权在重启后失效，历史记录不能重新授予权限或恢复执行。

未完成或无法核实终态的任务恢复为 `unknown`，并带有 `RESTART_STATE_UNKNOWN`。完成和已开始的失败须有结束时间及已核验的子会话才能保留终态。取消须有结束时间，若记录了子会话也须核验其归属。未开始且未绑定子会话的失败保留原失败。会话核验失败时移除子会话和子 Tab 引用。打开历史子会话前再次核对子 CLI 会话记录、会话内原提示词及 Tab 归属。历史状态查询只返回展示快照，历史任务不能再次停止或执行。旧消息没有快照时继续按普通历史消息显示。[恢复状态宿主](../../../src/extensionHost/vibeDelegationHost.ts) · [父消息快照存取](../../../src/extension.ts) · [恢复回归](../../../src/test/extensionHost/vibeDelegationHost.test.ts) · [Webview 展示](../../../src/webview/viewContentScript/vibeDelegation.ts)

### modelSettings 状态所有权

`modelSettings.ts` 仍持有 `currentCli`、`modelStore`、`workspaceSettings`、`promptHistoryStore`、两份 OpenCode thinking 状态、OpenCode 模型投影、thinking 上下文键、配置 ID、精确模型、请求序号和工作区键这 12 个宿主字段及其事实 getter/setter。`modelSettingsStateOwnership.ts` 通过组合注入的字段访问器和本地状态投影协调快照、深克隆、结构相等比较、只提交本次拥有键的更新，以及按键异步锁。共享键按调用顺序收口，互不相交的键可以并发；提交前发现外部 getter 已被改写时保留外部值。正常完成和拒绝都会提交仍满足初始快照的独立变更并释放锁。刷新方法继续在业务层校验当前 CLI、工作区和请求身份，协调器不改变刷新顺序、公开 host 返回面或持久化格式。

### interactiveTurnTracePresenter 展示边界

`src/extensionHost/interactiveTurnTracePresenter.ts` 由 DSH、Grok、Kimi Code 的交互轮次 Strategy 显式组合，集中它们重复的 `onTrace` 与 `onEvent` 展示映射。工具调用按 `toolCallId` 复用 trace message ID，thinking trace 走 thinking 展示通道，原始 ACP event 保留原值用于 trace 和调试展示。Presenter 接收最小 `InteractiveTurnAttemptPort` 投影以及调用方提供的 run-ownership 谓词，并在分配 ID、发消息或记录事件前校验所有权。各 Strategy 负责 runner 启停与取消、CLI 特有事件、Kimi compaction/mode 通知、Grok/DSH 终态及 usage 来源。

### openCodeExportDecoder 导出格式边界

`src/cli/openCodeExportDecoder.ts` 是 `opencode export` 的纯输入 Decoder，负责检查导出 envelope、确定应消费的 assistant message，并将该 message 与其 parts 适配成 `openCodeRunOutput.ts` 累加器可消费的 records。存在多个 assistant 且没有可判定的目标时拒绝猜测；存在 message ID 时保留 last-known 和 later-stop 回退顺序。选择过程沿导出记录有界遍历，选择状态限于 ID 集合。Decoder 只接收导出值并调用格式转换辅助函数，进程输出捕获由 `commandRunner.ts` 管理。

`src/cli/openCodeRunOutput.ts` 负责 JSONL/stdout 的既有解析、记录累计、错误与最终答复判定；导出记录由 Decoder 直接送入相同 accumulator，使 parts 归一化和 synthetic stop 复用 JSONL 终态规则。`parseOpenCodeExportStdout` 保持兼容签名，`commandRunner.ts` 持有 `opencode export` 捕获进程输出的副作用与 recovery facade；普通 stdout 继续使用原有解析路径。

| CLI | 读取源与字段顺序 | 读取失败缓存 |
| --- | --- | --- |
| Codex | `getCurrentConfig("codex")`，`configContent ?? content ?? ""` | `null` |
| Grok | `readGrokConfigText()`，不按档案内容替代 | 空 models/labels、defaultModel null、error |
| DSH | 有 configId 用 `getConfigById("dsh", id)`，否则当前配置；`content ?? configContent ?? ""` | 同上，另有空 `wireByModelId` / `reasoningOptionsByModelId` |
| Kimi Code | 当前配置的 `content ?? ""` | 同上，另有 `thinkingEffort: null` / `permissionMode: null` |
| ZCode | 当前配置的 `content ?? ""` | 空 models/labels、defaultModel null、error |

当前批提交时，各 CLI 的读取失败使用表中降级值，其他 CLI 继续刷新。DSH 缺失档案仍产生 `DSH profile was not found.` 的空模型状态。各 CLI 原错误事件名、Error 空消息格式化和异步日志行为沿用。

## 运行前新鲜读取与时序

- DSH：宿主在读取前捕获激活档案 ID，仓储按该 ID 读取档案。同次解析用于选择和验证模型，wire 由 `readDshModelWireForRun` 编码为原 provider tuple。
- Grok、Kimi Code、ZCode 每次执行重读原生配置。Grok 继续使用配置表键，Kimi Code 使用 ACP 模型别名，ZCode 以同次解析结果生成模型 wire 和推理选项。
- Pi canonical 包为 `@earendil-works/pi-coding-agent` 1.10.0，统一安装命令为 `npm install -g --ignore-scripts @earendil-works/pi-coding-agent@latest`。profile 由配置服务保存与选择，`resolvePiProfileConfig` / `buildPiRunArgs` 生成设置：Agent 目录通过 `PI_CODING_AGENT_DIR` 传入，Session 目录通过 `--session-dir` 传入，模型和 thinking 是可选参数。默认目录分别为 `~/.pi/agent` 和所选 Agent 目录下的 `sessions`。插件 profile 不持有 provider 凭据或认证字段，Pi 原生 Agent 配置负责认证。`PiInteractiveRunner` 追加 `--mode rpc`，恢复时可传 `--session <path>`，session file 和 native session ID 由 Pi 管理。面板已接入 profile launch/turn、steer/follow_up、模型/thinking、原生 stats、手动 compact 和成功后自动压缩。PI-10 已在两个隔离 Pi 进程中通过原生 RPC 完成模型调用。正常 Extension Development Host 面板联调仍由 PI-08 验证。
- 这些读取的成功或失败只影响当前执行，展示数据由刷新入口和明确指定档案的编辑或恢复动作提交。跨窗口仍按实际读取和最后一次写入生效。

### 普通 Vibe 委派的执行门禁

- **父轮与选项。** 宿主为当前父 Tab、工作区和用户消息建立回合，消费匹配挑战的完整最终协议帧。交互式、单次与并行运行时将终态交给宿主。匹配原父会话和激活档案后才接受调用或回传结果。父运行失败、缺终态、协议不符或续轮身份变化按对应错误收尾，普通回复按原聊天终态处理。`vibe_run` 先核对授权目标、参数绑定和次数，再调用 `validateRun` 按所选模型重读目标及选项。参数不合法、修订已变化或目标不可用时分别返回 `INVALID_OPTION`、`STALE_OPTIONS` 或 `TARGET_UNAVAILABLE`。[父轮桥接](../../../src/extensionHost/vibeDelegationHost.ts) · [回合编排](../../../src/vibeDelegationRuntime.ts) · [父轮回归](../../../src/test/extensionHost/vibeDelegationHost.test.ts)
- **调用重放与提案批准。** `RegisteredTurn.replies` 在异步校验或执行前按本轮 `callId` 预留回执，以工具名和规范化参数核对重放。相同调用共用同一个待定回执，已准入的 `vibe_run` 返回原 `taskId`，已拒绝的调用返回原错误。重放不重复校验、登记或扣减次数。同一编号更换工具或参数时返回 `DUPLICATE_CALL`，原回执和拒绝记录保留。宿主只从当前用户提交识别委派范围。明确要求立即执行的只读或写入请求且请求 Tab 匹配时，校验成功的分工直接进入 `approve`，不向页面发布临时确认按钮。写入请求还须自动取得当前可信工作区与父轮已核验写入边界的交集。预览、明确要求先确认及等待用户决定的请求保留提案确认流程。所有路径都绑定提案原样参数，重新核对父会话、档案修订、授权、目标选项和目标 CLI 权限。父轮撤销或失效后，异步校验的迟到结果不再推进登记。[调用与提案状态](../../../src/vibeDelegationRuntime.ts) · [批准入口](../../../src/extensionHost/vibeDelegationHost.ts) · [重放回归](../../../src/test/vibeDelegationRuntime.test.ts)
- **自动写入范围与显式确认。** `resolveAutomaticVibeWriteScope` 要求工作区受信且父轮写入边界可核验。父轮 `unrestricted` 时自动范围限于当前工作区根；`workspace-write` 根与工作区求交，并通过 `realpath` 转为规范绝对路径。缺少父轮边界、父轮只读、根无法解析或交集为空时返回 `NOT_AUTHORIZED`，不显示确认卡片且不登记任务。目标 CLI 仍须证明能执行所需边界，并在发送前复核。用户明确要求先看方案或等待确认时，仍走 `vibeDelegationGrant`。该路径按提案 `callId` 接受非空工作区相对目录，正式解析器要求工作区受信、目录存在且位于工作区与可信父轮写入上限内，再绑定规范绝对根。提案身份、目录集合或目录身份变化、目录缺漏或越权均拒绝；配置修订漂移返回 `STALE_OPTIONS`，父轮撤销不消费迟到确认。只读确认附带写目录也拒绝。[自动范围解析](../../../src/extensionHost/vibeDelegationWriteScope.ts) · [宿主批准入口](../../../src/extensionHost/vibeDelegationHost.ts) · [显式确认设计](../../../docs/vibe-cli-delegation.html#consent) · [范围回归](../../../src/test/extensionHost/vibeDelegationWriteScope.test.ts)
- **登记前拒绝与子任务状态。** 已授权或识别为明确委派意图的 `vibe_run` 在登记前被拒绝时，宿主把逐项回执送回原父会话。回执含 `callId`、`tool` 和结构化 `error`，校验若提供 `options` 也一并回传。供 Webview 使用的 `VibeTurnState.rejectedCalls` 从同一份回执投影，仅公开 `callId`、目标 `cli`、`error.code` 和 `error.message`。单项拒绝不分配 `taskId`、子 Tab 或会话，也不生成启动时间。通过准入后才扣减次数并登记到 `tasks`。已登记任务在开始前复核失败也进入 `tasks` 的 `failed` 终态，可能尚未启动子会话。两类状态可同时存在，已登记的运行中任务仍可单项停止，终态正文与证据通过 `vibe_wait` 或宿主收尾只交付一次，后续查询返回进度字段。[回执与终态投影](../../../src/vibeDelegationRuntime.ts) · [宿主回传测试](../../../src/test/extensionHost/vibeDelegationHost.test.ts) · [并存与终态回归](../../../src/test/vibeDelegationRuntime.test.ts)
- **仅有拒绝时的父轮收尾。** 父模型收到拒绝回执后正常答复，若本轮只有 `rejectedCalls`，宿主不再附加 `PARENT_NO_DELEGATION`。自然收尾撤销本轮执行资格，同时保留绑定原父 Tab、回合和用户消息的拒绝记录。当前父轮仍可按身份查询该状态。若有未交付的已登记任务，宿主仍等待其结算并回传终态。父调用实际失败、缺少终态、协议错误或续轮身份变化仍走各自门禁；拒绝记录不会把这些情况转成自然收尾。[父轮收尾与状态查询](../../../src/extensionHost/vibeDelegationHost.ts) · [仅拒绝回归](../../../src/test/extensionHost/vibeDelegationHost.test.ts)
- **Webview 父消息快照。** `vibeDelegationState` 按已知 Tab 和 `turnId` 暂存在页面。带 `rejectedCalls` 的快照先等原父用户消息加载并有可挂载的消息节点，再渲染逐项原因。可见位置优先选该轮发起请求下方，其次是选项查询下方，缺少对应帧时回到原用户消息。跳过内部工具回传，遇到下一条用户请求即停止查找。已绑定 `userMessageId` 的回合拒绝改绑，较旧的 `sequence` 被忽略。同序号、父消息和会话相同且没有待结算的页面操作时直接复用已有卡片。拒绝行与任务状态分别渲染，自然收尾后仍保留拒绝原因。[页面状态与挂载](../../../src/webview/viewContentScript/vibeDelegation.ts) · [宿主与页面回归](../../../src/test/webview/vibeDelegationGrantIntegration.test.ts)
- **点名比较与工具消息。** 普通发送的明确只读多目标比较默认自动执行。父模型可先查询一轮选项，再为各目标提交含相同来源、时间与数据的独立任务。缺项、提前结束或帧头不匹配时，宿主按原问题和重新查询的修订生成新调用，忽略无效帧的所有参数。用户要求先确认时仍展示提案。自动比较时宿主等待各项结算，将回执和可用结果一次性交回原父会话。没有匹配的比较请求时，错误帧显示失败。普通续轮不提前显示完成提示。[协议](../../../src/vibeDelegationProtocol.ts) · [父会话](../../../src/extensionHost/vibeDelegationHost.ts)
  - Webview 使用[展示解析器](../../../src/webview/vibeRequestDisplay.ts)按顺序拆分助手消息中的正文和多个委派调用块。保留 Markdown、示例和引用，按相同提示词合并展开区。委派请求独立于折叠的指令组，流式正文变为请求时重新分组。按允许的操作和 CLI 名称生成摘要，区分流式接收中、格式错误、完整请求，不作为最终答复或执行结果。回放复用同一显示逻辑，不修改历史消息或触发执行。[消息渲染](../../../src/webview/viewContentScript/traceRendering.ts)

- **子 Tab 展示与主 Vibe 管理。** 委派身份分为四层。`taskId` 是跨多次执行尝试保持不变的逻辑任务身份，`attempt` 标记该任务的首次执行或补充提示词续接，`childTabId` 是该逻辑任务在面板中的原 Tab，`sessionId` 由目标 CLI 适配器提供的原生会话身份。它们不能互相替代，父卡片和宿主操作须同时核对任务、父 Tab、回合及目标 CLI，能取得原生身份时还要核对会话。

  通过准入后，子执行器为任务创建独立会话 Tab，并把 `vibeDelegationChild` 投影到面板。标签以 `⭐️` 前缀显示，父消息卡片保存任务摘要、状态、结果和证据。卡片的“打开子会话”使用已登记的 `taskId` 定位同一 `childTabId`，再次核对目标 CLI 和 `sessionId`，重复打开不得创建新会话。登记前拒绝、未获准或没有 `taskId` 的调用没有子 Tab。共享接线已经包含独立 Tab 的创建与标记、星标渲染、卡片定位及控制消息，真实桌面上的自动展示和完整交互仍按目标 CLI 的专项范围分别验收。[子执行器](../../../src/extensionHost/vibeDelegationChild.ts) · [Tab 与宿主投影](../../../src/extension.ts) · [委派宿主](../../../src/extensionHost/vibeDelegationHost.ts) · [委派协议](../../../src/webview/vibeDelegationProtocol.ts) · [卡片操作](../../../src/webview/viewContentScript/vibeDelegation.ts) · [Tab 标签](../../../src/webview/viewContentScript/messageRendering.ts)

  主 Vibe 只能管理当前父轮、当前授权和自身登记的任务。父模型提交的 `vibe_control` 先随当前挑战帧进入 `VibeDelegationRuntime.process`，面板发送的 `vibeDelegationControl` 则由宿主按 `tabId`、`turnId`、`taskId` 和 `requestId` 校验后进入同一个 `runtime.controlTask`。两条入口都以可信父轮和任务所有权为门禁，控制结果分别以模型调用的 `callId` 回执或面板的 `requestId` 回执关联，不能控制兄弟父轮、普通会话或子 Tab 自身。相同动作在同一任务上幂等，兄弟任务各自维护尝试、Tab、会话和停止信号，单项操作不得影响其他任务。子 Tab 不得作为新的 Vibe 父端，宿主拒绝从子 Tab 发起管理或递归委派。父 Tab 关闭或父轮撤销时沿用撤销门禁，未结算项停止，迟到结果只更新原父消息记录，不进入新的父轮。

  实时状态发布时，宿主从当前 runtime 计算每项 `availableControls`，它会随尝试是否终止、是否正在补充或关闭、子 Tab 是否存在以及 `closeChild` 能力变化。活动父轮关闭子任务时，控制门禁继续核对父轮、任务及子 Tab 绑定。成功发布结果且执行器已结算时，宿主通过同一套控制逻辑自动关闭有原生会话的子 Tab，避开补充和关闭中的任务。失败、中止或释放失败时保留现场。父轮结束后，原面板仍可按已结算任务、原生会话和标签绑定手动关闭。撤销或历史恢复也不恢复授权或可执行控制；恢复快照只用于原父消息的历史展示，写入和读取时剥离授权、提案及写范围并标记为已撤销，不携带可执行的 `availableControls`，不能据此关闭或操作子 Tab。模型控制的结构化回执与子任务终态都沿原父 Tab、回合和用户消息回传，任务的终态结果由 `returned` 门禁只交付一次，面板控制回执不会新建一条父消息。

  补充提示词沿同一 `taskId` 和原 `childTabId` 进行。仅当任务仍属于可信父轮、活动 Pi 尝试已启动且仍持有同一 Tab、runner 和原生会话时，运行时才经 `tryAppendChild` 尝试原生追加。共享运行时先复核本轮授权、选项修订与当前尝试；Pi 端口在原生发送前再次复核 grant，并核对会话 ID、Tab/runner 归属、工作区、配置、模型/力度和实际只读边界。成功确认后沿用同一执行尝试、原生会话和既有结算等待，不创建新尝试，不 abort 或重建进程；`handled` / `queued` 只证明 Pi 接受追加，不代表模型已经消费提示词。重复的相同 `vibe_control` 请求复用原控制结果，相同 `callId` 与相同工具参数复用已有回执，不重复发送；同一 `callId` 改变工具或参数返回 `DUPLICATE_CALL`。只有端口明确返回“未发送”时，运行时才再复核授权并停止、等待旧尝试结算后，以同一逻辑任务排队新的 `attempt`。异常、缺少一次性发送核验或发送结果不明均返回 `CONTROL_UNAVAILABLE`，不自动重发，以免原生端已接受而宿主因回执丢失再次提交。停止、关闭或终态先发生时，迟到的未发送回执不能触发续派。DSH 在共享委派执行器中不走 Pi 专用的 `tryAppendChild` 路径，其受限续派仍须等待旧尝试释放、重新复核授权与目标边界、清除原会话绑定并重建独立 ACP 会话；旧会话或旧尝试结果不能充当新尝试身份。若释放未确认，子执行器保留原 Tab 并拒绝不安全的续派。提示词、模型帧或自然语言不能绕过授权和会话门禁。

  “中止”只停止所选尝试。已分配子 Tab 的任务保留原 Tab、可用会话和逻辑任务状态，尚未分配 Tab 的排队项直接以取消状态收尾。活动父轮请求“关闭”时，运行时先进入 `pendingClose` 并暂时隐藏该任务的操作，再请求停止并等待执行器及原生调用结算，最后等待 Tab 资源释放。释放成功后设置 `tabClosed`，关闭保持幂等，同时保留父消息卡片、已交付结果和历史。释放未确认时保留 Tab 与任务终态，返回 `CONTROL_UNAVAILABLE`；运行时清除 `pendingClose` 和失败控制缓存，父轮仍有效时以递增序号主动发布原父轮状态，使关闭操作重新可用。并发中的同一关闭请求合并执行，成功结果继续幂等；原工具 `callId` 重放仍返回该次失败回执，不会再次释放或重复结算。只有新的控制请求才构成显式重试，不能因此重发任务正文、重复投递结果或恢复已撤销权限。父轮已撤销或子 Tab 绑定失效时，不恢复关闭入口。控制返回的 `accepted` 或 `already_applied` 只说明动作已进入这条控制路径，能否结束或续接须以后续终态和会话释放证据判断。每个逻辑任务的终态结果只交付一次，并始终回到原父 Tab、原回合和原用户消息。真实 DSH 0.2.2-rc.5 父进程向活动中的官方 Pi 1.10.0 子进程补充提示词时，面板宿主接线下的测试观察到父端控制回执 accepted、Pi 原生 `steer` 一次并返回 `queued`，补充正文仅出现在第二个模型请求一次；原 Pi 进程和原生会话继续使用，没有 abort 或重建，任务摘要仅回到原父消息一次。该集成与 306 项定向回归使用本机合成模型、实际宿主接线以及模拟 VS Code API 和面板存储，未覆盖图形面板、真实 `follow_up` 或与停止/关闭同时发生的竞争。Pi 活动会话追加、DSH 释放后重建会话和唯一父消息回传各有不同适用条件，不据此推断其它 CLI 或未测交互已通过。[运行时控制](../../../src/vibeDelegationRuntime.ts) · [Pi 原生追加执行器](../../../src/extensionHost/interactiveTurnPi.ts) · [子执行器释放](../../../src/extensionHost/vibeDelegationChild.ts) · [共享运行时回归](../../../src/test/vibeDelegationRuntime.test.ts) · [DSH→Pi 宿主集成](../../../src/test/extensionHost/vibeDelegationDshIntegration.test.ts) · [页面回归](../../../src/test/webview/vibeDelegation.test.ts)
- **逐调用写授权。** 写入提案的 `VibeDelegationRuntime.approve(turn, proposalId, writeScopes)` 可接收宿主按原提案 `callId` 提供的规范绝对目录集合。宿主负责取得用户对每项范围的确认，以当前工作区和可信父轮校验目录归属，并解析真实路径和处理符号链接等文件系统别名。核心核对提案身份、调用编号集合及各项非空绝对目录列表，据原调用编号提取 `taskWriteRoots`。`vibe_run` 可选传预计修改的工作区相对路径 `writeFiles` 和共享资源 `conflictGroup`，两者参与重放和提案一致性校验，仅供判断写入冲突。工具帧不接收授权目录或 worktree 选择字段，提示词和授权摘要中的自然语言路径也不授予写权限。写调用通过选项校验后仍缺少已确认的目录时，在分配 `taskId` 和扣减次数前返回 `NOT_AUTHORIZED`。[设计提案](../../../docs/vibe-cli-delegation.html#lifecycle) · [共享协议](../../../src/vibeDelegationProtocol.ts) · [批准与登记](../../../src/vibeDelegationRuntime.ts) · [协议回归](../../../src/test/vibeDelegationProtocol.test.ts)
- **权限交集。** `resolveVibeChildBoundary` 以当前工作区、可信父 `VibeTurn` 和本轮调用授权算出权限上限。工作区只有在 VS Code 信任、活动工作区身份一致且真实路径可读时提供写入根。父轮须已绑定匹配会话并有可信终态，无原生写入证据时按只读处理。只读授权要求目标能强制只读，无需提供写目录。写任务的有效目录受工作区、父轮写入上限、本调用已确认目录及目标可强制执行的范围共同限制。没有可信父轮或共同写入范围时返回 `NOT_AUTHORIZED`。目标无法提供所需类型的可执行边界，或边界超出工作区时返回 `PERMISSION_UNAVAILABLE`。目标边界虽在工作区内却超出本调用上限时返回 `NOT_AUTHORIZED`。写授权不得降为只读。登记、启动和正文前使用同一份调用目录复核工作区、父轮和授权。正文前的实际原生边界必须同时落在计划边界和最新边界内。[权限计算](../../../src/extensionHost/vibeDelegationPermissions.ts) · [父轮权限证据](../../../src/extensionHost/vibeDelegationHost.ts) · [子执行器](../../../src/extensionHost/vibeDelegationChild.ts) · [权限回归](../../../src/test/extensionHost/vibeDelegationPermissions.test.ts)
- **写任务调度。** 队列按原调用 `callId` 使用各自已绑定的 `taskWriteRoots` 检查冲突。对同一调用，宿主解析器会将真实目录及其经核验的文件系统别名转换为同一规范根；不同调用仍各自保留原授权归属，即使它们由不同别名解析到同一根。运行时对规范根作路径组件比较，因此相同根或祖先与后代范围串行，已证实互斥的范围可并行。已有一项受控目录解析回归验证实际目录与指向它的 junction 在两个调用下均获准、规范根相同且第二项等待第一项结束。该证据仅适用于该测试平台和该 junction 场景，不能推广到所有平台或文件系统别名。核心路径组件比较本身不证明别名等价。范围未知的写调用在登记前拒绝。只读任务可相互并行，读任务与写任务互斥。授权撤销后停止已启动项并取消排队项。排队后选项修订变化时以 `STALE_OPTIONS` 结束当前任务，正文不发送。[队列与发送复核](../../../src/vibeDelegationRuntime.ts) · [正式目录解析器](../../../src/extensionHost/vibeDelegationWriteScope.ts) · [别名与冲突回归](../../../src/test/extensionHost/vibeDelegationWriteScope.test.ts) · [调度与修订回归](../../../src/test/vibeDelegationRuntime.test.ts)
- **子执行器启动授权复核。** 共享运行时将每项已登记执行绑定的 `recheckGrant`、原授权范围及同一调用的任务写目录交给 `prepareChild(...).run(...)`。执行器在准备阶段可以重复调用该复核。它确认原父轮和子任务仍有效、授权仍覆盖本调用，重新验证目标的配置 ID、工作区、模型、力度与选项，并重新执行权限检查。队列准入后的变化不能仅凭早先的通过结果继续发送。`verifyBeforeSend` 在共享运行时复用授权复核；子执行器另外将它作为一次性门禁，核对子 Tab、工作区、激活档案、新会话、适用的原生模型与力度，以及目标实际边界。适配器须以本次实际发送绑定调用它，通过后才允许正文提交；多次启动期复核不放宽此一次性检查。生产能力服务的公开 `options.revision` 由工作区、档案 ID、目标 `profileRevision`、适用会话修订和投影选项共同生成；`validateRun` 重读当前目标并只在该公开修订仍匹配时成功，同时把本次读取到的 `profileRevision` 作为内部执行元数据返回。组合根完成思考力度校验后，以 `toVibeResolvedRun` 将它映射进 `VibeResolvedRun`，再由子执行器传入 `PromptRunInput.vibeChild.profileRevision`。该内部值不是用户请求字段，也不产生额外授权。启动期的 `recheckGrant` 重新校验原请求及公开选项修订，队列期间目标档案变化会使能力校验返回 `STALE_OPTIONS`；它与子执行器对本次实际会话和权限边界执行的一次性 `verifyBeforeSend` 职责不同。共享核心仅传递内部修订，并不把它定义为所有目标通用的原生档案比较或来源证明；例如 ZCode 轮次的原生 `profileRevision` 比较是目标特定检查，现有定向证据未证明共享 ZCode 实际启动或其来源可完整核验。[能力校验与转换](../../../src/extensionHost/vibeDelegationCapabilities.ts) · [组合根](../../../src/extension.ts) · [提示词输入类型](../../../src/promptRunTypes.ts) · [共享运行时](../../../src/vibeDelegationRuntime.ts) · [子执行器门禁](../../../src/extensionHost/vibeDelegationChild.ts) · [启动授权回归](../../../src/test/vibeDelegationRuntime.test.ts) · [子执行器回归](../../../src/test/extensionHost/vibeDelegationChild.test.ts)
- **启动期撤销与回传边界。** 若子执行器已经准备并登记子 Tab，启动阶段的授权复核发现父轮撤销或授权失效，运行时先撤销子执行信号并调用 `stopChild`，随后以取消状态收尾。该路径没有通过 `verifyBeforeSend`，正文不能发送。原父轮仍是当前轮时，发布及按原用户消息保存的快照可显示 `revoked`、子任务 `cancelled` 和 `NOT_AUTHORIZED`，用来解释拒绝与收尾；这类状态可见性不证明有可交付子结果。父轮已失效或被替换时，`remainingResults` 对失效轮次返回空数组，迟到的旧轮结果不进入新轮回传。父轮是否仍有效、状态是否可见以及结果是否可交付须分别判断。[撤销与结果收尾](../../../src/vibeDelegationRuntime.ts) · [父轮快照发布](../../../src/extensionHost/vibeDelegationHost.ts) · [撤销启动回归](../../../src/test/vibeDelegationRuntime.test.ts)
- **独立原生身份。** 子执行器以目标激活档案创建独立空 Tab，由适配器准备新原生会话。正文前通过 `verifyBeforeSend` 验明工作区、档案、适用的实际模型与力度及原生权限限制，并按目标适配器的身份契约处理新会话。可在正文前取得原生会话 ID 的目标继续在发送前核对该 ID。若首个原生身份事件可能晚于正文，适配器按事件时序保留后续发送门禁。查询快照只提供候选依据，需核验原生能力的目标在子会话内重新确认。适配器确认正文提交后才报告 `onStarted`，成功终态必须匹配子 Tab 及已核验的原生会话 ID（如适配器返回）。停止须等待适配器和资源释放结算。[发送与终态契约](../../../src/extensionHost/vibeDelegationChild.ts) · [原生选项](../../../src/extensionHost/vibeDelegationNativeOptions.ts) · [子会话回归](../../../src/test/extensionHost/vibeDelegationChild.test.ts)
- **Codex 执行路径。** 独立策略要求新线程与原 Tab 绑定一致，并核对模型和力度。`codexRunnerCore` 检查 `thread/start` 返回的线程身份、空回合、实际 cwd、审批策略、原生沙箱和网络状态。隔离 app-server 0.178.0 探针表明原生 `readOnly` 仍允许读取工作区外路径并跟随符号链接越界，`runtimeWorkspaceRoots` 请求值也不能证明有效读取范围。另一个独立配置探针关闭 shell 与图像工具后仍观察到三个 MCP 资源工具和工作区 skill 发现；该观察不能证明 skill 已注入或执行。两次探针请求均由本机合成服务返回 HTTP 400，因此没有证明成功文件操作、技能注入或模型执行。产品路径证据不同：真实 DSH 父轮为 Codex 创建新线程后，`codexRunnerCore` 在 `beforeSend` 和 `turn/start` 前返回 `PERMISSION_UNAVAILABLE`，记录到子模型请求数为零。产品仍保留新线程身份、工作区及选项检查来侦测漂移，但当前 app-server 能力不能证明委派读取边界，因而不会发送子会话正文。[组合根](../../../src/extension.ts) · [Codex 策略](../../../src/extensionHost/interactiveTurnCodex.ts) · [Codex runner](../../../src/interactive/codexRunnerCore.ts) · [Codex runner 回归](../../../src/test/interactive/codexRunnerVibeChild.test.ts)
- **DSH 目标限制与执行复核。** 官方 `@deepseek-ai/dsh` 0.2.2-rc.5 的原生只读模式仍允许内置读取和搜索工具访问区外路径。适配器仅在命令真实路径可解析、所属官方包版本匹配且本轮授权为读时提供 `read-only` 边界，写授权缺少执行边界。组合根的 `readVibeDelegationTargetRestriction` 复核活动工作区真实路径、设置命令和执行命令的解析结果。能力服务按 CLI、工作区、命令、激活档案 ID 和共享修订核对返回的 `all-grants` 限制。匹配限制时目录和选项返回 `unavailable` 及适配器原因，保留可读的模型与力度。命令通过只读边界检查，或工作区和命令无法确认限制归属时，具备有效配置的目标维持 `pending_verification`。已有配置或安装错误优先。授权及选项校验通过后，`checkPermission` 按本轮权限交集复核。共享检查返回 `PERMISSION_UNAVAILABLE` 且仍可确认工作区真实路径时，组合根用适配器原因替换通用说明，保留错误码和更早的拒绝。[组合根](../../../src/extension.ts) · [目标身份复核](../../../src/extensionHost/modelSettings.ts) · [DSH 权限解析器](../../../src/extensionHost/vibeDelegationDsh.ts)
- **DSH 受控只读会话。** 子轮 runner 在授权工作区启动，将临时 `--patch` 附加到该进程，禁用内置文件、搜索、shell 和子代理等入口。新建 ACP 会话的 `session/new` 只挂接受控 MCP 服务 `vibe_readonly_files`，公开 `read_file` 与字面搜索 `grep`。该子会话受控 MCP 服务进程启动时 canonicalize 授权根，并记录目录的 `dev`、`ino`、`birthtimeNs`。每次读取和搜索在路径解析及文件操作前后重核该身份；根目录消失返回 `workspace-identity-unavailable`，目录类型或身份变化（包括同路径替换）返回 `workspace-identity-changed`，不能把后来放到原路径的文件当作授权内容。请求路径仍须经 `realpath` 落在授权根内，递归搜索跳过符号链接，读取和搜索结果有大小限制。子轮要求新会话，普通新会话使用空的 `mcpServers`。临时配置随子进程关闭或启动失败清理，`disposeAndWait` 等待关闭与清理完成。[DSH runner](../../../src/interactive/dshRunner.ts) · [受控 MCP](../../../src/interactive/dshDelegationFiles.ts) · [目录替换回归](../../../src/test/interactive/dshDelegationFiles.test.ts)
- **DSH 文件身份与工具终态。** 启动期档案 ID/修订校验决定本轮使用的 profile 和模型设置；它不能代替文件服务在每次操作时复核实际授权根目录身份。官方 DSH `0.2.2-rc.5` 经产品 `DshInteractiveRunner`、只读配置和受控 MCP，在同一真实 ACP 子会话中完成 `read_file` 与 `grep`。随后将已授权根目录移开并在原路径创建替换目录，下一次读取以 `workspace-identity-changed` 失败，原生工具状态为 `failed`，替换目录内容未返回。该次共观察到 3 次工具调用和 4 次本机合成 SSE 请求；模型最终的 `end_turn` 只表示回合结束，不把失败的文件调用改成成功。隔离构建与 32 项相关回归通过，进程、监听和临时资源均已清理。该证据覆盖指定 DSH 版本、受控 MCP 文件调用和替换拒绝，不代表档案修订检查或会话终态可以代替逐次文件身份复核，也不扩展为外部模型证据。[DSH 父子 ACP 集成](../../../src/test/extensionHost/vibeDelegationDshIntegration.test.ts) · [文件服务回归](../../../src/test/interactive/dshDelegationFiles.test.ts)
- **Pi 受控只读子会话。** 能力查询和启动都要核对绝对路径、真实可执行文件及其所属包声明的 bin。允许的组合为 `@earendil-works/pi-coding-agent` 1.10.0 与 `@mariozechner/pi-coding-agent` 0.73.1。后者不支持 `--no-mcp`，仅该版本省略此参数。查询仅读取 CLI、档案和原生会话快照，读权限仍为 `pending_verification`。不明包装器、版本或入口不匹配时拒绝，写授权不能降为只读。[入口核验](../../../src/interactive/piDelegationEntrypoint.ts) · [启动参数](../../../src/interactive/piRunner.ts)
  - 选项绑定目标 CLI、工作区、激活 `configId` 和共享档案修订。准入重读当前修订并计算父轮与本轮 grant 的权限交集，通过后才创建独立子 Tab 和全新 Pi runner/session。已有父端 runner 与普通 Pi 会话均不被复用为子会话。runner 删除 profile 传入的 tools、extensions、skills、prompt templates、context files 和 MCP 来源，使用关闭内置工具的 Pi 参数并仅加载只读扩展。扩展复用 `dshDelegationFiles` 的真实路径读取与搜索，活动工具须精确等于 `vibe_read_file`、`vibe_search`。
  - Pi `session_start` 写入一次性证据，绑定原生 `sessionId`、`sessionFile`、真实工作区根、扩展与共享读取模块的路径和 SHA-256 及活动工具名。runner 校验证据后才就绪；turn 再核对 profile 修订、Tab/runner 所有权、cwd、独立原生会话、实际模型/力度和 `read-only` 执行边界。缺失或漂移按 `STALE_OPTIONS`、`INVALID_OPTION` 或 `PERMISSION_UNAVAILABLE` 在正文前拒绝。核验完成后提交 `prompt`，Pi 原生 `agent_start` 到达才触发 `onStarted`。取消后须等 runner 操作和子进程释放；释放路径重查 Tab 归属，并在该原生 session 无其他 Tab 所有者时等待 Pi runner 释放完成。临时证据目录随启动失败或 runner 释放清理。该边界控制 Pi 模型工具，不提供操作系统进程沙箱。[Pi 命令核验](../../../src/extensionHost/interactiveLaunchStrategy.ts) · [组合根和权限接线](../../../src/extension.ts) · [Pi 发送复核](../../../src/extensionHost/interactiveTurnPi.ts) · [共享原生选项门禁](../../../src/extensionHost/vibeDelegationNativeOptions.ts) · [子执行器](../../../src/extensionHost/vibeDelegationChild.ts) · [Pi runner 和只读扩展](../../../src/interactive/piRunner.ts) · [共享文件读取](../../../src/interactive/dshDelegationFiles.ts)
  - 普通 Pi 回合的缺失最终结论检查先确认运行仍有效，再接受当前回合的 `observedPiFinalAnswer`。该标志每轮重置；已核验原生会话的普通文本最终答复也可作为 Pi 原生终答回传。工具输出、旧回合标志或会话不匹配不能替代终答；确实缺少终答时仍走原有隐藏重试或失败处理。[回合收口](../../../src/extensionHost/promptInteractiveRuntime.ts) · [Pi 事件判定](../../../src/extensionHost/interactiveTurnPi.ts) · [运行时回归](../../../src/test/extensionHost/promptInteractiveRuntime.test.ts)
- **OpenCode 受管服务与实际会话证据。** `managed-server` 由本轮运行时创建并持有进程，`configured-attach` 连接既有服务，`unavailable` 表示没有可用端点。OpenCode 1.19.6 的合成 `OPENCODE_TEST_HOME` 标记曾被服务加载且 stdio MCP 握手完成；此前两条有效 SSE 请求只观察到内建 `grep`，受控工具、越界拒绝和原生权限事件均未触发，两个测试会话删除后 GET 返回 404。后续受限合成环境的独立真实 CLI 对照中，两个会话分别完成区内读搜及拒绝检查。一个私有受管候选先实际提交正文并执行受控 `read_file`，该请求中的 `grep` 仅确认可见；随后候选已实际执行 `grep`，合成 provider 只观察到受控 `read_file` 和 `grep`。搜索命中及工具调用 ID 与模型回传、原生 SSE、同一用户消息历史和候选输出一致，子执行器成功终态只交付一次。同步响应只携带最后一条 assistant；较早的工具完成帧须从 SSE 中按本轮会话、用户消息和目标关联并去重，再与最终文本一次性交付。该候选构建与 87 项定向回归通过。停止对照显示，只关闭 POST 与 SSE 会让 provider 继续运行，独立观察者仍收到一条晚到文本而候选没有交付；修正后候选只对已核验的自有会话发送一次原生 abort，收到 HTTP 200 与 `true`，provider 在延迟响应放行前断开且没有晚到文本，子执行器只报告一次 `stopped`。原生回执无法核实时保留 `opencode-managed-abort-unconfirmed`，不能将本地取消当成上游停止确认。后续私有候选把 kill 与 completion 绑定到本次已登记的尝试，并合并重复停止及子执行器 `AbortSignal`；UI 的 `stopped` 和 kill 的布尔返回都只证明已发出停止。持有方须等待同一尝试的 completion 后再交接释放，不能因界面先清运行态或本地 POST/SSE 已结束而释放。若得到 `opencode-managed-abort-unconfirmed`，只证明本地传输已收束，中止失败诊断须保留；只有另行取得该受管实例的进程终态证据，才能确认实例退出，且还要按同一尝试隔离迟到的成功回调。私有 OpenCode 1.19.6 候选由 `stopLoopPlusInvocationRunner`、实际 parallel 停止处理和子执行器发起，在夹具提供 Tab、授权、`runPrompt` 提交、宿主闭包端口与释放程序的场景中观察到单次正文 POST、仅对所属会话一次 abort、HTTP 200/`true`、provider 断开、本地传输完成、Tab 释放及子执行器各一次 `stopped`，没有成功输出或文件工具调用；私有构建及 105 项定向回归通过。另一个独立生命周期候选的 42 项回归及双实例归属、释放、启动取消和端口冲突结果，只覆盖其自身的生命周期验证。两组候选证据均不能推断生产实例释放、primary 停止、VS Code 页面或原父回传。更早另一个专属启动候选在正文前绑定会话后主动终止，仍与已发送正文的候选分开记录。以上分别是服务对照、真实 CLI 会话和私有候选证据，不证明外部模型、图形宿主、页面授权或原父结果回传成功。合成 home 标记生效与配置探测仍可能并存，不能据此断言读取了个人配置或已形成完整隔离。两份同版官方离线制品核对显示配置合并仍包含 home 下的 `.opencode`，禁用项目配置不能取消这一来源，`OPENCODE_CONFIG_DIR` 只追加目录。另一次不设测试 HOME 的 macOS arm64 受限启动，在配置输出前尝试初始化真实账户 `.opencode` 后退出；这是初始化尝试证据，不能推出个人配置已被读取或来源隔离成功。受管实例可以动态添加或连接 MCP 客户端；服务键与工具名归一化拼接后可能同名，后注册项覆盖先前映射。因此受管服务标记、MCP 握手、工具可见名称或会话级精确授权都不能证明服务来源唯一。当前只读会话候选和目标绑定证据尚未接入可准入的产品发送路径，生产发送门禁仍在正文前返回 `PERMISSION_UNAVAILABLE`；`configured-attach` 也不能替代受管服务所有权。准备运行时成功只证明受管 server 已就绪且实例归属已确认，不代表委派获准发送。共享模板在每次受管子运行时准备成功后，将该实例留在当前尝试的 `try/finally` 生命周期内；取消、监控初始化异常、正文前权限拒绝、流异常和正常结束都等待同一次 `release` 完成，不因清除 UI 状态提前交接。只有释放回执确认后，正文前拒绝才从模板调用返回；释放未确认会抛出清理错误，不伪装为已完成释放。官方 OpenCode 1.19.6 的真实准备器与共享模板联调中，端点检查返回 `PERMISSION_UNAVAILABLE` 后释放恰好一次并得到 `true`，进程终止、流关闭、临时 overlay 清理和端口关闭均获确认；该路径未创建 monitor 或原生会话，未运行 `beforeSend`，也未提交正文。模板 25 项回归通过。此处是受管实例准备后的发送前拒绝收尾，与已记录的正文提交后原生 abort 候选及父端桌面退出清理属于不同阶段和责任链。独立真实 CLI 的父轮/辅助摘要归属实验中，两次标题请求使用 `fixture/title`，两次正文请求使用 `fixture/main`；当前轮模型缺省时摘要选取 `summarySubmission.model`。私有 OpenCode→DSH 烟测入口的辅助模型为 `fixture/small`，39 项定向测试覆盖合成 HTTP 等接线，不替代共享入口的验证记录。先前八条父端回环请求停在 title/options，辅助摘要实际触达默认外部模型并收到额度拒绝，之后已停止并清理；主模型回环不能证明辅助请求隔离，也没有证据表明额度拒绝导致选项循环。受限会话读取对照、发送前候选、父/摘要独立 CLI 以及私有烟测分别回答不同问题，均不能单独替代产品准入所需的会话来源、权限事件和完整父子链路证据。[目标门禁与权限判定](../../../src/extensionHost/vibeDelegationOpenCode.ts) · [服务端点准备](../../../src/extensionHost/openCodeSubagentRuntime.ts) · [正文前复核](../../../src/extensionHost/openCodePromptRunTemplate.ts) · [OpenCode 权限回归](../../../src/test/extensionHost/vibeDelegationOpenCode.test.ts) · [共享模板回归](../../../src/test/extensionHost/openCodePromptRunTemplate.test.ts)
- **OpenCode 委派正文传输与提交边界。** 普通 Vibe 父轮及绑定父轮的续轮，在选择 `managed-server` 且启用受管 prompt 分支时，由共享模板调用 `runOpenCodeManagedPrompt`，通过受管服务的 HTTP 消息接口提交正文，不再把这类请求概括为 CLI stdin。该路径先将实际工作目录解析为真实路径，核对新建或指定会话归属该目录，再订阅该目录的服务事件；正文以一个带唯一 `messageID` 的用户消息提交至 `/session/:id/message`。回包必须匹配同一会话、该用户消息、工作目录及已选 provider/model，具有完整终态与可用的 assistant 文本 parts 后才输出。事件流与同步响应按上述会话、父消息和消息/part 身份关联，迟到或不匹配的事件不作为本轮完整答复。`configured-attach` 仍走 OpenCode CLI 路径；当本轮含 `vibeParentConfig` 或 `vibeContinuation` 时，正文通过 UTF-8 stdin 一次写入并关闭输入。命令行保留 `run`、格式、日志、attach、会话、模型和力度参数。认证环境复用仅限最终 argv 的 `--` 前恰有一个 attach 端点且其值精确匹配本实例 URL 的情况，不把凭据扩展给其他 attach 或消息参数。普通非委派 one-shot/parallel 与独立摘要不因 CLI 名称或“摘要”角色改走 Vibe stdin，仍由各自选择的既有执行路径决定。受管分支在准备、会话及发送前校验完成后，`onPromptSubmission` 于 HTTP 正文 POST 前记录已进入提交阶段；此前失败可按既有预算重试。此标记之后即使 POST 响应丢失，也无法判断服务是否已处理正文，模板因此关闭该父轮请求的隐藏重试，不再重复 POST 或回退到 CLI stdin，并按失败收口、等待本次运行时释放。该边界描述共享实现。隔离构建与 128 项定向回归通过，私有桌面验证已通过，共享桌面组合仍待验证；这些结果不表示桌面 422 或原父消息回传已解决。[OpenCode prompt 模板](../../../src/extensionHost/openCodePromptRunTemplate.ts) · [受管 HTTP 消息与回包核验](../../../src/cli/openCodeManagedPrompt.ts) · [命令参数与 attach 认证](../../../src/cli/openCodeRunArgs.ts) · [CLI 分支](../../../src/cli/commandRunner.ts) · [进程输入收口](../../../src/cli/cliProcessRuntime.ts) · [子执行器受管服务](../../../src/extensionHost/openCodeSubagentRuntime.ts) · [传输回归](../../../src/test/extensionHost/openCodePromptRunTemplate.test.ts)
- **OpenCode 目标的端点归属与工具来源。** macOS arm64 上的 OpenCode 1.19.6 私有候选实测确认专属端点、授权工作区身份和受控 stdio 握手，`/mcp` 显示 `connected`。这确认实例和工作区绑定及握手曾完成，不能证明当前工具调用仍来自该受控服务。官方版本管理接口仍允许运行时增加、删除、连接和断开服务；未发现可锁定静态工具清单或把活动连接绑定至受信进程的正式机制。私有候选的 `verifyVibeReadonlyService` 因此返回 `unavailable` / `source-not-attested`。产品共享路径仍在正文前以 `PERMISSION_UNAVAILABLE` 拒绝 OpenCode 委派，`configured-attach` 也继续拒绝；候选验证并未合入共享发送路径。该结论只适用于已测版本和平台。[产品端点与发送门禁](../../../src/extensionHost/vibeDelegationOpenCode.ts) · [端点准备](../../../src/extensionHost/openCodeSubagentRuntime.ts) · [权限回归](../../../src/test/extensionHost/vibeDelegationOpenCode.test.ts)
- **OpenCode 父端回环与进程清理判读。** 真实桌面父端实验中，Webview 已提交一次只读授权，OpenCode CLI stdin 含本轮标记；回环可见两次标题请求和一次主模型请求，但检查到的主请求原消息不含本轮标记，查询前即停止，DSH 未启动。标题请求使用 `fixture/title`，主轮和独立摘要都可能使用 `fixture/main`；缺省主模型时摘要使用 `summarySubmission.model`。因此按请求角色、原始用户消息归属及对应 CLI 进程判断实际阶段，不能仅凭模型名或请求总数将请求归到主轮或摘要。另有 `serve` 就绪前以 65 退出的观察，尚无证据把它与前述消息归属问题建立因果关系。CLI 包装器的终止范围只涵盖它自己的进程和后代，不能外推为整个 Extension Host。另一次 DSH 父子业务已完成，但清理检查发现归属未核实的进程，之后该进程自然退出；业务完成、宿主退出、进程组排空和监听关闭是不同证据。不得对归属未核实的进程发信号，按有界复查核实自有进程退出和监听关闭后再报告清理；后续自然退出不回溯为原烟测通过。[烟测生命周期与清理](../../../scripts/vibe_cli_delegation_smoke_lifecycle.cjs) · [生命周期回归](../../../scripts/vibe_cli_delegation_smoke_lifecycle.test.cjs) · [共享入口](../../../scripts/vibe_cli_delegation_smoke.cjs)
- **Kimi Code 原生权限来源与委派限制。** Kimi Code 2.8.1 的独立 ACP 对照中，`extraAgentDirs` 白名单可被项目 profile 的 `tools='*'` 扩大到 26 项；隔离 `KIMI_CODE_HOME/config.toml` 内全局 `[tools].enabled` 的同一对照仍只允许受控 MCP 的 `read_file` 与 `grep`，Write 和 Bash 被策略禁用。`manual` 模式下这两个受控工具各触发一次权限询问，客户端均明确拒绝。区内读取与搜索成功、区外读取拒绝来自直接 stdio 服务测试。ACP 没有提供选择专属配置文件或 profile 的参数，因此环境变量实验不能证明产品启动时已隔离全局配置来源。当前 Kimi 作为父端的普通会话路径保持原有行为。作为委派目标时，产品能力服务在登记前因来源证据不足返回 `TARGET_UNAVAILABLE`；适配器发送门禁的独立核对在缺少匹配工作区只读边界时返回 `PERMISSION_UNAVAILABLE`，不调用 `prompt`。独立实验不改变产品准入限制，也未证明受管宿主的配置来源约束。另一次只读委派按一次 `vibe_run` 登记，授权交集逐次约束工具操作。ACP 普通权限询问与计划审批可能共用 `allow_once` 类型。`sessionId`、`toolCallId` 及关联更新可定位调用与参数，却不标识该调用实际连接的 MCP 服务。会话 overlay 还可能保留其他来源，因此两个工具名可见或曾完成握手都不足以证明来源唯一；该实验没有观察到越界调用。[Kimi 发送策略](../../../src/extensionHost/interactiveTurnKimi.ts) · [Kimi 原生门禁回归](../../../src/test/extensionHost/interactiveTurnKimi.test.ts) · [共享权限说明](../../../src/extensionHost/vibeDelegationNativeOptions.ts)
- **Grok 与 ZCode 作为委派目标。** 早期 DSH 父轮实测在登记前对两个目标返回 `TARGET_UNAVAILABLE`。该结果只适用于当时的限制，当前按目标和授权分别核验。[目标准入](../../../src/extensionHost/vibeDelegationCapabilities.ts)
  - Grok 只读委派采用无工具的独立原生会话。宿主创建临时 HOME、空工作目录和仅监听本机的临时服务，先在本机完成会话初始化。用当次标识、命中历史、模型和力度区分主请求与标题等辅助请求。服务凭据由宿主持有，核对档案、轮次授权和子会话后只向目标服务发送一次获准的正文。仅接收文本并核对原生会话答复，结束或中止后关闭监听并清理临时目录。该路径不提供浏览器、文件或终端工具，也不允许写授权。[启动与复核](../../../src/extensionHost/vibeDelegationGrok.ts) · [会话隔离](../../../src/extensionHost/vibeGrokModelTurn.ts)
  - Grok 1.0.122 的启动参数记录、工作区 cwd、ACP 握手、新会话和匹配模型都不能证明该会话的沙箱与受控工具集已绑定并生效。ACP 没有会话级原生权限状态回读；本机探针的思考力度回读为 `null`。适配器拒绝宿主代转发 `fs/*`、`terminal/*` 请求，也不限制 Grok 进程自身访问。该版本公开的沙箱与工具参数不能核验工作区根、项目配置发现和自动加载被禁用，也未提供只开放受控工作区 MCP 的可验证组合。开放 ACP 工具委派仍需要绑定本轮工作区、目标档案和独立 ACP 会话的限制证明、会话内模型与力度回读，以及真实的区内操作成功、越界拒绝和非受控工具不可用证据。既有 Grok 61 项回归仅覆盖协议与后备拒绝，未证明子会话文件操作。[Grok 发送门禁](../../../src/extensionHost/vibeDelegationGrok.ts) · [Grok 适配器回归](../../../src/test/extensionHost/vibeDelegationGrok.test.ts) · [Grok ACP 回归](../../../src/test/interactive/grokAcpClient.test.ts)
  - ZCode CLI 4.2.0-54、runtime 0.18.4 的正式会话工具列表或显式 MCP 配置不能证明会话不再发现项目配置，且发现路径仍可能加载独立插件、内置服务和 hooks。四组真实零回合会话进一步显示配置发现、进程启动、连接、工具预览和实际调用必须分开判定：禁用插件并显式传入非空 `mcpServers` 时，已信任的普通项目 MCP 可被发现但本次未启动；启用合成插件时观察到两个服务连接，原生预览仍只有受控读搜。启动遥测可能早于实际连接。用户设置关闭 hooks 时，项目 `SessionStart` 只有经过测试显式授信才显示持久信任；四组都没有发正文或执行钩子，不能据此推断默认授信或实际执行。后续空白 `storage.dir` 的对照阻止了 `SessionStart`，预授信对照在模型请求前才进入，私有候选没有继承调用方的合成授权。排障需分开核对独立设置、会话库目录与信任存储，再观察模型注册、会话级 MCP 订阅和服务连接。另一组独立真实 app-server 会话中，区外绝对路径与区内指向区外样本的符号链接各自执行读取和搜索，共四项文件调用均由 MCP 文件服务返回 `outside-workspace`；原生 `tool.updated` 和模型结果按调用 ID 对应，样本标记未返回且文件哈希不变。首轮 `turn.completed` 只表示回合结束，不能记作工具成功。随后独立 `main_turn` 零工具成功且没有 compact。该证据确认这组独立会话中原生拒绝结果可回传，不改变插件的目标准入状态。另一个私有候选构建及 75 项定向测试通过，覆盖发行入口、Protocol 1、空会话、绑定工作区的 MCP 握手回执和唯一服务 PID，以及同会话草稿中的两项工具调用。草稿可能触发初始化，单独的 `process_start` 没有 PID 或会话 ID。后台 registry 在 `session/create` 返回前已触发 Built-in `client-config` 刷新路径；禁止 IP 的环境只观察到 `invalid response`，没有成功下载或更新证据。地址替换和 catalog 选择不能保证禁用刷新，项目自动发现也未被完整约束。候选在正文前返回 `PERMISSION_UNAVAILABLE`，`session/send` 为零。以上候选未改变产品在登记前拒绝读写委派的行为，也不改变普通父端语义。工具白/黑名单与 `--disallowed-tools` 只覆盖相应工具选择层；当前 CLI 将工具移除参数限定在 prompt/TUI，未证实 app-server 使用后的有效集合。`runtime/capabilities` 也没有提供来源隔离证据。因此目标能力服务返回不可用，`validateRun` 在任务登记前以 `TARGET_UNAVAILABLE` 拒绝。恢复准入需要适用于该运行时的会话级来源隔离契约，能禁止项目自动配置、插件、内置服务及 hooks，并证明会话只挂接绑定授权工作区的受控工具；还需用真实独立子会话验证配置、文件操作、区外拒绝及会话清理。四组本机诊断只覆盖零回合 CLI 行为和回包，不包含受限子会话操作。另一次同版组合验证在禁止本地 Unix socket 监听时收到 listen EPERM，会话未创建。进程清理成功只证明失败进程退出，不能证明来源检查通过。独立同版验证在禁止 IP 网络且允许限定的自有短目录 Unix socket 后到达同会话 MCP 握手及两项工具预览，仍因完整服务来源未核实而在正文前以 PERMISSION_UNAVAILABLE 拒绝。Unix socket 路径过长、监听被拒、后台 Built-in client-config 刷新仅观察到 invalid response，以及正式正文前拒绝分别属于不同阶段，不能合并为一次执行。ZCode 作为父端执行普通会话或成功委派给其他 CLI，不证明其作为目标能满足边界。[ZCode 发送门禁](../../../src/extensionHost/interactiveTurnZcode.ts) · [原生选项门禁](../../../src/extensionHost/vibeDelegationNativeOptions.ts) · [原生选项回归](../../../src/test/extensionHost/vibeDelegationNativeOptions.test.ts) · [ZCode 轮次回归](../../../src/test/extensionHost/interactiveTurnZcode.test.ts)
  - **ZCode 委派专属启动的 PATH 与来源核验。** 普通 ZCode 仍按常规配置命令启动。委派隔离启动将经核验的绝对发行入口绑定到执行租约，并只向子进程传递继承 PATH 中的绝对目录；空项和相对项会随子进程 cwd 改变解释，含空格的绝对目录可用。该 PATH 过滤已进入共享实现并有定向回归覆盖。过滤后没有绝对目录时，在 `--version` 核验前以 `PERMISSION_UNAVAILABLE` 拒绝，尚未启动协议会话。真实桌面验证中 PATH 前置满足，发行入口和版本核验、Protocol 1 启动、同会话工具预览、受控 MCP 子进程 PID 与授权工作区握手匹配，以及准备期、预览前和发送前授权复核均已到达；但完整执行来源（包括插件、hook 等）仍无法核验，故在 `session/send` 前以 `PERMISSION_UNAVAILABLE` 拒绝且未提交正文。PATH 前置失败与启动后的来源证明不足是不同阶段，不能写成目标执行成功。[ZCode 委派启动](../../../src/extensionHost/zcodeDelegationTrustLaunch.ts) · [PATH 与来源门禁回归](../../../src/test/extensionHost/zcodeDelegationTrustLaunch.test.ts)
- **DSH 档案启动。** 独立子 Tab 绑定委派校验得到的目标档案、模型和力度。共享交互入口核对当前激活档案并捕获共享修订，在准备启动前后重读。启动策略向模型 wire 解析器传入目标配置 ID，向 `prepareDshIsolatedLaunch` 传入期望档案 ID，由后者核对 DSH 激活档案并按子 Tab 准备隔离启动配置。扩展组合根将模型与目标档案 ID 一并传给模型设置。模型设置按该 ID 读取档案，在读取前后校验共享激活档案和修订，发现档案缺失、不匹配或修订变化时返回 `STALE_OPTIONS`。普通 DSH、Loop 和 Loop+ 省略委派档案 ID 时继续按原有活动档案解析。[共享交互入口](../../../src/extensionHost/promptInteractiveRuntime.ts) · [启动策略](../../../src/extensionHost/interactiveLaunchStrategy.ts) · [隔离启动](../../../src/extensionHost/dshInteractiveLaunch.ts) · [组合根](../../../src/extension.ts) · [模型解析](../../../src/extensionHost/modelSettings.ts)
- **DSH 正文门禁与会话绑定。** 轮次策略在 runner 启动前复核档案与修订，并检查当前运行、授权工作区、新空会话、版本和只读边界。runner 返回新 ACP 会话后先复核档案与修订，再尝试持久绑定会话与隔离 DSH_HOME，随后更新子 Tab 会话。策略应用公告中的设置后再检查修订，核对新会话 ID、实际模型 wire 和力度，通过 `verifyBeforeSend` 复核选项和当前权限。写出 `session/prompt` 前最后重读档案与修订，发现漂移以 `STALE_OPTIONS` 拒绝发送。正文写出后由 `onPromptSent` 通知 `onStarted`。[DSH 轮次策略](../../../src/extensionHost/interactiveTurnDsh.ts) · [子执行器](../../../src/extensionHost/vibeDelegationChild.ts) · [DSH runner](../../../src/interactive/dshRunner.ts)
- **Claude 身份契约。** 仓库固定 `@anthropic-ai/claude-agent-sdk@0.2.12`。`prepareVibeChildSession` 可提前启动 SDK 流，通过 `extraArgs["session-id"]` 传入预分配 UUID，并在首个原生身份事件到达前返回该 UUID。发送核验将准备阶段返回的会话 ID 作为 `nativeSessionId` 交给子执行器。SDK 顶层事件回传的身份须先与预分配值匹配，首次不符记录 `CLAUDE_SESSION_ID_MISMATCH`，发送门禁拒绝已发现的错误。首个 `system/init` 可以在正文入队之后到达。初始身份确认后，runner 仍允许契约内的 SDK session rollover，子执行器对成功终态另行校验归属。[Claude runner](../../../src/interactive/claudeRunner.ts) · [Claude 发送绑定](../../../src/extensionHost/vibeDelegationClaude.ts)
- **Claude 会话通知与终态排查。** `system/init` 在活动回合建立前到达时，旧 runner 已核实并保存原生 ID，Tab 却收不到 `onSessionId`。后续同 ID 事件被视为重复，成功终态携带空 UI 会话而触发 `INVALID_CHILD_TARGET`。当前 runner 在 `runStreamed` 的活动回合中于正文入队前补发已确认的 ID，以该回合已报告的 ID 去重。活动回合建立后才收到身份时，仍由 SDK 事件触发通知。现有回调只为仍归属该 runner 的 Tab 更新会话，普通 Claude 沿用事件触发的会话通知。排查时按预分配 UUID、SDK 首个顶层会话 ID、Tab 绑定及最终会话 ID 的顺序比对。原生 ID 已确认、Tab 仍为空指向通知链；首个原生 ID 不同属于初始身份错误；终态缺少会话 ID 或与 Tab、发送绑定不一致时，子执行器拒绝回传成功结果并返回 `INVALID_CHILD_TARGET`。[轮次与 Tab 绑定](../../../src/extensionHost/interactiveTurnClaude.ts) · [终态归属](../../../src/extensionHost/vibeDelegationChild.ts) · [早到通知回归](../../../src/test/interactive/claudeRunner.test.ts) · [身份门禁回归](../../../src/test/extensionHost/vibeDelegationClaude.test.ts) · [错会话回归](../../../src/test/extensionHost/vibeDelegationChild.test.ts)
- **Claude 验证范围。** 官方临时入口与 SDK 自带入口曾使用本地合成 SSE 验证正文先入队、`system/init` 随后确认同一 UUID 的时序。本次竞态修复的隔离构建与 65 项回归通过，覆盖确定性早到通知、发送身份绑定和错会话拒绝。另有两项官方 Claude Code 2.1.346 进程集成通过，使用生产组合根、合成父协议帧和回环 Messages 响应，验证结果仅回到所属父请求一次、重放去重、单项与整轮停止及迟到响应隔离。图形 Extension Development Host、默认命令和外部模型调用仍待对应验证。[Claude 进程集成](../../../src/test/extensionHost/vibeDelegationClaudeIntegration.test.ts)
- **Pi、OpenCode 与共享烟测的近期验证。** Pi 目标接线的隔离构建和 60 项定向回归已通过；另复用 Pi 独立 RPC 验证及 29 项模型/力度选项回归。Pi 只读候选、真实会话边界与权限交集已接入共享路径。随后在当时共享源码的隔离构建、真实 macOS Extension Development Host 和 Webview 中，以 DSH 0.2.2-rc.5 为父端、明确指定的官方 Pi 1.10.0 为目标完成宿主实测。父子及辅助模型均为本机合成响应。一次只读授权后，独立 Pi 会话执行一次 `vibe_read_file`，结果只回到原父消息一次，卡片完成且原 DSH 会话最终回复；在途请求中点击“全部停止”后，子回合为 `stopped`、任务为 `cancelled`、Pi 自然退出且 RPC 关闭，延迟回调零响应、零成功回传；显式写权限在登记前以 `NOT_AUTHORIZED` 拒绝，任务、进程、prompt RPC 和子请求均为零。脚本定向回归 31 项通过。一次历史首分区用带符号链接目录的测试会话头导致启动真实路径不匹配，已由夹具改用 `realpathSync(cwd)`；产品对会话文件、目录、分区和映射的校验未放宽。OpenCode 1.19.6 的双真实会话受限合成读搜与拒绝对照、正文前绑定后主动终止的候选、父轮/摘要独立 CLI 归属观察及专属私有烟测均见上文，各自仅覆盖其对应阶段。OpenCode→DSH 私有烟测的 39 项测试只覆盖合成 HTTP 等接线，不替换共享入口验证。共享入口现有 31 项定向回归通过；真实 DSH→DSH 及 DSH→Pi 宿主路径均在合成 provider 下通过。macOS 真实宿主因所选目标不可用而退出 1，目标模型请求数为 0，清理通过；这验证了拒绝路径和收尾，不证明不可用目标执行。Grok→DSH 的直接返回观察来自私有夹具，未增加共享入口对 Grok 的支持。[Pi 权限交集](../../../src/extensionHost/vibeDelegationPermissions.ts) · [Pi 回合与消息生命周期](../../../src/extensionHost/promptInteractiveRuntime.ts) · [Pi 宿主回归](../../../src/test/extensionHost/promptInteractiveRuntime.test.ts) · [烟测入口](../../../scripts/vibe_cli_delegation_smoke.cjs) · [烟测回归](../../../scripts/vibe_cli_delegation_smoke.test.cjs) · [生命周期辅助回归](../../../scripts/vibe_cli_delegation_smoke_lifecycle.test.cjs)
- **验证范围。** 权限与子执行器回归、宿主协议与终态回归、DSH 定向回归分别覆盖各自路径。已通过的 95 项核心与宿主回归及 2 项交互入口回归覆盖逐项拒绝投影、调用重放、父轮续接和入口门禁。标准隔离构建通过，另有 9 项定向回归使用配置与父回复夹具覆盖组合根限制、选项修订和实际准入拒绝。19 项页面测试含 14 个 Chromium 场景，使用生成的 Webview 验证拒绝渲染、快照顺序、父消息归属和终态保留。DSH 适配层的隔离构建及 40 项定向回归已通过。真实 DSH 0.2.2-rc.5 在隔离环境中配合回环合成 provider，通过 ACP 工具调用帧确认区内读取和搜索成功、区外文件及越界链接读取被拒绝，工具清单无写入能力。DSH 目标档案启动变更另有隔离构建和 145 项定向回归通过。组合根至模型设置的回归另以配置夹具验证指定档案、普通模式缺省值、档案缺失或失配及读取期间修订漂移。隔离探针从启动策略和隔离启动配置进入真实 DSH 0.2.2-rc.5 ACP，确认模型 wire 和 `low` 力度，向本机合成服务发出一次模型与临时档案匹配的请求，并收到 `end_turn`。Pi 父端身份续接另有隔离构建、263 项回归和两个真实宿主场景通过；Pi→DSH 及其后的普通提示复用同一原生 Pi 会话，回复由本机合成模型服务产生，这不验证 Pi 作为委派目标时的权限边界。Codex 真实 DSH 父轮在子线程正文发送前被拒绝，独立合成探针也未成功执行文件操作；后者不覆盖 DSH→Pi 正向场景。运行时整文件的 115 项回归通过，隔离构建通过。上述 Pi 宿主正向、停止和预期拒绝只覆盖已列版本、场景和本机合成服务，仍未验证外部模型、其它 Pi 版本或完整生产运行条件。[宿主定向回归](../../../src/test/extensionHost/vibeDelegationHost.test.ts) · [页面回归](../../../src/test/webview/vibeDelegation.test.ts) · [Pi 轮次回归](../../../src/test/extensionHost/interactiveTurnPi.test.ts) · [Pi runner 回归](../../../src/test/interactive/piRunner.test.ts) · [Pi 身份与消息生命周期](../../../src/test/extensionHost/promptInteractiveRuntime.test.ts) · [功能清单](../product-specs/FEATURE_INVENTORY.md#验证与执行边界) · [本机烟测入口](../../../scripts/vibe_cli_delegation_smoke) · [共享入口回归](../../../scripts/vibe_cli_delegation_smoke.test.cjs) · [生命周期辅助回归](../../../scripts/vibe_cli_delegation_smoke_lifecycle.test.cjs)

## 上下文压缩运行时

`src/contextCompactionRunner.ts` 是现有调用方的兼容入口，统一准备会话、配置、模型、思考模式和工作目录，并管理运行状态、停止、超时、持久化与清理。现有 CLI 执行策略继续提供压缩资格判断，类型安全的 Strategy registry 将请求分派给 `src/contextCompaction/` 下的 Codex、Claude、OpenCode、Grok、Kimi Code、ZCode 和 Pi 策略。Gemini 辅助 API 仍从原入口导出，独立于该 registry。

各策略负责对应 CLI 的原生压缩、会话归属校验、映射及用量发布。Claude 的摘要回退与原生流程放在同一策略模块，OpenCode 的子进程和输出判定也由同一策略处理。交互式策略共享 runner 占用和释放的配对逻辑。原生完成信号沿用各 CLI 的现有契约，包括 Grok 和 Kimi Code 的同会话确认、ZCode 的同会话 `session_compacted` 终态及 Pi 对原 Tab、运行、配置、runner、原生会话和执行目录的校验。本次仅调整模块边界，手动与自动触发、会话行为及对外调用路径保持原样。

## Pi profile 与原生 Runner 责任

普通 Pi 对话在启动前由宿主读取当前档案模型和原生默认设置。无共享选中项时使用配置目录顺序中的首个档案。用户在启动前做的显式选择与当前 Tab、会话和档案绑定，宿主在 runner 启动后、提交 prompt 前通过原生 RPC 应用一次；thinking 选择在原生会话确认应用后，按 Pi 档案和精确 provider/model 写入既有本机模型偏好存储，新建 Tab 读取该偏好并以当前档案模型能力复核，再在 prompt 前通过 RPC 应用。失效或不受支持的偏好回退到档案默认。会话随后按 Pi 公告的模型与思考档位更新界面，启动前的选择不改变后续复用 runner 的启动参数。

Pi v2 档案允许按文件覆盖完整的原生 settings、models 和 MCP 文档。宿主从现有 profile CRUD 保存原子快照，有覆盖时在独立 Agent 修订目录构建原生文件，未覆盖的资源来自指定的 Pi Agent。运行配置先合并档案和用户 Agent 的有效原生 models/settings；保存档案时以及运行时继承模型时，均为 `models.providers.*.models` 与 `models.modelOverrides` 中的模型强制设置 `thinkingLevelMap.xhigh = "xhigh"`、`thinkingLevelMap.max = "max"`，覆盖同名旧映射并保留其它映射。运行时写入仅发生在隔离修订目录，不修改用户原始 Agent 文件；model maps 的变化随配置修订产生新目录。修订按档案配置、来源 Agent 目录状态和继承的 settings 定位，已发布的同一修订直接复用。启用档案隔离且存在原生覆盖时 Agent 上下文文件按内容参与修订指纹并快照到修订目录；源 Agent 的有效上下文内容也参与 runner 复用判定。规则编辑器按 Pi 上下文优先级读取和保存当前生效档案 Agent 的首个存在规则文件（`AGENTS.override.md`、`AGENTS.md`、`AGENTS.MD`、`CLAUDE.md`、`CLAUDE.MD`）；变化后同一会话下一回合等待旧 runner 释放后重新启动，运行中回合不热更新。Pi 登录文件继续由 Pi 管理。配置中心的统一表单同时编辑模型/供应商和默认项，源码模式可逐文件编辑 models.json 和 settings.json。两种模式共用同一份档案草稿。旧档案的原生 MCP 文档随档案保留。配置页通过现有 nonce 脚本加载宿主同一原生文档校验函数，非法源码单独显示错误并保留最后有效草稿。PI-11 至 PI-13 的当前约定见 [CLI 运行时参考](../references/cli-runtime-reference.md#pi-当前-canonical-包-11002026-12-12)。

Pi JSONL RPC client 管理管道、逐行 framing、请求 ID、响应 command 匹配和事件分发。`PiInteractiveRunner` 用原生 `--mode rpc` 启动、初始化 `get_state`、管理 prompt 和 runner 生命周期。面板的 assistant 文本只投影 `message_update.assistantMessageEvent` 中 `type === "text_delta"` 的 `delta`。`prompt` 回执为 `handled` 时直接完成。已启动的任务等待 `agent_settled`，即使工具执行或模型响应超过 120 秒也继续接收原回合的事件。`compaction_end` 只结束压缩，后续自动续跑仍属于原任务。Pi 可在 prompt 准入前或正常答复后执行自动压缩。阈值压缩失败只报告压缩结果。溢出压缩失败且当前答复仍需恢复时记录回合错误，后续原生续跑正常完成时清除先前错误。手动 compact 的失败沿原 RPC 路径返回。RPC 命令回执单独计时。`agent_end` 是阶段事件，`abort()` 返回本身不等价于 prompt 结束。Pi 的「暂停并发送」必须先等当前 prompt 准入（`started` / `handled`），避免 preflight 在 abort 后迟到启动；已启动时再发原生 abort，等待原回合 `agent_settled` 并用 `get_state` 确认空闲。准入超时或报忙、abort/空闲状态不能确认时，runner 失败并淘汰旧进程，禁止隐藏重试原输入；下一次相同会话启动必须等旧进程实际退出并沿用原生 session file。停止交接超时或旧进程退出不能确认时保留草稿、不发送后续提示。运行中追加先检查 Tab、会话与运行身份，再分别调用 Pi 原生 `steer` 或 `follow_up`。命令回执 `handled` 或 `queued` 表示接受，不证明模型已消费输入。

Pi 回放与调试事件日志使用同一份经过字段过滤的事件。回放从完成的 assistant 消息提取正文，并保留重试、压缩状态、用量变化及执行终态。收到工具结束事件时，无论成功或失败，都按 `toolCallId` 合并开始事件的参数和结束事件的结果，立即输出一条记录，不打包多次调用。未收到结束事件的调用在 `agent_settled` 前保留单独的开始记录；没有终态时由宿主收尾补记。单个参数/结果投影最多约 6 KiB，优先保留小型状态、退出码和结构化元数据，大型正文脱敏后截短并标记省略；流式碎片、重复快照和敏感字段不进入回放。该投影上限不改写 Pi 原生会话记录、工具执行结果或实时聊天。实时聊天还把非空 `thinking_delta` / `thinking_end` 映射为 thinking 气泡，把完整 `toolcall_end` 参数映射为工具指令 trace，并按 `toolCallId` 用结束状态更新同一气泡；工具参数片段与工具输出正文不进入面板。空 thinking 内容不会生成占位气泡。流式文本仍只用于即时聊天与运行状态消费。

2026-12-13 在 VS Code 1.149.0 隔离 Extension Development Host 中用 Pi 1.10.0 和 `codex-proxy/gpt-6.1-sol` 执行了一次真实面板请求。`printf` 工具指令先显示，执行后同一 trace 更新为 completed 并在展开时显示耗时，最终答复正常渲染，页面错误为 0，宿主和 Pi 进程自然退出。该运行覆盖 Pi 气泡投影，不代替 PI-08 对会话恢复、追加、上下文及压缩的整套矩阵。此前本机 Pi 日志中的 thinking 块为空时没有生成占位思考气泡。

Pi 管理 session file 和 native session ID。宿主以固定 `~/.pi/session` 根目录按档案、工作区、对话或 Loop task/attempt 绑定原生文件。普通对话的 cwd 来自当前工作区，Loop 的 cwd 优先采用执行上下文。恢复时宿主检查分区并按记录的 cwd 决定使用 `--session` 或原生 `--fork`，然后按当前 Tab 与 runner 更新插件映射。context stats 只采用原生 `contextUsage`；仅有效正 token 数和有效窗口作为读数，缺失、null、零值或无效数据均视为未知并隐藏标签，不用会话累计量回填，也不显示 `0k`、`—` 或推算值；小于 50 tokens 时显示精确数量避免舍入为 `0k`。有效 assistant 响应和 `compaction_end` 后及时刷新，并拒绝迟到快照覆盖更新读数。手动压缩和插件执行后自动压缩均使用 Pi 原生 RPC `compact`，宿主在收到 RPC 成功响应和原生 `compaction_end` 后刷新 stats。插件在全局开关开启且任务成功、耗时严格超过 5 分钟时，复用刚完成任务的 runner、实际执行 cwd 和原生会话，宿主超时为 3 分钟。Loop 子任务提交完成回报后，在旧 Tab 上等待 Pi 压缩结算再关页。Loop+ 的临时执行目录保留到该结算及关页完成。主任务压缩按 Tab 排队，群聊的停止操作按任务取消排队或活动中的对应压缩。Pi 临近上下文上限的原生自动压缩由 `set_auto_compaction` 独立控制。

普通 Pi 对话首次启动时生成分区用的 `conversationId`，原生会话绑定时将其与 `sessionFile` 一并写入工作区会话元数据；续轮从该映射恢复原分区，旧元数据仍以宿主会话 ID 计算分区。工作区、cwd、档案及任务分区校验继续生效。Vibe 工具回传要求启动计划和 Pi RPC 状态确认同一原生文件，发送前再次核对 Tab、运行身份和文件映射。首次启动期间的定时持久化可能先创建本地会话。运行闭包随即同步切换到该本地会话及其消息数组引用，并更新活动运行条目；原生身份正式绑定后再迁移会话映射一次，避免后续消息继续落入旧草稿或重复附加已保存消息。对应恢复与身份规则见 `src/extensionHost/promptInteractiveRuntime.ts`、`src/extensionHost/interactiveTurnPi.ts` 和 `src/interactive/metaStore.ts`，回归见 `src/test/extensionHost/interactiveTurnPi.test.ts`、`src/test/extensionHost/promptInteractiveRuntime.test.ts` 与 `src/test/interactive/piRunner.test.ts`。

Canonical CLI 是 `@earendil-works/pi-coding-agent` 1.10.0。PI-10 的 Pi 原生模型配置复用当前 Codex Responses provider/auth 映射，测试模型为 `codex-proxy/gpt-6.1-sol`，配置值仅记录在本地隔离 Agent，不进入插件 profile 或文档。两个原生 RPC 进程真实调用成功。Pi 1.10.0 对未设置 `thinkingLevelMap` 的自定义模型只公告 `off`、`minimal`、`low`、`medium`、`high`，设置 `xhigh`/`max` 后虽接受命令但静默降为 `high`；写入同名映射后 RPC 公告与状态回读均确认两档正确生效。该事实验证的是原生档位映射，不代表远端 provider 实际执行已验证。stats 中 `contextWindow=128000` 来源于 Pi 自定义模型缺省 metadata，远端服务实际窗口上限未知。面板调用、会话恢复、追加、用量刷新、手动压缩及模型与 thinking 应用见 [PI-08 开发宿主验证](../exec-plans/completed/2026-12/2026-12-12-feature-pi-cli-integration.md#当前结论)。Vibe 成功后同会话压缩及同一 Tab 的排队交接见[自动压缩宿主实测](../exec-plans/completed/2026-12/2026-12-14-feature-pi-auto-compaction.md#测试与清单同步)。

现有代码与回归入口包括 `src/config/piConfig.ts`、`src/interactive/piRpcClient.ts`、`src/interactive/piRunner.ts`、`src/extensionHost/interactiveTurnPi.ts`、`src/contextCompactionRunner.ts`、`src/extension.ts`、`src/webview/viewContentScript/modelManager.ts` 和 `src/webview/viewContentScript/modelAndPanelState.ts`。runner 与 turn 测试验证协议生命周期，context compaction 测试验证正常入口和未知用量。原生离线 CLI 检查另确认 profile 启动和 session restore。

### Pi 请求诊断

扩展宿主通过 `runner.prompt` 传入 `logPiPromptLifecycle`。日志初始化后，`pi-prompt-lifecycle` 以 INFO 写入扩展的本地按日分段日志，关闭普通调试日志时仍会写入。经典 Loop 的 [`loop-main-dispatch`](#经典-loop-派发诊断) 受调试日志开关控制。Pi 诊断记录失败不影响请求处理。

- 每个接入诊断的 prompt 使用独立的随机 UUID `correlationId`，将写入、匹配回执、回合内压缩、原生 `agent-settled` 和 runner 的 `settled` 串在一起。观察到进程异常或退出时，可沿用活动或正在清退的请求 UUID。`written` 表示宿主调用 stdin 写入。`ack` 要求 RPC 请求 ID 和 command 同时匹配，成功且 `disposition` 为 `started` 或 `handled` 才确认 Pi 受理。不能归属的旧回执可记为 `unmatched-response`，不带 UUID。准入超时后，清退期间仍读到的匹配回执以原 UUID 记为 `late-response`，失败结算保持有效，原请求不自动重发。
- 普通原生自动压缩失败时记录压缩结果，若该回合正常作答则照常交付，无需提示任务失败。真实模型错误和未能恢复的上下文溢出按实际终态处理。进程事件中的 `teardownStarted` 表示观察到事件前宿主是否已发起清退，仅提供时序证据。历史现场缺少关联事件时，Windows Pi 中断原因仍未确定。
- 日志仅保留随机关联 UUID、允许的阶段与状态分类、耗时、退出码、已知信号和有限的布尔状态。提示词、答复、原始 RPC 帧与请求 ID、错误原文、凭据、路径以及原始任务、运行和会话标识均不进入该事件。

中止任务 ZIP 的 `logs/runtime.log` 只筛选创建时间及以后的共享日志行。行内非空的原始任务标识 `taskId`、`loopTaskId` 都须精确匹配。两者均缺省时才匹配归属该任务的 `runId`。若提供工作区键，也须匹配。当前筛选不解析 Pi 的 `correlationId`，也不映射经典 Loop 派发事件的 `taskKey` 或 `invocationKey`，因此这两类本地事件不会被该入口自动带入 ZIP。任务回放和历史 CLI 输出沿用[各自的导出归属规则](loop-group-chat-state-boundaries.md#中止任务的日志导出)。

实现与定向回归见 `src/interactive/piRpcClient.ts`、`src/interactive/piRunner.ts`、`src/extensionHost/interactiveTurnPi.ts`、`src/logger.ts`、`src/test/interactive/piRunner.test.ts` 和 `src/test/extensionHost/interactiveTurnPi.test.ts`。ZIP 筛选见 `src/extensionHost/loopTaskLogExport.ts` 和 `src/test/loop/loopTaskLogExport.test.ts`。

## 可维护性、安全与性能

配置读取、解析和缓存提交集中在可用注入端口测试的仓储。类型化刷新策略为每个 CLI 配对读取器和缓存发布端口，单项与批量刷新使用同一准备流程。批量并行读取，缓存直到同步提交才更新。Pi 发布单一活动档案快照，执行时的 resolver 仍直接读取 native/profile 来源。宿主复用已有解析器和选择策略。

ConfigService 承担配置读写和平台路径解析。仓储错误端口只接收既有事件与 `{ error }`。一次实际面板刷新会额外比较已观察的共享选择版本，版本检查只读取选择元数据。

回归入口为 `configuredModelRepository`、`currentConfigOwnership`、`cliModelSelectionStrategies` 和 `opencodethinkingintegration`。

## Codex 完成快照与经典 Loop 决策回执（2026-12-11）

Codex assistant item 完成事件携带 `[threadId, turnId, itemId]` 的 JSON 编码身份及完整最终正文。`codexRunnerRuntime` 在 operation 生命周期内记录已完成身份，重复完成不重复发布，完成后的迟到增量被丢弃。宿主在 `promptInteractiveRuntime` 中定位身份对应消息并整体替换正文，继续使用既有消息持久化与 `replaceMessage` 面板事件；普通增量仍按追加语义，子 agent 不转为快照。

经典 Loop 每次主模型调用通过 `createClassicDecisionContext` 冻结调用身份、当前字段要求、额度及可操作子任务 ID。helper 的 build 和宿主提交共用严格字段校验。回执模式将规范化 JSON 原子写入宿主创建的调用目录，stdout 返回调用 ID、随机文件引用和摘要；宿主只解析明确提交的回执或完整 JSON，核对候选唯一性、引用与摘要，并在现有提交门禁前重新验证当前任务容量。回执与内联 JSON 同时出现时，只有二者规范化结果相同才接受。成功回执气泡替换成验证过的完整 JSON，写回失败时 helper 仍可返回完整 JSON。提交失败会带阶段、错误码和字段诊断进入重新决策，语法位置在解析器可提供时包含行列及局部文本。

冻结上下文还携带 blocked、可续接及可控制成员 ID。带回执目录的 helper `build` 在签发回执前逐项预检派发 ID：运行中或已派待启动成员 ID，以及仍有执行所有者的 blocked ID，不能作为普通新派发 ID。`DispatchIdConflict` 诊断包含冲突字段路径、原因和纠正方式，且该次失败不会写入回执；保留独立候选并在同次模型调用中修正后可重提。退出且可恢复的 blocked 成员允许按原 ID 续接；持有 owner 的 blocked 成员需通过显式 blocked action 续跑。活动成员的调整或取消使用 `controls`，控制目标不能同时作为普通派发候选；`reprompt` 沿原 ID 重派并复用名额。该冻结检查不替代组批约束，也不代替宿主提交门禁。宿主对旧回执和直接 JSON 均按最新任务状态复核容量和活动成员冲突，并核对决策期间到达的同 ID 未读汇报；命中时整批候选暂缓，汇报保留以供后续评估。无关 ID 的晚到汇报不会阻断整批。回归来源包括 `src/test/loop/loopMainDecisionHelperContract.test.ts` 与 `src/test/extensionHost/loopMainDecisionParsing.test.ts`。

主调用及同轮纠错各自通过运行回调携带本次 assistant 回复的消息 ID、session 和正文。宿主在对应会话中按消息 ID 定位，并再次核对 assistant 角色、`taskRole=main`、当前 `loopTaskId` 与轮次；清理错误回复及用规范 JSON 替换回执气泡只作用于该消息。迟到旧回复即使位于消息末尾或正文与当前纠错相同，也不能被归给当前调用；归属不依赖正文相等或消息顺序。当前主调用未回传可读正文时按本轮 `body` 缺失进入重新决策，若纠错用尽则保留既有缺正文失败处理，不读取先前有效回复。回执的 `invocationId`、随机引用和正文摘要检查是独立的提交校验层，不构成主调用消息归属证明。回归来源包括 `src/test/extensionHost/loopMainDecisionMessageIdentity.test.ts`、`src/test/extensionHost/loopMainDecisionParsing.test.ts`、`src/test/loop/loopMainDecisionReceipt.test.ts` 与 `src/test/loop/loopMainDecisionHelperContract.test.ts`。

经典主调用通过 `runPrompt` 的 `prepareModelPrompt` 在队列、会话接管、上下文压缩及配置等待完成后读取当前任务，统一刷新补充需求、报告水位、活动成员、派发容量和 helper 调用上下文，再生成实际执行提示词。准备期间新增的需求与汇报纳入本次判断。实际调用期间新增需求会设置本次决策失效标记并中止当前主调用，返回 `pending-requirements` 后由同轮重新决策，不能让旧 JSON 继续提交。子任务完成只唤醒等待者，不中止当前主调用。当前有效 JSON 先经校验，并将决策结论与本轮冻结的报告水位一起提交；若仍有晚到未读汇报，终态决策在同一原子写入中保留其业务结论并让父任务维持运行，原控制器随即处理队列。最终状态和群聊收束仅在后续决策确认无未读汇报时提交。已纳入本轮提示的完成事件不会触发重复决策。JSON 纠错沿用首次实际调用的报告水位与 blocked ID，执行前复核需求。等待期间需求已变化时直接交回同轮重新决策。停止或目标失效时终止准备。

调用链和回归位于 `src/extensionHost/loopOrchestration.ts`、`src/loopMainDecisionReceipt.ts`、`src/loopMainDecisionHelper.ts`、`src/shared/decisionReceiptFile.ts`、`src/shared/jsonFormatDiagnostic.ts`；相关定向证据由 2026-12-11 Loop 决策完整性计划及其子任务报告记录。helper 六种状态的 stdout 均在契约测试中通过 JSON 解析和严格宿主 validator。

回执提交接受独立 JSON 对象或完整包裹该对象的代码围栏。带外围说明的唯一回执对象进入 `extra_text` 纠错，使用纠错调用的上下文重新生成同一决策的回执。其余回执失败按 `malformed_json`、`multiple_candidates`、`invalid_reference`、`receipt_unavailable`、`decision_invalid` 分别提示修正。回执拒绝日志只记录阶段、原错误码、`envelopeShape`、候选数量和纠错序号。原来的消息身份核对、实时状态复核和内联决策等价比较继续适用。

### 经典 Loop 子任务失败诊断

子任务执行结果携带可选 `failure` 和原 `failureDetail`。经典编排按当前 attempt 读取失败，结算时将可选 `failure` 和原 `executionFailure` 写入 blocked 成员，并在下一次启动清理该成员的旧失败。缺字段的旧记录继续保留原详情，缺稳定原生错误码的执行结果按未知处理。诊断记录脱敏任务键、成员键、执行身份、轮次及白名单失败码、类别、重试标记和可用路由指纹。

带非空能力指纹的 `route_change_required` 失败在终态写回时登记父任务历史，按错误码和指纹保留首个 attempt 与命中次数。Classic 在每次派发、配置队列后的 runner 准入和显式继续时比较当前子任务路由。预检拦截的子任务等待更换路由，不生成执行报告。已经启动的同级任务继续结算。父任务在 `awaiting_route_change` 等待期间不启动新主决策，也不会因宿主退出被标记为失联。有效路由变更后按原批次恢复等待中的成员，执行获准后清除当前等待并保留历史。普通错误继续使用原重试流程。Grok 比较当前档案的模型和 API 协议族，能力指纹纳入档案标识，不纳入凭据、端点或配置版本。

### 经典 Loop 派发诊断

启用本地调试日志后，扩展宿主通过 `loop-main-dispatch` 记录经典 Loop 的候选复核与提交结果。用 `taskKey`、`round` 和 `invocationKey` 关联同次调用的 `review` 与 `outcome`。两个键分别取任务 ID 和调用 ID 的 SHA-256 前 24 位十六进制字符。同轮纠错的调用键随调用更新。日志只带脱敏键、轮次、阶段、固定结果码及适用的计数或候选位置，不包含原始任务或调用 ID、提示词、决策正文、工作区路径或回执引用。日志写入异步进行，记录失败不影响调度。

- `review` 记录冻结调用额度拒绝（`rejected_invocation_capacity`），或记录通过回执或 JSON 检查后的当前状态复核结果（`validated`、`rejected_capacity`、`rejected_current_state`）。适用时附带候选数、容量、在途数、剩余名额、候选冲突计数和计划关闭数。`validated` 只确认本次复核通过，此时尚未提交，日志省略 `enqueuedCount`。进入纠错前的复核拒绝可能只有 `review`。
- `outcome` 记录提交阶段的结果。最新容量只能容纳部分候选时，先为合法续跑保留其名额，再截取可容纳的候选，记录超出容量数 `capacityDeferredCount`。没有名额时整批暂缓（`deferred_capacity`）。截取后的候选命中同 ID 晚到未读汇报时，保留汇报并整批暂缓（`deferred_late_unread`）。该检查先于仍在途成员的实时冲突检查（`deferred_active_conflict`）。无关 ID 的晚到汇报仍留给后续评估。超过容量的候选留待重新评估，只有通过实时复核的批次才进入持久化提交，`admittedCandidateCount` 记录这一步的候选数。群聊中的 `continue` 决策展示也可出现在暂缓路径。
- `enqueuedCount` 统计提交返回的任务记录中，同时属于本批返回成员、活动 ID 集合且状态为 `pending` 的去重成员。`committed` 表示确认有成员持久化为待启动。复核拒绝、明确暂缓、明确拒绝写入（`commit_rejected`）或无待启动成员（`no_pending_members`）时，`enqueuedCount: 0` 表示该批未入队。提交抛错且无法确认写入结果时，省略该字段，例如 `commit_unconfirmed` 或身份锁、版本重试耗尽且尚未得到入队数。实际启动须另有对应子任务执行开始的证据。

实现入口见[派发编排](../../../src/extensionHost/loopOrchestration.ts)和[本地日志](../../../src/logger.ts)。回归在宿主编排夹具中捕获日志调用，覆盖脱敏与调用关联、独立候选入队、无关晚到汇报、同 ID 未读汇报优先于在途冲突的整批暂缓，以及未成功关闭成员时无空位的暂缓。合成场景的结果范围止于编排和待启动记录，现场原因仍需同次调用的证据。[派发回归](../../../src/test/extensionHost/loopMainDecisionParsing.test.ts)

### 经典 Loop 子任务启动诊断

共享源码已接入经典 Loop 成员启动诊断，执行器经组合根透传观测回调，日志出口保留脱敏关联字段。共享快照的隔离构建与定向回归已覆盖生产 logger 在普通调试日志关闭时的实际落盘及脱敏。该证据覆盖模拟运行器下的宿主观测链路，真实 CLI 的受理仍须核对对应协议回执。

群聊展示的派发决定、`loop-main-dispatch` 的候选复核、提交后的持久待启动记录、成员启动尝试和原生受理各有独立证据。`enqueuedCount` 的范围止于持久待启动成员。启动诊断复用 `loop-subtask-tab` 事件，固定 `phase=classic-attempt-startup`，继续追踪成员尝试。

| 启动阶段 | 可确认的事实 |
| --- | --- |
| `preparing`、`tab-ready` | 已进入成员准备，或已取得本次执行目标 Tab。重试可以复用该 Tab，`tab-ready` 在创建执行目标时记录。 |
| `waiting-lease`、`lease-acquired` | 已生成本次 attempt 并等待子会话租约，或已取得租约。后续仍须检查取消与任务中断状态。 |
| `attempt-reserved` | 更新成功，且返回的持久任务记录中该成员的 `classicAttemptId` 匹配本 attempt、`classicAttemptPhase=launching`。未确认保存时省略此阶段。 |
| `interactive-runner-registered` | 交互式执行路由已在宿主登记 runner。原生受理须继续核对对应协议的成功回执。 |
| `opencode-process-handle` | 非托管 OpenCode 的 one-shot/parallel 路由返回正 PID 的有效进程句柄，且调用尚未结算。同步启动失败后的占位句柄跳过此阶段，托管 OpenCode 的进程证据另待覆盖。原生受理仍须相应协议证据。 |
| `exited-before-confirmation` | 准备或尝试结束时尚未观察到上述 runner 登记或有效进程句柄，`outcome` 按取消信号、异常、正常返回分别记录 `cancelled`、`exception`、`returned`，可用时附 `runStatus`。 |
| `exception-after-confirmation` | 已观察到 runner 登记或有效句柄后发生异常，且当时未取消。此处的 confirmation 指启动观测门槛，原生 ACK 另行核对。 |

每次自动重试生成新的 UUID `attemptId`，沿执行输入的 `loopAttemptId` 和持久成员的 `classicAttemptId` 关联本次调用。等待租约前已有 attempt 身份，准备和新建 Tab 事件可先于身份生成。同成员、同轮次或同 Tab 的多次尝试须按 attempt 区分。每次尝试至多记录一次 runner 证据，已结束或取消的尝试忽略迟到证据。原有 `onStarted` 继续承担运行状态与群聊事件更新，诊断使用独立回调取证。

启动诊断以任务、成员 ID 的 SHA-256 前 24 位十六进制字符生成 `taskKey`、`subtaskKey`，附轮次、随机 attempt、Tab 标识、固定阶段和有限结果，日志出口附宿主 `pid`。任务键与派发诊断可关联，成员键用于区分同任务内成员。正文、标题、命令、路径、配置、原始任务/成员/会话标识和异常原文均排除。日志初始化后，通过 `logSubtaskTabDiagnostic` 的字段白名单强制写入本地 INFO 日志，关闭普通调试日志仍记录，与现有 `pi-prompt-lifecycle` 一致。`loop-main-dispatch` 仍受普通调试开关控制。同步或异步日志失败均在记录器边界消化，启动和重试继续执行。日志缺失时需结合其它执行证据判断尝试状态。

Pi 的 `correlationId` 标识一次 prompt 诊断请求，Pi RPC 成功回执的 `started` 或 `handled` 才提供该请求的原生受理证据。当前 Pi 事件字段没有经典成员 attempt 的映射，跨事件关联需要显式身份桥接证据。相同 UUID 外形、正文或日志相邻顺序均不足以将两者归为同一调用。现有任务 ZIP 筛选也未映射启动诊断的 `taskKey`、`subtaskKey`、`attemptId`，本地启动诊断的写入与 ZIP 的任务归属筛选需分别核对。[Pi 请求诊断与导出边界](#pi-请求诊断)

接线位置为 `runLoopSubtaskWithRetry` / `runLoopRound`、组合根 `runPromptNow`、`PromptRunExecutionOptions` 和 `runOpenCodePromptAttemptStream`，日志出口为 `logSubtaskTabDiagnostic`。共享回归覆盖生产日志脱敏落盘、重试身份、租约取消、确认前返回、预留未保存及 OpenCode 有效/占位句柄。托管 OpenCode 的进程交接、各真实 CLI 的原生受理及历史现场原因仍需对应证据。[执行器](../../../src/extensionHost/loopOrchestration.ts) · [组合根](../../../src/extension.ts) · [执行选项](../../../src/extensionHost/promptExecutionShared.ts) · [OpenCode 模板](../../../src/extensionHost/openCodePromptRunTemplate.ts) · [日志出口](../../../src/logger.ts) · [执行器回归位置](../../../src/test/extensionHost/loopWaitWatchdog.test.ts) · [one-shot 回归位置](../../../src/test/extensionHost/promptOneShotRuntime.test.ts) · [parallel 回归位置](../../../src/test/extensionHost/promptParallelRuntime.test.ts)

## Tab 任务摘要（已实现）

### 事实来源与边界

2026-11-11 起，以下 AI 摘要生成和 30 码点限制适用于 Vibe 与 Loop/Loop+ 主任务；主任务状态投影保留已有 AI 摘要，不用固定“主任务”角色名覆盖。只有子任务在 `src/extensionHost/sessionTabs.ts` 的状态投影中复用 `getLoopSubtaskDisplayTitle`，显示“子任务 N：完整标题”，不限制成员标题长度。新派发标签通过当前运行时记录立即提供父任务/子任务身份，不等待消息或会话加载；历史标签仍优先按当前消息身份定位，无消息身份时通过匹配 CLI/session 的 `executionSession` 恢复，不能用其他任务或成员兜底。宿主活动执行状态随首次标签投影提供；启动事件在标签状态发布后补发，避免 Webview 在新标签登记前清理运行标记。找不到子任务成员时移除本次投影中的旧 AI 摘要。`rememberConversationTaskSummarySubmission` 仅跳过子任务；主任务新提交捕获用户需求，内部轮次复用同次快照，缺少快照时使用 `rootPrompt` 而非调度协议归纳摘要。浮层渲染、现有停留时间和键盘交互保持不变。回归入口为 `src/test/session/loopTabMemberTooltip.test.ts` 与既有摘要、浮层测试。

`src/extension.ts` 捕获每次新的用户可见任务提交并接入摘要协调器，`src/conversationTaskSummary.ts` 承载归纳提示、结果归一化和有界队列，`src/extensionHost/conversationTaskSummary.ts` 管理隔离执行生命周期，`src/extensionHost/conversationTaskSummaryStrategies.ts` 按 CLI 配对配置快照和 runner。`src/webview/types.ts` 的 `ConversationTabSummary` 投影给 `src/webview/viewContentScript/messageRendering.ts` 的 `renderConversationTabs`；Tab、会话保存与绑定由 `src/sessionTabs.ts`、`src/sessionStore.ts`、`src/sessionLifecycle.ts`、`src/workspaceSettingsStore.ts` 及既有宿主 `src/extensionHost/sessionTabs.ts` 承接。原 `preparePendingLabel` 提示词标签行为保留，不等于 AI 摘要。用户行为见能力分册 §3.4；初次交付目标见 `.ch/docs/exec-plans/completed/2026-11/2026-11-07-feature-conversation-tab-summary.md`，关联文档见 `.ch/docs/exec-plans/completed/2026-11/2026-11-07-docs-conversation-tab-summary.md`；原测试开发与证据按来源 `.ch/docs/exec-plans/completed/2026-11/2026-11-07-conversation-tab-summary.md` 在[测试计划删除审计](../exec-plans/migrations/test-plan-removals/2026-11-11-nov-active.json)中定位。后续任务刷新缺陷修复见 `.ch/docs/exec-plans/completed/2026-11/2026-11-07-bugfix-conversation-tab-summary-refresh.md`，其原测试来源 `.ch/docs/exec-plans/completed/2026-11/2026-11-07-conversation-tab-summary-refresh.md` 的删除审计记录亦见[此审计](../exec-plans/migrations/test-plan-removals/2026-11-11-nov-active.json)。

### 数据与任务级触发

- 成员标题与子任务消息身份解析的轻量事实来源为 `src/loopConversationPresentation.ts`；`src/panelStateBuilder.ts` 保留原导出兼容现有群聊和运行时调用，Tab 宿主直接依赖轻量模块，避免引入 VS Code UI 依赖。执行 session 被多个子任务共用且消息身份缺失时，不猜测成员标题。
- 对外只增加可选 `ConversationTabSummary.taskSummary?: string`。归一化折叠空白，校验汉字与纯文本，拒绝空白、超限、思考/工具标记和无效输出；以 `Array.from` 限制最多 30 个 Unicode 码点，不破坏非 BMP 字符。提示要求简体中文，但未做确定性繁简转换。旧记录缺字段兼容，无生成中/失败占位。
- 每次用户可见提交在 Loop 协议改写和 local session 接管前替换该 Tab 的 WeakMap 快照，使用本次用户需求（含相同文字再次提交），不再受已有 session、首条提示词或摘要字段限制。共同 `runPrompt` 在读取当前配置后安排独立非阻塞调用；provider 配置和 runner 快照延至异步队列启动后捕获，避免同步准备占用任务启动路径。内部 OpenCode 消息预加载不替换提交快照；主任务不等待摘要结束。
- 协调器按提交快照对象、工作区和草稿对象去重，同一任务的 Loop 内部调度及自动重试只尝试一次；`taskSummaryAttempted` 仍随 Tab/草稿/会话保存，但不再是后续新任务的永久门禁。失败、超时和溢出也消费本次尝试；空白 Tab、hover、刷新与仅恢复旧历史不补生成，新提交不受前次失败影响。
- 摘要是任务/会话元信息，不写入用户消息、回放、任务记录或 Loop 协议。草稿、会话保存、状态投影和 local/native 绑定（包括目标 session 已存在时）保留摘要与尝试状态，重载/历史重开恢复元信息，不从当前活动 Tab 猜测归属。

### 生命周期与失败降级

- 请求捕获工作区、准确 Tab 对象、草稿对象、提交快照与唯一请求代际；写回和执行前检查有效性，活动请求每 100 毫秒检查身份。新任务请求取消该 Tab 的旧在途请求；新任务替换、关闭、重置、工作区切换后丢弃迟到结果，新请求不与旧请求冲突；原生绑定迁移仍写入同一任务当前绑定的 session，成功更新同步保存 Tab/草稿/session 并发布面板状态。
- 队列并发 2、总容量 32（含活动与待执行），活动调用超时 20 秒；输入最多 6000 码点、助手输出最多 4096 个 UTF-16 单元，OpenCode 结构流另限 128 KiB。更新期间及失败/超时/溢出保留上次有效摘要（从未成功则缺失），同次提交不重试；取消、清理和扩展退出释放 runner/进程、计时器和隔离临时目录。
- 按 CLI 选中的策略在捕获时冻结 provider 配置，并返回使用该快照的执行闭包。宿主管理隔离目录、环境、文件权限、取消、runner 和进程句柄。各策略复用现有 runner 与配置助手，在独立 session 中按受限权限运行。Codex/Grok/DSH/Kimi/ZCode 使用原生 app-server/ACP，Claude 使用 SDK，OpenCode 使用 `run --format json`，Pi 沿用 OpenCode 摘要路由。`src/cli/cliRunArgStrategies.ts` 保留 DSH/Kimi/ZCode 的 one-shot prompt 禁令。调用失败或结果无效时保留上次有效摘要，从未成功则缺失，主任务继续执行。

### UI 消费与验证边界

前端只消费字段，不因 hover 或焦点发起 AI。鼠标连续停留或键盘聚焦 300 毫秒后显示一段正文的轻量浮层；离开/失焦、选择/切换、关闭、分页和 Escape 均清理计时并隐藏。单一 body 级浮层以 `textContent`、`role="tooltip"` 和 `aria-describedby` 安全展示，沿用 `.header-hover-tooltip` 主题语义；重绘保留有效停留时间/焦点，窄视口换行、边界钳制及向上翻转不越界。无摘要、生成中、失败无占位；原 Tab 尺寸、分页、运行/错误状态、角色和关闭行为不变，无新增配置、语言包或开关。

运行时与 UI 护栏分别在 `src/test/session/conversationTaskSummary.test.ts`、会话存储/生命周期回归及 `src/test/webview/conversationtabsummarytooltip.test.ts`。初次交付主审合并代码构建与相关测试 299/299；真实隔离 Codex 调用生成 22 码点摘要，6348 毫秒并清除临时目录；完整生成 Webview 在 960×720、280×640 与深浅主题四组合通过 Chromium 验证，另有 UI 相关 41/41 回归（与主审测试重叠，不相加），证据见原归档计划。后续任务级刷新改进重新执行构建、相关回归 280/280、ontology 校验与真实 Chromium 四组合验证，验证已显示浮层随连续任务更新且布局不变；发现的 57 项历史 VM 夹具失败已用修改前源码复现，证据见刷新改进计划。该轮未重跑真实 CLI/provider，没有完整 VS Code 扩展宿主端到端、确定性繁简转换或无关全量测试。

Pi 对话面板的思考下拉复用 `appendCodexThinkingOptions` 六档与顺序，`off` / `minimal` 仅保留原生兼容。按会话公告禁用不受支持的选择。普通对话的 `ultra` 发送原生 `max`，回执确认后保留界面别名；失败回读与会话绑定变化清除过期选择。Loop 角色经 `resolvePromptRunThinkingModeForRole` 同样映射 `ultra` 为 `max`。
