# Loop 群聊状态边界

## 职责

经典 Loop 的侧栏任务状态由 `loopGroupChatPanel.ts` 根据 `task.status` 和同一份去重成员投影渲染。活动成员显示“运行中”要求本宿主执行 Tab 匹配当前 attempt。旧版无 attempt 的在途成员需核实同任务、同成员、同轮次的无 attempt 执行器。新派发及冲突队列成员保持“待启动”，无匹配执行 Tab 且仍记录为已启动的 attempt 显示“等待中”，已进入执行且正在收尾时显示“汇报中”。父任务退出运行或被中止后，残留的待启动、运行记录显示“已停止”，原有阻塞、终态及经核实的中断后单成员续跑仍按自身状态显示。成员跨轮重复时按 `updatedAt` 取最新项，主任务与子任务各计一次。初始 HTML 和 `taskPanelHtml` 增量补丁共用此路径。

经典 Loop 的“最后启动”采用匹配的实时执行、成员记录的启动时间或成功轮次的历史时间。旧版“子任务加入”气泡继续显示，加入时间不再参与经典成员的启动时间投影。失败或停止轮次可能止于启动准备，单凭其轮次时间无法确认开始执行。

`loopPlusPanelProjection.ts` 把任务记录中的 Loop+ snapshot 变成只读 UI 投影。它仅通过 `createLoopPlusScheduler({ snapshot })` 建立读取副本，再从副本的 `snapshot()` 与 `wait().view` 生成展示状态；活动验收 eventId 由宿主只读查询传入，必须唯一且属于当前 FIFO 验收队列。宿主只报告已启动 reviewer 实际负责的事件，或已启动的主任务验收请求所覆盖的冻结事件。旧版回执交回主任务后，活动项只取当前主审请求。准备、尚未启动和回退等待主任务启动的事件不算活动项。无有效宿主元数据时不把整队列标成验收中；classic 模式返回 `null`，缺失或非法 snapshot 返回 invalid 投影。

`loopGroupChatPanelState.ts` 负责群聊状态、成员/进度/active speaker、transcript 创建与 markdown 合并。文件系统、运行中任务集合、活动子任务、完成总结及翻译均由窄依赖传入。展示类型从 `webview/loopGroupChatPanelTypes` 以 type-only import 引入，不加载 Webview 或 VS Code 宿主。

`panelStateBuilder.ts` 继续承载普通面板及编辑器状态，并具名重导出群聊构建、transcript 创建与 Loop+ 投影函数，保留既有公开名称和函数对象身份。Extension host 的群聊协调器直接依赖群聊状态模块。

## 必须保持的行为

