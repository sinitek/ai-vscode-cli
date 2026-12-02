# Loop 群聊状态边界

## 职责

`loopPlusPanelProjection.ts` 把任务记录中的 Loop+ snapshot 变成只读 UI 投影。它仅通过 `createLoopPlusScheduler({ snapshot })` 建立读取副本，再从副本的 `snapshot()` 与 `wait().view` 生成展示状态；活动验收批次 eventId 由宿主只读查询传入，并必须匹配 FIFO 队列前缀。无有效宿主元数据时不把整队列标成验收中；classic 模式返回 `null`，缺失或非法 snapshot 返回 invalid 投影。

`loopGroupChatPanelState.ts` 负责群聊状态、成员/进度/active speaker、transcript 创建与 markdown 合并。文件系统、运行中任务集合、活动子任务、完成总结及翻译均由窄依赖传入。展示类型从 `webview/loopGroupChatPanelTypes` 以 type-only import 引入，不加载 Webview 或 VS Code 宿主。

`panelStateBuilder.ts` 继续承载普通面板及编辑器状态，并具名重导出群聊构建、transcript 创建与 Loop+ 投影函数，保留既有公开名称和函数对象身份。Extension host 的群聊协调器直接依赖群聊状态模块。

## 必须保持的行为

- review FIFO、current review 与 visible count 一致、blocked 任务的中断标记、历史 acceptance 推导及 paused/decomposing 判定保持原实现。活动成员和状态说明只依据宿主传入且通过 FIFO 前缀校验的冻结 eventId；完整 review queue 继续用于等待成员和队列总数。
- 成员开始时间遵循任务记录、round 和 transcript joined-at 的既有优先级；进度未完成不超过 99，完成为 100。
- 经典 Loop 和 Loop+ 的成员面板固定主任务在首位，子任务按 `subTasks` 顺序倒排。子任务编号仍取原始位置，首次渲染和内容补丁共用此顺序。
- 继续、停止和补充权限由原任务运行控制状态决定。
- 并行 reviewer 启动、活动标志切换和面板投影使用脱敏本地诊断事件关联。面板诊断只记录活动类型、活动事件数量、短哈希引用及 Webview 内容更新结果，不记录任务 ID、事件 ID、验收材料或回执。
- 群聊单独刷新「继续执行」的按钮区域。进度与其它操作更新时保留按钮节点、鼠标点击和键盘焦点。每次有效刷新都按宿主给出的 `canContinue` 和本页请求状态同步按钮。页面重新可见或定时刷新时携带待收尾的 `continueRequestId`，宿主确认该任务的续跑请求已结束后按这个 ID 补发当前可用状态。
- 经典 Loop 后台子任务仅在其主任务标签仍为活动标签时接管可见标签；运行期间用户切换标签后，子任务收尾不得切回原主任务。并行子任务组不因后台完成而抢占用户选择。Loop 与 Loop+ 共用的面板快照携带单调标签选择版本，Webview 保留更新版本的用户选择，宿主拒绝迟到的旧选择。
- transcript 路径、创建时机、初始内容、终态段落去重、缺失文件错误、澄清数据及中文文案保持原实现。
- 投影不得修改任务记录、调度实例或宿主 scheduling state。
- 父任务活动为 `reviewing` 且事件 ID 属于 `activeReviewEventIds` 时，子任务成员按宿主阶段显示验收状态。普通验收显示「验收中」。有并行批次时依次区分「准备并行验收」、首个 reviewer 实际启动后的「并行验收中」、回执核验及主审裁决。并行尝试失败的已准入批次显示「已转普通验收」。`currentReview` 和队列中未进入活动批次的验收（包括修复完成后等待复验）均显示「待验收」。只有失败验收后新派发、且当前在 `projection.running` 中并未 `interrupted` 的返工显示「修复中」。reprompt 替换该返工时沿用原轮次；单纯关闭后的独立新工作和普通 reprompt 不计。排队、待验收、已结束、历史失败、中断运行和普通首次执行不显示、也不计入「修复中」。父任务处于暂停或错误状态时保留相应说明。验收中的说明文案只列活动批次名称，队列计数仍包括完整队列。查询返回副本且在暂停、停止、完成、释放或元数据与 FIFO 前缀不符时为空。

