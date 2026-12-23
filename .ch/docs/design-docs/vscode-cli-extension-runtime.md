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

`runPrompt` 通过 `appendWorkspaceWriteRule` 将工作区路径和对应的规则追加到 `modelPrompt`，聊天记录继续使用原始 `displayPrompt`。开启 Worktree 时，执行模型在写入前结合目标文件、原工作区 `git status --short` 结果和并行写入范围判断。只有简单、局部且确认无冲突的小改动可以直接写入原工作区，范围或风险变化时重新判断。需要隔离时，模型默认基于原工作区 HEAD 使用 `git worktree add --detach`，完成后仅回写本任务的文件差异。宿主不执行 Git 操作。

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
- 手动新建和成功重置时，宿主将全局工具设置 `newTaskInteractiveMode` 应用到目标 CLI 的当前模式。`PanelState` 分开下发此默认值和当前 `interactiveMode`；新建占位标签使用默认值，宿主确认活动标签后使用权威模式。改变默认值不切换正在查看的任务，也不修改已有标签的模式推断规则。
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

## 手工管理模型的档案引用

`modelSettings` 将模型改名和删除交给 `modelSelectionStore`，再保存返回的 store。两种操作共用档案内的引用更新，涵盖普通对话选择、经典主子角色标记和选择、旧前端槽、Loop+ 前端与全栈显式模型及各角色按模型保存的思考力度。改名按大小写不敏感的模型名匹配，删除移除命中的引用。显式默认空串、全栈 seed 标记及其他档案独立保留。CLI 共享思考力度在改名时可补到尚无记录的新名，原名和已有新名值继续供其他档案使用。

## 刷新契约

主动刷新与心跳共用 `createConfigHeartbeatCoordinator` 的发布入口。每次请求捕获工作区、CLI 和窗口内序号。全量读取取得各 CLI 的档案 ID 和共享修订号，模型读取直接使用对应 CLI 的 ID。Codex、Grok、Kimi Code、ZCode、DSH 与 OpenCode 的角色数据先暂存。提交前复核共享档案 ID、修订号和本地配置写入代次，若变化则丢弃本批并重新读取一次。提交时核对窗口内请求仍有效，再同步提交工作区档案偏好、模型仓储和 OpenCode 角色状态，更新心跳基线并向 Webview 发布。心跳同时比较非当前 CLI 的共享修订号，同档案保存亦会刷新候选。聊天面板先收到新状态，再收到应用成功消息。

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

## 上下文压缩运行时

`src/contextCompactionRunner.ts` 是现有调用方的兼容入口，统一准备会话、配置、模型、思考模式和工作目录，并管理运行状态、停止、超时、持久化与清理。现有 CLI 执行策略继续提供压缩资格判断，类型安全的 Strategy registry 将请求分派给 `src/contextCompaction/` 下的 Codex、Claude、OpenCode、Grok、Kimi Code、ZCode 和 Pi 策略。Gemini 辅助 API 仍从原入口导出，独立于该 registry。

各策略负责对应 CLI 的原生压缩、会话归属校验、映射及用量发布。Claude 的摘要回退与原生流程放在同一策略模块，OpenCode 的子进程和输出判定也由同一策略处理。交互式策略共享 runner 占用和释放的配对逻辑。原生完成信号沿用各 CLI 的现有契约，包括 Grok 和 Kimi Code 的同会话确认、ZCode 的同会话 `session_compacted` 终态及 Pi 对原 Tab、运行、配置、runner、原生会话和执行目录的校验。本次仅调整模块边界，手动与自动触发、会话行为及对外调用路径保持原样。

## Pi profile 与原生 Runner 责任

普通 Pi 对话在启动前由宿主读取当前档案模型和原生默认设置。无共享选中项时使用配置目录顺序中的首个档案。用户在启动前做的显式选择与当前 Tab、会话和档案绑定，宿主在 runner 启动后、提交 prompt 前通过原生 RPC 应用一次；thinking 选择在原生会话确认应用后，按 Pi 档案和精确 provider/model 写入既有本机模型偏好存储，新建 Tab 读取该偏好并以当前档案模型能力复核，再在 prompt 前通过 RPC 应用。失效或不受支持的偏好回退到档案默认。会话随后按 Pi 公告的模型与思考档位更新界面，启动前的选择不改变后续复用 runner 的启动参数。