- 群聊通过 `getActiveMainActivity` 按任务 ID 和主标签 ID 查询已启动调用。经典 Loop 在主决策及纠错调用启动和结束时刷新，Loop+ 读取当前主请求的类型、汇报与纠错信息。压缩只取同一任务正在执行的压缩。主标签忙碌本身不足以判定决策阶段。
- `resolveMainActivity` 在群聊内临时投影 `mainActivity`。主任务等待时只根据运行、修复或汇报中的子任务显示「等待子任务」。已有拆分、验收及异常说明按原条件展示。成员行和状态行共用阶段文案，无法确定具体活动的运行成员显示「运行中」。调度、持久化、计数、思考气泡和操作权限继续使用原状态。
- review FIFO、current review 与 visible count 一致、blocked 任务的中断标记、历史 acceptance 推导及 paused/decomposing 判定保持原实现。活动成员和状态说明只依据宿主传入且通过唯一性、当前队列归属校验的 eventId；完整 review queue 继续用于等待成员和队列总数。
- Loop+ 主任务提示与群聊提问上下文携带本宿主实际运行的子任务 Tab 身份。状态投影使用精确 task、subtask、attempt 身份；执行记录缺少匹配 Tab 时投影为待启动、退出运行计数并停止思考动画。该投影只读取状态，不改调度快照。
- 经典 Loop 的冲突队列从当前等待批次的执行组生成前置标签。成员显示“待启动 依赖[前置子任务标题]”；前置完成并自动启动后，依赖标签随群聊刷新移除。
- 经典子请求派生时清除父请求的 `preloadedUserMessageId`，在自身 Tab 创建带 task、subtask、round、attempt 身份的用户消息。原生会话绑定及首次助手输出之前即可据此查询运行成员，避免把实际执行中的 Tab 投影为等待中。
- 成员开始时间遵循任务记录、round 和 transcript joined-at 的既有优先级；进度未完成不超过 99，完成为 100。
- 经典 Loop 和 Loop+ 的成员面板固定主任务在首位，下方根据成员当前展示状态依次渲染「活动任务」「完结任务」，只展示非空组。各组按 `subTasks` 原始序号倒排。首次渲染和内容补丁沿用同一分组逻辑，返修、待验收及等待续跑成员使用当前状态归组。
- 继续、停止和补充权限由原任务运行控制状态决定。
- Loop / Loop+ 群聊的新页面始终以关闭提问弹窗启动。`ask-thread.json` 的 `dialogOpen`、Webview 的 `askDialog.open` 与旧 `dialog.mode=ask` 均不恢复可见状态，异步提问历史也只更新内容。保留提问历史与草稿，旧版草稿仅在当前格式没有草稿时迁移，并清除旧版提问弹窗状态。恢复后 Webview 的 `askDialog.open` 写回 `false`，界面关闭不发送中止或重放请求。补充需求和继续说明仍按原逻辑恢复。
- 页面先初始化渲染状态和关闭事件，再同步恢复弹窗，最后注册可触发刷新或保存的可见性及卸载事件。`replaceHtml()` 所依赖的 `timelineDisclosureStates` 必须在任何恢复渲染前完成初始化，避免异常中断 `domReady`、加载层收尾及关闭事件绑定。
- 原任务状态为 `stopped` 时隐藏「我要提问」和「补充需求」，在群聊操作列最右侧展示「新任务继续」。宿主要求用户确认后重新核对原任务状态、工作区绑定和活动执行；确认取消、状态过期或重复请求均不启动任务。成功时按原 Loop / Loop+ 调度模式新建任务，提示词携带原任务 ID，并复制主子模型路由、配置身份、思考力度及 Loop+ 子任务模式。新任务创建独立主标签和新会话，不复用原任务 ID、原主任务会话或恢复入口。
- 并行 reviewer 启动、活动标志切换和面板投影使用脱敏本地诊断事件关联。面板诊断只记录活动类型、活动事件数量、短哈希引用及 Webview 内容更新结果，不记录任务 ID、事件 ID、验收材料或回执。
- 群聊单独刷新「继续执行」的按钮区域。进度与其它操作更新时保留按钮节点、鼠标点击和键盘焦点。每次有效刷新都按宿主给出的 `canContinue` 和本页请求状态同步按钮。页面重新可见或定时刷新时携带待收尾的 `continueRequestId`，宿主确认该任务的续跑请求已结束后按这个 ID 补发当前可用状态。
- 经典 Loop 后台子任务仅在其主任务标签仍为活动标签时接管可见标签；运行期间用户切换标签后，子任务收尾不得切回原主任务。并行子任务组不因后台完成而抢占用户选择。Loop 与 Loop+ 共用的面板快照携带单调标签选择版本，Webview 保留更新版本的用户选择，宿主拒绝迟到的旧选择。
- transcript 路径、创建时机、初始内容、终态段落去重、缺失文件错误、澄清数据及中文文案保持原实现。
- 投影不得修改任务记录、调度实例或宿主 scheduling state。
- 父任务活动为 `reviewing` 且事件 ID 属于 `activeReviewEventIds` 时，子任务成员按验收方式显示状态。并行 reviewer 执行及其回执核验、确认显示「并行验收」，普通验收及回退主审显示「验收中」。`currentReview` 和队列中未进入活动批次的验收（包括修复完成后等待复验）均显示「待验收」。只有失败验收后新派发、且当前在 `projection.running` 中并未 `interrupted` 的返工显示「修复中」。reprompt 替换该返工时沿用原轮次；单纯关闭后的独立新工作和普通 reprompt 不计。排队、待验收、已结束、历史失败、中断运行和普通首次执行不显示、也不计入「修复中」。父任务处于暂停或错误状态时保留相应说明。验收中的说明文案只列活动批次名称，队列计数仍包括完整队列。查询返回副本且在暂停、停止、完成、释放或元数据与 FIFO 前缀不符时为空。