## Loop+ 状态标签

- 子任务在原对话续跑时，宿主在交互执行登记、并行或主进程启动及运行收尾时推送群聊刷新。`projectLiveLoopSubtasks` 在只读副本上用本宿主活动运行核对 `blocked` 成员。经典 Loop 按活动成员 ID 和轮次核对，Loop+ 按开放 attempt 身份核对。缺少 attempt ID 的旧对话仅可匹配该成员唯一一次尝试。运行结束后再次从任务记录和验收队列计算成员、思考气泡和汇总。
- 按主任务和每个子任务的最新成员展示状态计数，每名成员至多计一次，不累计旧轮次或旧 attempt。
- 标签依次为“运行中”“修复中”“等待返修”“验收中”“待验收”“待启动”“验收失败”“已阻塞”“已完成”。“验收失败”位于“已阻塞”左侧，两者非零时沿用主题红色；所有零值沿用现有深灰背景。
- 只读投影按子任务 ID 从 attempt 历史计算修复轮次，与现有修复判定使用相同依据。成员行从第二轮起附加 `xN`。`repairing` 只标在真实 `running` 且未 `interrupted` 的返工 attempt 上；pending 与 review 不携带 `repairing`。等待复验的修复在 review 上只保留 `repairRound`，成员显示 `queued_review`、汇总计入“待验收”，加入活动验收批次后显示 `reviewing`。修复轮次后缀在执行、等待复验和活动复验时均保留，不把历史失败轮次累加进“修复中”计数。顶部标签按状态键汇总，每名成员计一次。
- 仅“验收中”计数排除主任务，活跃验收批次中的子任务照常计数，不改变主任务活动状态或完整验收队列计数。失败验收保存当前 attempt 的 `repairGuidance`。超出派发名额的并行验收失败显示为“等待返修”，单独计数并沿用等待态主题。主任务选择原 ID 或宿主取得自动名额后派发返工 attempt。新 attempt 排队时显示“待启动”，只有开始真实运行且未中断才显示“修复中”；完成后等待复验显示“待验收”，活动复验时显示“验收中”。复验通过显示“验收成功”，再次失败时按当前派发名额处理下一轮返工。每个 attempt 的报告仅关联其冻结事件并交给对应子任务。`acceptance_failed` 独立计入“验收失败”；验收成功和免验收完成计入“已完成”。
- 分解归入运行中，等待开始验收归入待验收。主任务在 `needs-review` 状态、阻塞复核为 `reviewed` 且有宿主生成的熔断说明时，成员状态与汇总都显示已阻塞。调度投影保留 `paused`，用于详细活动说明。开放执行的中断状态继续显示等待续跑。Loop / Loop+ 群聊不再渲染独立底部状态栏，状态信息保留在侧栏任务状态和成员列表中；初始 HTML 与增量补丁共用这一展示边界。

## 验证边界

共享输出目录的 build 与显式 `node --test` 覆盖投影、群聊状态和呈现回归。冻结批次通过单项及多项前缀夹具检查；此投影仅呈现宿主状态，不改变执行协议或调度页面结构。

## 运行中成员打开对话标签

经典 Loop 与 Loop+ 共用成员渲染：`role=subtask` 且 `status=running` 时使用原生按钮，点击及 Enter / Space 发送 `loopGroupChatChat:openSubtaskConversation`，仅携带 `subtaskId`。按钮复用成员网格、主题悬停和焦点样式；发送前保留阅读位置并关闭窄屏抽屉。同一成员有历史验收反馈时，运行态优先打开对话，其它状态保留验收定位。

协调器使用该群聊绑定的父任务 ID 读取最新记录，核对子任务归属，再通过组合根注入的解析端口查找现有运行标签。`findRunningLoopSubtaskConversationTabId` 从最新标签向前按父任务和子任务身份匹配，只接受真实活动标签，不按标题或浏览器提供的 tabId/sessionId 跳转；子任务可使用不同 CLI。宿主展开 AI 对话面板后复查活动状态，再复用 `switchVisibleConversationTabForLoop` 的 CLI、配置恢复及消息同步。失效标签提示刷新，打开异常显示中文原因，不创建会话或启动任务。

