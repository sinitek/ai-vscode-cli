# Loop+ 子任务调度

## 父记录竞争和启动确认

普通 Loop+ 把新派发的 `launchReservation` 与调度快照一起保存。准入遇到明确的身份锁时可取消地退避。短退避用完仍未确认启动时，通过 `loop-plus-launch-reservation` 记录预留所在的槽位和恢复方式。启动 CLI 前按父记录文件、版本、归属、状态和同一个 `attemptId` 把 `waiting` 更新成 `claimed`。冷启动时分钟巡检可以接手 `waiting`，已认领或历史无标记的执行沿用未确认结果核对流程。

群聊展示可以从已知普通来源读取。读取期间固定已发布的归属目录文件，校验文件身份和版本后返回快照。执行和写入单独核验当前权限。普通内容更新在全局事务外准备临时文件，在文件版本和归属复核后原子替换。任务 ID 集合和存储位置均相同时复用已发布的归属目录。最终替换与使用原事务协议的宿主共用短写锁。迁移和目录变更仍由完整事务保护。

重启恢复群聊时沿用编辑器保存的工作区、任务及会话绑定。首次绘制和后续刷新都能读取同一来源的最新已提交快照。点击“继续执行”时单独读取权威记录，暂时无法确认归属时提示稍后重试。

## 发送与启动反馈

Vibe、Loop 和 Loop+ 共用发送反馈。通过本地配置/路由检查并实际发送 `sendPrompt` 时，立即以既有用户气泡样式显示原始提示词预览，左侧显示小转圈；Loop+ 仍先确认验收方案。真实消息渲染后转圈移到对应气泡左侧。转圈的悬浮提示和无障碍状态先显示准备阶段，收到 `runStatus.start` 后更新为“等待模型响应”，直到首次助手正文/思考输出或该调用结束。预览和等待独立于持久化消息，不进入历史、导出或模型上下文。每个 Tab 保存自己的临时提交状态，切换时只展示当前 Tab；减少动态效果模式显示静态圆环。

请求使用可选 `requestId`，预加载持久化用户消息时将其作为 `messageId`；Webview 只在当前 Tab 收到这个 ID 的真实消息后隐藏预览，不用提示词文字推断确认。宿主无论正常返回、配置拒绝、提前退出还是异常，都以 `promptSubmissionSettled` 回传同一 ID 和提交时的目标 Tab。旧回执不能清除新请求；未收到本次 start 时，旧运行输出和终态也不能清除准备状态。取消验收方案、本地配置/路由拒绝不显示转圈。宿主拒绝保持既有错误提示，真实配置校验仍在执行之前。

发送处理器在配置校验、角色快照和历史记录完成后先预加载用户消息，再异步刷新完整面板并进入执行。完整面板读取所有 CLI 配置和模型，仅为展示投影，不作为三种模式的启动条件；同步异常或异步刷新拒绝独立记日志，不阻断执行。配置拒绝后的刷新也不阻塞提交回执。CLI 初始化、配置应用、会话所有权和压缩等待仍遵循原有执行约束，转圈覆盖这些真实等待。

实现：`src/sessionMessageActions.ts`、`src/webview/viewContentScript/taskListAndUi.ts`、`src/webview/viewContentScript/windowMessageDispatch.ts`。回归：`src/test/session/sessionMessageActions.test.ts`、`src/test/webview/clipagescriptruntimecoverage.test.ts`。

宿主崩溃后手动续跑子任务的状态、完成回报与主任务重建规则见 [Loop / Loop+ 宿主中断后的完成回报](loop-crash-recovery.md)。

会话连续性：每次 attempt 可以新建展示 Tab，但不必新建 CLI 会话。验收失败 review 关联的修补项自动续接原子任务，主模型也可用 `continueFromSubtaskId` 显式选择连续工作来源；控制重派保留原子任务来源。持久化绑定、配置兼容、串行执行及边界见 [Loop 子任务会话复用](loop-subtask-session-reuse.md)，原有调度和验收条件保持不变。

控制清理：主模型 `close` / `reprompt` 的关页要求不会被此前的普通停止吞掉；attempt 句柄丢失时仍按父任务和子任务身份清理旧闲置 Tab。自动完成与手动继续完成共用旧标签清理入口，跳过仍在执行的 Tab，并以清理快照及当前 attempt 的标签位置保护之后创建、尚在等待启动的替代 Tab。Loop+ 完成回报提交后，宿主关页异常最多在同一捕获身份和守卫复核下重试一次；仍失败则保留标签并写入非调试过滤的失败诊断。终态提示只代表 CLI 调用结束，不证明回报已提交或标签已关闭。

停止后显式继续先核对开放 attempt。没有宿主句柄的残留预留以 `stopped / lost-process` 进入验收，再恢复调度；原子任务记录或 Tab 已缺失也能从快照恢复，不要求用户找回旧 Tab。已有验收事件保留，失联不算成功。尚未启动 CLI 的来源锁、后台压缩和启动准备等待可取消，避免空 Promise 永久占用 running；实际调用已经开始时仍等待其收尾，中文提示说明等待条件，不能仅凭关闭 Tab 认定进程退出。

用户停止绑定点击时的 Tab。Loop+ 停止先设置内存停止标记并关闭 scheduler 父门，再取消当前主调用和未结算子调用，之后持久化停止快照；不会等待面板或配置刷新才取消。经典 Loop 主标签先停止同一父任务的全部活动运行。内部抢占只取消当前模型调用，不能复用会停止整个父任务的用户操作路径。回归见 `src/test/extensionHost/loopPlusRuntimeWiring.test.ts` 与 `src/test/extensionHost/loopPlusOrchestration.test.ts`。