## 中止任务的日志导出

- Webview 仅在父任务状态为 `stopped` 时显示「导出日志」。请求沿用当前群聊绑定。协调器按任务 ID、工作区和创建时间校验当前记录，保存位置选定后再读一次。重复点击由页面和宿主共同拦截。保存框取消或导出结束时，宿主回执恢复按钮。
- 扩展宿主在转发 `rawStreamDelta` 时从对应活动运行读取任务、角色、轮次和 attempt。按工作区键和任务 ID 索引回放 JSONL，在 `~/.sinitek_cli/logs/` 内按现有规则分段与留存，采集独立于调试日志开关。导出和正常退出时排空待写回放。
- ZIP 只打包当前任务记录、执行记录和任务沟通目录内的 Markdown。共享诊断按结构化任务或运行 ID 筛选，历史 CLI 输出按 CLI、会话 ID 与已记录的执行时间筛选。重叠归属无法确认的历史输出跳过。回放和日志有效内容取决于当时的采集情况及本地保留期限。ZIP 在目标目录完成压缩后原子保存，读取源数据时跳过符号链接。

## Loop+ 状态标签

- 子任务在原对话续跑时，宿主在交互执行登记、并行或主进程启动及运行收尾时推送群聊刷新。`projectLiveLoopSubtasks` 在只读副本上用本宿主活动运行核对 `blocked` 成员。经典 Loop 按活动成员 ID 和轮次核对，Loop+ 按开放 attempt 身份核对。缺少 attempt ID 的旧对话仅可匹配该成员唯一一次尝试。运行结束后再次从任务记录和验收队列计算成员、思考气泡和汇总。
- 按主任务和每个子任务的最新成员展示状态计数，每名成员至多计一次，不累计旧轮次或旧 attempt。
- 标签依次为“运行中”“修复中”“等待返修”“验收中”“待验收”“待启动”“验收失败”“已阻塞”“已完成”。“验收失败”位于“已阻塞”左侧，两者非零时沿用主题红色；所有零值沿用现有深灰背景。
- 只读投影按子任务 ID 从 attempt 历史计算修复轮次，与现有修复判定使用相同依据。成员行从第二轮起附加 `xN`。`repairing` 只标在真实 `running` 且未 `interrupted` 的返工 attempt 上；pending 与 review 不携带 `repairing`。等待复验的修复在 review 上只保留 `repairRound`，成员显示 `queued_review`、汇总计入“待验收”，加入活动验收批次后显示 `reviewing`。修复轮次后缀在执行、等待复验和活动复验时均保留，不把历史失败轮次累加进“修复中”计数。顶部标签按状态键汇总，每名成员计一次。
- “验收中”和“待验收”按子任务交付计数。主任务实际开始首轮分解时才显示分解状态。返修义务或因依赖、写入冲突等待启动的返修显示“等待返修”，运行后显示“修复中”。交付后显示“待验收”，进入实际验收后显示“验收中”。确定需要拆分的成员依次显示“等待拆分”“拆分中”“已拆分”。原失败结论及该次个人报告保留在历史中。
- Loop+ 调度器里的执行记录缺少本宿主当前 attempt 的运行 Tab 时，`runningCount` 转入 `pendingCount`，成员显示“待启动”，不显示“修复中”或主任务思考动画。依赖标签沿用调度器给出的未满足前置。
- 分解归入运行中，等待开始验收归入待验收。主任务在 `needs-review` 状态、阻塞复核为 `reviewed` 且有宿主生成的熔断说明时，成员状态与汇总都显示已阻塞。调度投影保留 `paused`，用于详细活动说明。开放执行的中断状态继续显示等待续跑。Loop / Loop+ 群聊不再渲染独立底部状态栏，状态信息保留在侧栏任务状态和成员列表中；初始 HTML 与增量补丁共用这一展示边界。