Pi v2 档案允许按文件覆盖完整的原生 settings、models 和 MCP 文档。宿主从现有 profile CRUD 保存原子快照，有覆盖时在独立 Agent 修订目录构建原生文件，未覆盖的资源来自指定的 Pi Agent。运行配置先合并档案和用户 Agent 的有效原生 models/settings；保存档案时以及运行时继承模型时，均为 `models.providers.*.models` 与 `models.modelOverrides` 中的模型强制设置 `thinkingLevelMap.xhigh = "xhigh"`、`thinkingLevelMap.max = "max"`，覆盖同名旧映射并保留其它映射。运行时写入仅发生在隔离修订目录，不修改用户原始 Agent 文件；model maps 的变化随配置修订产生新目录。修订按档案配置、来源 Agent 目录状态和继承的 settings 定位，已发布的同一修订直接复用。启用档案隔离且存在原生覆盖时 Agent 上下文文件按内容参与修订指纹并快照到修订目录；源 Agent 的有效上下文内容也参与 runner 复用判定。规则编辑器按 Pi 上下文优先级读取和保存当前生效档案 Agent 的首个存在规则文件（`AGENTS.override.md`、`AGENTS.md`、`AGENTS.MD`、`CLAUDE.md`、`CLAUDE.MD`）；变化后同一会话下一回合等待旧 runner 释放后重新启动，运行中回合不热更新。Pi 登录文件继续由 Pi 管理。配置中心的统一表单同时编辑模型/供应商和默认项，源码模式可逐文件编辑 models.json 和 settings.json。两种模式共用同一份档案草稿。旧档案的原生 MCP 文档随档案保留。配置页通过现有 nonce 脚本加载宿主同一原生文档校验函数，非法源码单独显示错误并保留最后有效草稿。PI-11 至 PI-13 的当前约定见 [CLI 运行时参考](../references/cli-runtime-reference.md#pi-当前-canonical-包-1100-2026-12-12)。

Pi JSONL RPC client 管理管道、逐行 framing、请求 ID、响应 command 匹配和事件分发。`PiInteractiveRunner` 用原生 `--mode rpc` 启动、初始化 `get_state`、管理 prompt 和 runner 生命周期。面板的 assistant 文本只投影 `message_update.assistantMessageEvent` 中 `type === "text_delta"` 的 `delta`。`prompt` 回执为 `handled` 时直接完成。已启动的任务等待 `agent_settled`，即使工具执行或模型响应超过 120 秒也继续接收原回合的事件。`compaction_end` 只结束压缩，后续自动续跑仍属于原任务。Pi 可在 prompt 准入前或正常答复后执行自动压缩。阈值压缩失败只报告压缩结果。溢出压缩失败且当前答复仍需恢复时记录回合错误，后续原生续跑正常完成时清除先前错误。手动 compact 的失败沿原 RPC 路径返回。RPC 命令回执单独计时。`agent_end` 是阶段事件，`abort()` 返回本身不等价于 prompt 结束。Pi 的「暂停并发送」必须先等当前 prompt 准入（`started` / `handled`），避免 preflight 在 abort 后迟到启动；已启动时再发原生 abort，等待原回合 `agent_settled` 并用 `get_state` 确认空闲。准入超时或报忙、abort/空闲状态不能确认时，runner 失败并淘汰旧进程，禁止隐藏重试原输入；下一次相同会话启动必须等旧进程实际退出并沿用原生 session file。停止交接超时或旧进程退出不能确认时保留草稿、不发送后续提示。运行中追加先检查 Tab、会话与运行身份，再分别调用 Pi 原生 `steer` 或 `follow_up`。命令回执 `handled` 或 `queued` 表示接受，不证明模型已消费输入。

Pi 回放与调试事件日志使用同一份经过字段过滤的事件。回放从完成的 assistant 消息提取正文，并保留重试、压缩状态、用量变化及执行终态。收到工具结束事件时，无论成功或失败，都按 `toolCallId` 合并开始事件的参数和结束事件的结果，立即输出一条记录，不打包多次调用。未收到结束事件的调用在 `agent_settled` 前保留单独的开始记录；没有终态时由宿主收尾补记。单个参数/结果投影最多约 6 KiB，优先保留小型状态、退出码和结构化元数据，大型正文脱敏后截短并标记省略；流式碎片、重复快照和敏感字段不进入回放。该投影上限不改写 Pi 原生会话记录、工具执行结果或实时聊天。实时聊天还把非空 `thinking_delta` / `thinking_end` 映射为 thinking 气泡，把完整 `toolcall_end` 参数映射为工具指令 trace，并按 `toolCallId` 用结束状态更新同一气泡；工具参数片段与工具输出正文不进入面板。空 thinking 内容不会生成占位气泡。流式文本仍只用于即时聊天与运行状态消费。

2026-12-13 在 VS Code 1.149.0 隔离 Extension Development Host 中用 Pi 1.10.0 和 `codex-proxy/gpt-6.1-sol` 执行了一次真实面板请求。`printf` 工具指令先显示，执行后同一 trace 更新为 completed 并在展开时显示耗时，最终答复正常渲染，页面错误为 0，宿主和 Pi 进程自然退出。该运行覆盖 Pi 气泡投影，不代替 PI-08 对会话恢复、追加、上下文及压缩的整套矩阵。此前本机 Pi 日志中的 thinking 块为空时没有生成占位思考气泡。

Pi 管理 session file 和 native session ID。宿主以固定 `~/.pi/session` 根目录按档案、工作区、对话或 Loop task/attempt 绑定原生文件。普通对话的 cwd 来自当前工作区，Loop 的 cwd 优先采用执行上下文。恢复时宿主检查分区并按记录的 cwd 决定使用 `--session` 或原生 `--fork`，然后按当前 Tab 与 runner 更新插件映射。context stats 只采用原生 `contextUsage`；仅有效正 token 数和有效窗口作为读数，缺失、null、零值或无效数据均视为未知并隐藏标签，不用会话累计量回填，也不显示 `0k`、`—` 或推算值；小于 50 tokens 时显示精确数量避免舍入为 `0k`。有效 assistant 响应和 `compaction_end` 后及时刷新，并拒绝迟到快照覆盖更新读数。手动压缩和插件执行后自动压缩均使用 Pi 原生 RPC `compact`，宿主在收到 RPC 成功响应和原生 `compaction_end` 后刷新 stats。插件在全局开关开启且任务成功、耗时严格超过 5 分钟时，复用刚完成任务的 runner、实际执行 cwd 和原生会话，宿主超时为 3 分钟。Loop 子任务提交完成回报后，在旧 Tab 上等待 Pi 压缩结算再关页。Loop+ 的临时执行目录保留到该结算及关页完成。主任务压缩按 Tab 排队，群聊的停止操作按任务取消排队或活动中的对应压缩。Pi 临近上下文上限的原生自动压缩由 `set_auto_compaction` 独立控制。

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