主任务等待期间，宿主按分钟核对实际执行所有权，保留启动交接宽限。普通 Loop+ 的运行、修复和验收均空闲时，宿主通过补充需求唤醒主任务。主任务把“已中断，等待续跑”的开放 attempt 列为异常，检查已有报告与产物，用 `controls.reprompt` 沿原 ID 续派，或随新任务的 `dispatch` / `accept` 提交 `controls.close`。关闭和接替共同保存成功后，宿主才清理旧 attempt。仍依赖原 ID 的后继通过原 ID 续派推进。准备、收尾及手动续跑中的成员仍占用执行。详见[等待巡检](loop-crash-recovery.md#宿主仍存活时的等待巡检)。

群聊提交 Loop+ 补充需求时，任务记录在一次提交中同时保存 `supplementalRequirements` 和 scheduler 的 `userMessageQueue`。提交成功后，已有编排器立即请求主任务消费；当前宿主没有编排器时，协调器沿普通 Loop+ 续跑流程显式重建并恢复该任务，续跑只消费已入队消息，不再额外入队通用“继续”消息。提交失败或拒绝时不追加沟通记录和提示词历史，也不启动恢复。恢复不因累计主任务失败次数达到阈值而拒绝；停止、完成、无效快照及真实主 Tab 忙碌门禁保持有效。

普通 Loop+ 显式继续或切模型时，宿主先把失去执行所有权的中断结果交主任务验收。精确完成回执优先，其余结果保留原 attempt 和报告，进入 `unconfirmed` 验收队列。活动 ID 与队列一起落盘，写入失败可重试。主任务核验交付后决定通过或返工。尚未认领的 `waiting` 预留仍按原启动流程处理。

在同一宿主的分钟时钟上，验收巡检单独检查 AI 助手面板中仍打开（无需选中）的 Loop+ 主任务 Tab。已关闭/缺失主 Tab 不触发巡检或自动重建；只有子任务 Tab 时不构成准入。普通 Loop+ 主任务仅在中断时间可确认且不超过一小时时自动恢复，超时或旧记录缺少可靠中断时间时保留状态等待显式继续。符合准入时，若已有验收事件却漏掉即时唤醒，按正常验收流程推进，不等无关子任务结束，也不跳过前置依赖。已有主调用或暂停时不补发；不修改验收结论。

主回合意外退出巡检只允许当前宿主重发普通 Codex Loop+ 主任务已发送且明确意外退出的回合，沿用原回合请求，并复核原工作区、已打开的主 Tab、任务、会话、线程和运行状态。原回合重发只适用于仍在执行的原主会话。跨宿主恢复使用已经保存的任务快照。AI 面板与群聊分别持久记录 `userStopSource` 为 `ai-panel` 和 `group-chat`，两者都先关闭续跑资格再取消调用。

主任务意外退出恢复没有累计次数上限；每次仍须通过原工作区、任务、Tab、会话、线程和运行状态核验，未知退出或权威状态无法确认时不续跑。每次自动恢复或重试主调用会在群聊留下重试序号与原因，不暴露原始错误堆栈。旧版 `loopPlusMainRecoveryFailureCount` 不作为门槛，验收通过或无需验收的成功报告确认时可清除旧值。五分钟巡检复用原调度上下文，不确认验收、不重启子任务，也不同于[主任务按需续跑计划](#主任务按需续跑计划)。

## 调度边界

共享五分钟巡检先按原 attempt 核对子任务。失去执行 Tab 的运行中、修复中成员进入待验收，沿用原报告和精确匹配的回执。验收事件、活动列表和子任务状态按同一任务版本一起保存。主任务空闲或宿主重启后从原会话接手待验收项，核验产物后决定通过或返工。用户手动中止时只整理队列。宿主和会话的核验见[中断恢复](loop-crash-recovery.md#宿主仍存活时的等待巡检)。

### 完成回复遇到任务存储锁

普通 Loop+ 的 `completed` 回复通过协议校验后，宿主在调度快照副本中确认本轮冻结的验收、报告和用户消息，并运行完成门禁。允许结案时，宿主核对原任务文件、归属、会话、方案和持久化快照，按记录版本一次写入验收结果、完成结论和 100% 进度。成功提交后才发验收反馈和完成通知。仍有排队工作或后到事件时，继续按当前队列调度。

简单任务的 `directCompletion` 回复也走同一路径。身份锁暂时挡住记录读取时，宿主可用本次请求已核对的任务判断回复格式，保存前仍须重新读取当前记录并核验完成条件。

读任务或提交前明确遇到 `identity-lock-present` 时，当前宿主保留已经校验的回复，依次等待 100、400、1000 毫秒重试保存。锁持续占用时，每五分钟巡检唤醒同一个等待者。用户中止会撤销本次提交，方案或工作变化后重新决策。`loop-plus-completion-commit` 用冻结批次键、阶段、结果、尝试次数和等待时长关联此过程。扩展宿主重启后按已落盘快照恢复。

### 子任务回报遇到存储竞争

普通 Loop+ 按 `attemptId` 保留子任务返回的结果。在调度快照副本上准备验收事件或免验收报告，使用父记录的版本写入。读父记录、写成功回执或写调度事件时，明确的身份锁或提交前版本变化会触发 100、400、1000 毫秒退避，持续竞争由同一宿主的分钟巡检接手。每次重试都核对来源、父状态、开放的 attempt 和最新调度快照。已追加的沟通报告只记一次，确认事件落盘后才通知群聊、执行成功清理和派发后继。另一批正在进行的验收可继续使用原冻结批次。

同一宿主已经写入停止或暂停状态时，迟到的子结果只能在该状态下保存。等待期间发生外部停止、来源改绑或 attempt 替换时放弃旧提交。宿主重启后，只从已持久化的成功回执恢复交付，仍开放且缺少回执的 attempt 按[崩溃恢复](loop-crash-recovery.md)处理。经典 Loop 沿用其轮次提交。

### 验收写入和暂停续跑

普通 Loop+ 处理 `accept` 时，在同一宿主内保留当前验收步骤。若身份锁挡住读取或写入，沿用完成提交的退避和分钟巡检。恢复前核对父任务来源、状态、方案及持久化调度快照。每次写入使用上一笔确认的记录版本。已判定的验收、已通知的反馈、已登记的返工各自只处理一次。其它子任务在等待期间提交的结果进入后续批次。真正的写入错误进入暂停恢复流程。

消费者失败日志保留决策类型、失败阶段、错误类别及调度快照摘要，不记录异常正文。身份锁竞争只有在父任务身份、运行状态及持久化调度快照与当前内存状态一致时，才续接已提交的队列；不重复提交原派发。暂停写入以 100ms、400ms、1s、2s、5s、10s 逐步退避，之后最多每 30s 重试一次。每次重试重新核对父任务身份、状态和调度快照；已成功但回执不明的写入按持久化状态确认。只有暂停状态写入确认后才通知并结算，身份或快照已变化时放弃旧暂停意图，避免覆盖更新。

普通来源的任务读取在锁内确认身份并取出文件内容，随后在锁外解析。普通更新在锁外准备序列化内容，在锁内核对来源和文件版本后原子替换。一次标签投影复用同任务的读取结果。

父任务暂停会结束本次续跑请求，已启动的子任务继续被运行时跟踪。群聊据此恢复“继续执行”。普通 Loop+ 主 Tab 用父状态、主调用和待确认的发送判断是否接受输入，用整个任务的活动状态保护关页。暂停期间可以在原主 Tab 发送“继续”，真正的主调用占用显示中文提示。

### 显式前置依赖

v1 快照在执行记录与尝试历史中保留 `dependsOn`，引用同一父任务内的子任务 ID。历史无此字段仍兼容。派发和重派先校验未知引用、自依赖、重复和环路，恢复时拒绝不支持或前后不一致的快照。重派省略依赖则继承，传空数组则清除。普通 Loop+ 在所有前置任务的最新尝试均执行成功且未关闭后，自动提升待启动后继，不等待验收或报告确认。阻塞只影响有依赖边的后继，独立工作仍可使用其余容量。

处理同一份宿主决策时，先完成验收、免验收报告确认、控制与新派发登记，再统一按最新尝试和剩余容量提升待派发。控制和登记仅更新尝试及 pending，持久化预留成功后才排入启动。若同一份 `accept` 通过旧前置又登记同 ID 的新尝试，仍在排队的后继按新尝试判断准入，独立工作照常填槽。

### 每轮简单事项直办

Loop 与 Loop+ 在首次、补充需求、用户消息、继续、验收及收尾的每轮主决策中，都先按 `src/loopDirectExecutionPolicy.ts` 判断当前事项是否特别简单：目标明确、局部低风险、结果能从操作本身直接确认，不需要独立调查、设计或协作，且用户与项目规则均未要求测试、构建或独立验收。满足时由主任务直接处理，不按操作类型、文件数或行数设白名单，也不为了流程完整派发微型子任务。

独立简单补充事项可与其它工作同轮处理，但不能争抢运行中、排队中或待验收任务的写入，不能接管或修补已派发产物。处理完简单事项后，仍按其它工作的状态返回 `dispatch`、`wait`、`accept` 或正常 `completed`；不能遗漏原要求、跳过待验收事件或因子模型失败回退主模型编码。

Loop+ 宿主每轮重新计算 `allowDirectCompletion`：仅无 running / pending / currentReview / reviewQueue 且无附加审查项时允许精简收口，不以是否存在历史子任务为条件。模型还必须确认所有原始及补充要求已完成且本轮符合直办条件，返回 `status=completed`、`directCompletion=true`、非空 `answerConclusion` 与 `finalSummary`，不携带子任务、事件确认、验收或覆盖清单字段。解析器默认拒绝该协议，须由宿主显式放行；用户消息确认、并发变化检查和 scheduler 完成门禁保持有效。其它 `completed` 的固定清单和附加审查校验不变。

### 验收审查与验证结果复用

2026-11-17 补充需求将全新验收批次调整为依赖前置优先、共享 `LOOP_PLUS_ACCEPTANCE_BATCH_MAX = 4`，独立就绪事件稳定按到达顺序选择；不等待凑满四项。有可领取项即启动验收，只有相关后继被暂缓，独立任务继续验收、派发与回填。实现与约定 macOS 源码验证已于 2026-11-17 通过主审，证据及覆盖边界见[唯一执行计划](../exec-plans/completed/2026-11/2026-11-17-feature-loop-plus-explicit-dependencies.md)；详细选序见[冻结验收批次与最终完成](#冻结验收批次与最终完成)。每个有效请求冻结宿主选定的有序 eventIds 及当时可见的用户消息/报告前缀。已有冻结批次不重排，未选及后到事件保留给后续决策；模型不能从最新记录自行加入、重排或替换本次 reviewEventId/reviewEventIds。其它子任务继续运行，群聊仅标记宿主只读查询返回的当前批次。

若 blocked 决策消费了本请求捕获的用户消息前缀，且仍有后到消息，宿主会明确捕获剩余前缀，让下一次有界决策实际看到这些消息；协议修复与正在执行的请求仍不改变冻结前缀。无新消息时原有有界 blocked 复核和暂停规则不变。

Loop+ 区分执行事实与验收判断。子任务明确汇报的测试、构建、启动等执行结果直接采信；只要仍覆盖当前改动，主模型不自行重跑，也不另派任务复现同一结果。无需为相信清楚的执行汇报而额外索要原始日志或独立复现。信任结果不等于确认覆盖完整，更不等于实现和验收天然通过。

- 每个待验收事件按交付与范围、契约与回归、验证与运行三组取证。同一份差异、调用链或运行记录可支持其实际覆盖的多项判断。六项各自提交证据和布尔结论，同时完成已选的附加审查。适用却缺少启动证据时，产物可运行性判为未通过。单测通过或子任务说“已完成”都不替代这些判断。
- 先对照当前子任务负责的交付，不把父任务的剩余需求、风格偏好或无关旧问题算作本次返工理由。核实产物后，确实不适用的基线项用 `passed=true` 并在 `detail` 写明“不适用”及范围依据，不声称实际执行。只改文档且无启动要求可不启动；改到启动入口或有明确启动要求则须有启动证据。任何缺交付、越权改动、实际回归、适用检查失败或未验证仍不通过；同批其他事件的不适用不抵消失败。
- 补充检查仅针对未覆盖要求、失败项、后续改动使结果失效的部分，或用户/项目明确要求的独立验证。运行或派发前说明已有结果、具体缺口和最小范围；不因“再确认一次”而整套重跑。已满足独立要求且仍有效的结果同样复用。单测通过不自动证明未测的跨任务集成行为。
- 汇报不清时先从已有输出或来源子任务补充说明，而不是直接重测。子任务报告需写清每项验证的范围、命令或操作、结果、未执行/未覆盖项，以及验证后可能影响结果的改动；未实际执行不能写成通过，代码中存在测试也不能当作运行成功。
- 收尾和续跑复用已经验收且未发生变化的执行与审查结果，聚焦新增需求、变化的交付物及未解决的集成问题。仍须核对最终需求覆盖，不绕过任何开放事件、失败事件或完成门禁；某事件的结果不能当作另一无关事件通过的依据。
- 六项固定清单、逐事件验收原因、已选附加项、批次确认、失败修复及宿主完成协议保持不变。复用是模型决策规则，不新增自动验收、配置开关或对自然语言报告的机械判真门禁；主模型仍不得自行实现或修复已派发工作。

### 子任务是否需要完整验收

主任务在每次 `dispatch` 子任务或 `reprompt` 新 attempt 时，逐项决定 `requiresAcceptance`。缺省按 `true` 兼容旧任务并保持完整验收；`reprompt` 是新的判断，省略标记不会继承旧 attempt 的免验收。只有明确设为 `false` 才跳过独立验收流程。这个标记只表示免去完整交付审查，不表示主任务可以忽略结果：成功 attempt 会进入独立持久化报告 FIFO，完成事件唤醒主任务；主任务读取对应报告、将结果用于剩余工作判断并按冻结顺序回传 `reportEventIds` 确认。确认不记为验收通过；报告未确认仍阻止父任务完成。失败和停止始终进入原验收队列，可从排队或当前验收位置恢复；恢复校验拒绝失败/停止被记为免验收成功报告。宿主恢复、主任务忙碌期间到达的新报告均保留，下一轮处理；每轮仅确认本次可见报告和用户消息前缀，晚到内容不越过完成门禁。免验收 attempt 与其它 attempt 一样占用子任务轮次；报告确认不再额外计数。群聊与成功调用的完成提示均显示“无需验收”，不生成验收通过气泡。

免验收判断看主任务能否直接使用具体执行证据，无需独立判断交付质量；任务类型、改动行数或模型能力都不能单独决定。以下子任务可设 `false`：

- **纯报告**：明确范围与命令的测试/构建执行且无无关改动、带来源的只读盘点、按指定输入机械生成报告，或结论清楚的隔离诊断。
- **明显简单的低风险改动**：意图明确、影响局部、结果可直接核对，且不需要判断实质行为、契约、安全或集成影响。比如用现有日志器添加固定且不含敏感信息的诊断日志，或不改变行为地重命名局部变量。子任务仍要检查局部差异、执行必要检查，并报告具体改动和结果。改共享默认值或输出敏感数据，即便只改一行也不免验收。
- **已授权的常规 Git 提交或推送**：只做交付操作，提交范围或待推送提交、目标分支及推送远端都明确。单独派发时走 `backend` 路由（全栈模式走全栈子模型）。改动需要先验收时，在验收通过后派发交付。用 `dependsOn` 声明执行前置，并避免与可能改变提交范围或目标引用的工作并发。子任务执行前核对范围和目标，执行后报告实际提交 SHA 与适用的推送结果。免验收不授予 Git 操作权限，不替代对提交内容的验收，不包含强推、改写历史等非常规操作；发现目标、范围异常或执行失败时停止并报告。

仍需判断代码、测试、文档、配置等交付质量，或存在失败归因、结果含糊、集成、安全、契约风险或明确独立复核要求时，保持 `true`。简单任务直办是另一条规则：只有整个请求明确、局部低风险、结果可直接核对，且没有用户或项目要求测试、构建、委派或独立验证时，主任务才可自行完成，不靠派发微任务绕开验收。

实现与回归：`src/loopPlusScheduler.ts`、`src/extensionHost/loopPlusOrchestration.ts`、`src/extensionHost/loopPlusPromptBuilders.ts`、`src/promptRunState.ts`、`src/loopTaskStore.ts` 及其对应测试。

### 显式任务依赖

2026-11-17 本 feature 的实现、补充四项验收需求及约定 macOS 源码验证已通过主审；证据与覆盖边界见[唯一执行计划](../exec-plans/completed/2026-11/2026-11-17-feature-loop-plus-explicit-dependencies.md)。本节记录当前契约，不代表发布、已安装扩展或跨平台全量验证；本次最终文档仍待独立主审。

#### 依赖身份与输入

子任务使用可选 `dependsOn?: string[]` 声明同一父任务内的前置逻辑任务 ID，即稳定的 `subtaskId`。不引用 `attemptId` 或 CLI `sessionId`，也不从 `continueFromSubtaskId`、验收修复关联或共享会话推断依赖；这些字段仍只负责各自的来源与会话连续性。普通 `dispatch` 缺省或显式 `[]` 表示无依赖。

共享纯解析契约为 `readLoopPlusDependsOn(value: unknown, subtaskId: string): string[] | null`：`undefined` 返回 `[]`；显式非数组、非字符串元素、空白 ID、自依赖及 trim 后重复 ID 返回 `null`。合法列表 trim 后保留顺序，复制数组，避免调用方修改调度状态。未知引用与环由 scheduler 校验，不靠解析器猜测任务是否存在。

同一次 dispatch 中通过其它局部校验的有效候选可相互前向引用。先收集候选，再用各历史逻辑 ID 最新 attempt 的依赖与候选组成图；拒绝未知引用及任何环，包括跨历史任务与新候选形成的环。图检查使用 Map/Set 和非深递归遍历。非图类错误保留 `invalid_spec` 等局部拒绝和部分接受语义，被拒候选不算已存在的前置；候选图无效时，本次有效候选集合全部以 `invalid_dependencies` 及可读 detail 拒绝，不入队、不启动、不改变 scheduler 状态。

#### 前置满足条件

对每个逻辑 `subtaskId`，按 `seenAttempts` 的追加顺序选择最新 attempt。普通 Loop+ 的执行准入要求每个直接前置的最新尝试为 `outcome=completed`，且未被关闭。宿主持久化完成和启动预留后，自动启动满足并发和写入冲突限制的后继。完整验收或报告确认仍按原流程处理，并参与父任务完成判断。依赖已经验收的交付应在所需验收通过后派发。

最新尝试未完成、执行失败、停止或关闭时，后继继续等待。修复前置优先沿用原逻辑 ID，新尝试的结果用于判断准入。另派不同 ID 时，需要显式更新仍在排队的后继依赖。

验收失败修复必须复用失败事件所属的 `subtaskId`，不能为同一逻辑工作新增成员编号；每个失败事件在一次 `accept` 中最多关联一项修复，修复的新 `attemptId` 仍独立执行和验收。宿主在确认失败事件和关联一致后规范化任务 ID、沿用原成员元数据及兼容执行会话；新验收结果追加在同一逻辑任务的历史之后。修复 attempt 仅在真实运行且未中断时，群聊显示橙色“修复中”并独立计数；reprompt 替换该返工时沿用原轮次，单纯关闭后的独立新工作和普通 reprompt 不计；排队、等待复验、已结束、历史失败、中断运行和首次执行不计入“修复中”。主任务验收该 attempt 时，成员显示“验收中”，汇总也归入“验收中”。同一修复轮次的后缀在执行和复验相关状态保留。

上述成功条件约束尚未启动的执行准入。已经启动的后继，不因其前置随后重派而自动取消，也不回写既有执行或验收事实。依赖等待的后继保持 `pending`，不占 running 槽、写入范围或冲突组，不生成虚假的完成事件；其它无依赖或依赖已满足且无冲突的任务继续回填。补充需求另为已结束执行的交付规定依赖优先验收顺序；前置已 reviewed（包括失败）、reported 或 closed 仅表示先行处理完成，可审查既有后继，绝不替代本节执行准入的成功条件。

#### 控制与整份决策的提升顺序

| 输入位置 | 省略 `dependsOn` | `dependsOn: []` | 显式非空列表 |
| --- | --- | --- | --- |
| 普通 dispatch | 无依赖 | 无依赖 | 使用该列表 |
| `controls.reprompt` | 继承原 attempt 列表 | 清空 | 替换 |

`reprompt` 仍创建新 attempt，并且省略 `requiresAcceptance` 时重置为 `true`；不能因依赖继承而继承免验收。控制图预检必须在停止旧 attempt、关页或其它控制副作用之前完成，非法控制不打断旧执行。控制可引用已经存在的逻辑 ID，不能引用同一决策中尚未 dispatch 的新 ID。

`acknowledgeReports` 和 `submitReviewBatch` 保留既有返回签名及不自行提升 pending 的语义。宿主先应用完整决策中的报告/用户消息确认、验收、controls 和新 dispatch，再统一调用 `promotePending`，持久化全部新预留后才 `launchAll`。例如同一决策确认 A 的旧成功并重派 A 时，必须先让 A 的最新 attempt 生效，B（`dependsOn: ["A"]`）不能在中途被放行。落盘失败恢复该次内存转换且不启动；图预检与提交失败回滚都需宿主测试，不能只用内核通过代替交接验证。

#### 阻塞观测与恢复

scheduler 导出 `LoopPlusDependencyBlock`，字段为 `subtaskId`、`attemptId`、`dependencyId`、`dependencyAttemptId: string | null` 和 `reason`。`getDependencyBlocks()` 为每个 pending 任务的每条未满足依赖返回独立副本；view 与 dispatch decision 仅在非空时携带可选 `dependencyBlocks`，不替换既有冲突 `block`、`conflict` 或 `concurrencyBlocked`。

普通 Loop+ 群聊从同一 view 读取 `dependencyBlocks`，按排队 attempt 展示未满足的直接前置，并按父任务子任务顺序映射现有成员编号。成员记录缺失时显示逻辑任务 ID，不编造编号。初次打开和增量刷新共用状态渲染，不重新判断依赖是否满足。

| reason | 最新前置 attempt 状态 |
| --- | --- |
| `execution_pending` | 开放执行或排队，等待执行完成 |
| `review_pending` | 后继验收等待前置验收 |
| `report_pending` | 后继验收等待前置的免验收报告确认 |
| `failed` | 前置执行失败或停止 |
| `closed` | 前置已关闭 |

没有 running、待验收或待确认报告，且全部 pending 均被依赖阻塞时，宿主必须唤醒主模型并明确列出依赖与原因，不能永久 `wait`。主模型可用原 ID 修复失败前置、通过 reprompt 调整 pending 依赖，或按既有有界 blocked 复核处理；不能绕过依赖或自动取消后继。此时显式 `wait` 没有可取得的进展，应进入单次协议失败续跑；冷恢复和等待巡检也必须识别此状态。按实际执行所有权核对待运行项，手动中止的主任务等待显式继续。

依赖贯穿 `LoopSubtaskDecision`、`LoopSubtaskRecord`、`LoopPlusControlDecision`、scheduler spec/execution/seenAttempt、主/子提示及任务投影；scheduler 快照继续使用 `version=1`，新快照在 execution 和对应 seenAttempt 中保留列表。旧快照缺字段按无依赖兼容；显式损坏字段不能静默清空。恢复时核对类型、未知引用、环、execution 与对应 seenAttempt 的依赖一致性，坏图拒绝恢复。主模型仍负责规划与判断，scheduler 只管理准入和状态，宿主独占实际启动、持久化与唤醒。

#### 交付与验证边界

保留无 batch barrier、已有批次冻结、原并发/写入冲突保护及最终完成门禁。补充需求将全新批次改为依赖前置优先、最多四项，不改变免验收报告 FIFO；执行准入与验收选序分别判断。本 feature 不扩展工作区隔离、预算系统、新证据系统或 UI 布局；投影携带依赖不等于新增可视化页面。

已审查实现及其回归来源如下；各报告仅在未变范围复用，实际执行与历史失败归因汇总于归档计划：

- 协议与存储：`src/loopPlusDependencies.ts`、`src/loopPlusDecision.ts`、`src/loopTaskStore.ts`；回归入口 `src/test/loop/loopPlusDependencies.test.ts`、`src/test/loop/loopPlusDecision.test.ts`、`src/test/loop/loopTaskStore.test.ts`。解析、复制、reprompt 三态与记录往返已由对应 owner 交付并经主审；Dependencies 与 adapter 的独立证据按未变范围复用，不冒充统一入口清单。
- 内核：`src/loopPlusScheduler.ts`；回归入口 `src/test/loop/loopPlusScheduler.test.ts`、`src/test/loop/loopPlusSchedulerDependencies.test.ts`。prepareReviewBatch 主体与边界修复均已主审，覆盖依赖验收链/菱形、传递阻塞、截断、已处理失败前置、报告先确认、稳定独立顺序、复制及恢复；旧执行依赖结果不能代替新增选序证据。
- 宿主与提示：`src/extensionHost/loopPlusOrchestration.ts`、`src/extensionHost/loopPlusDecisionStrategies.ts`、`src/extensionHost/loopPlusPromptBuilders.ts`、`src/loopPlusPanelProjection.ts`；现有回归 `src/test/extensionHost/loopPlusOrchestration.test.ts`、`src/test/extensionHost/loopPlusPromptBuilders.test.ts`、`src/test/extensionHost/loopPlusHandoffContracts.test.ts`、`src/test/extensionHost/loopPlusAcceptanceCompletionGate.test.ts`。宿主交接、生命周期与提示时效修复已主审，包含同决策确认后重派不提前启动、落盘失败不启动、恢复/巡检与不可进展 wait。

最终单一执行者已从实际仓库运行一次默认三轮 `python3 verify_mac.py --report <全新临时目录>/verification.json`：标准构建成功，75 文件 1350/1350，三轮 pool 与公共 runner 交接、退出/stdio/临时目录清理及监督收尾均通过。局部冻结批次夹具显式设置 `subtaskRoundLimit=100`，生产默认 200 保持；隔离真实 TypeScript 编译与精确定向 1 项通过。此前入口失败及修复原因分别保留，不累计报告统计。原始通过事实覆盖报告所列 macOS 源码范围；七处外部测试变化均不在 75 文件清单，当前共享 dist 已被其它构建接管，不能据此证明这些测试当前内容或当前 dist。`fullyVerified=false`，Windows、已安装扩展/图形宿主、真实模型完整业务任务、其它 CLI 及全仓单测未覆盖。详见[归档证据](../exec-plans/completed/2026-11/2026-11-17-feature-loop-plus-explicit-dependencies.md#最终-macos-原生证据及边界)。

### 子任务完成汇报与压缩顺序

Loop+ 首次派发和返工都给出本次沟通报告的路径。子任务把改动或调查发现、相关文件、验证范围、实际命令或操作、结果和未验证项写入报告，最终回复简述结论。若没有报告路径或写入失败，子任务在最终回复中交代原因和报告要点。验收按本次报告和实际证据判断，无需子任务计算文件 SHA-256。

Loop 与 Loop+ 的子任务只有本轮产生可关联的最终助手回复且 CLI 调用正常结束才算成功；CLI 正常结束但没有该回复时按中断/失败处理，不进入验收并保留子任务 Tab，其中 Loop+ 提示“任务中断，等待主任务重新派发。”。最终答复必须从该次运行对应的 CLI 会话消息中读取，不能只查主运行消息缓冲。普通 Loop+ attempt 执行成功后，隔离执行根清理失败单独记录并保留清理观察，不把已有最终答复的成功执行改判失败。成功后先持久化完成结果并提交主任务汇报或验收事件，再立即关闭完成时捕获的旧子任务 Tab；旧 Tab 清理不等待同会话此前的压缩。随后按原条件串行压缩子任务自己的会话，失败或跳过不撤销已提交结果；汇报或验收事件提交失败则取消压缩/关页并保留 Tab。主任务验收、其它子任务派发不等待后台压缩。交互运行和 OpenCode 共用运行模板都通过 `src/loopSubtaskAutoCompact.ts` 延迟登记压缩，经典 Loop 在 `finalizeLoopSubtaskRun` 完成汇报后放行，Loop+ 仅在完成事件处理成功提交后放行，包含人工续接的完成事件；过期 attempt 的结果不能放行新 attempt 的压缩。

后台压缩通过 `src/extensionHost/isolatedContextCompaction.ts` 使用独立运行状态和目标 Tab 消息路由，不占用或清理主模型运行槽，不改写主任务耗时。CLI 会话级等待同时覆盖原 Tab 和新 Tab 续接；同会话后续运行等待前序压缩完成，但已提交完成事件对应的旧 Tab 立即清理，不被压缩 flight 阻塞；其它会话照常执行。关页按完成时的标签顺序、对象、CLI、会话和子任务身份快照执行，跳过新增、替代、换绑和仍运行的标签；关闭入口返回后仍核对是否真正移除，未生效记录 auto-close-error，不伪报 auto-closed。单个旧标签关闭或刷新失败不阻断其它候选清理，最后汇总失败标签及原因；只剩成功子任务标签时通过 replaceLastTab 保留同 CLI 空白对话后关闭原标签，仍先检查活动运行与主任务关闭锁。清理后（包括部分失败）复核不再被引用的交互 runner，释放资源。压缩按启动时读取到的当前配置运行，不持有配置执行租约；并发切换可能影响后续读取，但不撤销已上报的完成状态。自动压缩开关、成功且超过五分钟的触发条件、三分钟压缩超时，以及主任务与普通对话既有策略保持不变；该超时不限制关页。

群聊补充需求是独立于主模型运行锁的本地输入：弹窗打开和连续提交不等待当前模型调用结束，也不依赖群聊内容补丁重建入口。提交按顺序写入任务记录与 transcript；Loop+ 通过 `submitUserMessage` 写入既有持久化 `userMessageQueue`，忙碌时不额外启动主模型或中断当前调用。消息确认只消费本次请求已捕获的队列前缀，新到需求留给后续调度；验收优先级与完成阻塞条件不变。经典 Loop 的补充需求仍随下次主任务提示读取，并在应用 completed 决策前核对调用开始时的需求快照；发生变化时返回 `pending-requirements`，原轮次重新判断，不遗漏收尾期间收到的要求。

两种模式的主决策提交 `progressEstimate={delivered,implementation,verification,rework}`，分别估计同一工作量单位的有效交付、剩余实施、必需验证与预计返工。四项为非负安全整数，总量为正。候选进度为 `min(99, floor(100 × delivered / 总量))`。旧决策可提交 `progressPercent`，两种输入同时存在时严格校验估算对象。

Loop+ 在同一次存储提交中写入本次冻结事件的正式验收结果和进度。全失败、全撤销或二者混合时保留原进度，无论模型估算高低。存在通过项时可以前进，同范围取已存进度与候选值中的较大者。仅当这次提示已包含新增的补充需求且批次全部通过，才允许按新范围重新定标一次。`loopProgressRequirementCount` 记录已定标的补充需求数，按去除首尾空白后的不同文本计数，并排除普通续跑指令。在途补充留给能看到它的后续决策。缺少该字段的旧任务从已存百分比建立基准。重复提交仅处理首次确认的事件，最终完成门禁独占 100%。

经典 Loop 的主模型按已有报告填写 `batchDelivery`，使用 `none`、`partial`、`all` 表示本批交付情况。宿主只采计主模型开始前已经结算的批次。每份有效决策用 `loopProgressReportAt` 标记本次已处理的汇报，旧决策省略估算时同样标记，防止下批借用历史成功。旧记录先看最近一批，省略交付情况的旧决策沿用运行记录。执行失败、停止、跳过及报告明确无有效交付时保留原值。有有效交付时使用相同的进度和范围规则。首次拆分、暂停和续跑保留当前值，完成时写入 100%。两种模式共享群聊展示：副标题仅任务 ID，左侧主任务标题为“主任务 N%”，中止按钮左侧以 18px 数字和主题色背景显示百分比。五档区间为 [0,20)、[20,40)、[40,60)、[60,80)、[80,100]，依次使用中性、蓝、紫、青、绿；进度与中止按钮在窄屏保持同组，内容补丁同步更新。

主任务用 `controls.reprompt` 纠正正在运行或排队的子任务时，必须同时提供非空 `title` 和非空 `prompt`。新标题由主模型按纠正后的目标用简体中文描述，范围或目标改变时不得沿用旧标题；缺失、空白或非字符串标题会导致整份决策被拒绝并触发一次协议续跑，不会先停止旧执行。新标题沿原有调度、任务记录和群聊投影链路同步到新 attempt、成员名称和启动通知，子任务 ID 与会话连续性不变。`close` 仍不要求标题，历史消息不回写改名。

Loop+ scheduler 为纯状态内核，维护 `running`、`pending`、验收队列和可恢复快照；extension host 只启动 scheduler 返回的 `started` 项。生产并发容量与经典 Loop 每批派发、Loop+ 单次决定的派发上限共用 `loopPlusDecisionSubtaskMax`（界面“Loop/Loop+ 单次派发上限”，默认 6、范围 1–20），不再固定为 6。该配置在“工作区”Tab 支持可选覆盖，工作区设置优先于全局，留空/清空时继承全局，最终回退默认 6。`getEffectiveLoopPlusDecisionSubtaskMax` 每次读取当前工作区，统一供经典 Loop 提示/解析与 Loop+ 生产适配器使用；面板状态分开发送全局值与可为空的工作区覆盖值，避免编辑全局时显示工作区生效值。新建或继续 Loop+ 任务时，当前宿主容量策略覆盖旧快照容量；仍先验证原快照，并保留全部调度状态。运行中在构造下一次主模型请求、提交主模型决策及处理子任务结束通知前同步当前容量，不需要停止或显式继续，也不打断当前模型调用。scheduler 的 `updateMaxConcurrency` 仅更新准入策略，不自行启动任务；仍由后续 `dispatch` / `finish` 等状态转换返回 `started`。调低配置不取消已有运行项：快照容量至少覆盖已有运行预留，实际准入仍使用降低后的配置，运行数低于新上限才回填 pending，避免展示容量的保护下限被永久当成准入容量。主提示展示实际快照容量。显式宿主并发限制仍优先。扩展宿主按每次实际启动间隔约 1 秒错峰，错峰队列不改变 scheduler 的准入状态。Loop/Loop+ 共用子任务标签入口在创建标签后、首次刷新页面前发送运行中状态，覆盖会话及配置准备；尚未实际启动的准备失败或取消分别清除为 error 或 stopped，已启动调用仍由运行时负责终态与后台压缩。

### 冻结验收批次与最终完成

改派返工时，宿主按同一子任务持久化的 `replacesAttemptId` 追溯返工来源，按 `repairOfAttemptId` 取得最近一次对应的冻结事件报告。连续改派期间没有新验收，沿用该报告并交付本次改派指令。复验失败后，下一次返工读取新事件。兼容旧快照时，仅在明确续接自身且前一项就是应返工的失败验收时补交报告。关闭后独立派发的工作使用自己的指令。

Loop+ 没有 batch barrier 或共享 round gate，宿主持有调度状态。有可领取验收项即请求主模型，不等待全部结束或凑满一批；被前置阻塞的完成事件保留，其它独立项继续验收和执行。执行完成只表示结果待处理，并不等于验收通过或父任务完成。以下记录已实现并通过主审的 2026-11-17 补充契约；约定 macOS 源码验证已完成，发布及其它运行环境不在该通过结论内。

#### 新批次依赖优先选序

共享 `LOOP_PLUS_ACCEPTANCE_BATCH_MAX = 4` 限制普通新批次的事件数；Codex 或 Grok 并行准入通过时新批次最多九项，最多三个 reviewer，每个最多三项。两种上限均独立于并发和单次派发容量；累计子任务派发不设总额度，不新增设置，不等待凑满。宿主仅在没有有效冻结批次、需要领取全新批次时显式调用 `scheduler.prepareReviewBatch(maxItems: number)`；不能在 finish、view、提示刷新、旧 claimNextReview 或 submitReviewBatch 中隐式调用或重排。

内核 API 返回 `{ items: LoopPlusReviewItem[], dependencyBlocks: LoopPlusDependencyBlock[], view: LoopPlusSchedulerView }`，三者保持复制隔离。`maxItems` 必须为正安全整数，无效值在任何变更前抛 `RangeError`；停止/完成时不领取、不改状态。选择使用当前 `currentReview + reviewQueue` 中事件自身 seenAttempt 的 `dependsOn`，并按每个依赖逻辑 ID 的最新 attempt 判断前置状态；使用操作内索引处理稳定拓扑顺序，不深递归或逐事件重扫全部历史。

| 最新前置状态 | 对已完成后继验收的影响 |
| --- | --- |
| reviewed（真实 passed、failed 或 cancelled）、reported、closed | 前置已先行处理，后继可独立受审；不代表依赖执行成功 |
| 有待审完成事件，包括 failed/stopped 结果 | 先选该前置，再选后继；允许按此前置顺序进入同一批，各自记录真实结论 |
| open，包括 running 或 pending | 暂缓相关后继，独立就绪事件继续按到达顺序领取 |
| 免验收成功报告尚未确认 | 保留报告 FIFO，先显式确认报告，在后续决策领取相关后继；不自动确认或把报告另作验收 |

链、菱形及传递依赖都遵守该顺序。只有已选入本批的待审前置才能成为本批后继的排序前提；批次容量截断不能让后继越过未入批前置。传递前置未就绪时后继也须暂缓。阻塞按既有 `LoopPlusDependencyBlock` 形状报告当前真实原因；“已选”不等于“已通过”，失败/停止前置也必须先审，不能要求其先成功才审后继失败交付。修复仍优先原逻辑 ID；普通调度中的新 pending 执行只要求每个直接前置的最新尝试为 `outcome=completed` 且未关闭，不等待验收或报告回执。验收选序、未确认的免验收报告先确认后领取相关后继，以及冻结批次的顺序均保持不变。

`prepareReviewBatch` 把选中项组成实际提交前缀：首项为 currentReview，其余选中项放在 reviewQueue 头部；未选项稳定保留，无丢失或重复。没有可选项时，原 currentReview 放回保留队列且 currentReview 为 null。仅状态变化时提交一次内核状态，继续使用 `version=1`，不增加持久队列、快照版本或内核冻结状态。

#### 冻结、宿主交接与无进展处理

宿主优先复用已有有效冻结批次；领取全新批次后先保存选序快照，再按返回 items 构造 MainStep 并请求主模型。落盘失败回滚，不启动或确认任何交付。冻结包含有序 eventIds 与已见用户消息/报告前缀；协议续跑、提示刷新、同宿主暂停续跑均保持它们。晚到事件（包括前置）只留给后续新批次，不 abort、扩批或重排当前请求；模型从最新记录看到其它事件也不得自行排序、加入或替换。`heldBatchIntact` 继续核对该实际 currentReview + reviewQueue 提交前缀，而非原始到达顺序。

冻结身份不冻结依赖原因：实际 MainStep 记录准备结果所属 scheduler 身份和 seq，`currentReviewDependencyBlocks` 仅在二者仍匹配时复用解释；状态变化或 scheduler 替换后丢弃过期解释，由后续调度重算。刷新同一请求时保留 eventIds、顺序及消息/报告前缀，不能为了刷新调用 prepare 重排队列；新协议请求的 step 选择见[协议失败后的自动续跑](#协议失败后的自动续跑)。`buildMainRequest` 捕获一次 `wait().view` 复用，避免重复完整复制和观测。

验收失败、主模型失败重试和协议修复保留未确认批次；blocked 消费消息但不确认事件时只扣除已捕获前缀，不能让后到消息冒充已看消息。父任务停止、runtime generation 或 acceptancePlanEpoch 变化仍使旧答案失效。宿主重建已无存活请求，从持久化事件恢复，在领取全新批次时应用依赖优先规则；不推测已冻结或已确认身份。

宿主须区分“存在待审事件”与“存在可领取项”。全队列不可领取时不能发空 review 或在同一 consumer 中无限调用模型：先消费可见报告/消息，前置仍有活跃执行时可等待其事件；无活跃工作而依赖死等时回主模型处理具体依赖与真实阻塞。无进展 `wait` 被拒绝时适用[同一连续协议拒绝预算](#协议失败后的自动续跑)。暂停/停止保护保持，不能自动取消后继、绕过依赖或伪造成功。

提交复用 `scheduler.submitReviewBatch`，只消费宿主冻结的实际 currentReview 与 reviewQueue 前缀，校验 ID 顺序并幂等记录 attempt；未选和后到事件不随本批提交。旧批次提交后由后续决策领取下一批，不重验已确认项。报告 FIFO 和显式确认门禁不变；验收不设总次数额度。新批按普通四项或并行九项选取，已冻结的前缀在回退和恢复时保留；子任务派发另按执行槽位调度。

`completed` 可以确认本次冻结批次，但最终完成仍受全部未确认验收事件（包括不可领取事件）、报告、用户消息、running、pending 及等待续接结果的开放 attempt 约束。后到需求只留给后续处理，不重审已确认批次。仅最新全局门禁通过并成功持久化后，才能显示父任务整体完成。

群聊按 eventId 只读投影宿主冻结前缀，并核对它与 scheduler currentReview + reviewQueue 的实际提交前缀匹配；选序已在领取时形成该前缀，投影不从原始到达顺序自行排队。独立 reviewer 活动期间，批次内成员显示「并行验收中」，核实回执时显示「验收回执确认」，转入普通验收时显示相应主审阶段。未选及后到的验收（包括等待复验的修复）显示「待验收」，不计入「修复中」。元数据缺失、不匹配，或任务暂停、停止、释放时，成员沿用批次之外的展示规则。等待计数覆盖完整队列。投影不领取、重排或提交事件，不变更 classic Loop、布局、主题或交互。

选序与接线的实际来源为 `src/loopPlusScheduler.ts`、`src/loopPlusDecision.ts`、`src/extensionHost/loopPlusOrchestration.ts`、`src/extensionHost/loopPlusPromptBuilders.ts`、`src/loopPlusPanelProjection.ts`；回归入口为 `src/test/loop/loopPlusScheduler.test.ts`、`src/test/loop/loopPlusSchedulerDependencies.test.ts`、`src/test/loop/loopPlusDecision.test.ts`、`src/test/extensionHost/loopPlusPromptBuilders.test.ts`、`src/test/extensionHost/loopPlusOrchestration.test.ts`、`src/test/extensionHost/loopPlusHandoffContracts.test.ts`。实现、选序边界和宿主提示时效均已主审；分组执行与最终 macOS 证据见[归档计划](../exec-plans/completed/2026-11/2026-11-17-feature-loop-plus-explicit-dependencies.md)，不能将旧分组统计相加成一次统一测试。

群聊「任务状态」区底部根据当前主模型的实际 CLI 和工具设置显示能力：当前 Codex 和 Grok 已接入；其它 CLI 开启开关时明确提示「当前 CLI 暂不支持并行验收，仍由主任务照常验收。」关闭开关时不显示能力提示。Grok 使用原主会话已确认的配置、模型和思考档，通过命令行从隔离种子原生分叉，供应商收到该槽位的初始材料和按需取得的只读文本，回执的模型名沿用主会话实际观察到的身份。Codex 的配置与账户绑定随原生主连接、线程和账户版本有效。每次实际 `thread/fork` 前，宿主在主连接上强制刷新 `config/read` 与 `account/read`。单次刷新允许 30 秒，原生 fork 单独计时 60 秒。批次可持续等待回执，直至完成、取消或校验失败。仅当唯一活动用户层 Provider 和来源均匹配时，才用版本化 `config/value/write` 补齐缺失的 `wire_api="responses"`，并重新读取、复核任务/会话/路由；配置漂移、身份变化或刷新失败时不 fork，按原 FIFO 回退主任务。主 Tab 已登记自动压缩时，准入等待该 Tab 压缩结束，再核对原任务、会话、配置和账号；压缩取消、超时和身份变化均记录原因。宿主中断恢复且已有待审事件时，按需恢复原主会话，再核对已冻结的 FIFO 或领取未冻结的待审事件。其它子任务仍在运行可独立通过准入。并行 reviewer 首轮收到最新已确认 attempt 的完成摘要及沟通文件相对路径，以 communication 请求读取报告。返工沿原事件路径读取已写好的个人审查报告。派发序号用于文件命名，原生执行记录的轮次可与派发序号不同。任务沟通目录中的报告直接读取，不做文件版本复查。宿主按事件记录实际使用的工作区证据。发送槽位材料和提交回执时，工作区证据元数据变化会触发安全复读，比对文件长度与冻结文本。大文件沿用 24 KiB 首尾节选预算。删除、链接、读取失败或证据变化时，只将使用它的事件交主审；其它独立回执按原有依赖门禁提交。任务、会话、路由或证据失效时记录脱敏诊断。诊断用 `taskRef` 关联任务，用 `batch` 关联单次审核。活动文案根据宿主正在执行的并行验收阶段和当前批次的事件前缀显示「并行验收中」。阶段开始与结束由宿主触发刷新，核验后的回执进入「验收回执确认」。持久化的冻结批次只记录调度顺序，实际并行活动由当前宿主投影。

Codex reviewer 请求使用主任务配置的模型名，接受供应商回显的规范名。材料准入验证当前事件、attempt 和原生完成凭据。建议写入范围可含 `/**`。reviewer 可按本槽事件请求 `workspace` 或 `communication` 下的具体文本路径，宿主拒绝越界、链接和敏感文件。较长文件提供有标记的首尾节选，缺失文件作为逐项证据缺口。并行 reviewer 按冻结策略 V1/V2 出具与普通验收同规格的个人报告。宿主校验并原子提交结论、报告与返工义务，在已审 attempt 上持久化 `parallelReviewed`。后续主回合收到子任务、attempt 和结论的通知。单槽启动失败或报告无效时，普通验收只领取仍待审的事件。共同身份、路由或快照失效会使整个批次失效。

新冻结验收事件使用策略 V2。六项默认检查和每个已选附加审查都要求固定 criteria 与逐项证据。明确要求、核心正确性与调用契约、安全/隐私/授权、数据版本完整性、明确要求的验证、必要性能/可用性及 FIFO/恢复/回退均属高优先级；任一高优先级失败或未验证，事件失败并进入原返工流程。高优先级全部通过即事件通过，中低优先级失败只作为非阻断建议。已冻结 V1 事件恢复时继续使用原语义，不升级、不重排、不丢失返工义务。

Loop 与 Loop+ 共用群聊的 780px 窄屏断点：标题栏下方只保留聊天区，任务信息与成员通过左侧居中开关作为浮层展示，而非上下堆叠。浮层开关属于 Webview 本地展示状态，内容补丁不重置它；断点变化会收起浮层，宽屏侧栏恢复常驻。点击外部、开关或 Esc 可关闭，隐藏时使用 inert 与 aria-hidden 隔离键盘焦点，不改变任务状态与聊天滚动位置。

## 群聊主任务活动状态

Loop+ 群聊的主任务活动状态结合调度快照与主任务 Tab 的实际运行态。主模型调用或已开始回答的提问处于运行中时，即使调度快照仍为 idle、waiting 或 review_pending，主任务成员和活动说明也显示运行中，并显示主任务思考气泡；仍在运行的子任务继续各自显示思考气泡。提问只在真正开始 CLI 调用后计为主模型活动，排队问题不改变状态。分解、验收、暂停、停止、完成、无效快照等已有状态优先保留，经典 Loop 不受影响。宿主在主模型调用及提问回答开始和结束时刷新已打开群聊。

## 主模型提问队列

Loop / Loop+ 群聊允许主模型忙碌时连续提问，显示“主模型正在处理，你的问题会放入队列。”。协调器在每次提交时保存问题并立即将其交给主会话队列，按任务跟踪等待和回答状态，不另设串行提交队列。提问不写入补充需求，不进入 scheduler 的用户消息或验收事件队列。

`loopMainQuestionQueue.ts` 以主任务 Tab 为互斥边界，主任务调用和提问按进入同一队列的先后顺序执行。待验收事件、用户消息、主任务编排或待收口状态不预留会话位置；只有实际发起的主模型调用入队。验收事件的选序、分批和补充需求消费仍由各自编排器负责。若队首问题因队列外的 Tab 运行暂不可执行，每 100ms 检查一次，不依赖 Webview 刷新，也不允许后续调用越过队首。

已开始的调用不会被抢占。例如验收一执行期间提交问题，后续验收二即使已经有待验收事件，也要在该问题之后调用主模型。互斥覆盖压缩等待、配置准备与 CLI 运行全过程；取消信号在异步准备完成后再次检查，避免取消后迟到启动。排队主任务尚未真正启动时，中止它不得误杀当前提问。

`LoopAskThread.queued` 标记等待空闲，`running` 覆盖等待及正在回答。输入与发送始终可用；等待不渲染回答动画，真正调用后才显示动画。中止排队只清空问题，不停止主任务；中止正在回答时仅停止该回答并清空后续问题。单次失败不阻塞后续问题，关闭面板不中断队列；宿主重启后仍将未完成提问标为停止，不自动重放。

## 容量感知拆分与轻量冲突协作

宿主把真实 `maxConcurrency` 传给主模型提示，显示并发上限、当前 `running` 预留后剩余的槽位与单次派发上限。已中断但仍开放的 attempt 继续占槽；pending 不算运行槽位，但已排队工作不得重复派发，且可能优先消耗释放的槽位。

- 最终目标仍需要工作且存在可并行的独立交付边界时，主模型争取达到当前配置容量上限；每批最多四项验收不限制任务运行或派发数量。边界不足、前置依赖、配置限制或空槽不足时允许少派或不派，不为凑数拆微任务。
- 按实现、稳定契约下的独立测试、文档、配置、脚本等交付边界拆分，不按模型角色个数拆分。同为后端、前端或全栈的多个独立任务可以并行；全栈模式不等于只能派一个任务，前后端模式不等于最多两个。
- 每个子任务声明精确的主要 `writeFiles` 和独立验收方式；`conflictGroup` 只表示真实共享可变资源，不以整个功能或角色统一分组。共享只读资料不产生写入冲突，已知共同写入路径必须如实声明，不能为提高并行而隐藏路径或清空冲突组。
- 共享契约、中心注册点等由一个任务负责，必要时先做小型前置任务，只串行真正相依的部分，其它交付不必一起等待。`dispatch` 和 `accept` 均寻找可回填的独立工作；开放验收批次先整批处理，再通过 `accept` 附带后续任务，不增加全批屏障。
- 待验收总数超过 20 个时，主任务按提示暂停派发新子任务，跳过验收前派发和随 `accept` 回填新任务，直到待验收总数降至 5 个或更少。
- 极少量确有必要、可局部协调的附带范围外改动可以由子任务自行处理，不能仅因其存在可能性就取消主体并行。编码子任务写入前重读文件，保留其他任务改动，不盲目回退或覆盖；小范围互不竞争的改动局部协调并记录路径、原因和处理结果。同符号或共享契约的竞争修改应交由主模型重排，不能强行大范围重写。
- 调度器对明确 `writeFiles` 重叠与相同 `conflictGroup` 的串行保护不变。局部冲突协作是提示约定，不是文件锁、合并器或冲突率保证。

协议 `dispatch` 示例默认展示四个交付任务；`accept` 示例展示每个事件独立的检查证据与独立后续交付。普通验收失败由宿主创建同 ID 返工 attempt。并行 reviewer 对必要证据缺口直接判失败，填写返工指引；累计已有四次失败时，还需填写需求差异、此前修复失效原因和复验方法。宿主在同一次快照中保存失败结论、返工义务及派发归属，已运行、排队和其它自动返修预留优先占用名额。超额任务记为“等待返修”，由主任务在后续 `repairSubtaskIds` 中显式选用原 ID，再由宿主恢复原工作范围和兼容会话。恢复时按最新限额复核预留名额，只有主任务能触发已标为等待的返修。数量受单次派发上限与并发上限共同约束。示例只表达协议形状，不代表真实验收结论、任务数量或角色配额。

### 验收修复与剩余目标同时推进

每次 `accept` 不仅处理本批缺陷，还需重新核对全部原始及补充需求中的未完成目标。最终目标仍需要新工作、有可用容量且存在没有前置依赖或写入冲突的独立交付时，应在同一决策中派发修复与独立工作，尽量达到配置容量上限，不必等后续验收批次全部处理完。某项验收失败、某个修复在运行，均不构成其它交付的全局屏障。计入已有 running 和可启动 pending，受真实冲突阻塞的 pending 不预留空槽；修复只补失败标准，独立任务推进另一项未满足要求，不重复仍有效的验证、不拆占位任务。目标已满足时不派新任务；剩余工作已有任务覆盖或暂不可并行时允许空的 subtasks，继续后续验收或等待；全部完成门禁通过后收口。

可选的 `accept.independentSubtaskIds` 只列出本次 `subtasks` 中独立于当前验收事件的任务 ID。通过事件的相关后续工作仍用 `reviews[].subtaskIds`；failed 事件的修复由宿主自动生成，不出现在模型提交的 `subtasks` 或 `independentSubtaskIds` 中。模型提交的新任务在两种归属中合计必须恰好出现一次，不存在的 ID、重复或遗漏均拒绝；该字段只允许出现在 `accept`。

生产 `accept` 还必须提交 `remainingGoalAssessment`，逐项评估当前冻结批次及其返工之外的未完成原始和补充需求。每项用 `dispatch`、`covered` 或 `blocked` 明确处置并说明原因；`dispatch` 引用并覆盖本次全部 `independentSubtaskIds`，`covered` 可引用仍运行、排队、报告或等待后续验收的现有任务，也可引用同一决策中通过事件的 `reviews[].subtaskIds` 后续任务；`blocked` 给出具体阻碍。无额外未完成需求时用空 `requirements` 和非空 `noRemainingReason`。覆盖引用只有在已关闭或既不在本轮通过项后续任务、也不在当前有效调度队列时才算过期。宿主对过期条目保留验收与有效派发，将该条改记为待重新核对，并写入 `nextStepPlan` 后续复核，不因一条陈旧引用丢弃整份决策。缺字段、格式错误和任务归属不匹配仍按协议校验处理。宿主校验结构和调度状态，不声称能证明自然语言需求已被穷尽；需求清单的语义完整性由主模型基于原始及补充需求判断。

每个子任务每个验收 attempt 都生成独立报告和一张审查表，表内合并六项基础检查与全部选定附加审查。失败报告同时总结失败原因、修改建议和复验方式，按冻结 eventId 写入该任务私有的 communications/reviews 文件并在群聊逐项展示。失败 verdict 与显式 `repairRequired` 同次持久化；宿主按原逻辑 ID 自动创建新 attempt，只把本成员个人报告交给执行会话，不把批次其它成员的报告或旧派发长提示重新发送。写报告文件失败时，持久化快照仍保留个人报告正文供恢复后内联交接。旧记录缺独立审查文件时不阻塞：有可靠逐项证据则仅按原事件重建个人报告；否则明确标注详情未保存，并仅交接失败原因与可确认的原子任务上下文，不拆分旧批次公共表。已有同 ID 返工若仍在队列且使用 `continueFromSubtaskId` 标记来源，可回溯该逻辑 ID 最近一条未免返工的失败验收，仅为该 attempt 内联生成交接；最近一条失败若记录了旧版 `noRepairReason` 则不向更早失败回溯，也不复活没有活动返工的历史失败。已存旧派发指令在无兼容会话时仍作为原子任务上下文保留；新任务没有兼容会话时同样收到原子任务目标和个人报告。修复成功入队后才清除义务；恢复不从单独的历史失败推重派。父任务停止、暂停、并发、依赖及 CLI/配置会话兼容性保护不变；修复仍需再次验收，再次失败使用最新个人报告启动下一轮。独立任务不继承失败会话；真正独立的任务省略 `continueFromSubtaskId`。

只派修复或留下可用槽位前，主模型在主沟通文件说明具体原因：没有其它有收益的可执行边界、真实前置依赖、写入所有权竞争，或已有 running/pending 占用容量。不可修的验收项仍保留失败结论和阻塞证据；有安全独立工作时继续推进，无独立工作且没有活动依赖可推进时才进入原有全局阻塞复核。整体完成仍须覆盖所有需求并满足开放工作及最终验收门禁。

回归入口：协议解析、主提示、宿主编排测试分别覆盖独立任务归属、单/多事件修复示例、独立会话来源与并发执行，以及 Windows 风格路径重叠、共享冲突组和容量排队；独立项先完成时仍立即验收，父任务继续等待未完成项。

## 准入与并行回填

- `running` 项（包括人工中断后等待续跑结果的开放 attempt）占并发槽，并通过 `writeFiles` 路径重叠与相同 `conflictGroup` 对新任务形成冲突约束。
- scheduler 依 pending FIFO 顺序检查候选项；同一次准入中已成功提升为 running 的项立即参加后续冲突检查。
- 由于冲突或并发上限仍未启动的 pending 项只保留队列顺序，不占并发槽，也不为后续候选预留写入范围。因此后续任务可越过被当前运行任务阻塞的 pending 项，填补可用并发槽。
- 后续候选仍必须与当前 running 及本次已提升的任务互不冲突。活动冲突释放后，再按 FIFO 选择最早的可运行项；更早 pending 项仍冲突时可以继续回填其它安全任务。
- 达到 `maxConcurrency` 时，仍未启动的任务留在 pending；结束任务会在同一 scheduler 转换中释放槽位并提升可运行项。

示例：A 写入 `x.ts` 正在运行，B 写入 `x.ts` 和 `y.ts` 因与 A 冲突而等待，C 仅写 `y.ts`。C 与 A 不冲突，应立即运行；B 在 A、C 中任一仍占用冲突范围时继续等待。

## 阻塞观测

scheduler 的 `dispatch` 返回值把 pending 原因归为运行中 `writeFiles` / `conflictGroup` 冲突或并发容量阻塞，`block` 指向实际活动 attempt，pending 项之间不报告互相阻塞。宿主 `loop-plus-dispatched` 日志目前记录 started/pending 的 attemptId 列表和 rejected 的 subtaskId/attemptId/reason，不额外声称日志已有逐项 blockedBy。持久事件 `loop-plus-dispatch-rejected` 只保留计数，不复制这些身份字段；分类和协议摘要见[派发碰撞分类与脱敏摘要](#派发碰撞分类与脱敏摘要)。

## 提交与展示交接契约

`writeLoopTaskStore(filePath, store): void` 保持同步签名，正常返回表示同目录临时文件已原子替换目标；写入或 rename 失败记录并抛出原异常。`updateLoopTaskRecord` 仅在任务不存在时返回 null，I/O 失败抛异常，记录外形保持。编排通过统一 update 边界将 null 视为未提交；`createLoopPlusPersistedTaskRefresher` 只在更新成功后刷新展示，同步刷新异常和异步刷新拒绝独立记录，不撤销已提交事实。真实生产接线仍由 `persistLoopPlusTaskUpdate` 装配。

提交不能以默认只读查询的容错结果为依据：update、append、bind 的来源/合并目标读取及当前目录冷查找采用严格契约，只有 ENOENT 算缺失；其余 I/O 错误原样传播，无法可靠归一化的数据在写入和清理前拒绝。其它候选不可读或损坏也可能使冷提交保守失败。改绑先核对规范化路径及文件系统身份，同文件别名只写已知来源，不清理；真正迁移先提交目标再清源，清源失败仍返回真实提交结果。legacy 仅由严格较新来源覆盖已有目标，相等时间戳保留目标；结合普通更新/append 时间戳不回退及迁移目标严格较新，防止旧副本在同毫秒或时钟回退后覆盖已提交结果。维护错误边界、缓存与查询规则集中见 [存储提交与恢复边界](loop-crash-recovery.md#提交失败与展示刷新失败)。

验收先提交 reviewed/真实 passed、failed 或 cancelled 结论及撤销原因，再确认用户消息和安排后续派发；验收提交失败恢复原内存批次。dispatch 和 close/reprompt 先提交新预留与元数据，再启动、取消或关闭相应 attempt；提交失败恢复本次内存转换，不宣称已经启动。用户停止仍先关父门和取消调用，停止落盘失败不会延迟取消或卡住生命周期。

父任务先检查完成门禁，完成状态只在最终提交边界转换；中间元数据写失败不能留下无重试补丁的内存 completed。最终提交失败保留控制器与 `completionPatch`，同宿主显式恢复只重试最终提交，成功后再发完成消息、提醒并释放，不重复验收和启动。子任务汇报或事件提交失败沿用 error 暂停和现有恢复路径，保留事件、结果与 Tab，取消成功压缩/关页；内存事件在磁盘恢复后显式继续提交。宿主重建只信任已通过任务更新端口保存且仍匹配原运行预留的结构化回执，恢复原验收或报告事件，不推进主任务完成；缺失回执时保留开放 attempt 和不确定结果说明。见[崩溃恢复](loop-crash-recovery.md#提交失败与展示刷新失败)。

真实磁盘回归见 `src/test/extensionHost/loopPlusHandoffContracts.test.ts`：使用隔离 HOME/USERPROFILE、真实 store/updater/refresher/host，注入底层 write/rename 错误；不以会抛错的 updateTask 替身代替整个提交链路。原子替换不扩展为跨进程合并、多文件事务或 fsync 断电耐久承诺。

### 立即续跑与异步收尾所有权

`done` 结束不代表旧 consumer 的 catch/finally 已结束。显式恢复可先建立新 lifecycle；旧 catch 只有仍属于原 lifecycle、且它未 settle 时才能暂停，不能暂停新生命周期。finally 核对 consumer identity，只释放自己的槽位，再处理立即恢复合并的 `pumpRequested` / `forcePrompt`，不能因生命周期改变而吞掉唤醒。主请求的 `currentMain`、`currentMainRequest` 与 `currentMainStep` 清理受同一 handle identity 保护，旧请求不能清空新请求。

已审查源码为 `src/extensionHost/loopPlusOrchestration.ts` 的 pump/runConsumer；真实磁盘回归 [`loopPlusHandoffContracts.test.ts`](../../../src/test/extensionHost/loopPlusHandoffContracts.test.ts) 覆盖 write/rename 提交失败后直接从 done 恢复；[`loopPlusOrchestration.test.ts`](../../../src/test/extensionHost/loopPlusOrchestration.test.ts) 的 `immediate resume after dependency promotion failure preserves its lifecycle and drains queued wake once` 覆盖原 attempt、已通过前置、新 done、一次消息消费、无重叠主调用及无误 abort。恢复前不加 sleep 或 flush。

## 状态感知决策形状

普通主调用首次构造请求时记录可见验收数和当时提供的动作；持久化触发的提示刷新不能改写这份判断依据。若当时没有可见验收、现在已有开放验收，且返回的是当时允许的 `wait` 或 `dispatch`，在解析及冻结报告前缀校验通过后丢弃该动作，以 `loop-plus-main-decision-superseded` 记录并重新选步。此分支不确认报告、消息或验收，不派发，不增减协议失败计数。纯报告回合、原有开放验收窗口或不合法的响应不适用此分支。

`template --status accept` 保留 `fields` 字段说明，另外返回可编辑的 `fieldsDraft`，供模型填好后作为 `build` 的 `fields` 输入。草稿按冻结顺序预列 V1 检查或 V2 分级条件，以及已选专项；不预设 verdict、通过值、工作量和证据。返工、独立派发等按实际需要填写，不因提供草稿而改变宿主校验。

`build` 接受直接填写的字段或仅包一层的 `fields.decision`。重复填写的状态须匹配参数，验收回执和每行身份须匹配冻结批次及顺序。逐事件的 `checks` 和 `acceptancePlanResults` 支持以固定名称或专项 key 为键的对象，值须包含同一事件的完整证据。单事件可复用旧格式的顶层证据。按协议提交 `subtasks` 时，验收行引用和独立任务引用须与完整定义一一对应，生成器保留提交的派发顺序。

有等待返修时，主任务的 v1 context 增加 `waitingRepairs`，列出原 ID 与已扣除运行、排队、自动返修预留的可用名额。`dispatch` 或 `accept` 通过 `repairSubtaskIds` 选择其中的 ID，可以只派返修。验收轮次分别填写本批 verdict、此前等待返修的 ID 和新交付，三者中的派发共用额度。验收前的独立补派窗口仅接收新工作。宿主提交前复核最新状态，从原记录恢复工作范围及个人报告，继续兼容以完整 `subtasks` 对象选择返修的旧决策。

已有剩余需求时，生成器移除草稿中的空白 `noRemainingReason`，并省略 `blocked` 行的空引用数组。只引用同轮独立派发 ID 的需求标记为 `dispatch`，只引用本批通过项后续任务的需求标记为 `covered`。helper 可以据此对齐写反的标记，保留需求、理由、任务归属和引用顺序。`covered` 缺引用时一次列出相关行。

反复失败后本次复验通过可保留空分析草稿，本次仍失败则须填写完整分析。详细返工时决策正文分别传递操作步骤和分析，宿主读取时合成一次完整指导。

宿主为每次主调用创建私有临时目录，通过本轮模型提示的 `build --receipt-dir` 参数交给生成器。校验通过后，生成器原子写入完整决策，stdout 只返回含 `loopPlusDecisionRef` 的短 JSON。同轮可生成多个候选，最终回复选择其中一个。宿主核对本轮目录和正文摘要，沿用冻结批次解析与提交时的实时门禁，并把命中的回执消息还原为完整决策。调用结束时清理目录，重试使用新的目录。缺失、跨轮或内容不符的回执以 `format.DecisionReceiptUnavailable` 进入协议纠正。直接传完整 JSON 的工具和手写调用仍走原解析入口。

手写 JSON 提前关闭验收数组时，诊断优先保留第一个含有效协议状态的对象所报的字段错误。批次声明与验收行数不一致时指出 `accept.reviews`。

`deriveLoopPlusDecisionContract` 从本次 step 冻结的验收和报告 ID、调度视图、空槽、欠返工及消息前缀只读派生示例。`buildLoopPlusMainModelPrompt` 使用该投影选择 JSON 形状。解析器校验字段和归属，宿主在应用时复核当前批次、依赖、容量和预检结果，调度器持有实际队列和完成门禁。

- 开放验收批次时优先展示 `accept`。单事件使用 `reviewEventId`，多事件按冻结顺序使用 `reviewEventIds`，`reviews` 按相同顺序逐项保留真实结论。`accept.subtasks` 中每项恰好归属一个 `reviews[].subtaskIds` 或 `independentSubtaskIds`，后者适用于独立交付。失败或停止的结果不能标为通过。需返工时沿原逻辑 ID 创建新 attempt，待新结果复验。
- 只有宿主显式开放一次性验收前窗口且有空槽时才额外展示 `dispatch` 加 `nextStepPlan`。形状省略验收 ID、`reviews` 和 `controls`，附上本步报告 FIFO 回执。整份派发须在单次上限、空槽和轮次额度内，使用新逻辑 ID，无续接、无待确认依赖或交付冲突，并能全部立即启动。预检失败保留报告和批次。成功确认本步报告并保存续验计划，原批次及次序留待下轮，窗口用完即关闭。
- 仅报告回合只展示 `wait` 加精确的 `reportEventIds`。宿主按冻结的 FIFO 前缀确认这些报告，再恢复原验收。无开放验收时按空槽、可推进工作和可用控制目标展示适用的 `dispatch`、`wait`、`steer`，并保留用于真实阻塞或澄清的 `blocked`、`clarify`。迟到事件和报告留给后续回合。
- `completed` 示例仅在快照和本步确认足以清空剩余工作时出现。仍运行或排队、欠返工、未覆盖的验收或报告、未消费的用户消息均阻止完成。实际完成须通过宿主与调度器的最新全局门禁并持久化，包含本次对冻结事件与报告的精确确认。

## 协议失败后的自动续跑

普通 Loop+ 在同一冻结批次内等待主任务启动。准备阶段若任务存储明确返回 `identity-lock-present`，宿主异步退避并重新核对父任务文件、工作区、CLI、会话、归属和运行状态。交互、一次性和并行路径在打开运行记录前再次检查。等待可取消，累计退避约 10 秒。超时记录 `LOOP_PLUS_IDENTITY_BUSY`，已有运行可能发出时使用 `LOOP_PLUS_RUN_UNCONFIRMED` 并停止重发。存储持续占用时先在宿主保留暂停原因，定时检查在可写后按原文件、运行状态和版本提交暂停。期间用户停止或归属变化时尊重当前记录。

只有匹配本轮终态的助手文本进入决策解析。已确认的空串或纯空白使用 `format.EmptyResponse` 的原有纠正预算。准备提前结束、运行记录缺失、CLI 错误、最终正文无法确认和已确认的用户取消各走执行路径，保留冻结验收项和报告。运行故障记录于 `loop-plus-main-terminal`，`responseShape=execution_failed` 可配合受控原因码排查。

解析从代码块或解释文字提取候选对象，先按 JSON 解析，再兼容 JSONC 注释和有效值后的尾逗号。字段必须由模型明确提供，缺值和孤立逗号仍属格式损坏。宿主恢复使用三类受控诊断。

- `format` 使用 `format.<解析器错误码>`，可带候选对象中的行列，未知格式码回退到 `format.invalid_json`。
- `validation` 用于字段和跨字段归属。已定位的 `accept`、`dispatch` 子任务拒绝提供 `validation.subtasks.<校验码>` 及白名单路径，适用时含数组索引。解析器分类提示源自 `LOOP_PLUS_TASK_TYPES`，合法值为 `backend`、`frontend`、`general`。`general` 与写入或编码声明冲突时，解析器和续跑诊断只推荐 `backend`、`frontend` 或移除冲突声明；每个失败验收必须提供精炼 `repairGuidance`，由宿主自动沿原逻辑 ID 和兼容会话创建返工 attempt，并只交付该事件个人报告，不能由主模型选择免返工或创建 repair 子任务。同一逻辑子任务已有四次正式验收失败后，主任务每次后续验收都检查原始与补充要求、历次个人报告和实际产物；继续失败时必须说明需求差异、前次修复为何无效、具体修改和精确复验方法，诊断进入本事件个人报告。失败次数从当前 scheduler 快照中同一子任务已提交的 failed 验收推导，刷新恢复不重复计数，不跨子任务合并。需求已撤销时改用 `cancelled`。独立剩余工作归属 `independentSubtaskIds`，不限定为失败事件的后续项。旧记录缺省、`null`、空白分类仍兼容。无安全映射的校验原因回退到 `validation.invalid_decision`。
- `state` 用于与宿主事实冲突的分支，包括冻结批次不符、报告回执不符、窗口门禁、控制目标、依赖阻塞和欠返工。当前枚举示例为 `state.review_batch.mismatch`、`state.report_batch.mismatch`、`state.dispatch_window.preflight_failed`、`state.completion.repair_required`。

连续协议拒绝链不设自动请求次数上限；每次纠正均在原主任务会话内基于最新调度快照和受控诊断继续，拒绝计数仅用于观测，不作为暂停条件。

自动续跑留在串行 consumer，不走可提升 pending 的显式继续入口，不自动确认验收或消费报告及待处理消息。当前 consumer 对下一请求再次调用 `planStep`；已有验收批次仍有效时沿用其冻结前缀，但不保证复用上一 `MainStep` 或保留一次性派发窗口，窗口按新 step 的宿主标志判断。新请求按允许形状附加受控原因码、适用字段路径或位置及修正提示，不回灌原始回复或自由文本拒绝理由。协议拒绝不设自动续跑次数上限；部分接受保留已提交验收、回执及已接受任务，若后续应用分支仍拒绝，也不会回滚此前已提交的结果。完整接受清除协议失败状态。

协议拒绝不会仅因重复次数进入 `needs-review`；consumer 按最新调度快照继续请求纠正，保留未确认结果、冻结前缀和已保留的调度预留，不宣告完成，也不等同于用户停止。权威任务状态无法确认时仍执行 fail-closed，不提交验收或派发；显式停止、已确认 runner 取消、运行时释放或任务完成后不再发起自动协议续跑。停止后旧调用迟到的回复不作为新拒绝，确认 runner 取消时消费者停止父任务，不把取消当成空回复再解析。冻结验收、真实结论、报告 FIFO、失败返工、权限和完成门禁持续适用。

- `loop-plus-protocol-miss`：`taskId`、`held`、`protocolFailureCount`、`rejectionKind`、白名单 `reasonCode`、可选白名单 `fieldPath`、`dispatchWindow`、`attemptState`（`first` 或 `retry`）。`dispatchWindow` 取自本次 step 的宿主 `allowDispatchBeforeReview`，不是是否存在验收项。
- `loop-plus-protocol-recovery`：`taskId`、`protocolFailureCount`、`attemptState`（`first`、`retry` 或 `explicit_resume`）、`result`（`continuation_requested`、`recovered` 或 `manual_resume`）。不再记录自动重试上限；`continuation_requested` 不是启动确认，`recovered` 不是父任务完成。历史日志中的旧字段仍可能存在。
- 两类日志均不记录候选行列、prompt、模型回复、自由文本拒绝理由、凭据或本地路径。灰度和效果指标仍待验证；当前描述的是源码候选，不是发布结论。

实现入口为 `src/loopPlusDecision.ts`、`src/loopPlusDecisionContract.ts`、`src/loopPlusProtocolDiagnostics.ts`、`src/loopPlusProtocolRepair.ts`、`src/extensionHost/loopPlusPromptBuilders.ts`、`src/extensionHost/loopPlusOrchestration.ts`、`src/extensionHost/loopPlusDecisionStrategies.ts`。前置定向检查、剩余源码差异和 macOS 验证状态见[在途计划](../exec-plans/active/2026-11-25-bugfix-loop-plus-decision-json-diagnostics.md)。

## 派发碰撞分类与脱敏摘要

`dispatch` 对每个候选按下列顺序分类，命中即停止：

1. 无法解析，或该逻辑 ID 仍欠返工且 `requiresAcceptance` 显式为 false：`invalid_spec`。
2. `attemptId` 已在 `seenAttempts`，或本批已接受的候选使用了同一 `attemptId`：`duplicate_attempt`。
3. 本批已经占用该逻辑 ID：`duplicate_subtask`。
4. `seenAttempts` 中该逻辑 ID 的 disposition 不是 `reviewed`、`reported` 或 `closed`：`active_subtask`。这项拒绝仍占用本批逻辑 ID。
5. 父任务已停止：`parent_stopped`。不占用逻辑 ID。
6. 父任务已完成：`completed`。不占用逻辑 ID。

未结清旧活动上的第一个有效候选保持 `active_subtask`，同批随后的相同逻辑 ID 为 `duplicate_subtask`。先被接受的候选同样占用该 ID。`parent_stopped` 与 `completed` 下，同批相同 ID 仍各自得到原原因。通过以上检查的候选才进入依赖图校验。图失败时的 `invalid_dependencies`、部分接受，以及已接受 attempt 不得重放，保持原合同。决策解析仍会用 `DuplicateSubtaskId` 拒绝同一决策里的重复 ID；调度器分类覆盖直接派发和绕过该解析的调用。

宿主对这批 scheduler 拒绝写两条持久诊断：

- `loop-plus-dispatch-rejected` 只保留 `rejectedCount` 和白名单 `reasonCounts`。已知原因是 `invalid_spec`、`duplicate_attempt`、`active_subtask`、`duplicate_subtask`、`parent_stopped`、`completed`、`invalid_dependencies`，其余记为 `other`。只写入正整数计数。
- `loop-plus-protocol-rejection` 在原因码规范化为 `state.dispatch.rejected` 时，可以带 `decisionStatus`（只接受 `dispatch` 或 `accept`）和 `collisionCounts`。`collisionCounts` 只保留 `active_subtask` 与 `duplicate_subtask` 的 0 到 99 整数；没有碰撞计数时省略该字段。

同一次拒绝的继续提示，在原因码为 `state.dispatch.rejected` 时追加固定句：`受控来源：dispatch|accept|unknown。碰撞计数：active_subtask=N，duplicate_subtask=M。` 没有决策状态时来源写成 `unknown`。这两条持久摘要和这句提示不复制 subtaskId、attemptId、任务 ID、prompt、写入路径或自由文本 detail。`loop-plus-dispatched` 仍记录被拒绝项的 subtaskId、attemptId 和 reason，不属于上述脱敏摘要。

## CLI 输出与会话能力

阶段 3 已接通的是既有独立传输和 Loop+ 文本兼容路径。各 CLI 仍按自己的适配器构造参数、保持会话并提取助手正文，再将正文送入同一决策解析器。下表概括仓库已接线的能力，原生参数及上下文来源见 [CLI 接入参考](../references/cli-runtime-reference.md)及 `src/cli/cliRunArgStrategies.ts`、`src/extensionHost/interactiveLaunchStrategy.ts`、`src/contextCompactionRunner.ts`。

| CLI | 参数、会话与输出传输 | 压缩及上下文 |
| --- | --- | --- |
| Codex | app-server 通过 stdio NDJSON 传递 thread/turn 事件，原生 `thread/start`、`thread/resume` 复用 thread，保留独立 one-shot 参数。 | 原生 thread 压缩和按 Tab 展示主线程 `last` 用量。 |
| Claude | Agent SDK 流事件及原 session 续接，保留一次性命令、模型和权限参数。 | SDK `/compact` 与明确不支持时的兼容回退，展示最近主请求用量。 |
| OpenCode | one-shot `run --auto` 默认使用 `--format json`，原生 `--session` 续接，JSONL 事件与最终正文分别处理。 | 同会话压缩入口及最新主步骤用量，未知窗口保留未知，缺少可信压缩后测量时等下一主回合。 |
| Grok | ACP stdio，`session/load` 取决于能力广告及匹配的 session/cwd。 | 在原会话执行 `/compact`，读取原生状态通知的用量。 |
| DeepSeek Harness | DSH ACP 启动、模式参数及会话恢复按自身契约处理。 | 读取 adapter 用量及其窗口来源，原生压缩入口保持关闭。 |
| Kimi Code | ACP 参数、配置选模及原生会话加载按自身契约处理。 | 有命令能力时走原生压缩工作流，按会话处理异步 `usage_update` 和配置窗口。 |
| ZCode | 自有 app-server 参数及 `session/create`、`session/resume`、`session/subscribe`，输出消费原生会话事件。 | `session/compact` 及原生用量快照。 |
| Gemini | one-shot `--output-format stream-json` 消费传输事件。 | 未接入统一原生压缩策略，Loop+ 会话能力和用量展示按现有路由，暂无本次逐项验证。 |

NDJSON、JSONL、SDK 流及 ACP/RPC 事件是 CLI 传输能力。阶段 3 的原生模型决策 schema 尚未接入。每个适配器仍待核实 schema 支持、调用形态、版本门槛、流式结果及错误语义。能力未知时沿用当前文本提示、对象提取、JSONC 兼容及一次续跑，宿主统一复核调度门禁。

## 全局阻塞复核与暂停留证

Loop+ 主任务负责选择实现方法。交付要求明确时，主任务自行选择授权范围内可逆、可验证的路径，执行或派发并核验结果。例如旧预览缺少历史回执时，先核对要求是否确实依赖该回执。允许本地重建时，可用仓库模板重新生成指定预览，保留其他产物，按原标准验收。生产发布等外部操作仍须具备相应权限。

每个无进展阶段首次提出全局 `blocked` 时，宿主持久化 `loopPlusBlockReview` 并发起一次剩余工作复核。主任务逐项对照原始需求、最新补充与适用的项目规则，检查独立交付、替代实现、部分修复和在途工作。旧计划、子任务自行提出的条件、澄清超时或某次尝试失败，均需回到目标核对。宿主依据实际事件调度，业务阻塞没有累计决策或子任务失败次数门槛。

可恢复的 `blocker.recoveryOptions` 最多三项，每项含方案、操作和验证方式。宿主把它们保存在本次复核中，交还主任务选择或派发，验证后才能宣告恢复。若首次在复核回复中提出方案，额外给一次执行决策机会。重复提议而未执行进入有上限的协议纠正。如所有方案都不可行，最终诊断应在 `attempts` 中记录尝试结果或不能尝试的依据，并省略可执行选项。模型建议没有用户授权效力。

只有用户才能决定的范围或真实外部授权才使用 `clarify`。主模型作答期间到达的新消息先交给它重读，再判断是否仍须弹表。普通澄清超时只记录无人作答，并让主任务按既有权限继续。表单次数用尽时，主任务仍有机会按已有信息继续调度，或提供有依据的业务阻塞。用户明确拒绝按原入口暂停。

落地暂停前，宿主先提升可运行的排队工作。存在能继续运行的 attempt 时保持 `running` 并等待事件。若仍有可验收的批次，下一次五分钟巡检可再次唤醒主任务处理原批次。冻结的验收编号及顺序保持不变。后到的免验收报告先交接，后到的验收事件或补充消息使旧的阻塞结论重新决策。已见消息和报告仅按本次前缀确认，验收事件始终须正式提交。复核状态可恢复，真实用户补充、派发、验收或显式继续会重新开放判断。

最终 `blocked` 必须带完整的结构化诊断。Loop+ 的 `constraintSource` 说明哪条真实需求、项目规则、权限拒绝或技术事实仍限制交付。`affectedRequirements`、`evidence` 和 `attempts` 分别列出受影响要求、证据与实际尝试。`recoverable` 需要含责任方、动作和验证方法的 `nextSteps` 及 `resumeCondition`，`impossible` 需要说明可行替代或没有替代的依据。缺字段时按最新协议诊断继续纠正，不设累计尝试上限。旧任务继续可读。宿主校验结构，主模型按项目来源和执行结果判断证据。

业务暂停进入 `needs-review`。生成的中文摘要先说具体卡点，再列依据、受影响要求和恢复条件。“继续前需要解决的事项”只显示必须由谁做什么。按当前要求无法完成时显示可行替代。主聊天、主任务沟通文件与群聊复用同一说明，暂停记录按任务 ID、更新时间和原因去重。主模型调用失败和协议纠正耗尽各自显示实际原因。

只有必须由 Loop+ 管理员执行授权或管理操作、且主任务无法在现有权限内安全推进时，事件驱动 `blocked` 才可使用 `blocker.kind=admin_required`；诊断必须引用限制依据、管理员动作和恢复条件，不能同时给出可自行执行的恢复选项。宿主在同次暂停提交 `loopPlusBlockerKind=admin_required`，该标记跨冷重载保留，并使 `isLoopPlusWakeEnabled` 拒绝五分钟巡检、主调用自动恢复和隐式续跑。巡检仍可保存已有子任务的确定结果或对账失联 attempt，但不得调用主模型。群聊“继续执行”与“补充需求”均主动请求恢复；后者先持久化消息队列，不因入队而解除标记。原主会话多行输入框执行时校验工作区、CLI、主会话和任务绑定，作为显式恢复附带消息提交，无需继续关键词。只有恢复提交成功才清除标记并启动主任务。宿主无法确认主调用终态的 `LOOP_PLUS_RUN_UNCONFIRMED` 也由系统归为此类，避免巡检盲目重发。经典 Loop 和普通可恢复阻塞不受此门禁影响。

### 子任务执行错误上报

当前调用的终态为 `error` 时，使用实际抛出的错误消息和可用错误码，或该次运行的 `TaskRunRecord.failureDetail`。不取助手输出、旧轮次或其它 attempt 充当诊断；无诊断时明确说明。宿主在错误转交主模型和落盘前遮蔽可识别的凭证、限制消息长度，不追加堆栈或完整运行日志。

Loop+ 通过现有失败验收事件及 attempt 沟通文件上报；即使主任务已确认失败，本逻辑子任务的最新 attempt 仍失败且未关闭或取消验收时，后续决策仍可读取诊断。新一轮冻结的事件范围不变。最终 `blocked` 暂停摘要附上宿主观察到的相关原始错误，主模型仍负责判断受影响的要求、可独立推进的工作和恢复条件。新 attempt 替代、成功、主动停止或取消不伪造失败；执行清理、容量和最终完成门禁不变。经典 Loop 的失败留证见[崩溃恢复](loop-crash-recovery.md#经典-loop)。

## 完成提示分层

运行时把任务记录传给单次调用结束文案构建器：Loop+ 主任务显示“本轮调度已结束”，有本轮最终助手回复的子任务显示“等待主任务验收”，无最终回复的子任务显示“任务中断，等待主任务重新派发。”，普通对话与经典 Loop 保持原文案。父任务只有完成状态成功持久化后才显示“全部任务已完成”并触发既有完成提醒；子任务通过或主模型单次调用返回不代替整体目标完成。

## 主任务按需续跑计划

Loop+ 主模型可在 `dispatch`、`steer`、`accept` 或 `wait` 决策中自愿返回 `nextStepPlan`，仅包含非空 `objective` 和可选的 `acceptanceCriteria`（非空文本数组，空数组等同省略）。主模型自行判断是否值得把后续工作留给下一次主任务决策；计划不复制当前调度快照或已完成工作，也不新增子任务。

首次领取新验收批次时，主任务先获得一次有限的派发优先机会：判断是否存在不依赖任何未验收结果、与冻结批次交付无写入冲突、并能在当前并发槽及轮次额度内立即启动的独立工作。有则先用 `dispatch + nextStepPlan` 派发，宿主持久化计划并立即以同一冻结批次续跑验收；没有则本轮直接验收，不空跑额外请求。依赖失败结论的修复及其它必须依据验收结果决定的工作留到验收决策或之后。预检无法证明所有提案都立即启动时，整份验收前派发不产生副作用并回到原冻结批次验收；已有冻结批次的重试不再开放此机会。该选序不改变子任务自身 `requiresAcceptance`、派发/验收协议或完成门禁。

宿主只在整份继续型决策通过校验并应用后，才将计划持久化到父任务记录；下一次主模型提示读取该计划，并仍以根需求、补充需求、最新任务记录、冻结验收/报告/消息前缀和 scheduler 状态为准。有效决策可省略计划以消费旧计划，也可直接替换；协议无效、协议续跑、`clarify`、非终态暂停和宿主重建保留待执行计划。模型确认 `blocked`、成功完成父任务或用户停止时清除计划。

计划只是压缩后续主任务决策上下文的提示，不确认验收、不代表完成、不触发派发，也不能覆盖验收顺序、报告/消息确认、依赖、并发、停止、轮次预算或最终完成门禁。`clarify`、`blocked`、`completed` 不允许携带新计划；现有事件驱动循环负责后续调用，不建立额外队列或调度状态机。

## 角色模型与子任务模式

前端历史快照若已保存独立模型或档案、但省略 `cli`，沿用该任务主 CLI；前端独立档案优先，仅同 CLI 且未保存独立档案时使用 `originProfile.configId`。这只恢复执行器身份，不替换前端模型，也不从当前激活配置猜测历史配置。仅有思考档、空白路由、非法 CLI 或跨 CLI 缺档案仍拒绝派发。运行时绑定主模型提示时，同 CLI 的前端、全栈命名角色也保留 CLI 身份，避免再次丢失。

角色路由的 CLI 身份与主 CLI 相同也必须写入全栈、前端请求快照，不能只在跨 CLI 时携带。模型快照取下拉实际显示值：独立角色模型存在时优先使用，未设置时取已有子模型；显式空字符串仍表示 CLI 默认，不等同于未设置。继续时改用当前配置也应用相同规则，尚未保存命名角色 CLI 时跟随主 CLI 并写入完整快照；保持原配置不迁移或猜测历史遗漏的模型。经典 Loop 同样不以是否跨 CLI 决定是否应用已解析的子模型及思考力度。

参数隔离覆盖 Codex、Claude、OpenCode、Grok、DSH、Kimi Code、ZCode，不做 Codex 特判。支持模型选择的 CLI 发送主子角色模型与思考档快照；Claude 按自身能力使用默认模型并保留子角色思考档。OpenCode 子任务模型在启动前水合配置时不得被主模型覆盖，显式角色思考档传入实际运行 variant；未指定时保留该配置、模型、角色自己的 variant。OpenCode 的 xhigh/max/ultra、DSH 的 medium 和 ZCode 原生档位不被通用归一化降档；既有子任务思考上限仍有效。OpenCode、Claude 布局的命名角色下拉同样绑定模型/思考修改事件。

Loop+ 用单一字段 `loopSubtaskMode` 表示 `fullstack` 或 `split`。新任务和输入区缺省 `fullstack`。全栈勾选时只展示并启用「子-全栈」，backend、frontend 和未归类编码都用这一套 CLI、configId、模型和思考力度。取消勾选才展示「子-后端」「子-前端」：frontend 走前端子模型，backend 和其它编码走后端子模型。主模型默认自行完成拆分、仓库推理和普通只读思考；只有规模大、至少能拆成两个相互独立且各自需要充分调查的分析方向，并且并行能显著缩短耗时或扩大覆盖时，才一次派发多个主模型 `general` 子任务。小/中型思考或单一分析方向不派 `general`。需要委派的非简单编码/写入任务（包括代码、测试、文档、配置和脚本）优先按互不冲突且可分别验收的交付边界一次拆成多个子任务并行；存在共享文件或强依赖时保持单任务，不为增加数量而拆分。`general` 读取主 CLI、主档案、`modelRouting.main` 和 `originProfile.mainThinkingMode`，不能携带 `writeFiles` 或 `codingDelivery`。纯回答/只读请求若不需要独立证据或并行分析，主模型直接 `completed`，不创建子任务。

三套配置分别落在 `loopSubtask*`、`loopSubtaskFrontend*`、`loopSubtaskFullstack*`，以及 `modelRouting.subtask` / `subtaskFrontend` / `subtaskFullstack`。切换模式只改变显隐和路由，不互相覆盖。全栈角色第一次缺失时从原子模型完整配置初始化一次，并用 `loopFullstackRoleSeededByConfigId` 记住，避免来回切换重拷贝。空模型字符串表示用户选择 CLI 默认模型，与整组配置缺失区分。

模式和三套配置随发送、排队、`PromptRunInput`、根任务记录和续跑保存。已运行任务绑定创建时的快照。原配置续跑保留原模式和各组配置；当前配置续跑改用当前模式。没有模式、也没有独立前端子路由的旧任务按 fullstack 沿用原子模型，执行不变。已经保存前后端独立配置但没有模式的记录按 split 恢复。未知非空模式或分类拒绝，不猜测。子配置不可用时失败，不回退主模型编码。用户可以把子角色设成与主角色相同的模型名。

群聊续接弹窗分别使用原任务模式和当前配置模式生成模型摘要：split 展示主模型、子-后端、子-前端，fullstack 展示主模型、子-全栈；隐藏角色不进入摘要。原任务模式从任务记录携带，旧任务通过 `resolveStoredLoopSubtaskMode` 沿用同一兼容规则，只有未记录模式且无全栈路由的旧全栈任务才展示原子模型作为全栈模型。当前配置预览完整传递模式、全栈 CLI 及独立角色模型读取回调，与确认续跑时的 `resolveCurrentLoopModelPair` 输入保持一致。经典 Loop 继续使用原有主/子模型摘要。

主模型提示注入当前模式、可用角色和编码约束。fullstack 不再要求为了选模型把所有编码拆成前后端。提示词不是只读沙箱。经典 Loop、普通聊天和 OpenCode `small_model` 不读这个开关。

## 验收方案快照

实现子任务的自测和报告是主任务验收的证据来源，不替代主任务对交付物的独立审查。主任务仍按冻结验收批次和既定验收方案检查代码、差异、需求覆盖及关联；仅补充尚未覆盖、失败或后续改动已使其失效的验证。报告应列明验证范围、实际命令或操作、结果、未测试/未覆盖项及验证后改动；有效且仍适用的结果可以复用，不因本地自测通过而跳过验收、事件确认或完成门禁。

新建 Loop+ 根任务时，Webview 在 `sendPrompt` 前弹出“主模型验收方案”弹窗，把用户确认的复选项和“其它”审查内容作为 `loopPlusAcceptancePlan` 快照随请求提交。宿主只在该请求属于 `loop_plus` 且不是续跑/恢复/补充需求时接受该字段，归一化后连同 `loopTaskId` 一起写入 `LoopTaskRecord.loopPlusAcceptancePlan`；空基线快照不落盘，读不到附加快照的旧任务按固定清单处理。

- 两个入口共用 `src/webview/acceptancePlanDialog.ts` 的 `renderAcceptancePlanDialogs`：新建根任务的发送前弹窗和 Loop+ 群聊顶部「验收方案」。固定基线之后的附加项依次为「代码可维护性审查」「性能审查」「用户体验审查」「安全审查」「其它」，内置默认和新增方案均不勾选。勾选「其它」才在该项后显示输入框；输入去除首尾空白后不能为空，否则内联报错并阻止保存与确认。取消勾选后隐藏输入，不计入审查。

- 方案下拉第一项是「新增方案」（未保存草稿），其后始终是内置「默认方案」和已保存方案。每次打开使用当前项目最近一次有效选择，明确选回内置默认也会记忆；未保存的新建草稿不覆盖最近选择，无效或已删除选择回退内置默认。方案名称输入框不显示标签，占位文字是「方案名称」：内置默认显示「默认方案」且只读、保存按钮禁用；新增方案预填「新建方案」，自定义方案可以改名和保存。勾选「其它」后的文本域也不显示标签，占位文字是「审查内容」。自定义方案保存时若名称已存在则覆盖那一条，不再新增第二条；「系统默认」和「默认方案」均为保留名称。旧版已保存的「默认方案」在读入时自动改名为「新建方案」，重名时使用「新建方案（2）」等后缀；保留稳定 ID、检查项、其它文本、时间戳及选中关系，后续工作区设置写入会持久化迁移结果，不改既有任务快照。已保存方案可删除，删除前弹出确认；内置方案没有删除按钮。下拉、「保存」和「删除」始终同一行，窄屏时下拉收缩，按钮不换行。

- 快照与模板解耦：弹窗里的方案是可复用模板，任务记录里的是确认时刻的副本。之后修改或删除模板不改变已启动任务；续跑、恢复、补充需求直接读任务记录里的快照。
- 提示注入：`initial` / `review` / `closeout` / `continue` / `user` 五类主模型提示共用同一份快照，只在固定验收清单之后追加已勾选审查项与有效“其它”文本，要求逐项给出证据或显式“不适用”。固定六项、既有完成门禁、调度协议和“主模型不得自行实现或修复被派发工作”的约束不变。
- 附加审查：`src/loopPlusAcceptancePlan.ts` 定义审查要求与结果标签，`src/extensionHost/loopPlusPromptBuilders.ts` 复用同一快照。勾选「用户体验审查」时，默认依据实际证据核对视觉与术语一致性、信息层级、操作是否符合预期及其反馈、空白/加载/禁用/失败等边界状态与恢复、键盘操作与焦点、窄屏可读性以及专业且可执行的文案。仅在用户原始或补充请求中有明确要求、适用于当前交付且与默认体验约定冲突时，才在冲突维度以该要求为准，并说明例外及原因；不得从无关说明、子任务报告或模糊偏好推定授权。例如明确要求页面风格独特时，不因视觉差异本身判失败，而是按实际证据判断是否实现指定风格；键盘操作、反馈、错误恢复、窄屏可读性等其余适用维度仍须审查。选中时仍须给出有证据的审查结论或说明不适用的原因，并说明未覆盖项及原因；不把例外或缺少证据当成已验证。工作区方案、旧任务快照和 `acceptancePlanResults[].key` 继续使用 `ui_aesthetics`；旧快照无需迁移，新反馈显示「用户体验审查」，既有历史反馈不改写。安全审查只做防御性代码审查，不复现漏洞、不制作 PoC、不开展侵入式扫描。
- 简短验收反馈：每个冻结子任务 attempt 单独生成一条「验收结果」反馈和一张表。表格合并三组基础检查与全部已选附加检查，避免批量报告无法按成员拆分；表外注明本成员的验收原因以及失败时的修改建议和复验方式。群聊逐事件追加并保留事件定位；同批报告互不共享。历史验收记录保留原文。「其它」仅展示本次结论和原因，不重复长篇审查要求。
- 完成门禁：正常 `completed` 要求所有已选 `acceptancePlanResults[].passed` 为 true；任一附加项失败即拒绝并反馈具体原因。`accept` 仍允许失败，保留证据并进入修复；未选附加项和已授权 directCompletion 的既有边界不变。

- 反馈协议：`accept.reviews[i].reason` 解释该事件结果；该行的 `checks[].detail` 和 `acceptancePlanResults[].reason` 分别解释基础及已选附加检查。失败行还必须有 `repairGuidance`，供宿主自动续接同 ID 子任务会话。原因与 detail 保留完整文本，不限字数；仍拒绝缺失或空白的必填依据、缺少默认项或未覆盖所选附加项的决策。附加结果按 `key` 匹配，数组顺序不限，未选项忽略；不能编造通过证据。无效决策走协议失败自动续跑，不生成兜底评价或部分气泡；未发生验收时不写气泡。通用解析入口仍兼容旧数据，严格校验由 Loop+ 运行时启用。
- 固定基线不可关闭：归一化时强制包含基线项，前端布尔值、旧版数据或可选配置都无法移除。
- 模板持久化：方案与当前选中项存工作区设置（`loopPlusAcceptancePlans` / `loopPlusAcceptancePlanSelection`），系统默认是内置只读项，不写入存储。只改模板不会改写已启动任务。
- 在普通 Loop+ 群聊点「保存到当前任务」，宿主将勾选项和「其它」文本写入该任务的 `loopPlusAcceptancePlan`。点「保存模板并应用」先保存工作区模板，再将保存结果应用到当前任务。任务写入失败时弹窗保留草稿，并说明模板是否已保存。重开时读取任务快照，增量刷新只同步已生效的快照，正在编辑的草稿保留。
- 方案有变化时，正在进行的复核或收尾按新快照重新提问。父任务和运行中的子任务继续执行，复核沿用原批次，期间新到的结果留在队列。复核或收尾意外中断后，自动续跑仍校验原会话和发送资格，并使用最新方案。重复保存相同方案会沿用当前轮次。用户主动停止父任务时，调度器以停止操作为准。清空所有附加项会恢复固定基线。主任务完成后隐藏「验收方案」按钮。

## 事实来源与验证

验收反馈以本轮确认事件为边界：`accept` 后的主任务收尾没有新确认事件时只总结、不生成验收表格，没有派发子任务的直接完成同样只总结。冻结事件必须先经 `accept` 逐项确认并生成个人表格；`completed` 不能跳过该步骤。修复的新 attempt 按新 eventId 生成新报告，不被历史确认抑制。展示依据当前决策的确认事件 ID，恢复后同样适用，不依赖内存去重标记；不改写用户已有 transcript，不删除历史气泡；符合简单直办条件且无开放工作或附加审查的收尾，可使用下述 directCompletion 精简协议，其它收尾检查不变。

- 实现：`src/loopPlusScheduler.ts`、`src/extensionHost/loopPlusOrchestration.ts`、`src/loopPlusSubtaskMode.ts`、`src/subtaskCliRoute.ts`、`src/loopPlusAcceptancePlan.ts`、`src/extensionHost/loopPlusAcceptancePlanHost.ts`、`src/webview/viewContentScript/acceptancePlan.ts`
- 回归：`src/test/loop/loopPlusScheduler.test.ts`、`src/test/extensionHost/loopPlusOrchestration.test.ts`、`src/test/core/loopPlusAcceptancePlan.test.ts`、`src/test/extensionHost/loopPlusAcceptancePlanHost.test.ts`、`src/test/webview/loopPlusAcceptancePlanDialog.test.ts`
- 验证：`npm run build`；`node --test dist/test/loop/loopPlusScheduler.test.js dist/test/extensionHost/loopPlusOrchestration.test.js dist/test/core/loopPlusAcceptancePlan.test.js dist/test/extensionHost/loopPlusAcceptancePlanHost.test.js dist/test/extensionHost/loopPlusPromptBuilders.test.js dist/test/webview/loopPlusAcceptancePlanDialog.test.js dist/test/loop/loopTaskStore.test.js dist/test/core/workspaceSettingsStore.test.js`

## 累计子任务派发

经典 Loop 与 Loop+ 不设父任务级累计子任务派发或重派上限。历史全局设置 `loopPlusSubtaskMaxRounds`、任务记录中的同名字段及旧累计计数均不参与调度；历史值即使达到原上限，也不会阻止后续派发。Loop+ 快照 `seenAttempts` 继续用于调度、验收与恢复，不再作为额度判断。单次派发数量和并发容量仍受当前 `loopPlusDecisionSubtaskMax` 限制；依赖、文件冲突、验收顺序和失败保护保持不变。


### 需求变更：撤销验收与关闭子任务

主任务在用户取消或调整需求、本次交付不再需要时，可对当前冻结批次逐项返回 `reviews[].acceptance="cancelled"`，`reason` 必须非空，保留完整原因。宿主依照原 eventId 顺序提交整批，移除相应待验收事件，在 `seenAttempts` 保存 `acceptance=cancelled` 与 `acceptanceReason`；不撤回既有已验收结论，不将撤销记录为通过或失败。允许混合 passed/failed/cancelled；尚需验收的项继续提供六项默认检查和已选附加审查。全批撤销时无需 `acceptance` / `acceptancePlanResults`，也不生成虚构检查结果。群聊显示「验收已撤销」及原因，保留定位反馈与恢复能力。

撤销仅结算本次待验收交付，不满足依赖执行成功条件；后继继续阻塞并报告 closed 原因。主任务须按最新需求显式调整 pending 依赖、重派原 ID 或关闭已无必要的后继，不自动放行或级联取消。剩余交付和最终父任务完成继续遵守原门禁，晚到事件及消息保留给后续决策。

运行中、排队中及人工中断的开放子任务继续用 `controls:[{id,action:"close",reason}]` 直接关闭。`reason` 可选以兼容旧协议；提供时须非空，不限字数，保存到子任务摘要和群聊关闭说明。宿主先持久化 closed 状态，再中断实际调用并关闭旧标签；不产生验收事件，迟到结果不能重开任务。群聊将其显示为「已关闭」。交付已结束并在验收队列中的任务使用 cancelled，不能用 close 绕过冻结批次。