## 响应式布局

Loop 与 Loop+ 共用群聊的 780px 窄屏断点：标题栏下方只保留聊天区，任务信息与成员通过左侧居中开关作为浮层展示。浮层开关属于 Webview 本地展示状态，内容补丁不重置它；断点变化会收起浮层，宽屏侧栏恢复常驻。点击外部、开关或 Esc 可关闭；隐藏时使用 `inert` 与 `aria-hidden` 隔离键盘焦点，且不改变任务状态或聊天滚动位置。

## 验证边界

共享输出目录的 build 与显式 `node --test` 覆盖投影、群聊状态和呈现回归。冻结批次通过单项及多项前缀夹具检查；此投影仅呈现宿主状态，不改变执行协议或调度页面结构。

## 运行中成员打开对话标签

经典 Loop 与 Loop+ 主任务成员在所有展示状态下均使用原生按钮，点击或键盘激活发送 `loopGroupChatChat:openMainConversation`。协调器按面板绑定读取任务，复用 `resolveMainPromptTarget(task, { createIfMissing: true })` 定位主 Tab，缺失时按任务记录与原会话恢复，再展开 AI 对话面板并切换可见 Tab。恢复校验覆盖任务与原会话绑定。

经典 Loop 与 Loop+ 共用成员渲染：`role=subtask` 且 `status=running` 时使用原生按钮，点击及 Enter / Space 发送 `loopGroupChatChat:openSubtaskConversation`，仅携带 `subtaskId`。按钮复用成员网格、主题悬停和焦点样式；发送前保留阅读位置并关闭窄屏抽屉。同一成员有历史验收反馈时，运行态优先打开对话，其它状态保留验收定位。

协调器使用该群聊绑定的父任务 ID 读取最新记录，核对子任务归属，再通过组合根注入的解析端口查找现有运行标签。`findRunningLoopSubtaskConversationTabId` 从最新标签向前按父任务和子任务身份匹配，只接受真实活动标签，不按标题或浏览器提供的 tabId/sessionId 跳转；子任务可使用不同 CLI。宿主展开 AI 对话面板后复查活动状态，再复用 `switchVisibleConversationTabForLoop` 的 CLI、配置恢复及消息同步。失效标签提示刷新，打开异常显示中文原因，不创建会话或启动任务。

回归入口：`loopSubtaskTabs.test.ts`、`loopGroupChatCoordinator.test.ts`、`loopGroupChatAcceptance.test.ts`，并复跑群聊呈现与标签切换测试。浏览器验证使用实际生成的 Webview HTML 与模拟 VS Code 桥，不代表已安装扩展内的人工实测。

## 中断子任务就地续跑

经典 Loop 与 Loop+ 的成员状态为“已中断，等待续跑”时，只有宿主确认目标仍开放、原 `executionSession` 与消息内的任务/子任务/轮次（Loop+ 还包括 attempt）身份一致、兼容路由可用且没有活动运行 owner，才在状态文字右侧投影迷你续跑按钮。会话 token 是宿主生成的绑定摘要，不携带原会话 ID 或路径给 Webview。没有可核实会话、目标身份不唯一或状态已变化时不显示按钮。