回归入口：`loopSubtaskTabs.test.ts`、`loopGroupChatCoordinator.test.ts`、`loopGroupChatAcceptance.test.ts`，并复跑群聊呈现与标签切换测试。浏览器验证使用实际生成的 Webview HTML 与模拟 VS Code 桥，不代表已安装扩展内的人工实测。

## 群聊打开与加载反馈

VS Code 重载窗口或退出后重新打开同一工作区时，`WebviewPanelSerializer` 接管原群聊编辑器。加载页和内容页都将完整任务 ID、工作区及 CLI 会话定位信息合并到页面状态。宿主重新读取任务，核对工作区和任务 ID 后登记面板。普通任务冷读取可用原会话或待分配记录定位，已提交的存储迁移优先。恢复与任务标签打开共用消息监听、加载和销毁流程，每个任务只登记一个面板。

页面缺少任务绑定时，用户点「选择任务」，在当前工作区核对完整任务 ID 后选择，即使只有一个候选也要确认。已有有效绑定但任务暂不可读时，「重试原任务」只按原完整任务 ID 重读。页面恢复后，用户点「继续执行」才会续跑。

macOS 上执行 `node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=group-continue-reload --scenario=group-continue-restart` 可验证窗口重载与完整重启。场景在隔离用户目录内打开合成 Loop+ 群聊，选中另一条对话，重启后从原群聊继续，并核对主任务标签、会话和群聊编辑器。主标签记录丢失和运行中强制终止 VS Code 的验证见[群聊崩溃恢复验收记录](../exec-plans/completed/2026-11/2026-11-28-bugfix-group-chat-crash-recovery.md)。

恢复普通群聊时，宿主沿用主任务标签的运行中断核对。确认上个宿主的运行已结束后，页面提供手动继续。继续时按任务归属选择主标签，仅用归属相容的会话作回退。尚未取得会话 ID 的主标签在工作区保存 `pendingLoopMainTaskId`，分配会话、切换 CLI 或新建会话后清除。

普通 Loop / Loop+ 主任务的 Tab 优先发送打开群聊请求，再同步标签状态。同步消息只更新运行时引用，普通面板后续状态同步负责展示，省去切换群聊前的即时重复重绘。鼠标与 Enter / Space 共用此规则。

`LoopGroupChatPanel.showLoading` 立即创建或 reveal 面板。首次仅安装轻量加载壳；浏览器经过两个动画帧及一个独立任务，发送 `loopGroupChatChat:loadingReady`。协调器收到该通知后才准备模型选项、读取最新任务和问答记录、构建完整群聊。完整页面保留加载提示，首次 Markdown 挂载以约 8ms 为批次预算，通过计时器让出主线程；全部完成后恢复滚动位置、收起加载提示，再发送既有 `domReady`。单个极长气泡的解析仍不可在气泡内部拆分。

已安装的群聊保持原 DOM 并立即 reveal，异步刷新继续复用既有内容补丁。协调器按面板实例合并连续打开请求，加载期间的普通刷新由最终最新任务快照覆盖；每个异步阶段核对面板身份，关闭会释放加载壳等待，迟到结果不重建页面。加载错误通过文本显示并提供重试，沿用原刷新入口。状态构建在单次调用内共享 transcript 读取快照，成员时间、正文和缺失检查复用同一次读取；不跨刷新缓存，保留新增内容可见性。

回归入口：`loopGroupChatPanel.test.ts`、`loopGroupChatCoordinator.test.ts`、`loopGroupChatPanelState.test.ts`、`conversationtabsummarytooltip.test.ts`、`chatMarkdown.test.ts`。2026-11-16 使用生成的真实 Webview HTML 和模拟 VS Code 消息桥在 headless Chromium 检查加载首帧、失败重试、181 个气泡及 4320 个 Markdown 小节、问答 Markdown、宽窄屏和减少动态效果；该验证不等同于已安装扩展内的实测。测量、测试命令和历史失败对照见[性能执行计划](../exec-plans/completed/2026-11/2026-11-16-perf-loop-group-chat-opening.md)。