点击消息同时携带面板绑定的父任务 ID、目标子任务 ID、真实轮次、可选 Loop+ attempt ID 和会话绑定摘要。协调器按面板 workspace binding 重读任务，并对当前面板投影中的精确目标做比较；组合根再次核对 workspace、任务存储身份、任务轮次、会话消息身份、CLI/config、活动标签和运行 owner。经典 Loop 调用单成员恢复协调器，保留任务和轮次并只将目标记录交给既有子任务 runner；Loop+ 校验调度快照中同一开放 attempt 后只对该记录调用现有 launch pipeline。两个入口都不派发兄弟成员，不创建子任务/attempt，也不调用主模型。

在途重复请求被成员键去重。提交状态失败、终态/验收回执或冻结批次、管理员阻塞、用户停止、澄清、owner 存活、会话失效及过期面板请求均拒绝续跑并刷新群聊。Webview 按钮使用原生 `type=button`、中文 `aria-label`/`title`、主题焦点环及紧凑状态行；点击后短暂禁用并显示准备中，最终展示由宿主刷新决定。

回归入口：`loopGroupChatPanel.test.ts`、`loopGroupChatCoordinator.test.ts`、`loopModelSwitchResume.test.ts` 与 `loopPlusHandoffContracts.test.ts`。结构测试能核对邻接、原生键盘按钮、焦点样式和按钮尺寸；若未用 Chromium 实际渲染，应将窄宽视觉行为列为未覆盖，而不能把结构断言当成视觉验收。

## 群聊打开与加载反馈

VS Code 重载窗口或退出后重新打开同一工作区时，`WebviewPanelSerializer` 接管原群聊编辑器。加载页和内容页都将完整任务 ID、工作区及 CLI 会话定位信息合并到页面状态。宿主重新读取任务，核对工作区和任务 ID 后登记面板。普通任务冷读取可用原会话或待分配记录定位，已提交的存储迁移优先。恢复与任务标签打开共用消息监听、加载和销毁流程，每个任务只登记一个面板。

经典 Loop 和 Loop+ 从恢复面板执行操作时，将持久化 binding 传给 `readKnownOrdinaryLoopTaskRecord` 的权威读取入口；该读取经过身份目录写入门禁并恢复运行时位置缓存，无需先激活主任务 Tab 或枚举其它任务。显示快照不作为执行许可。继续请求即使遇到权威记录不可读，也进入协调器的错误提示和 `continueTaskSettled` 收尾路径，不在消息路由前静默丢弃。恢复后任务 Tab 再打开群聊会激活并刷新已登记的原面板。若任务 Tab 先创建了临时面板，迟到的 serializer 优先保留原编辑器，释放临时面板的加载等待并使旧消息和异步结果失效；多个恢复副本只保留第一个恢复面板。

经典 Loop 的完整重启模拟入口为 `node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=classic-group-continue-restart`。它复用隔离 Extension Development Host 和本地 stdio CLI 替身，检查原会话续跑、重复请求、原群聊复用、页面及插件错误和自然退出。临时目录默认位于 `~/work/tmp/YYYYMMDD/`；源码入口的证据可在该目录内的独立副本运行，避免向仓库写入中间产物。

页面缺少任务绑定时，用户点「选择任务」，在当前工作区核对完整任务 ID 后选择，即使只有一个候选也要确认。已有有效绑定但任务暂不可读时，「重试原任务」只按原完整任务 ID 重读。页面恢复后，用户点「继续执行」才会续跑。

macOS 上执行 `node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=group-continue-reload --scenario=group-continue-restart` 可验证窗口重载与完整重启。场景在隔离用户目录内打开合成 Loop+ 群聊，选中另一条对话，重启后从原群聊继续，并核对主任务标签、会话和群聊编辑器。主标签记录丢失和运行中强制终止 VS Code 的验证见[群聊崩溃恢复验收记录](../exec-plans/completed/2026-11/2026-11-28-bugfix-group-chat-crash-recovery.md)。

恢复非运行中的 Loop+ 时，优先按编辑器保存的任务绑定读取已提交快照，摘要页可以直接显示。恢复普通群聊时，宿主沿用主任务标签的运行中断核对。确认上个宿主的运行已结束后，页面提供手动继续。继续时按任务归属选择主标签，仅用归属相容的会话作回退。尚未取得会话 ID 的主标签在工作区保存 `pendingLoopMainTaskId`，分配会话、切换 CLI 或新建会话后清除。

普通 Loop / Loop+ 主任务的 Tab 优先发送打开群聊请求，再同步标签状态。同步消息只更新运行时引用，普通面板后续状态同步负责展示，省去切换群聊前的即时重复重绘。鼠标与 Enter / Space 共用此规则。

AI 主面板初次构建时仅投影当前会话 ID。用户打开历史记录弹窗后，再枚举 Loop 任务及各 CLI 的历史会话、读取消息以补齐标题和角色。关闭弹窗后，后续常规刷新跳过这部分读取。

`LoopGroupChatPanel.showLoading` 立即创建或显示编辑器。加载壳经过两个动画帧和一个独立任务后发送 `loadingReady`。Loop+ 随即以目标任务的快照显示初始提示词、成员、进度和可用操作。摘要阶段跳过群聊记录、独立问答和模型选项。内容页解除遮罩并发送 `domReady` 后，宿主异步读取当前任务的整份群聊记录并准备模型选项，再核对任务身份，用一次解析结果构建成员时间和时间线。记录缺失时沿用既有创建与只读快照规则。经典 Loop 仍在初次 Markdown 挂载结束后发送 `domReady`。

任务状态刷新与首次打开并发时，协调器保留一次收尾刷新，在初始读取结束后从权威任务记录重建页面状态，避免子任务完成或总体进度更新被旧首屏快照覆盖。

首次历史补丁按已有气泡限额和保护规则计算展示窗口，先发送最近 24 个气泡。浏览器逐帧请求，每批最多向前补入 24 个。Markdown 挂载每批以约 8 毫秒为预算，单个气泡内的解析是连续的。恢复浏览位置及早期验收跳转会等待相应内容到达。独立问答保持关闭时省去正文渲染。

再次打开会立即显示原页面。每个面板同时只读一轮，读取期间积累的刷新合并为下一轮。宿主核对面板实例和任务绑定，浏览器按更新代次及尚余条数接收批次。页面关闭会释放等待，历史读取失败时摘要页提供重试。

补入早期气泡期间收到新的完整内容补丁时，浏览器从新补丁重建时间线，再接收该代的历史。即使最近 24 个气泡完全相同，也要考虑页面上已追加的早期气泡，否则同一批历史会显示两次。

冷启动读取任务记录时，旧存储迁移先检查解析后的路径是否可能包含旧目录名，仅对候选值计算目录归属。大型任务的读取耗时与实际宿主测量见[复杂任务冷启动记录](../exec-plans/completed/2026-12/2026-12-04-perf-loop-task-store-migration-reads.md)。

回归入口：`loopGroupChatPanel.test.ts`、`loopGroupChatCoordinator.test.ts`、`loopGroupChatPanelState.test.ts`、`conversationtabsummarytooltip.test.ts`、`chatMarkdown.test.ts`。2026-11-16 使用生成的真实 Webview HTML 和模拟 VS Code 消息桥在 headless Chromium 检查加载首帧、失败重试、181 个气泡及 4320 个 Markdown 小节、问答 Markdown、宽窄屏和减少动态效果；该验证不等同于已安装扩展内的实测。测量、测试命令和历史失败对照见[性能执行计划](../exec-plans/completed/2026-11/2026-11-16-perf-loop-group-chat-opening.md)。


## 子任务消息折叠（2026-12-07）

经典 Loop 与 Loop+ 仅对 transcript 的 `subtask-joined`、`subtask-turn` 使用默认关闭的原生 details/summary，复用 acceptance-disclosure 与 acceptance-disclosure-summary 主题语义、悬停和焦点样式。普通摘要为“已加入群聊”“发言内容”；任务身份和有效时间保留在外层 header，原始 Markdown 全部保留在展开区。只有既有权威完成判定通过时才显示绿色“任务名 已完成”。主任务、用户及独立渲染的临时 thinking / 运行反馈不折叠；完成报告替换此前同 ID 派发的规则继续生效。

标识基于消息种类、成员、标题、有效时间及同身份出现序号，在完整 transcript 上计算后再筛选窗口；相同内容的多次发言也保持独立。追加消息、窗口截取及分批历史不重编号。Webview 本地记录展开、关闭和 summary 焦点，replaceHtml 及历史 prepend 恢复这些状态；未出现的新消息仍关闭。展开状态不写入任务或调度记录，整页重建重新默认关闭。验收导航先展开目标祖先和目标内的 disclosures，再 focus/scroll；目标尚在早期历史时沿用 pendingAcceptanceTarget 等待批次，不改变验收 details 和宿主协议。

回归入口为两份群聊 panel 测试及 `scripts/loop_plus_acceptance_navigation_smoke.cjs`。浏览器脚本使用真实生成 HTML、隔离编译产物和模拟 VS Code 桥，在 280px / 1080px 检查加入、活动发言、权威完成、原生键盘与焦点、鼠标切换、刷新和历史展开恢复、溢出，并保留通过/失败验收及窗口推进导航检查。此证据不等同于已安装扩展内的人工实测。

## 主任务完成报告

当父任务记录的状态为 `completed`，状态构建器使用 `buildLoopCompletedConclusionAndSummaryMarkdown` 从当前任务记录读取回答结论与完成摘要，独立于群聊记录的加载和气泡窗口。首次页面与内容补丁共用报告正文的生成和群聊 Markdown 挂载链路。报告弹窗中的正文可滚动，关闭后焦点回到顶部入口。

## 任务派发上限滑块（2026-12-07）

经典 Loop 与 Loop+ 在成员侧栏主任务行下方共用原生 range 控件，取值为 1–30 的整数；Webview 仅消费可选的 `dispatchLimit: { effective, overridden }` 权威投影。缺少有效投影时显示禁用的读取状态，不臆造全局默认。用户输入即时预览并显示“等待保存…”，数值连续 2 秒没有变化后发送一次 `loopGroupChatChat:setDispatchLimit` 并显示“正在保存…”，同值不重发也不重置计时。松开滑块或按键、窗口失焦均不提前提交；切换任务、手动刷新或 pagehide 清理待提交值和定时器。扩展宿主按当前面板绑定任务写入并由刷新回显，失败沿用可见警告及权威状态恢复。控件所在侧栏通过局部更新保留原生 input 节点、焦点与拖动，避免整个聊天刷新。普通内容补丁与较早请求回执均不覆盖等待提交值；每次实际写入才生成 task-bound requestId，宿主刷新后发送关联的 `dispatchLimitSettled` 权威值。只有最新提交结算且无待提交值时才可覆盖乐观值，普通旧值刷新不会被误判为失败回滚。

回归入口为 `src/test/loop/loopGroupChatDispatchLimitControl.test.ts`、两份 panel 单测和 `scripts/loop_dispatch_limit_slider_smoke.cjs`。Chromium 使用生成的真实 Webview HTML 和受控时钟验证 2 秒防抖、连续变化重置计时及鼠标/键盘交互，但通过模拟 VS Code 消息桥和权威刷新模拟持久化回显及失败回滚，不代表真实扩展宿主、磁盘或通知验证。

## Loop+ 两批验收活动

宿主活动事件查询合并两个已授权批次中实际启动的 reviewer，主任务成员按真实主模型调用显示运行状态。验收进度展示两批共享三个席位的实际使用数、等待席位数，以及后批报告等待前批提交的状态。后批取得授权前的冻结事件继续显示待验收。状态与增量刷新复用既有主题和成员投影。
