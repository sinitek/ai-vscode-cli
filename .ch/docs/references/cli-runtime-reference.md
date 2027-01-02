# CLI 接入参考

本文档替代原 `docs/cli-reference.md` 的详细说明，聚焦**当前仓库已经落地的 CLI 接入行为**。如果 CLI 官方版本发生变化，仍以各自 `--help` 和官方文档为准。

## Codex 活动回合不中断追加

普通 Codex Vibe 对话使用现有 runner 的 `turn/steer`，参数为 `{ threadId, expectedTurnId, input }`，`input` 复用文本及 `localImage` 的原生构造；回包必须给出相同 `turnId`。与 `turn/start` 的完整操作队列不同，steer 直接写入当前活动连接；发送前核对该连接的活动 owner、已加载 thread、runner generation 和活动回合。它不再获取一份 thread lease，不另起 CLI、不恢复会话，也不改变当前模型与配置。

Webview 的 `appendPrompt` 请求携带 Tab、session 和当前运行 `startedAt`，宿主在上下文/图片准备前后均核对同一运行、appender 和 `appendPromptReady`。普通 Vibe 使用原冲突弹窗；Loop 群聊通过下面的运行端口投递，不走普通弹窗的消息持久化。工作区模式不是活动请求身份的事实来源。runner 从 `turn/started` 或 `turn/start` 回包确认活动 turn 后，通过 `onTurnStarted` 将当前 attempt 标为就绪；宿主发布携带 `tabId`、`startedAt`、`available` 的 `promptAppendAvailability`。Webview 默认不可追加，只接受同一运行的可用状态；宿主用 attempt token 隔离旧策略回调，旧 appender 即使仍被调用方持有也不能向新 attempt 发送。准备、自动重试等待、最终答复、停止及终态撤销就绪状态。压缩、专属 owned execution 和前一条追加仍在发送时拒绝；服务器拒绝只反馈该追加，不终止原执行。15 秒没有确认时移除本次请求等待并提示结果未确认，不自动重发或降级。回执返回后再次核对原 operation、thread、connection 和 generation；原回合已结束、停止或归属变化时提示核对原会话，迟到回执不重置新回合 observer 或保存到新运行。

成功确认后保存独立用户消息和执行快照，最终答复判断以最新追加用户消息为锚点；等待追加回执时，原有最终答复兜底定时器不触发停止。`codex queue --thread <THREAD> --message <TEXT>` 是 0.174.0 帮助中另外提供的 CLI 队列命令，本功能没有调用它，也不依赖它连接 daemon 的行为。2026-12-08 在隔离 CODEX_HOME / 临时工作区用真实 Codex 0.174.0 验证 `turn/steer`：工具等待期间追加，工具 exit 0，同一回合 `completed`，最终回复包含追加标识。

排查追加停滞时，通用日志中的 `prompt-append-diagnostic` 以 requestId、tabId、sessionId 和 turnId 关联界面提交与回执、宿主准备、原生发送和确认、消息保存及最终结果。原生确认后若回合仍在执行，满 30 秒记录一条等待快照，包含已收到的事件数、最近事件类型及空闲时长；结束或停止时记录收口快照。这些诊断在关闭调试日志时也写入，不包含提示词、图片路径或服务器错误正文；`waiting` 本身不判断回合已经卡住。旧版日志没有上述记录，无法据此重建当时的原生回执及后续事件。

定向回归：构建后运行 `node --test dist/test/extensionHost/promptAppend.test.js dist/test/extensionHost/promptInteractiveRuntime.test.js dist/test/interactive/codexRunnerLifecycle.test.js dist/test/webview/promptQueuePolicy.test.js`。原有普通发送和队列回归沿用 session、Loop prompt queue 和 Webview runtime 测试。

### 原经典 Loop / Loop+ 主回合端口

经典 Loop 主任务首轮及报告唤醒后的补派先盘点已就绪的独立工作。可并行事项不冲突且有足够候选时，尽量填满当前任务额度减去运行中、待启动及其它占用名额后的空闲容量；遗漏容量须说明对应的依赖、写入、续接或资源冲突。模型 helper 样例不表示推荐派发数量。经典 Loop 的持久状态在 runner 登记前为 `pending`，冲突队列由前置执行组生成依赖展示，前置完成后自动推进后继。实际状态读取、额度解析、文件冲突准入和错峰启动仍由宿主 classicDispatchCapacity 等既有路径执行。实现提示在 media/prompt-rules/loop/main.md、loop/dispatch.md 和 src/extensionHost/loopOrchestration.ts。

经典 Loop 与 Loop+ 的主任务提示及群聊都可读取本宿主当前运行的子任务 Tab 清单，清单按 task、subtask 和 attempt 身份匹配，供主任务判断真实运行成员。共享十分钟巡检按同一身份核对持久 attempt 与活动 Tab。经典 Loop 已启动 attempt 在确认没有匹配执行 Tab、活动执行句柄、启动或收尾预留及完成回执，并重读任务确认版本未变后转为 `blocked`，通过可重试的持久通知请原主任务核对报告和产物，必要时沿原逻辑 ID 续跑；脱离活动批次且从未启动的派发项恢复为 `pending` 并唤醒原主任务重新评估依赖和派发。仍在真实冲突队列中的子任务保持 `pending` 和依赖展示，前置完成后由原批次自动启动。Loop+ 查询同一份匹配当前运行 Tab 的子任务及 attempt，并沿用自身恢复协议。

`InteractiveTabRun.appendPrompt(input: PromptRunInput, messageId: string): Promise<void>` 与 `appendPromptReady` 沿用现有运行对象及 `runId / tabId / sessionId / loopTaskId / taskRole`。仅 Codex 普通 Vibe，或明确 `taskRole=main`、非空 `loopTaskId` 的普通主决策运行登记。Loop 提问（含 `registerQuestionRun`）、子任务及 reviewer 的 `loopSubtaskId / loopAttemptId`、department、压缩与缺少安全任务归属的执行不登记；不放宽 runner 的 `ownedMode` 守卫。原线程首次运行可能在策略准备后才提交，端口在实际 `registerRun` 后安装，并等待原生 turn ID 确认才就绪。

Loop 调用方必须核对目标运行与任务归属；Promise 只在该原生回合确认接收时成功。需求、沟通、历史及 scheduler 由群聊／编排负责，host 不额外保存 Vibe 用户气泡，也不重置原主决策的用户锚点与 JSON 最终交接。失败、停止、换绑或结果未知由 owner 沿原流程处理，runner 不自动重发。普通 Vibe 成功仍保存一次独立用户消息及原执行模型／配置快照。

2026-12-08 以本机 Codex 0.174.0、隔离 HOME、合成 Responses 服务和受控 shell 等待负载验证 classic 与 `handlers.loopPlusMain` 两种策略身份：各一次 `turn/steer` 确认，原工具继续并输出标记，同一个原生 turn 正常 completed；没有新模型、真实用户会话或外部模型请求。host 回归独立使用合成运行夹具，覆盖任务身份、原线程延迟登记、准备／重试、旧回调、失败和最终 JSON 交接，不依赖群聊 owner 实现。

### 其它 CLI 的严格同轮能力核验（2026-12-08）

“当前接入不支持”表示当前协议不能保证本功能的严格契约，不推断产品所有模式或未来版本均不支持。“明确拒绝”仅限定到列出的活动输入接口；环境不足或缺少原生接收证据不能当作实现缺陷。

| CLI / 本机版本 | 插件实际协议与核验依据 | 当前结论及按钮 |
| --- | --- | --- |
| Codex 0.174.0 | 同连接 `turn/steer` + `expectedTurnId`；匹配 `turnId` 回执；上述真实工具负载与 runner/host 回归 | 已确认支持；活动运行可用 |
| Claude Code 2.1.333；项目 SDK 0.2.12 | `claudeRunner` 的 SDK `query` + AsyncIterable 输入、`operationTail / turnGate`；可配置 CLI entrypoint。SDK `Query.streamInput` 类型说明为 multi-turn，没有绑定活动回合的接收回执 | 当前接入不支持严格契约；保持队列／暂停。新版 CLI 存在不等于项目固定 SDK 已有安全端口 |
| OpenCode 1.19.6 | `run --format json`（按配置 attach managed server）；经典兼容路径 `POST /session/:id/message`。同版本源码创建用户消息后调用 `state.ensureRunning`，可在空闲时启动 loop；HTTP/SDK 发送或 `prompt_async` 的 204 不证明同轮接收 | 当前接入不支持严格契约；保持队列／暂停 |
| Grok 1.0.104 (c886b8920efa) | 当前 `agent stdio` 的 ACP `session/prompt`。本机 initialize 已核对版本；`_x.ai/interject` 方法存在，但官方扩展只回 `{status:"queued"}`，无 expected turn 身份；未及时 drain 的 interjection 会转为 standalone prompt | 当前接入不支持严格契约；不把原生队列回执冒充同轮确认 |
| DSH 0.2.2-rc.5 | `--profile acp`，`@deepseek-ai/dsh-acp/src/session.ts#prompt` 第 225 行：存在 inflight 时直接 `invalidParams('a prompt is already in flight for this session')` | 当前 ACP 接口明确拒绝；保持队列／暂停 |
| Kimi Code 2.8.1 | `acp`，本机发布 bundle 的 `driveTurn → assertNoActiveTurn` 拒绝未结算 driver。内部 klient `steer` 是另一接口，且空闲时会降级新 turn | 当前 ACP 接口明确拒绝；内部 API 不作为适配证据 |
| ZCode CLI 4.0.0-50 / runtime 0.18.0 | 当前 `app-server` 的 `session/send`，发布 runtime 对 `activeAbortController` 返回 `-32010 A prompt is already running for this session`。v4 `guide` 属另一套输入契约，包含 queue/fallback 状态 | 当前 `session/send` 明确拒绝；未验证的 v4 路由不启用 |

公开依据：[OpenCode 1.19.6 prompt 源码](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/session/prompt.ts)、[HTTP 服务接口](https://opencode.ai/docs/server/)、[SDK](https://opencode.ai/docs/sdk/)、[Grok agent 文档](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/15-agent-mode.md)、[Grok interject 回执](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/extensions/interject.rs)、[Grok 跨回合 fallback](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/session/acp_session_impl/interjection.rs)、[ACP prompt turn](https://agentclientprotocol.com/protocol/prompt-turn)。Grok 公开源码是核验时的固定快照，不将其未单独实测的扩展行为外推成所有本机版本的保证。DSH、Kimi、ZCode 与 Claude 的对应发布包源码／类型摘录、原生命令及完整结果保存在本轮 attempt 证据矩阵中。

## Codex 会话跨连接交接

- app-server 按命令、启动参数、cwd、CODEX_HOME、provider 和配置指纹复用；不同项目通常具有不同进程身份，但不能据此推断同一宿主内不会发生原 thread 跨进程迁移。配置指纹隔离保留，不能通过删除指纹或全局串行规避写锁。
- 插件自启 app-server 前，`resolveCodexThreadUnloadCapability({ command, cwd, env })` 探测已解析目标的 `--version`，仅准确核对的 0.162.1 / 0.167.0 契约启用进程级 `-c thread_unload_delay_secs=0` 并共享连接；0.145.0 / 0.100.0 明确不支持，其它版本、失败、超时及无法确认最终可执行身份的 macOS 登录 shell 保持兼容参数并使用按 listenerId 隔离的专属连接。最终参数及专属 owner 进入连接身份；探测 await 后复核活动状态。不写用户卸载配置，不依据 npm 包版本或启动未报错推断支持。
- 专属连接拒绝其它 listener retain/withThread；跨 runner 交接时仅当原专属连接无活动操作、无待处理 RPC/交互且只持有目标 thread，才释放该插件自有进程，并等待实际退出。共享连接仍只能卸载目标 thread，不能终止其它会话/外部进程。上游 [0.145.0 thread_lifecycle.rs](https://github.com/openai/codex/blob/rust-v0.145.0/codex-rs/app-server/src/request_processors/thread_lifecycle.rs) 的默认卸载常量是 30 分钟，不是新版约 60 秒；不能用延长 75 秒期限弥补错误的进程共享策略。
- Loop+ 对 busy / handoff / writer / SESSION_RUN_ACTIVE 错误保留不可重试语义，第一次失败即暂停，普通执行失败才使用五次上限；持久化具体原因，显式继续清旧失败摘要后重新检查条件。群聊/聊天/暂停文件统一展示，旧任务空摘要从 mainAiLastFailureMessage 重建。
- 能力探测仅使用临时 HOME/workspace 和环境白名单，3 秒返回上限、4096 字节输出限额、最多 4 个在途/未关闭自有子进程；缓存为 64 项、60 秒且区分可执行身份和解析上下文。超时/错误/超量只请求终止该探测自有进程，继续等其 `close` 后才删除目录、释放进程名额；未 close 的目录保留，不能宣称清理完成。零延迟策略和探测终止请求均不是 writer 已释放证据。
- 同一扩展宿主按规范化 CODEX_HOME + threadId 对完整 turn / compact 操作互斥；重复执行明确返回 `CODEX_THREAD_BUSY`，不排队重试。新建 thread 的首次操作同样保护活动归属，不影响其它 thread / HOME 并行。
- 带 thread 标识的通知只按已确认 owner 或显式父子关系路由；仅有一个活动 listener 不能证明外来 thread 属于它。未知 thread 通知暂存，待 start/resume 回包或显式子线程绑定确认后重放，包括先于回包到达的 thread/started；不凭状态通知标记 loaded/owner，避免主任务误领已完成子会话并阻断 Loop+ 续接。无 thread 的连接级通知仍广播给活动 listener。
- 恢复前检查旧进程的已加载及未完成 resume。共享旧进程仅对目标发送 `thread/unsubscribe`；`unsubscribed` / `notSubscribed` 回包不代表卸载。收到这两种回执后，以 250 ms 间隔、最多一个在途请求继续确认，只有 `thread/closed`、原生 `notLoaded` 或实际进程退出才放行。确认失败或无响应不重试，未知状态安全拒绝；期间新加载使旧查询结果失效，取消后迟到回包不修改占用。Windows Codex 0.162.1 实测闲置卸载约 60 秒，总上限仍为 75 秒。
- 已确认公共读取缺陷：读取循环等待用户提问/审批处理器，导致另一会话的 RPC 回包和 thread/closed 无法被读取。仅原生交互请求异步分离，响应与生命周期通知继续按接收顺序处理；未知请求立即按协议拒绝，不让单个用户处理器失败关闭共享进程。受控回归验证 B 未回答时 A 可交接，B 问题仍保留并能回答；尚未执行 macOS/Linux 原生复验。
- 每个交互请求绑定原连接、原始字符串/数字 ID、thread、listener 对象与操作身份，最多回复一次。热停止、完成、detach/dispose、thread 关闭、归属/操作变化取消所属请求，使用原生 decline/denied、空 answers/permissions 或 elicitation cancel；serverRequest/resolved 按 thread+原始 ID 收口，实际进程退出后不再回写。取消释放等待闭包，迟到答案/拒绝均被消费，不能写入新操作或影响其它会话；旧版审批按 conversationId 路由。
- notLoaded 状态确认仅是补充证据，不以 loaded/list 单页或完整列表缺失推断 writer 释放。上游 [0.162.1 thread_processor.rs](https://github.com/openai/codex/blob/rust-v0.162.1/codex-rs/app-server/src/request_processors/thread_processor.rs) 区分三种状态；同版本 thread_state.rs 在已不订阅时先返回，重复 notSubscribed 不会重置闲置卸载计时。通知未观测到时可安全收敛不代表用户平台故障已全部定位。
- 最后一个 listener 释放后，逻辑连接关闭仍保留会话占用记录，直到子进程 `exit` / `close`；Windows `taskkill` 启动或返回成功不是进程已退出的证明。`taskkill` 启动失败/非零退出有错误监听和本进程句柄终止兜底。
- 未完成交接返回 `CODEX_THREAD_HANDOFF_FAILED` 和 diagnostic（connectionId、threadId、stage/reason、RPC 方法/代码及安全原因分类），中文区分等待加载、卸载请求失败/未返回、等待关闭、等待实际退出；只有 JSON-RPC -32601 才归为协议明确不支持，普通超时不这样归因。取消保留既有 AbortError。未知 active writer 返回 `CODEX_THREAD_WRITER_CONFLICT`。两者及 busy 均停止隐式重试，不删锁、不自动换会话、不终止共享或外部进程。跨 VS Code 扩展宿主不共享此内存协调器，外部占用只明确报错；诊断不包含服务器原始敏感文本或用户回答。
- Codex 原生压缩沿用当前连接的结构化提问启动能力，并重新核对配置指纹及其它连接身份字段。选中自定义 Provider 省略 `wire_api` 时按 Codex 的 `responses` 默认值计算指纹，验收探测补齐该值后仍可复用连接。配置来源、认证和有效配置变化仍需重新核对连接。
- 生命周期日志记录 connection ID / PID、thread、RPC 方法/请求 ID及 key 变化字段名，不输出 key 全文或配置凭据。回归入口：`node --test dist/test/interactive/codexThreadHandoff.test.js dist/test/interactive/codexRunnerProcess.test.js dist/test/interactive/codexRunnerReuse.test.js dist/test/core/promptRetry.test.js dist/test/core/contextCompactionRunner.test.js`。
- 无付费模型的真实验证：构建后执行 `node scripts/verify_codex_thread_handoff.js --live`；使用临时 HOME/workspace 和本机 HTTP 错误响应创建真实持久会话，先复现跨进程写锁，再验证交接恢复同一 thread、其它会话保留，最后仅清理本次进程和临时目录。可用 `CODEX_COMMAND` 指定可执行文件；`SINITEK_CODEX_HANDOFF_MODULE_ROOT` 可指向独立临时编译目录（绝对路径），供并行开发时避免读取共享 dist。
- 重复验收入口：`node scripts/verify_codex_thread_handoff_acceptance.js --live --runs 3` 自动重新构建、执行 Codex/生命周期/压缩/重试相关回归，再重复上述隔离真实验证。每轮必须先复现冲突、再完成原会话交接并保留其它会话，且子进程正常退出（包含清理）；仅输出 `writer_conflict_reproduced` 不算通过。最终以 `acceptance_completed.passed=true`、完成轮数与请求轮数一致及退出码 0 判定隔离验收成功。默认报告存系统临时目录，可用 `--report` 指定；记录平台、CLI 版本、commit、工作区是否有改动和每轮证据，不读取用户会话。该入口不等于真实 VS Code 多窗口 Loop+ 或模型端到端通过。
- Windows ARM64 / Codex 0.162.1 的证据见 [Windows 验证记录](codex-thread-handoff-windows-validation.md)：默认命令和原生 exe 均曾已 exit、未 close。空临时 HOME 的插件同步会启动 Git 后代，启动器退出后 `taskkill /T` 可遗漏仍持有 stdio 的孤儿；隔离脚本在自己的 config.toml 禁用 `features.plugins`，仅验证本地模型及 thread 协议。清理等待 HTTP 服务、进程及全部 stdio close，目录删除后才输出 `cleanup_verified`；缺任一项保持失败。此修复不改变产品配置或进程终止策略，正式三轮须在两项交付汇合后重新统一验收。

## CLI 生命周期边界

manager 的配置指纹检查先于各 CLI 的 canReuse；stop 仅委托原生取消，dispose 删除本宿主登记，登记删除不是 writer 释放证据。普通对话、Loop/Loop+ 均通过对应 runner，原生压缩沿用该 runner 的入口。本次源码审查边界如下；原生平台/CLI 实机验证不由 Codex 单轮代替。

| CLI | 停止、恢复和迁移边界 |
| --- | --- |
| Codex | turn/interrupt 保留热连接；迁移与压缩经 withThread 对完整操作保护；仅确定释放后 resume。 |
| Claude | SDK interrupt + turnGate 等待终态；替换/释放通过 input.finish 与 AbortController；原生压缩复用 runStreamed。未新增 SDK 进程退出断言。 |
| Grok | ACP session/cancel；恢复由 advertised session/load 能力决定；dispose 结束 ACP client 并请求进程关闭，不将请求视作 writer 释放。 |
| DSH / Kimi Code | 各自 ACP cancel、恢复能力/配置校验及 EOF/树终止；child error/close 观察、实际 close 等待、termination controller 与 stdout NDJSON reader 的组装共用 `src/interactive/acpRunnerLifecycle.ts`。各 runner 仍提供自己的终止参数和 child 错误回调，因此退出错误类别/消息、启动失败处理、协议与会话语义归 provider 所有；Kimi 压缩有原生确认，DSH 不开放压缩。未套用 Codex thread 事件。 |
| ZCode | session/stop；dispose 在禁止新工作后仍发送一次原生 session/close，随后 EOF、信号升级；完成需实际 exit、close 和 stdout 消费结束。关闭回执、SIGKILL 请求均不算退出；重复 dispose 等待同一完成。原实现在 closed 检查处挡住了自己的 session/close，且强杀定时器会提前报告完成，现已修复。 |
| OpenCode | 不进入交互 manager；沿用一次性 run 的进程收口及原生会话参数/压缩入口，不声称具备 Codex 的内存 writer 协调。 |

除 Codex pool 外，manager 没有跨 runner/native session 的统一 writer 证明；本次没有发现足以将其它 CLI 机械迁移到 Codex 机制的协议依据。ZCode dispose 的完成可被等待，但 manager 的同步登记替换不构成跨宿主或所有 CLI 的进程退出屏障。

## 命令启动错误与自动修复

任务执行中的自动 CLI 修复只识别可确认的命令启动缺失：`spawn ... ENOENT`，以及 Codex app-server shell 以 code 127 报告 command not found。`open` / `read` 等普通文件系统操作即使返回 `code: ENOENT` 也不代表 CLI 命令缺失，不启动命令搜索或重放。修复重放使用新 CLI 会话；此主动换绑会更新本次启动预期身份。其它异步准备期间目标 Tab、CLI、会话绑定或工作区发生外部变化时，原启动取消。

历史会话投影先从同 CLI 消息补齐旧记录缺失的 `firstPrompt`，再隐藏 Loop+ reviewer 内部协议提示并生成标签；内部协议不写入首提示或角色缓存。原位追加消息会使按消息数量缓存失效。

## 对话标签消息视图

- `syncActiveMessagesFromRuntime` 和活动标签 `setMessages` 使用增量渲染；`messageRenderState` 对比内容、元数据、最终结果过滤与流式上下文，只替换发生变化的气泡。点击标签后立即刷新选中态，不等待宿主构建配置状态。
- `messageRendering.ts` 以标签声明的 CLI 与标签 ID 标识视图，思考文本格式化也优先使用目标标签的 CLI，避免跨 CLI 点击到宿主确认之间的临时 CLI 差异导致错用格式或重复重建。保留最多两个非活动 DOM 视图，合计最多 5000 条消息；超限按 LRU 淘汰，关闭标签同步清理。此缓存仅在 Webview 内存中，不是会话持久化事实来源。
- 切回命中视图时恢复该标签滚动位置、气泡和指令组节点；新的消息快照仍参与增量对比，不能仅因缓存命中而忽略后台更新。思考气泡的 ResizeObserver 在切走时断开、切回时重新注册。自动滚底的下一帧校验标签，不能滚动另一个标签。

## 配置档案切换检查与显式应用校验

- 插件写入 Codex、Claude、OpenCode、Grok、DSH、Kimi Code、ZCode 用户级运行配置时统一复用 `src/shared/atomicWrite.ts`，不按 OS 区分覆盖逻辑。写同目录临时文件，再一次 `rename` 替换；重命名失败只清理临时文件并原样抛错，原配置保持不变。覆盖已有文件保留其权限；Claude/OpenCode 明确跟随已有配置文件符号链接并保留权限。此约束针对插件的运行配置写入，不是原生 CLI 内部的写入保证，也不提供 `config.toml` + `auth.json` 等多文件事务回滚。
- `SharedRuntimeConfig` 只记录跨窗口共享的当前档案选择快照，不维护互斥锁或执行租约。配置操作不等待其他窗口；任务启动准备时读取当前档案，并在后续执行准备中读取当前原生配置。两个窗口同时写入时以最后完成的写入为准，原子文件替换避免单次写入产生半文件；不承诺跨文件、跨窗口事务隔离。
- 显式应用成功后更新共享档案选择；应用失败保留先前快照。首次读取共享状态缺失时按当前检测到的配置初始化。历史绑定和后台任务不恢复旧档案；无档案选择时保留原生配置兼容行为。
- 显式应用/保存配置时，`configService.applyConfig` 保持同一进程内按 CLI 串行写入。`runtimeConfigVerification.ts` 优先比较原文，不同再按 JSON / TOML 的结构和值判断；OpenCode 使用 JSONC 解析。对象键顺序、格式、注释或换行差异不算失败，数组顺序与实际字段差异仍算失败。Claude MCP 仅允许无关的顶层字段保留，不递归放宽嵌套对象校验。
- 读回校验冲突最多完整应用 3 次，重试前分别等待 25 / 50 毫秒，且重试不离开当前 CLI 队列。DSH 档案激活在提交激活标记前同样有限重试。权限、文件写入、档案格式校验等其它错误不重试。
- 保存档案时由配置服务在同一窗口的配置应用队列中判断当前配置快照；配置卡片和 Kimi 模型管理不保存后二次激活。`applyConfigById` 只服务明确切换。
- 保存档案时由配置服务在锁内判断是否为当前选择，只有当前档案才同时应用原生文件并更新版本；配置卡片和 Kimi 模型管理不再保存后二次应用或提交选择，避免旧界面编辑隐式切换档案。`applyConfigById` 只服务明确切换，不再承载执行准备。
- 普通对话、Loop、Loop+ 主子任务不比较旧档案身份，不创建执行租约；CLI 在执行期间读取到哪个配置就使用哪个配置。窗口并发应用、编辑或信任状态写入可能覆盖彼此，配置按实际读取时内容生效。
- 主动取消、目标 CLI 无可用子任务档案或 OpenCode 配置预检失败均阻止派发；子任务会话绑定记录启动准备阶段读取到的当前档案。Tab/历史恢复不调用配置应用入口，仅在历史路由与当前档案一致时恢复模型；用户明确点击“恢复原分组和配置”是允许的主动切换。
- 常驻交互 runner 的复用判定包含由当前档案 ID 与原生配置/认证文本生成的 SHA-256 指纹，包含 Claude settings/MCP 与 Codex config/auth。这只用于连接复用隔离，不作为配置切换检查或配置漂移阻断。指纹不记录密钥明文；同档案内容改变也会重建对应 runner。Codex app-server 共享池 key 同时包含该指纹，新回合不取得其它 Tab 保留的旧连接；不中断其它 Tab 在途回合，不迁移正在运行的请求。回归入口为 `promptSessionHealth`、`runtimeConfigVerification`、`cliruntimeconfigstrategies`、`configService`、`currentConfigOwnership`、`configApplyQueue`、`manager` 与 `codexAppServerPool` 单测；真实 Node 协议子进程验证池隔离，不发送供应商请求。

### 思考档位配置的优先顺序

- 普通对话优先使用显式本轮覆盖，其次是已保存的模型偏好、插件工作区档位和 VS Code 设置。Loop / Loop+ 按各角色的显式与已保存选择解析。VS Code 统一键 `thinkingMode` 返回非空值时优先使用，包含其注册默认值 `medium`。统一键缺值时依次读取历史的 `thinkingMode<Cli>` 和 `thinkingMode.<cli>`，两者均缺值时使用 `medium`。
- VS Code 配置和插件偏好使用同一套归一规则，并保留 DSH、OpenCode、Pi 的历史来源差异。OpenCode 执行使用模型和角色的原生 variant，Pi 无显式覆盖时继续继承档案或原生默认值。ZCode 的 `xhigh` 从任一偏好来源读取时都原样进入候选调用选项，由当次模型公布的能力决定是否采用。无该档位公告时继续遵循原生档案或会话档位。

## 1. 当前支持矩阵

工具设置 UI 保留“常规配置”“AI任务配置”“工作区”三个 Tab；“常规配置”包含全局常规偏好及 `historyRetentionDays`，“AI任务配置”包含 AI 行为与 Loop 参数，“工作区”包含项目级设置。旧“全局”和“自动清理”Tab 已移除，设置字段和持久化位置不变。

| CLI | 当前执行模式 | 会话续接 | 主要实现 |
| --- | --- | --- | --- |
| Codex | 交互式 | 支持 | `src/interactive/codexRunner.ts`、`src/interactive/manager.ts` |
| Claude | 交互式 | 支持 | `src/interactive/claudeRunner.ts`、`src/interactive/metaStore.ts` |
| OpenCode | one-shot / 并行 `opencode run --auto [message..]` | 支持统一 UI、配置读取与本地会话存档；当前不走交互 Runner | `src/cli/commandRunner.ts` |
| Grok Build | 长驻 ACP `grok --no-auto-update agent stdio` | `loadSession` 为真时按 `sessionId/cwd/mcpServers` 续接，否则新建 ACP 会话并保留插件本地记录 | `src/interactive/grokRunner.ts`、`src/interactive/manager.ts`、`src/extensionHost/promptInteractiveRuntime.ts`、`src/config/grokConfig.ts` |
| DeepSeek Harness | 长驻 ACP `dsh --profile acp` | ACP UUID 用 `session/resume` 续接。不发送 `session/load`。插件 `local_` id 不是恢复 id；每个会话的 ACP 持久化目录按稳定会话标识复用，不能按关闭后变化的 Tab ID 隔离 | `src/interactive/dshRunner.ts`、`src/interactive/manager.ts`、`src/extensionHost/interactiveTurnDsh.ts`、`src/extensionHost/dshInteractiveLaunch.ts`、`src/config/dshConfig.ts` |
| Kimi Code | 长驻 ACP `kimi acp` | 通过 `session/resume` 续接；不发送 `session/load`、`session/fork`、`session/delete` | `src/interactive/kimiRunner.ts`、`src/extensionHost/interactiveTurnKimi.ts`；完整版本/协议事实见 Kimi 专题 |
| ZCode | 长驻 ZCode Protocol 1 `zcode app-server --stdio --mode yolo` | 使用 `session/create` / `session/resume` 与 `session/close` | `src/interactive/zcodeRunner.ts`、`src/extensionHost/interactiveTurnZcode.ts` |
| Pi | CLI/profile 注册及普通聊天面板 launch/turn 已接入 JSONL RPC runner；模型/thinking、用量、追加和手动 native compact 已连接 | runner 接受显式 `--session <path>`；Pi CLI 管理 session 文件与 ID，插件按当前 profile 隔离恢复 | `src/config/piConfig.ts`、`src/interactive/piRpcClient.ts`、`src/interactive/piRunner.ts`、`src/interactive/manager.ts`、`src/extensionHost/interactiveTurnPi.ts`、`src/contextCompactionRunner.ts` |

### CLI 策略能力边界

下表描述插件当前执行路径的静态策略。`不支持`指相应能力查询返回明确的 unsupported 结果；目标配置、CLI 安装状态或原生广告缺失属于运行条件，不能据此推断 CLI 静态不支持。

| 能力 | 静态支持范围 | 条件与边界 | 直接依据 |
| --- | --- | --- | --- |
| prompt 执行模式 | Codex、Claude、Grok、DSH、Kimi Code、ZCode、Pi 为交互式；OpenCode 为 one-shot 或 parallel | OpenCode 不支持 interactive，首次主任务要求交互模式时会在启动前以 `CLI_CAPABILITY_UNSUPPORTED` 拒绝。其它七个 CLI 当前策略不提供 one-shot / parallel 模式 | `src/cli/cliExecutionPolicy.ts`、`src/extensionHost/promptExecutionShared.ts` |
| 会话生命周期 | 八个 CLI 均有当前模式对应的会话记录或恢复路径 | 前七个交互 Runner 由 `InteractiveRunnerManager` 按 CLI 与 session 管理；OpenCode 保留统一 UI 与本地会话存档，执行仍走 one-shot / parallel，不等于有交互 Runner | `src/interactive/manager.ts`、本节上表 |
| 模型选择 | 普通模型选择支持 Codex、Grok、DSH、Kimi Code、ZCode；Loop 角色模型选择另支持 OpenCode、Pi | Claude 不提供插件模型选择器，模型跟随其配置。OpenCode 与 Pi 的模型能力按配置或原生状态取得；无可用模型是当前配置/运行态缺失，不是静态 CLI unsupported | `src/extensionHost/cliModelSelectionStrategies.ts`、`src/test/extensionHost/cliModelSelectionStrategies.test.ts` |
| 模型导入 | 八个 CLI 均注册 provider/model discovery 与导入策略 | provider 缺 URL、凭据或必要配置时该 provider 不可用；未知或不兼容协议会对该 provider 的 discovery/import 返回 unsupported，并附原因。缺少凭据本身不等同协议不支持 | `src/config/modelimportplatformstrategies.ts`、`src/test/config/modelimportplatformstrategies.test.ts` |
| 全局 Skills 目录管理 | 八个 CLI 均支持 list、open、copy、delete、install | Pi 指向所选 Agent 的 `skills/` 目录；其余目录按各 CLI home / XDG 配置位置解析。该目录管理能力不证明 CLI 对所有上下文自动加载技能 | `src/config/cliGlobalSkills.ts`、`src/test/config/cliGlobalSkills.test.ts` |
| Tab 任务摘要 | 八个 CLI 均有摘要生成策略 | 摘要调用独立受限执行；配置或 CLI 调用失败、空结果、超时会保留缺失/旧摘要，不把失败归类为 CLI 静态 unsupported | `src/extensionHost/conversationTaskSummaryStrategies.ts`、`src/test/session/conversationTaskSummary.test.ts` |
| 上下文压缩 | Codex、Claude、OpenCode、Grok、Kimi Code、ZCode、Pi；DSH 静态不支持当前插件压缩策略 | 自动压缩还受 CLI 策略与宿主可用性约束。OpenCode 虽有压缩策略，但需要可用交互 host；host 缺失时本次执行拒绝/不启动压缩 | `src/contextCompactionRunner.ts`、`src/cli/cliExecutionPolicy.ts`、`src/test/core/contextCompactionRunner.test.ts` |
| Vibe 委派 | 八个 CLI 都进入目标能力查询 | 目标必须已安装、启用且当前可用，并有可解析配置。原生模型/思考选项按当前配置或会话快照投影；状态为 unknown 表示尚未核实，status 为 unsupported 才表示原生模型明确不支持思考档位 | `src/extensionHost/vibeDelegationCapabilities.ts`、`src/extensionHost/vibeDelegationNativeOptions.ts`、`src/test/extensionHost/vibeDelegationCapabilities.test.ts` |
| Loop+ 并行验收 | Codex、Grok、Pi | 其它 CLI 返回 `unverified-cli` 并回到主任务验收。支持 CLI 仍需当前主任务、session、runner、模型和配置身份一致；绑定缺失或路由变化属于本次不可用，不改变静态支持结果 | `src/loopplusclonereview.ts`、`src/extensionHost/loopPlusReviewRoutes.ts`、`src/test/extensionHost/loopPlusReviewRoutes.test.ts` |

CLI 策略能力按 feature 询问，不能将某项能力推广为整 CLI 的总支持标签。比如 OpenCode 不支持交互模式但支持 one-shot/parallel；DSH 能管理全局 Skills 和生成任务摘要，但当前没有压缩策略；Loop+ reviewer 只支持 Codex、Grok、Pi。运行时 options 若没有原生公布某个模型/档位，记录为未公告或未知并保持原生默认，不伪造支持；配置缺项则提示/禁用该 provider 或目标；仅静态策略明确拒绝时才标为 CLI unsupported。

### 分组切换安装检查

- 切换到 Codex、Claude、OpenCode、Grok、DSH、KimiCode、ZCode 或 Pi 分组时检查目标命令；命令不可用时直接弹出 VS Code 模态安装确认（`showWarningMessage` 的 `{ modal: true }`），而不是仅发送可能收进铃铛的普通通知。
- 对话框提供“一键安装”“打开设置”和取消；只有选择安装才显示 VS Code 终端并运行对应安装命令。已安装时不出现缺失安装提示，取消不执行命令；上下文切换确认不替代安装确认。
- 除 Grok 外均使用各自 npm 包，ZCode 为 `npm install -g zcode-app-cli@latest`，Pi 为 `npm install -g --ignore-scripts @earendil-works/pi-coding-agent@latest`；官方 Grok Build 没有走 npm 安装，Windows 执行 `irm https://x.ai/cli/install.ps1 | iex`，macOS/Linux 执行 `curl -fsSL https://x.ai/cli/install.sh | bash`。
- 配置中心每个 CLI 分组的「安装」按钮只复制 `getCliInstallCommand` 按当前系统解析出的同一条命令，不在配置页执行安装。
- 取消安装不会撤销分组切换；自定义命令路径仍沿用现有命令解析与设置修复入口。排查“没有提示”时，先区分命令未检测、普通通知已进入铃铛和真正未发送提示，避免仅根据弹出与否判断检测失效。

### 交互 Runner 生命周期

- `InteractiveRunnerManager` 管理 Codex、Claude、Grok、DSH、Kimi Code、ZCode 和 Pi。键是 `${cli}:${sessionId}`。OpenCode 不进入这张表。缺少 sessionId，或 CLI 不在上述平台时，查询返回 false 或 null，释放和活动标记无操作。
- Grok、DSH、Kimi Code、ZCode 的 `getOrCreate` 会 trim sessionId。空白 session 在写入缓存前抛出对应 CLI 的 empty session 错误，`reason` 为 `empty`。其它方法不 trim，也不规范化 command、cwd 或路径分隔符。
- 各平台 `getOrCreate` 先严格比较配置指纹，再判断平台自己的复用条件；指纹改变即重建。
- Codex 复用只比较 command、cwd 和规范化后的 configId。model、thinking、interactive、args、threadId 变化时保留 runner，并调用既有 `updateOptions`。模型与 config 仍走 `codexThreadSelection.ts`。
- Claude 不复用已 dispose 的 runner。thinking、interactive、model，以及只有 true 才算开启的 isolate，必须严格一致。command、cwd、entrypoint 仅在旧值为空时接受新值。复用时优先保留 runner 已有的非空 session id。
- Grok 只有 `isReusable()` 且 command、cwd、thinking、interactive、model 一致时复用。`agentArgs` 和 `localSessionId` 不触发重建。停止时 Grok 调用 `cancelTurn`，Codex 和 Claude 调用 `stopAndRebuild`。
- DSH 复用要求 runner 仍可复用，且 command、cwd、interactiveMode、localSessionId、`DSH_HOME` 和显式 agent 参数一致。启动固定 `dsh --profile acp`。停止先发 `session/cancel`。模型线值必须命中当前公布选项。思考档只接受当前模型公布且属于 DeepSeek 契约的 raw 标量；默认验证模型为 `low`、`high`、`xhigh`、`max`，`off` 和空 value 不进入面板。每次 prompt 前通过 `session/set_config_option` 确认当前值。
- DSH `classifyDshSessionUpdate` 将 ACP `plan.entries` 及 `todo_write` / `update_plan` 的 `rawInput.todos` 分类为计划更新；runner 对相同任务快照去重，宿主通过 `taskListUpdate` 只发送 `{ text, done }` 到当前 tab，不从工具摘要反推任务名称。
- DSH 工具事件用 `rawInput` 生成展示快照：带 `command` / `cmd` / `script` 的调用映射为 `exec <命令>`，其它工具映射为 `tool <名称>` 并保留格式化输入与输出；runner 过滤未变化快照，宿主按 `toolCallId` 复用消息 ID 原位更新同一工具气泡，不展示 `in_progress` / `completed` 等协议状态文本。
- 同一 key 上 `setRunner` 遇到同一对象只刷新元数据；换对象时先释放旧 entry。Codex 缺省 command、cwd、args 会覆盖或清空；Claude 和 Grok 省略这些可选字段时保留旧值。保存的参数数组是副本。`setRunner` 本身不调用 `updateOptions`。
- 空闲 24 小时后释放。回调里的判定阈值是该超时减 2 秒，并且只释放当前 Map 中的同一个 entry。活动运行期间取消空闲计时，结束后重新计时。释放顺序是清 timer、调用 runner.dispose、再删映射。创建失败不留下半成品 entry，构造、`updateOptions` 和 dispose 的错误原样抛出。
- 平台差异在 `src/interactive/runnerLifecycleStrategies.ts`，缓存和计时只在 `src/interactive/manager.ts`。这不改变用户可见的续接、停止或会话存档。
- 同步 `getOrCreate*` 契约保留。manager 将 ZCode 的真实异步 dispose 结果保存在独立的 CLI + UI 会话释放记录中；配置指纹只判断重建，不参与释放隔离键。替换、`disposeIfMatches`、`disposeForCli`、`disposeAll` 删除登记后，释放记录仍有效；连续替换等待所有前驱，成功清理必须匹配记录身份。拒绝被消费并持续传递给依赖的启动，不因删登记、超时或发信号放行。
- ZCode 普通执行与手动／自动上下文压缩在 `start` / `session/resume` 前调用 `waitForPendingDisposal`，等待后复核停止、运行身份和当前 runner 归属，已停止或被替换者不迟到启动；压缩等待纳入原有超时机制。其它 CLI／UI 会话可继续执行。只有 ZCode 的 dispose 承诺 exit、close 和正常读完 stdout；其它 CLI 的 void dispose 不包装为退出证明，Codex 保持自身 home/thread 级 withThread 与释放证据，不等待共享 app-server 整体退出。
- manager 交接回归：`src/test/interactive/managedZcodeDisposal.test.ts` 使用公共 runner 与受控协议进程验证配置变化替换、删除后重新获取、连续替换、其它会话并行、取消无迟到启动和释放拒绝；`src/test/core/contextCompactionRunner.test.ts` 同样覆盖实际 manager 的压缩等待、停止、超时与归属检查。由事件次序控制 exit／close／EOF，不把关闭回执或固定等待时间视为释放。

### 会话健康状态与续接前置条件

- `src/sessionHealth.ts` 定义 `normal / abnormal`。任一非空助手回复（含思考、最终结论）或正常操作/思考 trace 即可使会话正常；用户消息、system、错误/警告、重连日志和空占位不算。`SessionRecord.health` 随会话存储持久化，正常状态不降级；旧记录加载消息时回填，local 到远端会话迁移时合并保留任一侧正常状态。
- 所有任务执行在 `runPrompt` 的统一入口、OpenCode 用户消息预加载和 CLI 分流前检查当前目标 Tab 的实际会话。异常会话先保留原存档、仅解除目标 CLI 映射，清除过期草稿元信息并将原消息逐条浅复制到独立草稿，再以空会话 ID 启动新底层会话；未被其它 Tab/运行引用的旧交互 runner 同时释放。底层会话重建不等于清空界面：原任务用户气泡、错误和连续重试记录保持顺序，经 `setMessages` 回传原 Tab，并在新会话接管草稿时持久化，旧存档不随新任务追加或修改。后台目标不切换活动 Tab，也不清理其它 CLI 的映射或草稿。显式 `forceNewSession` 仍清空草稿，交由自动修复重放用户请求，避免重复气泡。
- 不新增界面文案或健康状态徽标，现有中英文 i18n 不变；正常会话的后续失败仍可续接，现有 hidden retry 策略不变。

### 任务执行时自动修复与单次重试

- “自动修复”是跨平台命令路径修复入口，macOS/Linux 不隐藏：例如 Bun、Volta 安装的 CLI 未加入扩展宿主 PATH 时，仍可从其用户目录找回。Unix 候选文件必须通过执行权限检查，无执行权限的文件不报告修复成功，继续搜索后续目录。Windows 保留用户/系统 PATH 读取及 WindowsApps 空桩过滤。界面按宿主平台显示说明，未安装的 CLI 需要先安装。
- `src/extensionHost/promptAutoRepair.ts` 包装统一 `runPrompt` 的三条执行分支。首次收到启动命令 ENOENT 后重新检查目标 CLI 命令是否仍不可用，复用查找与 `persistCliCommand`；命令已正常解析时不把不存在的 cwd 或普通文件错误误判成可修复项。
- 修复成功通过 `prepareSessionForPromptRun(..., { forceNewSession: true })` 在同一 Tab 清除旧会话绑定和草稿，保留旧消息文件，释放不再引用的旧 runner，再以 `sessionId=null` 重放完整输入。清除旧 `preloadedUserMessageId`，新会话重新追加用户消息；保留显式模型、思考力度、图片、执行目录和 Loop/Loop+ 追踪字段。
- 重放标记 `cliCommandRepairAttempted=true`，交互及 OpenCode one-shot/parallel 不再进入 hidden retry。OpenCode 的启动 ENOENT 收口后仍抛出原始错误供统一入口识别，不转换丢失错误码。修复或第二次执行失败停止，不递归重试。
- 修复等待期保持 Tab 可停止；停止、插件退出、目标 Tab 丢失、CLI 或工作区变化、同 Tab 新请求替代后均不重放旧请求。不自动安装 CLI，也不改变其它错误的既有策略。

## 2. 命令来源

当前支持平台命令都从 VS Code 设置读取：

- `sinitek-cli-tools.commands.codex`
- `sinitek-cli-tools.commands.claude`
- `sinitek-cli-tools.commands.opencode`
- `sinitek-cli-tools.commands.grok`
- `sinitek-cli-tools.commands.dsh`

参数来源：

- `sinitek-cli-tools.args.codex`
- `sinitek-cli-tools.args.claude`
- `sinitek-cli-tools.args.opencode`
- `sinitek-cli-tools.args.grok`
- `sinitek-cli-tools.args.dsh`

命令拆分与解析边界集中在 `src/cli/commandResolution.ts`，执行路径由 `src/cli/commandRunner.ts` 复用：

- 支持绝对路径、PATH 查找
- 配置化 command string 可以包含带引号的可执行文件和固定参数；第一段作为可执行命令解析，其余段在 terminal run、stream run、OpenCode server/capture spawn 和 MCP CLI 调用中统一追加到运行时参数之前
- 配置化 command 若写成 `~/...`、`~\...` 或 Windows `%USERPROFILE%\...`，解析前会先展开为当前平台原生路径，不会把 `~/.codex` 当作字面量文件路径
- Unix/macOS 下会优先尝试常见用户级 npm/pnpm bin 目录（如 `~/.npm-global/bin`、`PNPM_HOME`），降低用户级 CLI 命令被系统路径中旧版本抢占的概率
- Windows 下额外尝试 npm 全局安装目录、官方 Codex 安装目录 `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin`、`%USERPROFILE%\.local\bin`、scoop shims、Volta bin 和 WinGet Links
- Codex 用户级目录遵循 `CODEX_HOME` / `CODEX_HOME_DIR`，未设置时为当前用户目录下的 `.codex`（Windows 即 `%USERPROFILE%\.codex`）
- Grok Build 用户配置是 `$GROK_HOME/config.toml`；未设置 `GROK_HOME` 时为 `~/.grok/config.toml`，Windows 为 `%USERPROFILE%\.grok\config.toml`。`~/.grok/settings.json` 与 `user-settings.json` 不是该 schema，插件不读取、迁移或删除其中的密钥。
- DeepSeek Harness 默认命令是 `dsh`。`args.dsh` 只保留明确的 `--patch`，不能覆盖 `--profile`。运行时使用隔离 `DSH_HOME`。全局 Skills 根是 `${DSH_HOME:-~/.dsh}/skills`，全局规则是 `${DSH_HOME:-~/.dsh}/AGENTS.md`。凭据只进入子进程环境变量 `SINITEK_DSH_API_KEY`。
- macOS 下优先直接启动已解析的 CLI；仅在命令仍无法直接解析时，才回退到 `sinitek-cli-tools.macTaskShell` 对应的 `zsh` / `bash`

## 3. 交互模式真实行为

### Codex

- 最终答复气泡按 Codex app-server 的 `itemId` 关联同一条 `agent_message`。同一条消息先输出普通增量、后补 `phase="final_answer"` 或完成标记时，宿主升级并复用原气泡，不拆成多个最终答复；不同 `itemId` 的过程说明与最终答复仍分别建气泡。最终答复确认后的后续工具、思考、重连和新答复边界由 runner 有界收口，迟到事件不能继续追加到已结束回合。

- reasoning 的空快照（如 `summary: []`）不产生思考正文，`encrypted_content` 不视作可展示摘要。纯空白 reasoning 前缀只缓存在原 item，收到正文后连同换行完整下发；已有正文后的空白增量仍保留。Webview 在实时和历史渲染中隐藏空 assistant 占位、去掉协议标记后无正文的回复及无正文 thinking trace，但保留原消息 ID/增量关联和有效操作按钮，因此不把“暂时没收到正文”当作要删除的消息。
- 使用当前用户安装的官方 `codex` CLI
- 通过 `codex app-server --listen stdio://` 建立 JSON-RPC 会话。消息按 NDJSON 拆帧，只把 LF/CRLF 当边界；提示词里的 U+2028/U+2029 行分隔符留在 JSON 字符串内，写出时转义为 `\u2028` / `\u2029`，避免被 Node readline 截断成 Unterminated string
- 优先直接 `spawn` 已解析的 Codex 可执行路径；macOS 仅在命令无法直接解析时回退到用户配置的 shell 包装
- Codex app-server 在 macOS/Linux 下以独立 process group 运行。同一命令、启动参数、cwd、`CODEX_HOME` 和 `modelProvider` 共用一条连接，只 `initialize` 一次。冷启动阶段停止、扩展停用、连接退出或最后一个 runner `dispose` 时，仍先关 stdin、再升级到 `SIGTERM` / `SIGKILL` 清理进程组，避免 Node wrapper / vendor binary 残留导致后续 `EAGAIN`。已经加载 thread 的回合停止只发 `turn/interrupt`，不杀进程
- 会为 Codex 子进程显式注入 `CODEX_HOME` / `CODEX_HOME_DIR`，并移除 `npm_config_prefix` / `NPM_CONFIG_PREFIX`
- 普通 Codex Runner 启动前会确保当前工作区在 Codex 配置中被标记为 trusted。app-server 启动时以 `-c 'projects={ "<workspace>" = { trust_level = "trusted" } }'` 覆盖当前项目的运行时信任级别。Codex 会先按点拆分 `-c` 的键，因此工作区真实路径放在 TOML 值中作为单个项目键，保留目录中的点、空格和反斜线。该覆盖与现有项目记录合并，审批和沙箱仍由各回合策略决定。
- 每条连接只做一次 `initialize` / `initialized` 握手。后续回合复用这条连接
- 当全局 `humanInteractionEnabled=true` 且当前是 Codex Vibe/coding 交互任务时，插件启动 `codex app-server` 会追加 `--enable default_mode_request_user_input`，并在 `initialize.capabilities.experimentalApi=true` 声明 host 支持 experimental request；否则 Codex Default mode 会把模型侧 `request_user_input` 工具调用拒绝为不可用，表现为“当前环境不支持 request_user_input”或 `request_user_input is unavailable in Default mode`。 人工交互弹窗和 Loop/Loop+ 主任务澄清表单共用 `humanInteractionTimeoutMinutes`，默认 15 分钟、范围 1–1440（最长 24 小时）；到时未提交不视为拒绝，模型按最佳方案继续。
- `src/humanInteractionHistory.ts` 将已结束的 Vibe 人工交互和 Loop/Loop+ 主任务澄清按工作区键写入 `~/.sinitek_cli/human-interaction-history/<workspaceKey>.json`。`src/extension.ts` 的写入、面板状态读取和按需读取统一使用当前 `activeWorkspaceKey`，与历史会话的项目范围一致；后台保留期清理遍历全部项目文件，并继续维护旧全局 `human-interaction-history.json`。旧记录没有可靠的项目归属，不自动迁移到当前项目或展示。底部历史记录旁 SVG 入口发送 `requestHumanInteractionHistory` 按需拉取当前项目记录，列表显示首题前 50 字和触发时间，左侧根据 `timedOut` 使用人物 / 机器人 SVG 区分人工操作与 AI 超时自动选择，悬停提示和读屏标签保留“用户选择 / AI 自动选择 / 已拒绝”状态；摘要最多双行显示且列表项内容垂直居中，只读详情展示完整字段、选项、答案及是否 AI 超时自动选择，并勾选实际所选项。超时优先采用有效默认值，否则采用首个可选项。每项目最多 500 条；密码字段不保存明文，不通过历史恢复或重交请求。
- Codex 主线程思考气泡消费 app-server `item/reasoning/summaryTextDelta`、`item/reasoning/textDelta` 和 `item/reasoning/summaryPartAdded`，按 `itemId` 拼接后写入 thinking assistant 气泡。同一 reasoning item 的后续 delta 继续写入原气泡，中间插入工具 trace 或普通回复也不会把这段思考拆成半句新气泡。Webview 在思考气泡持续追加期间保持纯文本，连续 3 秒没有新文字后才渲染 Markdown；新文字会重新计时，期间的整页重绘也不提前解析 Markdown。`thread/start` 和 `thread/resume` 的 config 对所有模型设置 `model_reasoning_summary=detailed`，不再按模型名是否包含 `grok` 分支。插件不按 200 字裁切思考正文。代理日志里摘要只有两类：GPT 的 `summary=auto` 是完整短标题，没有 `...` 截断；Grok/kedaya 的散文摘要有时会在上游流里停在约 200 字并带上 `...`，`auto` 和 `detailed` 都会出现。`detailed` 只避免默认走 `auto`，不能把已经没下发的文本补回来。Grok 等模型若把 `[final_answer]` 草稿写进 reasoning summary，插件只保留标记前的思考正文，且 `item.completed` 不得用更短摘要覆盖已流式内容。子线程 reasoning 不进入父回复。
- 运行中订阅 app-server `thread/tokenUsage/updated`，并用 `turn/completed` 的 `last` 快照兜底。当前窗口已用上下文按官方 `TokenUsage.tokens_in_context_window() = last.totalTokens - last.reasoningOutputTokens` 计算，不使用 lifetime `total`。按 conversation tab 推到 Webview，在底部“回放”按钮右侧以与“提示词”同高度的徽章展示“上下文：”前缀和 `k` 单位读数；子线程通知忽略。
- 使用 `thread/start`、`thread/resume`、`turn/start` 维护 threadId。一条连接上的每个 thread 只加载一次：没有 id 时 `thread/start`，已有 id 但当前进程还没加载时 `thread/resume`，之后同一 thread 只发 `turn/start`。模型、effort、cwd、sandbox、approval 走 `turn/start` 覆盖。`modelProvider` 只在 `thread/start` / `thread/resume` 传递，并作为连接键；provider、工作区或启动参数变化会换一条连接再冷恢复，因为已订阅的热 thread 上 `thread/resume` override 会被 app-server 忽略。Codex 交互会话在切换插件侧模型或配置档案后仍优先复用已映射的 `threadId`。app-server 恢复的是服务端 thread，不会重新执行旧工具调用或重发全部历史事件，`persistExtendedHistory` 也不是可用的恢复开关。若跨 provider/account 的历史含目标侧不能解密的 reasoning/compaction 内容，app-server 仍可能返回 `invalid_encrypted_content` 等原始错误；插件不伪造历史重放。并行 Loop / Loop+ 子任务挂到同一条已握手连接上，各自 `thread/start` 一次；子任务重试复用原 tab 和 thread，不再新建会话。
- Codex app-server 可见错误通过结构化 `error` trace 展示，不能被交互重试状态机当作正常回复或工具进度。共享 hidden retry 对 HTTP 402、`Payment Required`、明确 `insufficient credits/balance/points` 以及 `requires <n> points, remaining 0` 直接判为计费终态错误，保留原始 provider 消息并在首次失败后收口；429、网络中断和其他暂时性错误继续使用既有有界退避。
- 面板“常用命令 -> 压缩上下文”在 Codex 下会直接复用当前 threadId，走 app-server `thread/compact/start` 原生压缩；不会再通过“生成摘要后切到新线程”模拟压缩
- 面板“工具设置”支持全局“执行后自动压缩上下文”开关 `autoCompactContextAfterRun`，保存在 `~/.sinitek_cli/settings.json`，默认开启。旧工作区 `autoCompactContextAfterRun` 和 `autoCompactContextBeforeRun` 仅作为迁移输入，全局字段缺失时按 after-run 优先、before-run 回退迁移当前工作区有效值；全局字段已有值时始终优先。开启后，在已有会话任务成功结束且执行超过 5 分钟后会自动压缩上下文；任务中断、报错或执行不超过 5 分钟不触发。Loop/Loop+ 主任务触发这次自动压缩时，压缩与子任务派发并行，不再等压缩结束后才派发；下一次使用同一主任务会话的运行会先等待该次压缩结束。自动压缩单次最多等待 3 分钟，超时会停止当前压缩并按未压缩处理。该自动行为当前面向 Codex、Claude、Grok、Kimi Code、ZCode 和 Pi。OpenCode 虽有候选策略，但当前宿主缺少可用交互 runner，压缩入口会拦截。
- 面板“工具设置”不提供最终答复判定策略。普通任务 prompt 固定要求 `[final_answer]` 协议文本；旧 `finalAnswerPolicy`、`codexFinalAnswerPolicy` 与历史兼容值会被忽略，不能改变运行时终结判定。Codex 交互式普通任务的最终回复气泡只认显式 `phase:"final_answer"` / `codexFinalAnswer=true`，或非 thinking assistant 文本包含 `[final_answer]`；主 turn 的 `turn.completed status="completed"` 本身不能收口。若主 turn 已 completed，最后一条主线程 `agent_message` 为 `phase:null` / 缺省 phase 且其后没有工具活动，则把该条非 thinking assistant 正文提升为 `codexFinalAnswer=true`。`phase:"commentary"`、thinking-only、子线程 `turn.completed`、`failed`、`interrupted`、主动停止、Claude/OpenCode 普通成功退出都不能借 completed-turn 收口。
- 普通 Codex 人类对话 prompt 会同时注入 TaskList 日志格式要求：只有在进度更新需要携带任务状态时，使用 `Tasklist:` 标题，后续逐行输出 `- [pending] 中文任务描述`、`- [in_progress] 中文任务描述` 或 `- [completed] 中文任务描述`；状态码为解析协议必须保持英文，任务描述默认使用中文，代码符号、命令、路径、包名和用户原文术语可保留原文；不要输出其它标题、checkbox、中文状态词或同行分号列表。Loop 等内部机器协议不注入该人类可见 TaskList 指令。Loop 与 Loop+ 主任务 Tab 不展示任务列表浮层，也不因父任务仍在运行而保留上一轮 external 或历史 Tasklist；主任务提示明确禁止复述旧清单。子任务和普通对话仍只展示当前 run 的任务列表。
- 回合完成后优先走 graceful shutdown：先结束 stdin，再升级到信号终止，避免长任务在 flush 边界被粗暴打断
- 会把部分设置映射到 thread 选项，例如：
  - model
  - approval policy
  - sandbox mode
  - add-dir
  - web search
  - thinking / reasoning effort
- 面板“工具设置”不再提供全局隐式子代理开关；历史 `multiAgentEnabled` / `codexMultiAgentEnabled` 均被忽略，不再迁移。能力是否开启由目标 CLI 分组自身配置决定，插件既不启用也不禁用：Codex app-server 启动参数不注入 `--disable multi_agent`，thread config 不覆盖 `features.multi_agent`；OpenCode overlay 保留已有 task 权限，环境中的 `OPENCODE_CONFIG_CONTENT` 原样传递。Loop 固定采用主从协作，与 CLI 自身的隐式子代理配置相互独立；子代理进度展示保持不变。Codex App Server 初始化连接会自动收到新建子线程通知，插件按 `threadId` 分流 `item/agentMessage/delta`，并结合 `collabAgentToolCall`、`subAgentActivity` 与子线程 `turn/completed` 更新每个子代理的独立 assistant 气泡。子线程 `thread/started` 不覆盖父 threadId，子线程 `turn/completed` 不结束父 turn，子代理文本也不进入父回复 final-answer 观察器。

### 当前上下文消息与来源契约

Claude、OpenCode、Kimi Code 与 DSH 共用 Webview 消息形状；各 CLI 的计量口径和来源标记由专题参考维护：

```ts
type ContextTokenUsageMessage = {
  type: 'contextTokenUsage';
  tabId: string;
  tokensInContextWindow: number;
  modelContextWindow: number | null;
  contextWindowSource?: string;
};
```

- Claude：`claude-context-usage.md` 记录请求级计数、精确 `modelUsage[model].contextWindow` 和 `claude-model-window` 来源；无精确窗口时为 `null`。
- OpenCode：`opencode-context-usage.md` 记录最新主会话 `step_finish` 五项计数、精确 `limit.context` 和 `opencode-model-window` 来源；无窗口时为 `null`。
- Kimi Code：`kimi-code-official-reference.md` 记录 ACP `usage_update` / `max_context_size` 与 `kimi-config-window` 来源。
- DSH：`dsh-custom-provider-contract.md` 记录 provider 回退用量的边界；缺失 usage 不显示为 0。
- runner / 宿主按本次请求的会话、模型及 Tab 绑定过滤事件，隔离后台子任务、子代理、重试换绑和迟到回调。OpenCode 冻结配置、有效模型、cwd 和环境，复用有界 JSONL 与模型缓存；额外命令执行器只扩展可选 `envOverrides`，不改变既有 finalText/errorText、任务列表、工具流、watchdog 和重试协议。
- Webview 沿用原布局、主题和 `runCommonCommand` / `compactContext` 消息；OpenCode 与具备交互能力的 Kimi 显示既有压缩入口，DSH 隐藏。来源进入中文 title 和 aria；Claude/OpenCode 等缺测量时不显示初始化占位，不为未知窗口补容量。Kimi 后台收尾身份防护及中文反馈已通过修复后复验，隔离压缩保留显式 tabId。
- 压缩摘要生成步骤的账单不等于压缩后占用；没有可信的新测量就等下一主回合，不能用旧步骤、pre_tokens 或假定零值宣称压缩后立即刷新。

事实源：`src/interactive/claudeContextUsage.ts`、`src/interactive/claudeRunner.ts`、`src/extensionHost/interactiveTurnClaude.ts`；`src/cli/openCodeContextUsage.ts`、`src/cli/openCodeModelCapabilities.ts`、`src/cli/openCodeRunOutput.ts`、`src/extensionHost/promptOneShotRuntime.ts`、`src/extensionHost/openCodePromptRunTemplate.ts`、`src/cli/commandRunner.ts`；`src/webview/viewContentScript/taskListAndUi.ts`、`src/webview/viewContentScript/settingsAndOverlays.ts`、`src/webview/viewContentScript/windowMessageDispatch.ts`、`src/webview/viewContentStrings.ts`。回归路径与证据边界按原来源 `.ch/docs/exec-plans/completed/2026-11/2026-11-10-cli-compaction-context-adaptation.md` 见[测试计划删除审计](../exec-plans/migrations/test-plan-removals/2026-11-11-nov-active.json)，对应实施范围见 `.ch/docs/exec-plans/completed/2026-11/2026-11-10-feature-cli-compaction-context-adaptation.md`；不把模拟桥验证当作真实 Extension Development Host 点击。

### Claude

- 使用 `@anthropic-ai/claude-agent-sdk`
- 优先尝试复用用户设置的 Claude 可执行入口
- 同步传入当前模型、工作目录和 `user/project/local` settings
- Loop+ 子任务隔离项目指令时仅加载 `user` settings，继续保留用户级 MCP / 搜索工具配置，并继续使用 `bypassPermissions`；普通会话及经典 Loop 子任务加载 `user/project/local`
- 通过 SDK session 做会话续接
- Claude 实时工具调用与 transcript 恢复复用宿主 trace 投影。Bash 在两处都记录为工具调用，正文沿用 `exec <命令>`，单独显示为命令气泡。Claude 结果沿用本地化的独立结果气泡。宿主保留调用方已确认的消息类别，文本 trace 继续按既有首行规则处理。
- SDK 的 `allowedTools` 用于免审规则以及任务工具 opt-in，不是限制所有可用工具的白名单；不设置 `tools` 以保留 CLI 默认工具。执行模式使用 `bypassPermissions` 与 `allowDangerouslySkipPermissions: true`，plan 仍使用 `plan`；这些配置不能修复外部网络服务或让未暴露工具自动出现。
- `src/cli/claudeToolPolicy.ts` 为 SDK 每轮输入和 CLI 单次调用统一附加兼容提示，保留原始需求；续聊、恢复和隔离子任务同样覆盖，原生 `/compact` 不追加提示。当前接入中 WebSearch 返回空结果，WebFetch 多站点域名检查失败；SDK `disallowedTools` 为 `WebSearch/WebFetch`，补充提示要求用 Bash/curl 查询公开网络，上海天气示例为 `curl -fSL --connect-timeout 10 --max-time 30 "https://wttr.in/Shanghai?format=j1"`，按 `weather[].date` 核对日期。PowerShell 用 `curl.exe`，失败须保留真实原因，不能把空结果或其他日期当成功。
- 当前接入实测 Glob/Grep 未暴露；先用 ToolSearch 确认，再用 Bash 的 `rg --files` / `rg -n`，缺少 rg 时 Linux/macOS 使用 find/grep、PowerShell 使用 Get-ChildItem/Select-String。原生 Read/Write/Edit/Bash、任务跟踪和 Agent 经实际调用可用，继续优先使用；其他工具仅按实际失败做有授权的命令替代，不绕过权限或 plan，也不伪造子代理执行。
- 天气示例在 curl 后接已安装 Node 的 JSON 解析，保留日期、日最低最高温、小时天气及基础现况，剔除有时区歧义的观测时间和冗余字段。原始 wttr.in 响应可能超过工具输出预算，只看到 2KB 预览时不能猜日最低最高温；缺少 Node 时用已安装 Python 或 Read 完整结果，无法核对则明确未验证。PowerShell 内联参数引号不兼容时把同一解析脚本写到授权临时 `.cjs` 再执行；不安装额外依赖。NotebookEdit 的修改读回、TaskStop 停止本次创建的后台任务也已在临时目录实测成功。
- 面板“常用命令 -> 压缩上下文”在 Claude 下优先直接发送官方 `/compact` slash command，并通过 SDK `status=compacting` / `compact_boundary` 事件判定原生压缩完成；若当前 Claude 环境明确不支持原生 compact，则回退到旧的“生成摘要后切新会话”兼容方案
- 面板“工具设置 - AI任务配置”开启“执行后自动压缩上下文”后，Claude 的已有会话任务会在成功结束且执行超过 5 分钟后走一次压缩（含 `/compact` 原生能力与兼容回退路径）；任务中断、报错或执行不超过 5 分钟不触发
- Claude Code 2.1.118 的官方 CLI 帮助已提供 `--effort <level>`，取值为 `low`、`medium`、`high`、`xhigh`、`max`
- 插件交互 Runner 优先通过 SDK `extraArgs.effort` 传递新版思考力度；若旧 Claude Code/SDK 不支持该参数，则回退到 `maxThinkingTokens`
- 插件 one-shot Claude 调用默认通过 `thinkingArgs.claude.*` 拼装 `--effort <level>`；`off` 默认不再追加旧版 `--max-thinking-tokens 0`
- Claude 交互 Runner 的任务列表除了兼容 `TodoWrite` 外，还会从 `TaskCreate` / `TaskUpdate` / `TaskList` / `TaskGet` / `TaskStop` 工具调用及结果中归一化出 `{ text, done }`，供 AI 对话面板实时展示
- OpenCode JSONL `tool_use` 的 `todowrite` 任务列表主格式为 `part.state.input.todos[]`，单项至少读取 `content` 与 `status`，并兼容 `metadata.todos` 和 JSON `output`；`completed/done` 等完成态归一化为 `done=true`，`pending/in_progress` 保持未完成，显式空数组用于清空任务列表。前台与并行 OpenCode 运行都会定向更新对应 conversation tab：专用 `taskListUpdate` 是主通道，同一 `traceSegment` 携带的 `taskListItems` 是原子回退；扩展宿主缓存仍在运行的最新列表并在 panel state 重建后重放，Webview 的 `setMessages` 仅在 tab 空闲时清空 external 列表。调试日志事件 `opencode-task-list-forwarded` 记录来源、tab、任务数和完成数。
- Webview 对 tool-use trace 的已知稳定工具名做展示层本地化，中文界面优先显示“读取文件 / 查找文件 / 搜索文本 / 执行命令 / 应用补丁 / 更新任务列表 / 获取网页”等标题；命令、路径、正则和未知工具名不翻译，存档原文不改写。

### OpenCode

本节描述插件当前接线。标明 `1.17.16`、`1.17.18` 或 `1.18.32` 的条目是对应 CLI 版本的历史协议观测，不视为当前版本兼容保证；OpenCode 上下文协议的验证日期、固定版本与限制见 [上下文占用专题](opencode-context-usage.md)。

- OpenCode 是 Codex、Claude 之外的新支持目标，按插件通用 CLI 配置、统一 UI、统一会话存档和统一配置读取接入
- 命令与参数读取 `sinitek-cli-tools.commands.opencode` / `sinitek-cli-tools.args.opencode`
- OpenCode 1.17.16 的根命令和 `run` 子命令都支持官方 `--auto`：自动批准未被显式拒绝的权限请求。插件在 `src/cli/commandRunner.ts` 的共享 OpenCode 参数构建路径集中注入并去重该参数，因此普通消息、one-shot、并行任务、Loop 主任务/子任务、续跑与唤醒统一获得 `--auto`，无 prompt 的终端启动则为 `opencode --auto`
- one-shot / 并行任务通过 `opencode run --auto --format json --print-logs [message..]` 启动；OpenCode 1.18.32 的历史观测是在 provider 请求结束前没有 `--format json` 事件，因此 stderr 日志只用于证明进程已启动，不进入 trace 气泡。插件把 prompt 作为 `run` 子命令消息参数，而不是根命令 positional。启用内部子代理监控时，先运行 `opencode serve --hostname 127.0.0.1 --port <localPort>` 并等待 `/global/health`，再附着父任务。configured attach、managed server 启动、Basic auth env override、ready wait、不可用降级和 disabled monitor 由 `src/extensionHost/openCodeSubagentRuntime.ts` 承载。one-shot 与并行任务消费 stdout JSONL 的 `text`、`reasoning`、`step_start`、`tool_use` 事件；子代理活动通过服务公开 API/SSE 获取，不读私有 SQLite。任务结束、报错或停止时清理服务、订阅和轮询。
- **Vibe 父轮与续轮的正文通道。** 受管服务选中 `managed-server` prompt 分支时，`openCodePromptRunTemplate` 通过 `runOpenCodeManagedPrompt` 使用 HTTP `POST /session/:id/message` 提交一条原生用户消息，正文不进入 CLI argv 或 stdin。提交前核对实际工作目录、会话和本轮模型选择；订阅事件后才发送。响应须关联同一工作目录、会话、提交用的用户消息 ID、provider/model，并包含完整终态及非空 assistant 文本 parts，才作为本轮结果交给上层。`onPromptSubmission` 在 POST 前标记进入提交阶段。该标记之前的准备失败仍可按既有隐藏重试预算处理；标记之后响应丢失或结果不完整时不能确定服务是否已执行，不重复提交正文、不回退 CLI stdin，按失败结算并等待当前受管运行时释放。
- 选择 `configured-attach` 时仍由 `commandRunner` 启动 CLI。若输入带 `vibeParentConfig` 或 `vibeContinuation`，正文通过 UTF-8 stdin 一次写入并结束输入，`run`、format、print-logs、attach、session、model 和 variant 等参数仍留在 argv。认证环境只在最终参数的 `--` 之前恰有一个 `--attach` 端点且精确等于本实例 URL 时复用；这不会把认证应用到任意外部端点。普通非委派调用和独立摘要不因 CLI 名称或角色自动进入 Vibe stdin 分支，继续按各自既有路径执行。受管服务路径通过隔离构建和 128 项定向回归，私有桌面验证已通过，共享桌面组合仍待验证。对应契约见 [prompt 模板](../../../src/extensionHost/openCodePromptRunTemplate.ts)、[受管 HTTP 消息与回包核验](../../../src/cli/openCodeManagedPrompt.ts)、[命令执行器](../../../src/cli/commandRunner.ts)、[参数构造与 attach 认证](../../../src/cli/openCodeRunArgs.ts)、[进程输入](../../../src/cli/cliProcessRuntime.ts) 和 [受管服务准备](../../../src/extensionHost/openCodeSubagentRuntime.ts)。
- CLI child process 的 `cwd` 是当前 VS Code 工作区的权威执行目录，runner 同时将 child env `PWD` 设为同一路径。OpenCode 1.17.18 曾观测到内部请求读取 `PWD`：只设置 spawn cwd、继承旧 `PWD=/` 会把会话登记到 global project。此版本观测解释了 cwd/PWD 一致性要求；已绑定错误目录的历史 session 保留原目录，切到正确目录时新建 OpenCode 会话，不改写 OpenCode 数据库。
- OpenCode 1.17.16 的 JSONL 顶层和 `part` 对象使用 camel-case `sessionID` 返回真实 `ses_*`；插件必须在首轮流式输出中接管该 ID，后续同一 tab 才能通过 `--session <ses_*>` 续接。`local_*` 仅是插件消息落盘占位 ID，禁止传给 OpenCode；历史 `local_*` tab 再次执行时先启动新底层会话，捕获真实 ID 后迁移插件消息和 tab 引用，不使用全局 `--continue` 猜测最近会话。
- `--auto` 在用途上对应插件为 Claude 提供的 `--dangerously-skip-permissions` 和为 Codex 提供的 `--dangerously-bypass-approvals-and-sandbox`，但安全语义并不等价：它只自动批准仍处于 `ask` 的请求。默认 `external_directory: ask` 因而可以自动跨目录读写；用户配置、agent 配置或 OpenCode 默认规则中的显式 `deny` 仍优先，插件不会用运行时 overlay 强制改写为 `allow`
- OpenCode one-shot 和并行执行使用同一模板解析每次失败的 stdout JSONL 与 stderr。错误气泡优先展示 provider/API 详情，包括 `APIError` / `UnknownError`、HTTP status、provider message、server `ref`、`responseBody.error.code` 或请求 URL，缺失时使用可用状态、进程错误或退出码。
- 模板在排队隐藏重试前同时检查解析出的 provider 错误和原始失败信息。HTTP 402、明确余额或积分耗尽在首次失败后收口，即使错误只出现在 stdout JSONL。429 和连接中断等暂态错误继续使用原有退避和预算。启动命令自动修复成功后的单次重放使用零隐藏重试预算，启动 ENOENT 仍按原错误对象交给外层自动修复。
- OpenCode one-shot 单次尝试只在启动阶段保留 60 秒空输出 watchdog：完全没有父 JSONL、`--print-logs` stderr 日志、error/status/progress 或子代理会话活动时才按 OpenCode 启动空输出错误收口并进入 hidden retry；首个有效父事件或子代理更新后立即解除 watchdog。后续不再用父 stdout/stderr 静默判断卡死，而由 SSE 加 60 秒子会话快照轮询持续提供进度。进程 `code=0` 退出但当前尝试没有非 thinking assistant 正文时，先用一次 `opencode export` 恢复；仍没有正文时，one-shot 与并行路径同样进入 hidden retry；Loop 后续轮次只认当前尝试的正文，不能借用初始用户消息之后的历史主任务 JSON 判成功。hidden retry 最终耗尽时必须追加可见 system 错误气泡、写入会话存档并记录日志，不允许只留下 trace 或运行态
- 对 Loop 主任务，如果一个已有远端 session 的 `code=0` 空成功响应不含 OpenCode JSON provider error，插件只允许一次 fresh-session retry：不传旧 `--session`、重发完整主任务 prompt，捕获新 `sessionID` 后保留旧 session、复制 UI 消息记录、改绑 tab 与 `LoopTaskRecord` 的 session store。新 session 再次空响应或任意 provider error 继续走通常 hidden retry/错误语义，不能不断创建 session；`/compact` 不是 `opencode run --command` 的稳定恢复入口。
- OpenCode `text` 事件可能把内部思考 wrapper 与最终正文放在同一个字符串中。运行时只识别 `<thinking>`、`<think>`、`<analysis>`、`<reasoning>` 四类 wrapper，按原顺序拆成 thinking / assistant 事件，并从最终正文中排除思考块；reasoning 与历史消息只去除 wrapper 标签，不能使用通用尖括号或 HTML 清洗破坏普通内容。
- OpenCode 当前不进入 `src/interactive/manager.ts` 管理的 Codex / Claude 交互 Runner；普通 AI 任务只读取 active config 内容，并为每次 `opencode run` 生成独立 runtime overlay，不会为对话运行改写用户真实 `~/.opencode/config.json`。
- OpenCode 配置中心只维护模型/Provider 配置 `~/.opencode/config.json`，不再要求或生成 `~/.opencode/.env`；运行时以该单文件配置作为 OpenCode 当前模型配置来源，不从官方全局 MCP 文件回退读取。
- OpenCode 官方全局配置 `${XDG_CONFIG_HOME:-~/.config}/opencode/opencode.json` 顶层 `mcp` 不再由配置中心维护或回写；CodeGraph 只读取用户磁盘上已有配置。
- 配置示例使用严格 OpenCode JSON 口径：`$schema=https://opencode.ai/config.json`、`model=provider/model`、`small_model=provider/model`、`provider`。配置页展示 `myAPI` OpenAI-compatible 主/子模型范例，其中 `model` 对应插件主模型，`small_model` 是 OpenCode CLI 兼容字段并对应插件子模型；provider 凭据使用官方 `{env:VARIABLE_NAME}` 语法，不要求或生成 `.env` 文件，且不再内嵌 MCP 示例以免混淆两个配置文件。
- `provider.<id>.npm` 选择的是 API 协议适配器，不是模型品牌。直接使用 OpenCode 内置 Anthropic / Google / OpenAI provider 时，通常通过 `/connect` 鉴权并使用 `anthropic/...`、`google/...`、`openai/...`，无需自定义 `npm`；需要手写自定义直连 provider 时，对应适配器分别是 `@ai-sdk/anthropic`、`@ai-sdk/google`、`@ai-sdk/openai`。只有请求实际 OpenAI-compatible endpoint 的自定义网关使用 `@ai-sdk/openai-compatible`；即使该网关承载 Claude、Gemini、DeepSeek 等模型，也仍按网关协议使用该适配器。
- OpenAI-compatible 自定义 provider 必须配置 `options.baseURL` 并指向实际兼容 API endpoint；缺少 `baseURL` 会在保存/运行前阻断，未以常见 `/v1` 结尾会继续给出校验提示。`model` / `small_model` 仍应使用 `provider/真实模型 id`；`models.<id>.name` 仅作为展示元数据，不能依赖它把占位 alias 改写成真实模型名。
- OpenCode 模式展示“主模型（model）”与“子模型（small_model）”两个下拉；候选只从当前 active config 的 `provider.<id>.models` 固定结构加载，值始终为精确 `provider/model`，不提供新增、编辑、删除、排序等模型管理入口。
- 普通对话、one-shot 和并行任务使用主模型；Loop 主任务、复核、续跑和唤醒使用主模型，Loop 子任务使用子模型。CLI 没有 `--small-model`，插件切换子模型时通过本次运行的 runtime config overlay 覆盖顶层 `small_model` 兼容字段。
- main/subtask 覆盖按 active config id 隔离，空值跟随顶层配置，配置切换或候选变化会清理失效覆盖；旧 `primary` / `small` 字段仅作为兼容别名读取和迁移。
- overlay 同时固定 effective `model` / `small_model`，保留目标配置的权限和未知字段；不添加或覆盖 `permission.task`，也不注入 `OPENCODE_CONFIG_CONTENT`。它使用随机临时目录、`0700` 目录权限和 `0600` 文件权限，通过 `OPENCODE_CONFIG` 注入，并在 exit/error/timeout/cancel 后清理。
- OpenCode 角色选择只接受 active config 候选中的精确 `provider/model`；裸模型 id、跨 provider 猜测或不在 `provider.<id>.models` 的引用会在启动前拒绝，不能自动补全。
- OpenCode 运行前会对 effective main、effective subtask 和 overlay 后配置做 preflight：缺少有效主模型、角色引用不是当前配置候选、provider/model 已被过滤或配置仍含占位值时阻止启动；OpenAI-compatible provider 缺少 `baseURL` 等未完成配置同样阻断。
- 配置中心不再自动或手动把 Claude / Codex 配置转换为 OpenCode 配置；OpenCode 配置列表只展示原生 OpenCode 档案。历史自动迁移档案不会被删除，但会从新的 OpenCode 配置列表中隐藏，避免继续刷新或复用旧转换项
- Claude 配置中心管理用户级 `~/.claude/settings.json`。卡片默认进入可视化模式，也可切换到 JSON 高级模式；模式切换和保存都会先校验 JSON/可视化状态，无效 JSON 不得清空或覆盖最后一次有效状态。可视化模式定向维护 `model`、`fallbackModel`（最多三个）、`availableModels`、`effortLevel`（`low|medium|high|xhigh`）、常用行为字段、权限规则、API/网关环境变量，以及 `ANTHROPIC_DEFAULT_HAIKU_MODEL` / `ANTHROPIC_DEFAULT_SONNET_MODEL` / `ANTHROPIC_DEFAULT_OPUS_MODEL` 三档模型映射；所有未受管字段基于原始 JSON 保留。
- Codex 配置中心管理用户级 `~/.codex/config.toml` 与既有 `~/.codex/auth.json` 入口。`config.toml` 是 Codex 主配置文件，格式为 TOML，支持可视化编辑和 TOML 源码编辑；插件不展示、读取、写入、备份、导入导出 `~/.codex/.env`，也不删除用户已有文件。Claude 配置页仅做视觉风格对齐 OpenCode，不改变 Claude `settings.json` 的运行时语义。
- Claude、OpenCode、Codex 三组配置可视化参数的 label 右侧提供问号 tooltip；tooltip 说明字段含义、写入目标和注意事项，枚举字段同时列出可选值。三组“查看范例”入口统一放在配置文件名右侧，并与 OpenCode 现有交互风格保持一致。
- 用户控制台若出现 `AugmentExtensionSidecar` 访问 `https://d17.api.augmentcode.com/find-missing` 或 `/record-session-events` 返回 403，应按 Augment 扩展侧鉴权/网络问题记录；本插件 Claude 配置页空白仍优先排查 Webview 渲染、配置 JSON/TOML 解析和初始化数据链路，不应仅凭该 403 判定根因。

#### OpenCode 思考力度与运行参数

- OpenCode 聊天区思考力度与 Codex 使用同一组下拉值：`low`、`medium`、`high`、`xhigh`、`max`、`ultra`。不需要在模型配置里声明 variants，也不读取 `opencode models --verbose` 来决定可选项。未保存选择时下拉和运行参数都回退到 `medium`。
- 官方 Models 文档中的自定义 `variants` 是在内置档位上覆盖或追加，`disabled: true` 才会移除某一个内置档位；配置过的档位不是白名单。因此插件不把已有 `variants` 或 `options.reasoningEffort` 当作下拉限制。
- 选中的思考力度通过 `opencode run --variant <effort>` 传递。`--thinking` 只控制 thinking blocks 是否展示，不能作为推理力度参数。若 `sinitek-cli-tools.args.opencode` 已显式包含 `--variant value` 或 `--variant=value`，显式参数优先，插件不重复覆盖。
- `small_model` 仍是 OpenCode CLI 兼容字段。OpenCode 内部 `small: true` 请求会跳过 variants，实际使用该模型 `options`。Loop/Loop+ 子模型除了记录自己的 `--variant` 外，还会在本次 runtime config overlay 中把所选力度写入对应模型的 `options.reasoningEffort`，不改用户原始配置。Vibe 只使用主模型力度。
- 思考力度按 active config id + 精确 `provider/model` + role 保存。非上述六档的旧值会在刷新时清除。切换 CLI、配置或模型不会沿用另一模型的选择。
- 固定的 `thinkingModeOpencode` 和 `thinkingArgs.opencode.*` 设置已移除；Codex / Claude 的固定 ThinkingMode 和参数映射保持原行为。

### Grok Build

- 普通 Vibe 将 Grok 作为只读委派目标时，使用[隔离的模型会话](../../../src/extensionHost/vibeGrokModelTurn.ts)。宿主按激活配置转交授权文本，首次请求已附规则正文，不要求隔离模型读本地文件或使用任务工具。只有规则补发标记的回复以 `RULES_UNREADABLE` 失败并保留子 Tab。标题和初始化请求留在本机，子进程不持有真实服务凭据。仅在本机回环 Chat Completions 委派中，允许服务回报所选线路名或去掉末尾 `-jw` 的基础模型名。请求仍使用原线路，对其他服务和模型严格匹配。受限工具集无法通过 ACP 核验，禁止回退到带工具的普通会话。
- ACP `session/load` 的身份由 `sessionId` 与 cwd 共同决定。Loop+ Grok 员工将隔离根标识保存在子任务 `executionSession`，重试、修补和后续续接复用相同 cwd；找到旧版记录时，只有 Grok 原生索引唯一指向旧版生成根且该根缺失或为空，才按原 cwd 恢复，并持久化原 cwd 供后续续接。找不到唯一、安全的旧 cwd 时，1.9.x 遗留绑定以带明确上下文提示的新会话继续，仅在新原生 session 建立后更新当前子任务绑定；旧会话文件保留不删除。已有根标识的会话仍严格恢复，恢复失败不回退新会话；首次启动、普通 Vibe 和其他 CLI 不变。
- 原生 `ask_user_question` 使用 ACP 扩展请求 `_x.ai/ask_user_question`（同时兼容 `x.ai/ask_user_question`），不是权限审批。客户端验证 `sessionId` 和问题结构后，仅在开启人工交互的 Vibe/coding 普通任务中复用现有表单；Loop/Loop+、关闭交互或没有回合处理器时返回 `{ outcome: "cancelled" }`，不弹窗。问题支持 `multiSelect` / `multi_select`，选项保留描述与预览，单选/多选均提供独立的可选其他回答。提交按问题原文返回 `{ outcome: "accepted", answers: { [question]: string[] } }`，不是 Codex 的 questionId 协议。人工交互超时将“自行选择最佳方案继续”作为各问题回答；用户拒绝返回原生取消并停止宿主任务，不触发 hidden retry；迟到回答不能进入下一回合。工具错误摘要同时保留 `rawOutput.error` 与 `rawOutput.message`，不能只显示 `tool_execution_failed`。
- 当前上下文用量：`initialize.clientCapabilities._meta["x.ai/statusLine"] = true` 开启原生状态订阅。本机 Grok 1.0.62 验证会发送 `_x.ai/session_notification`，其中 `update.sessionUpdate = "session_status"`、`schema_version = 1`，`context_window.context_tokens` 是当前窗口读数，`context_window_size` 是上限；不能使用其中累计的 `session_input_tokens` / `session_output_tokens`。协议适配同时兼容 ACP `usage_update.used/size`，只接受相同会话的非负安全整数，缺失读数不估算。
- 运行中每次同会话 `response_completed` 使用最近一次响应的 `input_tokens + cache_read_input_tokens + cache_creation_input_tokens + output_tokens` 提前刷新；Grok 缓存输入独立计数、推理包含在输出内，已与 1.0.62 最终原生 `context_tokens` 对照。逐响应值直接替换，不累计 `turn_completed` / `turn_usage`，结束后仍由原生状态快照校准。相同 token 与窗口上限的通知合并，不增加轮询；单次模型响应/工具尚未结束期间保留最近读数。
- 状态快照可能晚于 `session/prompt` 的 RPC result。runner 缓存当前会话的最新用量，保留轻量用量回调至下次 prompt、取消或销毁，冷恢复后的首个 prompt 可回放最新快照。宿主在执行中校验 runId，结束后仅允许仍绑定原 Tab / Grok 会话 / runner 且没有新执行的末尾更新；不把完整状态中的路径等元数据额外加入回放。Webview 共用 `contextTokenUsage` 事件、Codex 标签、占位和悬停详情，合法零值与压缩后的下降均直接显示。

- Grok 主会话自动压缩在同一配置下沿用已核验的验收模型和思考档，并传递当前配置指纹，以复用同一 ACP 运行器。Grok 手动压缩复用 Codex 的“常用指令 → 压缩上下文”弹窗和消息通道 `runCommonCommand/compactContext`；压缩时显示“压缩中”、禁用再次触发并保留“中止”，结束/失败/停止恢复入口。Grok 同时加入全局 `autoCompactContextAfterRun`，仅成功且超过 5 分钟的已有会话触发，3 分钟超时停止，沿用 Loop 主任务并行规则。
- 原生压缩由当前 ACP 会话的 `session/prompt` 发送 `/compact`，不生成插件摘要或切换新会话；冷启动必须成功 `session/load` 原 ID，失败不得回退新建。严格等待当前会话 `_x.ai/session_notification` 中的 `auto_compact_completed` 与 prompt 成功结果，失败、取消、异会话通知或只有普通回复均不算完成。保留原映射，停止/超时释放当前 runner，下一轮可恢复原会话。
- 2026-10-18 在隔离 `GROK_HOME`、Grok 1.0.62、`gpt-6.1-sol`（`chat_completions`、`low`）完成五轮对话 → 释放进程 → 恢复原会话 → 原生压缩 → 续聊验证：上下文由 31432 降至 10825 token，验证口令仍可正确回忆。短会话也可能原生完成但 token 不下降，是否缩减由 CLI 决定；不据此伪造失败或删除会话历史。

- Grok 1.0.62 对部分接口的 Responses SSE `response.metadata` 事件不兼容，可能在正确选择模型后仍返回 `Internal error`。已用同一连接的 `chat_completions` 为 `gpt-6.1-sol` 完成真实 ACP 回答验证；配置与诊断步骤见 `.ch/docs/runbooks/grok-model-config.md`，不要把协议兼容失败误判为模型下拉无效。

- 对话模型候选以当前 `$GROK_HOME/config.toml`（默认 `~/.grok/config.toml`）的 `[model.<配置名>]` 为唯一来源；下拉显示该表的 API `model` 字段，不使用 `name`，缺失、空白或非字符串时回退配置表键。下拉值与 `--model` 参数仍是配置表键，相同 API 模型名的不同配置不合并，刷新同步显示名。普通和 Loop / Loop+ 主从模型下拉均不提供“默认”“管理”项。保留按配置档案保存的有效选择，否则使用 `[models].default` 指向的有效模型，再回退首个配置模型；失效的手工列表不参与候选。
- Grok 模型下拉不再提供刷新图标。配置页保存激活档案后沿用现有自动应用流程；宿主在 `applyConfig` 写入磁盘成功后等待 `onConfigChanged`，由 `postPanelState` 重新读取文件并推送模型与显示名，再返回成功应答。保存档案等变更通知也等待完成，避免保存时旧配置的异步快照覆盖应用后的新快照；保存未激活档案不改变运行配置，应用失败不通知成功。每次真实对话启动前再读文件校验模型，配置非法或没有模型时停止启动并提示；模型选择继续通过 `--model <配置名>` 交给现有 ACP runner，切换模型复用已有 runner 身份校验。
- 配置中心可视化提供模型新增、切换、编辑、删除和默认模型选择；新增配置名称唯一，模型 API 名与连接参数分别编辑，删除默认模型后改指向剩余首项，删除最后一个后清除默认引用。空配置可显式创建模型配置；非法 TOML 不覆盖有效内容。切换模型只读取，不重写空表、密钥或隐藏字段。

- 思考力度的 ACP 参数使用标量：`session/set_config_option` 的 params 为 `{ "sessionId": "…", "configId": "reasoning_effort", "value": "high" }`，不是 `value: { value: "high" }`。2026-10-17 核对 [ACP Session Config Options](https://agentclientprotocol.com/protocol/session-config-options) 并用真实 Grok 1.0.62 验证：嵌套写法返回 `-32602 Invalid params` / `SessionConfigOptionValue`，字符串写法成功，返回列表中的 `currentValue` 为 `high`。Grok 自带 `15-agent-mode.md` 的嵌套示例与该版本实现不一致，不能只照示例改测试夹具。
- 自定义模型没有 `reasoning_effort` 能力选项时，仅设置 `[models].default_reasoning_effort` 不会启用此能力。按 [Grok 配置参考](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/26-config-reference.md) 在 `[model.<id>]` 中声明 `reasoning_efforts`，或由接口 `/v1/models` 提供支持档位。用户选择有效思考档后，插件在启动 Grok 进程前自动检查 `$GROK_HOME/config.toml`，无需手工补字段：显式所选模型优先于默认模型，先按配置键匹配，再按 `model` 字段匹配；只为缺少 `reasoning_efforts` 的当前自定义模型补齐 `GROK_REASONING_EFFORTS`（none、minimal、low、medium、high、xhigh、max）的 `{ value, label }` 列表。已有列表（含空列表）和 `supports_reasoning_effort=false` 保持不变。文本配置示例：

  ```toml
  [model."your-model-id"]
  reasoning_efforts = [{ value = "low", label = "Low" }, { value = "medium", label = "Medium" }, { value = "high", label = "High" }]
  ```

- 预检使用 `src/config/grokReasoningConfig.ts`：同一扩展进程内串行读改写，原子落盘并保留权限和符号链接目标；常规 TOML 表只在文件末尾追加缺失的数组表，保留原文、注释和换行；模型以 inline table 定义时复用现有序列化器规范化写回，保留字段但不保留注释。无有效思考档、无配置文件或没有对应自定义模型时不创建/改写配置。非法配置或文件读写失败时停止启动，显示配置预检错误，不再静默忽略所选档位。
- 自动补齐后仍以 ACP 广告列表为准。能力未广告或所选档位不在已有允许列表时，仍不发送设置、不自动降级，但在首次有 trace 回调的 prompt 显示一次原因；不阻断正常聊天。未配置或不可识别的 thinkingMode 不显示提示。配置预检不更改默认模型、默认思考档、密钥、接口或其它模型。
- 命令名是 `grok`。聊天区下拉和 `CLI_LIST` 都把 `grok` 追加在 Codex、Claude、OpenCode 之后，顺序固定为 `codex`、`claude`、`opencode`、`grok`。OpenCode 内部 id 仍是 `opencode`，可见名称保持不变，Gemini 仍保持移除。会话、模型存储、命令修复、面板状态、工作区设置和命令面板沿用这一份 `CLI_LIST`，不再维护排除 grok 的平行名单。宿主在 cli 为 grok 时启动已有 `GrokInteractiveRunner`。
- 面板主路径对齐 Codex app-server：长驻进程，stdin/stdout 一行一条 JSON-RPC 2.0。复用 NDJSON 拆帧，保留字符串内的 U+2028/U+2029。不刮 TUI，也不把 `grok -p` 当聊天主路径。
- Grok 回放与聊天使用不同投影：`GrokToolCallStream` 按当前回合、sessionId 和 toolCallId 聚合，回放通常仅记录工具开始及规范化终态，完整快照覆盖而非拼接；缺少调用 ID 时保守保留，不按命令文本全局去重。聊天复用同 ID 的 traceSegment 替换，显示工具、必要参数和状态，成功结果不另弹原始 JSON，失败保留简短错误输出。已知 Bash/GrepSearch 字节字段只在 UTF-8 可无损往返时解码；等价输出别名、可还原行号的 ReadFile 文本及重复 ACP 纯文本内容去重，差异、截断与多模态内容仍保留。实现入口为 `src/interactive/grokToolCallStream.ts`，细则见 Grok runbook 的“语义回放与工具气泡”。
- Grok 任务列表以标准 `session/update` 的 `sessionUpdate:"plan"` / `entries` 完整快照为实时来源，无需额外 plan 能力声明；当前未确认独立查询 todo 的 RPC。成功 `todo_write` 的 `rawOutput.TodosUpdated.todos` 同样是完整结果，工具名优先读取 `_meta["x.ai/tool"].name`，兼容 TodoWrite variant；缺少完整输出时才按 ID 与默认 `merge:true` 合并当前回合内已知数据，`merge:false` 替换或清空。只转换成功结果，失败/取消不套用输入，原生与工具派生列表去重。普通多步 Grok prompt 引导原生 todo，Loop 主任务沿用机器协议和隐藏规则。真实 1.0.62 + 隔离本地 API 已验证创建、ID-only 更新、全完成、失败与清空，详见 Grok runbook“任务列表来源与排查”。
- 正文/思考仍实时展示；回放同源分片按固定 1 秒或 32 KiB 合并，保留空白、重复词和顺序。命令目录、标题、用户输入回声、后台任务列表、用量及逐响应内部通知不新增回放条目；有意义的后台/子代理生命周期、压缩、未知事件与 RPC 成功/错误结果保留。计划按实际变化去重并更新现有任务列表，todo 工具不重复展示 JSON。回放与 JSONL 导出消费相同语义记录，历史存档不改写。
- 活动时间独立于回放数量，Grok 同会话通知以最多每秒一次的 runActivity 刷新目标 Tab；不改动其他 CLI 的空闲计算。取消/异常/回合结束排空未完成调用；宿主仅在当前停止调用的同步排空窗口允许写入取消摘要与回放，脱离执行身份后的迟到回调拒绝，复用 runner 时不跨回合聚合。工具标题沿用既有本地化，status/exit_code 等继续使用现有协议字段，无新增自然语言文案。
- 启动参数固定为 `grok --no-auto-update --permission-mode bypassPermissions agent <剩余净化参数> stdio`。`--no-auto-update` 在最前。`--permission-mode bypassPermissions` 是根命令标志，与 `--always-approve` / `--yolo` 同义，只保留一次，并且位于 `agent` 之前。`sinitek-cli-tools.args.grok` 里如果仍有 `--always-approve`、`--yolo` 或 `--permission-mode`，从 agent 参数剥离，不叠两个审批开关。其它用户 agent 参数仍放在 `agent` 与 `stdio` 之间。禁止把 `--dangerously-bypass-approvals-and-sandbox` 或 `--dangerously-skip-permissions` 传给 grok。`stdio` 是最后一个 positional。选中模型时在 `agent` 之后、`stdio` 之前追加 `--model <id>`；空模型省略 `--model`。模型不写入 `args.grok` 或 `~/.grok/config.toml`。
- `initialize` 使用 `protocolVersion: 1`，并且 `clientInfo` 必须同时带 `name` 和 `version`；缺 `version` 时 grok 1.0.60 返回 `Invalid params` / `missing field version`。若 `$GROK_HOME/config.toml`（默认 `~/.grok/config.toml`）里当前所选模型（未显式选择时为默认模型）的 `api_key` 非空，或 `env_key` 指向的环境变量非空，则不调用 `authenticate`，直接 `session/new`。官方自定义模型用这份密钥访问 `base_url`，不走 `grok.com`。否则只从当次 `authMethods` 里选择：存在非空 `XAI_API_KEY` 且提供 `xai.api_key` 时用它，否则用 `cached_token`，再否则用 `grok.com`；都没有则失败并提示 `grok login` 或设置 `XAI_API_KEY`。`authenticate` 只传 `methodId` 和 `_meta.headless`，密钥不进入 RPC，也不从 Codex `auth.json` 复制。
- 随后 `session/new` 传 `cwd` 与空 `mcpServers`。只有 `agentCapabilities.loadSession` 为真，且已有会话 id 不是 `local_` 前缀时，才用映射到的 ACP session id 调用 `session/load`，参数仅 `sessionId`、`cwd`、`mcpServers`。`session/new` 或 `session/load` 返回的 ACP session id 会接管原来的 `local_` 会话，下一轮继续这个 id。`session/load` 的 id 可能只在 `_meta.sessionId`，不能只看顶层 `sessionId`。同一进程里的后续 prompt 复用已有 runner，不再重新 `initialize`。用户正文走 `session/prompt`，`prompt` 为 `[{type:text,text}]`。有正文且 `session/prompt` 的 `stopReason` 为 `end_turn`、`end`、`stop` 或空时，按正常完成结束，不要求正文里再写 `[final_answer]`。`cancelled` 和 `refusal` 不当成完成。这些 `session/update` 进入现有 Codex 气泡通道，不新增气泡组件。`agent_message_chunk` 的 `content.text` 走 assistant 正文气泡，同一条回复的连续 chunk 合并到同一个气泡。`agent_thought_chunk` 走 `onTrace` kind `thinking`，由 `message.kind==="thinking"` 的现有思考气泡渲染。`tool_call` 与 `tool_call_update` 写成以 `tool` 开头且包含 `status` 的既有 tool trace，供现有工具气泡识别。思考和工具不混入正文气泡。空 chunk 不产生空气泡。经过上述聚合、规范化与过滤的 `session/update` 和 `session/prompt` 结果通过与 Codex 相同的 `rawStreamDelta` 回放：`stream` 为 `event`，带当前 `tabId`，正文做 `normalizeRawStreamContent`，末尾没有换行则补一个。解析失败、其它请求配对和客户端应答不回放。`session/prompt` 的 result 仍只是完成元数据，绑定原请求的回放实例，不能变成正文或流入下一轮。
- Grok 的 yolo 模式对应 OpenCode 的 `--auto`。命令行使用根标志 `--permission-mode bypassPermissions`（与 `--always-approve` / `--yolo` 同义），并且 `session/new` 与 `session/load` 都带 `_meta.yoloMode: true`。`initialize.clientCapabilities.terminal` 和 `fs.readTextFile/writeTextFile` 必须为 false。声明 `terminal: true` 时，grok 1.0.60 不在本机执行命令，而是向客户端发 `terminal/create`；宿主答不了或应答形状不对时，curl 这类工具失败。关掉这两项能力后，yolo 会话由 grok 自己执行终端和文件工具。
- Grok 恢复已有会话时，`session/load` 成功后、发送下一条 `session/prompt` 前，使用 `session/set_model` 将本轮所选模型应用到同一个 ACP session；模型切换 RPC 失败时停止本轮，不静默沿用旧模型。新建会话仍通过进程级 `--model` 选择模型。
- 回合停止发送文档中的 `session/cancel`。进程停止、spawn 失败和释放仍先关 stdin，再 `SIGTERM`，最后 `SIGKILL`，并清理进程组；Windows 走现有等价清理。命令解析、`~` / `%USERPROFILE%` 展开和用户级 bin 目录复用 `commandResolution`。
- 聊天区 `#thinkingMode` 在 grok 下的选项顺序是 `off`、`low`、`medium`、`high`、`xhigh`、`max`、`ultra`。已保存的 `max` 或 `ultra` 保持原值，不改写成 `high`。下发值只使用 `none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`。插件的 `off` 映射为 `none`，`on` 映射为 `medium`，`ultra` 映射为 `max`，`xhigh` 仍是 `xhigh`，`max` 仍是 `max`，不把 `on` / `off` / `ultra` 原样传给 grok。只有广告了 `reasoning_effort` 且映射后的值在允许列表中时才调用 `session/set_config_option`；不在允许列表或未广告时不发送、不自动降级、不加 `--reasoning-effort`。`initialize` 上的同名字段只作为旧响应的兼容回退。
- 配置页在 Claude、Codex、OpenCode 之后追加 Grok 卡片，DSH 再追加在 Grok 之后，不调整前面平台的顺序，也不恢复 Gemini。空配置顺序是 `[]`，空 active id 是 `null`；读取缺少 `grok` 或 `dsh` 键的旧存档时只补空数组，并保留已有平台 id。文本模式编辑完整 `config.toml`，非法 TOML 或空文本不覆盖上一份有效内容。可视化复用 Codex 配置页的行、label、问号 tooltip、对齐和主题语义色，只映射 `models.default`、`models.default_reasoning_effort` 和 `model.<id>` 的 `model`、`base_url`、`api_backend`（仅 `chat_completions`、`responses`、`messages`）、`api_key`、`env_key`、`context_window`、`reasoning_summary`（仅 `none`、`auto`、`concise`、`detailed`）、`compaction_at_tokens`。未展示字段保留。不写 `service_tier`、`disable_response_storage`、`wire_api` 或 `requires_openai_auth`。`api_key` 是 `[model.<id>]` 的密钥本身，不知道时写空字符串，不从 Codex `auth.json` 复制；`env_key` 只表示环境变量名。内容为空、加载中、解析错误或字段无效时保存按钮禁用。

- Grok 可视化采用左侧模型列表、右侧参数编辑，不再用“当前模型”下拉切换。“新增”打开单名称输入弹窗，`model` 和表键默认使用该输入，非必需的 `name` 不提供可视化输入或范例、新增时不生成，已有模型中的值原样保留；支持取消、重名校验与回车确认（组词时不提交）。新增模型深拷贝当前项全部参数（含凭据、协议与未知嵌套字段），仅替换 `model` 并省略新项可选的 `name`；每行名称右侧的删除 SVG 确认后只删除该项，删除未选中项保留当前选择；当前项不存在时回退默认/首项，再回退空模板。模型之间不共享嵌套对象，其他 TOML 字段与全局默认语义保持不变。
- 真实 Responses 流可能在正文之后发送当前 Grok 不支持的 `response.metadata` 等事件；这时 ACP 返回错误而非成功。运行器从 RPC `error.data` 和失败 `retry_state` 识别此类错误，返回 `GROK_RESPONSES_STREAM_INCOMPATIBLE`，提示按服务能力改为 `chat_completions`，停止无效重试并销毁故障 runner。不根据模型名称全局改协议，也不将部分正文作为成功结束。修改本机协议时需同步对应配置档案，详情见 `.ch/docs/runbooks/grok-model-config.md`。
- 合并与快照比较只忽略本机真实 Grok 流中逐事件变化的 `params._meta.eventId`、`chunkId`、`agentTimestampMs`；合并记录保留最后一片的 `_meta`。`promptId`、流/回合起点、token 用量、内容注解和未知元数据变化仍构成边界，不按文本相同来删除重复词。

### DeepSeek Harness（DSH）

- 当前交互入口为 `dsh --profile acp`；`args.dsh` 只接受 `--patch`。ACP 可执行模型必须同时属于配置 profile 和当前 `configOptions` 广告，未配置模型不能执行。
- 自定义 provider 字段、凭据注入、默认 `SINITEK_DSH_API_KEY`、回退用量、思考档与取消/压缩边界集中维护在 [DSH 自定义 provider 契约](dsh-custom-provider-contract.md)。上游 `@deepseek-ai/dsh@0.2.1-rc.2` 的完整方法/字段契约见 [DeepSeek Harness API 参考](deepseek-harness-api-reference.md)；该版本是 release candidate。
- DSH/Kimi ACP 隔离探针审计仅代表其记录日期和安装版本，见 [上下文压缩能力核查](cli-context-compaction-audit.md)，不得当作当前通用行为。

### Kimi Code

- 当前 CLI id 为 `kimi-code`，默认可执行命令为 `kimi`；ACP 入口为 `kimi acp`，只允许 `--login` 与 `--region <mainland-cn|global>`。插件本机安装路径使用 `npm install -g @moonshot-ai/kimi-code@latest`；`2.3.2` 是本机记录版本，不代表未来 `latest` 固定版本。
- `~/.kimi-code/config.toml`（可由 `KIMI_CODE_HOME` 改写）承载 provider、凭据和模型。`session/resume` 是恢复路径，不发送 `session/load`、`session/fork`、`session/delete`；每轮通过 `session/set_config_option` 应用已配置并被 ACP 广告的模型/思考选项。
- 完整字段、默认值、平台安装差异、版本日期、权限/ACP 矩阵、`usage_update` 与 `kimi-config-window` 来源见 [Kimi Code 官方资料与插件接入对照](kimi-code-official-reference.md)。

### Pi 当前 canonical 包 1.10.0（2026-12-12）

- CLI 安装统一使用 `npm install -g --ignore-scripts @earendil-works/pi-coding-agent@latest`，当前安装及 registry 交付证据为 `@earendil-works/pi-coding-agent` 1.10.0。`pi --version`、Pi 帮助、发布包元数据和安装器均已核对。此前关于 `@mariozechner/pi-coding-agent` 0.73.1 的记录不是当前 canonical 包，应以本节和当前安装契约为准。
- Pi 档案 v2 保存可选 Agent 目录、旧档案启动覆盖以及三个完整原生 JSON 文档。未覆盖的文件从原 Agent 继承。修改的文档安排到按档案和版本隔离的 `~/.pi/sinitek-agents/` 原生目录，通过 `PI_CODING_AGENT_DIR` 传给 Pi。该目录使用原 Agent 的 Pi 认证来源和原生资源，也允许独立保存当前档案设置。配置中心不读取或编辑 `auth.json` 内容。启用档案隔离且存在原生覆盖时，Agent 上下文文件按内容参与修订计算并快照到修订目录；源 Agent 全局规则仍按有效上下文内容参与 runner 复用指纹。规则编辑器遵循 Pi 的全局上下文优先级，读取和保存当前生效档案 Agent 的首个存在规则文件（`AGENTS.override.md`、`AGENTS.md`、`AGENTS.MD`、`CLAUDE.md`、`CLAUDE.MD`）；变化后同一会话下一回合等待旧 runner 释放再启动，新回合读取新规则，运行中回合不热更新。
- 启动为 `pi --session-dir <scope> [--model <provider/model>] [--thinking <level>] --mode rpc`。会话根固定为 `~/.pi/session`。恢复通常追加 `--session <path>`。若同一 Loop attempt 的工作目录重建，使用 `--fork <path>`，由 Pi 将还原历史放入同一档案/工作区/任务分区并采用当前执行目录。原 schemaVersion 1 的 `sessionDir` 忽略。首次普通对话不预传会话 ID，由 Pi 在 RPC 启动时创建原生 session，再用 `get_state` 返回的 `sessionId/sessionFile` 绑定插件会话。这样兼容官方支持的 `--session <path|id>` 选择已有会话语义，也不会向不支持 `--session-id` 的 Pi 版本传递未知参数。
- Loop+ 并行验收在主任务原生最终答复后记录 Pi RPC `get_state` 的会话、模型和思考档位，并在每次 RPC `clone` 前复核主任务和档案。每个 reviewer 在独立临时目录先运行一次固定握手，使种子会话落盘，再核对 `clone` 产生的新会话 ID 与继承消息数。分支独立回复「已就绪」后才接收冻结交付材料。工具、扩展、MCP 和自动压缩、重试均禁用。档案需要 OAuth、凭据命令或无法复现原生模型时，交由主任务验收。
- Pi 会话元数据按工作区和 UI 会话 ID 持久化原生 JSONL 路径。并行验收准入核对该路径与 `get_state.sessionFile`，并用 RPC 的 `sessionId` 标识原生主会话。恢复沿用同一映射，删除 UI 会话时清理元数据映射。
- Pi runner 的查找与登记共用档案配置和全局规则的组合指纹。启动后由实际原生会话文件及常规启动参数决定下一回合能否复用。若文件在首次回合落盘时才可读，回合仍持有该 runner 且原生 ID 匹配时更新登记。复用已就绪进程时读取当前 `get_state`。
- 配置中心 Pi 卡片的「执行」复制交互式终端启动命令 `pi`。宿主为面板启动补充原生 RPC 参数和档案环境。
- Pi Skills 位于 Agent 的 `skills/`。Agent MCP 配置使用 `mcpServers` 原生结构，支持 stdio 或 streamable HTTP。MCP 由 Pi 原生管理，已保存的档案 MCP 文档继续兼容。Pi 工作区 MCP、扩展和技能继续遵守 Pi project trust。
- Pi 1.10.0 同样原生发现 `extensions/`、`prompts/`、`themes/` 以及 `settings.json` 声明的资源。配置中心保留这些文件与设置，专门管理页暂缓。Extensions 可执行代码且有 Pi 自己的加载生命周期，prompt templates 使用 Pi 原生 Markdown/slash command 流程，themes 面向 Pi 终端界面。当前 VS Code 配置中心已有 Skills 管理与原生 JSON 编辑可复用。
- `src/interactive/piRpcClient.ts` 在 stdin/stdout 使用逐行 JSONL，以字符串 ID 和 command 关联响应，并把异步记录转发为事件。`message_update` 的正文位于 `assistantMessageEvent.type === "text_delta"` 的 `delta` 字段。Pi turn 只把该正文增量送入 assistant 文本，不把 thinking 或 tool-call 增量拼入正文。官方 Pi RPC 的 `prompt` 成功回执是没有 `data` 的确认记录，表示准入已成功，旧版本带 `data.disposition` 的 `started` 和 `handled` 也兼容；`handled` 仍直接完成。已启动的任务等待 `agent_settled`，旧版只发 `agent_end` 时则在确认原生状态空闲后收口，即使工具执行或模型响应超过 120 秒也继续接收原回合的事件。`compaction_end` 只结束压缩，后续自动续跑仍属于原任务。RPC 命令回执单独计时。`agent_end` 仅表示阶段结束，`abort` command response 本身不代表 prompt 已结束。Pi「暂停并发送」先等待 prompt 准入，以免准备中的 prompt 在停止请求后才启动；已准入的 prompt 等待 abort、`agent_settled` 和原生空闲状态确认。准入超时、已有回合冲突或停止无法确认时，不自动重放输入，淘汰旧 runner，并在后继调用前等待旧进程退出；沿用同一原生 session file。确认失败时保留用户草稿。`steer` 和 `follow_up` 接受官方无 `data` 的成功回执以及旧版 `handled`、`queued` 回执。回执只确认 Pi 受理追加，模型是否消费需另核对后续输入。
- `get_session_stats.contextUsage` 缺失、null、窗口无效或 tokens 为 0 时保持未知并隐藏标签；只展示原生快照中的有效正 token 数，不使用跨会话累计值。Vibe 回合开始、完成的 assistant 响应、压缩结束及回合收口时刷新；按请求序号丢弃迟到快照，避免旧的未知值覆盖新用量。小于 50 tokens 时直接显示精确数量，避免格式化为 `0k`。
- Pi 压缩有三种路径。`set_auto_compaction` 控制 Pi 自身在接近上下文上限时的自动压缩。面板手动压缩和插件执行后自动压缩均调用原 runner 的 `compact`，等待 RPC 成功响应及 `reason: "manual"` 的 `compaction_end`。插件按全局开关、成功且严格超过 5 分钟触发，宿主超时为 3 分钟，用量未知也可触发。执行后调度使用原回合的 cwd，并复核工作区、档案、Tab、运行版本和 runner。发出 RPC 前核对原生 session ID、会话文件映射、会话头 cwd 和空闲状态，结果回写前再检查归属。Loop/Loop+ 子任务先提交完成回报，再按同会话顺序压缩，最后清理仍归属该调用的旧 Tab。其他会话可继续运行。
- Pi 的普通模型提问和权限请求未接入面板表单。Pi RPC 的通用 `extension_ui_request` 缺少可验证的模型提问工具与权限分类契约。
- PI-10 的隔离模型配置将当前 Codex Responses 配置映射到 Pi 原生 `openai-responses` provider/auth，测试模型为 `codex-proxy/gpt-6.1-sol`。两个新建 Pi 1.10.0 RPC 进程均成功完成带唯一标记的真实模型调用，并取得正常结束事件及原生 stats。Pi 1.10.0 对未设置 `thinkingLevelMap` 的自定义模型只公告 `off`、`minimal`、`low`、`medium`、`high`；`set_thinking_level` 接受 `xhigh`/`max` 命令却静默回读为 `high`。在隔离模型配置写入 `xhigh: "xhigh"` 和 `max: "max"` 后，RPC 公告与状态回读均可确认 `xhigh`、`max`。此映射是请求档位的必要配置，不代表远端 provider 实际执行能力已验证。`contextWindow=128000` 是 Pi 对未显式配置窗口的自定义模型所用默认 metadata，服务端上限未知。价格未验证。文档不包含密钥、私有 endpoint 或其它运行数据。
- 已验证的离线/原生 CLI 行为包括 CLI 与 profile 启动、JSONL RPC 查询、原生 session 恢复、模型配置调用、thinking 广告与原生 stats。测试覆盖 JSONL runner、host turn、模型/thinking 选择、上下文状态和手动 compact。[PI-08 开发宿主验证](../exec-plans/completed/2026-12/2026-12-12-feature-pi-cli-integration.md#当前结论)覆盖正常面板调用、会话恢复、追加被模型消费、用量刷新、手动压缩，以及单个公告模型和 thinking 的应用。[Vibe 自动压缩宿主实测](../exec-plans/completed/2026-12/2026-12-14-feature-pi-auto-compaction.md#测试与清单同步)覆盖真实时长门槛、同会话压缩和排队交接。验证命令与结果包括 `npm run build`（退出 0）、`node --test dist/test/cli/installer.test.js dist/test/cli/piConfig.test.js dist/test/config/piConfig.test.js`（14/14）、`node --test dist/test/interactive/piRunner.test.js dist/test/extensionHost/interactiveTurnPi.test.js dist/test/core/contextCompactionRunner.test.js dist/test/core/piContextCompaction.test.js dist/test/extensionHost/piContextCompactionCommand.test.js`（95/95）、`node --test dist/test/config/cliPageConfigCoverage.test.js dist/test/config/piConfigPage.test.js`（59/59）、`npm run test:page`（579/579）和 `node /Users/fangjiawei/work/tmp/20261212/pi-model-setup/smoke.cjs`（两个 Pi RPC 进程调用成功，退出码 0）。

#### Windows 经典 Loop 中断时查看 Pi 请求诊断

扩展日志初始化后，带诊断接线的 Pi 交互调用会把 `pi-prompt-lifecycle` 写入 `%USERPROFILE%\.sinitek_cli\logs\sinitek-cli.YYYY-MM-DD.log`。关闭「调试日志」时仍会写入。每行格式为 `[UTC 时间] [INFO] pi-prompt-lifecycle | {JSON}`，文件名按本地日期分组，滚动文件追加数字段，如 `sinitek-cli.2026-12-16.1.log`。JSON 仅保留请求关联 UUID 和有限的状态、耗时及退出字段，省略提示词、回复、错误原文及私密路径。

在运行 VS Code 的 Windows 用户下打开 PowerShell。把示例的起止时间改为故障前后时间，写明本地时区偏移，范围尽量包含请求写入到结算或退出。先从 `written` 记录找候选 UUID，再把示例 UUID 替换成要检查的 `correlationId`。若时间相近的候选有多个，逐个核对各自的事件顺序。命令按本地日期、滚动文件编号和文件内行序读取，只输出排障字段。

```powershell
$from = [DateTimeOffset]'2026-12-16T23:58:00+08:00'
$until = [DateTimeOffset]'2026-12-17T00:04:00+08:00'
$logs = Join-Path $env:USERPROFILE '.sinitek_cli\logs'
$pattern = '^\[(?<time>[^\]]+)\] \[INFO\] pi-prompt-lifecycle \| (?<json>\{.*\})$'
$events = for ($day = $from.LocalDateTime.Date; $day -le $until.LocalDateTime.Date; $day = $day.AddDays(1)) {
    $files = Get-ChildItem -LiteralPath $logs -File -Filter ("sinitek-cli.{0:yyyy-MM-dd}*.log" -f $day) |
        Sort-Object { if ($_.Name -match '\.(\d+)\.log$') { [int]$Matches[1] } else { 0 } }
    foreach ($file in $files) {
        foreach ($entry in (Select-String -LiteralPath $file.FullName -Pattern $pattern -Encoding UTF8)) {
            $groups = $entry.Matches[0].Groups
            $time = $groups['time'].Value
            $stamp = [DateTimeOffset]$time
            if ($stamp -ge $from -and $stamp -lt $until) {
                $groups['json'].Value | ConvertFrom-Json |
                    Select-Object @{n = 'time'; e = { $time }}, correlationId, method, phase,
                        elapsedMs, reason, result, disposition, errorKind, exitCode, signal, teardownStarted
            }
        }
    }
}
$events | Where-Object phase -eq 'written' | Select-Object time, correlationId
$id = '80ace0ab-4d0e-485b-9c40-4bc876ce0783'
$events | Where-Object correlationId -eq $id | ConvertTo-Csv -NoTypeInformation
```

同一 UUID 的 `written` 表示宿主调用 stdin 写入。匹配的 `ack` 带 `disposition: started` 或 `handled` 才确认 Pi 受理。比较这些记录与 `method: compact`、`phase: event` 的行序，判断压缩发生在受理前还是受理后。

- **压缩失败后正常结算**。压缩记录从 `result: started` 到 `result: error`，同一请求随后仍可收到 `agent-settled`，并记录 `phase: settled`、`result: success`。用最终的 `settled` 判定请求结果。
- **受理超时**。同一请求出现 `phase: timeout`、`errorKind: timeout` 和失败结算。若清退期间收到该请求的匹配回执，它记录为 `late-response`，该次请求仍保持失败，宿主清退旧进程时不会重发原请求。
- **进程异常退出**。同一 UUID 的 `process-exit` 带 `teardownStarted: false` 表示宿主观察到退出时尚未发起清退。用该记录与成功 `ack` 的先后区分受理前和受理后退出，并核对 `exitCode` 或 `signal`（若有）和失败结算。超时后的退出若带 `teardownStarted: true`，退出发生在宿主发起清退之后。

没有 `correlationId` 的 `unmatched-response` 可能是旧回执，时间相邻不足以把它归入当前请求。历史日志若缺少该诊断或关键阶段，只能记录证据不足，无法据此反推中断根因。

请求时序、关联和脱敏沿用 macOS arm64 上通过的 59 项合成回归，范围包括 Pi runner、回放、宿主回合、验收传输和 logger。上面的命令已在 macOS PowerShell 7.2.24 中用合成日志验证跨午夜、滚动文件排序和 UUID 筛选。Windows 原生 Pi 中断和 Windows PowerShell 执行尚未验证。

## 3.5 工具设置存储

- 通知与窗口提醒的全局开关同样写入 `~/.sinitek_cli/settings.json`；打开工具设置时同时重读全局文件和当前工作区文件，回显跨窗口修改。全局和工作区字段更新均按最新磁盘文档合并并原子保存，旧版 VS Code 应用级通知值仅在新文件缺少对应字段时迁移一次。
- 工具设置中的全局项（`debug`、`autoAddEditorContextTags`、`autoCompactContextAfterRun`、`locale`、`macTaskShell`、`loopPlusDecisionSubtaskMax`、`historyRetentionDays`）写入 `~/.sinitek_cli/settings.json`。其中 `debug`、`autoAddEditorContextTags`、`locale`、`macTaskShell`、`historyRetentionDays` 位于“常规配置”Tab，`autoCompactContextAfterRun`、`loopPlusDecisionSubtaskMax` 位于“AI任务配置”Tab；`loopPlusDecisionSubtaskMax` 默认 6，范围 1–20，共用于经典 Loop 每批派发、Loop+ 单次 `dispatch` / `accept` 校验及生产并发容量；“工作区”Tab 的同名覆盖优先于全局，留空/清空继承全局，最终回退默认 6，运行时从当前工作区即时读取；历史全局键 `loopPlusSubtaskMaxRounds` 与任务记录中的同名字段均忽略，不参与调度；`historyRetentionDays` 默认 30 天，范围 1–3650 天，并统一约束日志、会话、提示词历史、任务记录和 Loop 记录的保留期限；核心链路性能日志位于 `~/.sinitek_cli/logs/sinitek-cli.performance.YYYY-MM-DD.log`，每 12 小时随历史清理读取当前期限，默认 30 天；临时目录仍使用独立的 1 小时清理策略
- 工具设置中的项目级项（如 `interactiveModeByCli`、可选 `loopPlusDecisionSubtaskMax`）写入 `~/.sinitek_cli/workspace-settings/<workspaceKey>.json`。旧工作区 `autoCompactContextAfterRun` / `autoCompactContextBeforeRun` 只作为全局自动压缩设置的迁移输入；全局字段缺失时迁移当前工作区值，成功迁移或用户更新全局设置后移除对应旧字段。旧 `multiAgentEnabled` / `codexMultiAgentEnabled` 已停用，读取时忽略且不迁移。
- 工具设置“工作区”页中的 harness 骨架开关控制当前工作区基于 harness scaffold 的插件侧记忆层，默认关闭，并写入 `~/.sinitek_cli/workspace-settings/<workspaceKey>.json` 的 `workspaceMemoryEnabled`。配置解析采用“显式 false 防误开优先”：兼容旧字段 `memoryEnabled=false`、`globalMemoryEnabled=false`、`workspaceMemoryEnabled=false` 命中对应作用域时，运行时必须关闭对应长期记忆行为。
- 用户开启该开关时，扩展先弹窗确认；确认后才补齐当前工作区 harness scaffold：`.ch/`、`.agents/`、`ARCHITECTURE.md`、根级 `AGENTS.md` 的幂等追加模板、只引用 `AGENTS.md` 的 `CLAUDE.md`，以及忽略 `.codegraph/` 的根级 `.gitignore`；已有 `CLAUDE.md` 保持原样，已有 `.gitignore` 只补充缺失的 `.codegraph/` 条目。扩展激活、工作区切换和首次 recall / inject / 持久化不再无条件安装 scaffold。
- 确认初始化后，扩展会在当前工作区终端启动 `codegraph install --target codex --location global && codegraph init`，用于自动安装/初始化 CodeGraph；该过程可见且不阻塞工具设置保存。
- 骨架安装成功后，扩展会二次弹窗询问是否初始化 `ARCHITECTURE.md`；用户确认后，扩展侧把当前 AI 对话切到 `coding` 模式，并通过现有 `runPrompt` 链路复用当前 CLI 分组、配置和模型发起架构分析任务。用户取消时不影响 harness 开关保存或 CodeGraph 初始化。
- 长期记忆关闭后，插件只允许查看、导出和删除已有记忆；不得创建、更新、自动提取、召回、注入或更新 memory 目录元数据。关闭插件侧长期记忆不会关闭 Codex / Claude / OpenCode 外部 CLI 自带记忆、历史、压缩、配置或账号侧能力。OpenCode 官方另有上下文压缩能力：TUI slash commands 文档列出 `/compact`，alias `/summarize`，用于 compact current session；配置文档提供 `compaction.auto`（默认 `true`）、`compaction.prune`、`compaction.reserved`，CLI 环境变量列表包含 `OPENCODE_DISABLE_AUTOCOMPACT` 用于关闭自动压缩。插件的“执行后自动压缩上下文”和手动压缩按钮可把 OpenCode 纳入支持范围，但实现口径必须区分 Codex app-server/Claude 交互 Runner 与 OpenCode 非交互 fallback：无法附着既有 OpenCode 会话时，只能发送官方 slash command 或等待 runtime 子任务提供可靠路径。
- 长期记忆热区位于当前工作区 `.ch/docs/memory/`，generated recall 产物位于运行态目录 `~/.sinitek_cli/memory-generated/<workspace>/memory-index/`。插件侧踩坑记录写入 `.ch/docs/runbooks/PITFALLS.md`。运行总结或失败回复中出现明确失败、阻塞、回滚、踩坑等信号，并伴随根因、规避或验证线索时，运行时可写入结构化坑点条目；这些条目会进入 generated recall 和 prompt 注入。该写入同样受长期记忆总开关限制。
- 自动提取还有二级条件：`memoryAutoExtractAfterCompact` 只允许 compact 成功后的提取，`memoryAutoExtractAfterLoopTask` 只允许 Loop 任务完成后的提取；二者默认关闭，且必须在总开关和对应作用域开启时才允许新增或更新当前工作区 `.ch/docs/memory/` 与相关 generated recall。
- 运行时会兼容读取旧的 VS Code `sinitek-cli-tools.*` 配置值，但工具设置面板本身以 `~/.sinitek_cli/` 下的数据为主

### Vibe 自动压缩与队列交接

普通 Vibe 成功后满足自动压缩条件时，先运行压缩再放行排队提示词。模型结果仍立即记录完成，`runStatus:end` 等到压缩终态才发布一次；压缩未实际启动时由原任务发布。交互式 CLI 与 OpenCode one-shot / 并行执行共用此约定。压缩停止或超时发布 `stopped`，队列保持暂停，原任务不再补发成功状态。

`scheduleAutoCompactAfterPrompt` 通过 `onStarted` 确认压缩已接管状态发布。`runContextCompactionWithDeps` 的异步等待响应停止，并在准备返回、注册 runner 停止句柄与读取原生结果后复核运行身份，旧压缩不再操作后续任务的 runner 或回写其会话。Loop 主任务压缩与派发重叠、子任务完成回报后后台压缩保持原有交接。

## 4. 模式与参数映射

### thinking mode

所有 CLI 的指令 trace 气泡共用 renderer，不再生成命令副标题。主标题、用途标签、折叠摘要、展开正文和复制行为不变；命令与文件路径仍保留在摘要或正文中。配置页可导入范例中已存在的独立思考力度统一使用 `high`，不新增无必要字段，不改写能力枚举、历史测量或用户配置。

插件对外暴露统一的 thinking mode，但实际映射按 CLI 各自处理：

- Codex：映射到 reasoning effort / 相关参数，支持 `low`、`medium`、`high`、`xhigh`、`max`
- Claude：优先映射到 Claude Code `--effort`；旧版本兼容回退到 `maxThinkingTokens` 和 SDK 选项
- OpenCode：按插件通用 CLI 参数拼装接入；当前通过 `opencode run` one-shot / 并行路径执行，不声明交互 Runner 支持
- Grok Build：只发送官方档位 `none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`；`off -> none`、`on -> medium`、`ultra -> max`
- Kimi Code：运行时不改写档位——只下发 ACP `thinking` 选项真实广告过的值，广告里没有就报错并保留服务端确认值（`off` 不转发、`ultra` 不改写成 `max`）。面板只暴露 `low`、`medium`、`high`、`xhigh`、`max` 五档；旧持久化值在 Webview 归一化（`on -> medium`、`ultra -> max`、`off -> low`）后再走 ACP 校验。实际可用档位由 `[models."<别名>"].support_efforts` 决定，env-only 通道只有 `off`/`on`
- ZCode：只下发当前会话快照 `settings.thoughtLevel.available` 中的值。`off` 与 `on` 不转发，`ultra` 不改写成 `max`。本机 `glm-5.3-flash_sub-coco` 在 ZCode 0.17.0 上 advertised `low`、`high`、`max`，默认 `max`。未 advertised 的档位不得写入。

### ZCode

- CLI id 是 `zcode`，显示名 ZCode，命令默认 `zcode`。顺序在 `kimi-code` 之后。
- Windows、macOS、Linux 的安装命令统一为 `npm install -g zcode-app-cli@latest`。缺失时切换 ZCode，复用公共“一键安装”提示并在 VS Code 终端执行命令，随后清空安装检测缓存；已安装时不提示、不重复安装。配置页「安装」复制同一条命令，不执行安装。已有桌面应用附带的 `zcode` 命令继续兼容，版本检查使用 `zcode --version`。
- 普通 ZCode 继续使用配置命令。委派隔离启动将经核验的绝对发行入口绑定到执行租约，并只向子进程传递继承 PATH 中的绝对目录；空项和相对项会随子进程 cwd 改变解释，含空格的绝对目录可用。该 PATH 过滤已进入共享实现并有定向回归覆盖。过滤后没有绝对目录时，在 `--version` 核验前以 `PERMISSION_UNAVAILABLE` 拒绝，尚未启动协议会话。真实桌面验证中 PATH 前置满足，发行入口和版本核验、Protocol 1 启动、同会话工具预览、受控 MCP 子进程 PID 与授权工作区握手匹配，以及准备期、预览前和发送前授权复核均已到达；但完整执行来源（包括插件、hook 等）仍无法核验，故在 `session/send` 前以 `PERMISSION_UNAVAILABLE` 拒绝且未提交正文。PATH 前置失败与启动后的来源证明不足是不同阶段，不能写成目标执行成功。[ZCode 委派启动](../../../src/extensionHost/zcodeDelegationTrustLaunch.ts) · [PATH 与来源门禁回归](../../../src/test/extensionHost/zcodeDelegationTrustLaunch.test.ts)
- 交互协议是 ZCode Protocol 1，启动 `zcode app-server --stdio --mode yolo`。请求形如 `{id, method, params}`。带 `jsonrpc` 的信封会被拒绝。它不是 ACP，也不复用 Grok 或 DSH 的 ACP 方法。
- 会话：`session/create` 新建，`session/resume` 恢复 `sess_` 前缀会话，`session/subscribe` 使用 `desktop-continuous`，`session/send` 发送提示，`session/stop` 停止当前回合，`session/close` 释放。创建期间客户端必须回答 `session/requestRuntimePreferences`。
- 流式事件通过 `session/event` 接收。兼容旧 `part.delta` 的 `text` 与 `reasoning`；ZCode 0.17.0 的正文、思考和工具输入来自 `model.streaming`，工具生命周期来自 `tool.updated`。工具输入按 `toolCallId` 聚合，`scheduled`、`started` 与 `result` 复用同一消息 ID 更新 Codex-compatible trace 气泡；Shell 命令使用 `exec <command>`，其它工具使用 `tool:` / `tool result:` 结构。回合结束看 `turn.completed`，失败看 `turn.failed`。
- 免审批是协议里的 `--mode yolo`。`plan` 交互模式映射为 `plan`。权限请求 `interaction/requestPermission` 只在广告了 allow 选项时自动选择，没有 allow 选项则拒绝该请求。
- 上下文用量读取快照 `projection.contextUsed` 与 `projection.contextWindow`，来源标记 `zcode-projection`。没有有效数字时不显示。
- 原生压缩是 `session/compact`。返回 `accepted` 或 `already_running` 才算接通。插件不把普通回答当成压缩完成。
- 用户配置是 `~/.zcode/v2/provider_config.json`，可用 `ZCODE_DATA_BASE_DIR` 改数据根，也可用 `ZCODE_PERSONAL_PROVIDER_CONFIG_FILE` 指向文件。写入前备份，按 providerId 合并，不覆盖其它 provider。凭据文件权限为 `0600`。
- GLM 自定义供应商范例使用 `openai-responses`；已有配置的协议不自动改写。范例模型 ID 为 `glm-5.3-flash`，Base URL 为 `http://127.0.0.1:33391/v1`，示例密钥只写 `your_apikey`。范例 JSON 的默认思考力度写入 `defaultModelSelection.options.reasoningLevel`，值为 `high`，运行时通过 `model.options.reasoningLevel` 传给 ZCode。模型能力交由官方目录识别，不要求声明 `optionSpecs`；旧配置的显式档位列表仍兼容，默认模型显式选择优先于能力列表顺序，其他模型不继承该选择。旧版两种 GLM 模型引用缺少档位时兼容 `max`。本机 ZCode 0.17.0 为两种模型公布 `low`、`high`、`max`；该本地服务拒绝 `anthropic-messages`。官方文件结构仍需要 `modelConfigRules` 下的两个规则数组，无覆写时均为空；个人供应商保留 `group: standard-personal`，不要因精简删除这些结构。应用文件按供应商替换模型规则快照，不保留该供应商已删除的旧覆写；其他供应商不变。
- 配置页在 KimiCode 之后追加 ZCode。首次打开、切换档案及范例导入默认 JSON。可视化复用现有公共参数置顶、左侧模型列表、右侧模型参数的布局和主题控件；公共参数为协议、Base URL、API Key、默认模型，右侧编辑模型 ID。可视化不提供默认思考力度、模型思考能力或档位编辑入口；已有 `defaultModelSelection.options.reasoningLevel` 与 `providerModelRules` 的原生映射只通过 JSON 源码维护，切换默认模型不沿用旧模型档位，其它字段往返保存不丢失。`src/extension.ts` 必须向交互宿主传入模型解析器；仅终端可运行不能证明宿主接线完整。
- 用户说明：`docs/zcode-guide.md`。
- 会话续接：健康 runner 的 `start()` 幂等返回当前原生会话、设置和最新上下文用量，不重新启动进程，也不重复创建或订阅。只有订阅、模式和模型设置全部完成才标记可复用，初始化中或初始化失败的会话不能复用。进程重建通过 `session/resume` 恢复相同 `sess_`，已退出、失败或释放的 runner 拒绝再次启动。`session/send` 前注册回合监听，并同时等待发送确认与回合终态，避免快速正文或完成／失败事件丢失；发送失败清理监听，后续任务不被错误的 busy 状态阻塞。
- 无模型生命周期入口：`node scripts/verify_zcode_runner_lifecycle.js --live --report <新报告路径>`，复用当前 `dist` 的公共 runner 与命令解析；依据已安装 CLI 的隔离契约设置 HOME、settings、数据根、会话数据库、provider 和凭据路径，验证原生 close、exit/close/EOF、并行会话 read 和原 ID resume。2026-11-12 Windows ARM64 一次检查确认 `zcode-app-cli 3.16.3-41 / zcode-runtime 0.17.0`，但 app-server 在 create 回包前异常退出 `3221226505 (0xC0000409)`；自有进程和临时目录正常收尾，无强制回收，dispose/同会话恢复场景尚未通过。该结果不推断崩溃根因，也不覆盖生成任务、原生 VS Code 或 macOS/Linux。
- 创建会话使用配置中的思考档位，取得快照后才允许已公布的用户偏好覆写。每个回合（含复用与恢复）重新应用模型与思考力度，合法 UI 选择优先于配置默认值，例如配置 max、UI high 时 model.options.reasoningLevel 与 thoughtLevel 均为 high；原生设置回包更新缓存，模型切换更新能力集合，原生不确认所选档位时按错误展示。面板消费按 Tab 隔离的 zcodeThinkingOptions，保留已选合法档位，切换 Tab、模型、档案或 CLI 时清除旧广告，不自动把 max 降为 high。继承的 `medium` 若不在模型档位中，不发送该值；ZCode 的 `max` 不经通用逻辑降为 `high`。非推理模型可省略思考字段。`turn.failed.payload.error.message` 会被提取并脱敏展示。范例模型名称需与服务实际提供的模型 ID 对齐，本机已验证默认档案使用 `glm-5.3-flash_sub-coco`。

### Loop 与交互模式

- Webview 当前顶层模式为 `coding`、`loop`、`loop_plus`；旧 workspace 的 `plan` 或已移除值读取时归一化为 `coding`。具体任务状态、派发/续接、主从模型路由、规则隔离和 Loop+ 验收契约见 [功能清单](../product-specs/FEATURE_INVENTORY.md)；产品定位与导航见[能力导航](../product-specs/sinitek-cli-plugin-capabilities.md)。
- Loop 的模型、恢复与运行时配置协调见 [VS Code CLI 运行时设计](../design-docs/vscode-cli-extension-runtime.md)；CLI 运行中的隔离验证入口见 [本地开发 runbook](../runbooks/local-development.md)。旧的 Loop Workflow Skills 注入实现已移除，不再作为当前执行模式或验收前提。
- 普通 Coding 的最终答案标记由 CLI 原生终态优先判定，`[final_answer]` 仅作缺少原生终态时的兼容后备；Loop 内部机器协议沿用各自结构化状态，不注入该标记。展示层只隐藏 assistant 正文开头的协议前缀，不改写存档原文。

## 5. 图片与附件

当前聊天面板支持上传附件，Codex 额外支持图片输入桥接：

- 先把附件写入 `~/.sinitek_cli/temp/`
- 若是图片且 Codex CLI 版本满足要求，会转成官方图片输入路径
- 若版本不满足，则保留向后兼容行为并提示升级

## 6. 会话与本地映射

对话 Tab 切换与历史会话打开会先恢复目标执行配置，再刷新面板和会话消息。Loop / Loop+ 主 Tab 保持任务对应模式，模型取当前 `modelRouting`，主配置优先取路由中的配置 ID，否则取 `originProfile.configId`；思考力度取任务已记录的档位。跨 CLI 子模型只使用明确绑定的目标配置，不回退主配置。子 Tab 映射为 Vibe，优先取该子会话实际执行的快照，避免任务后续改模型时覆盖原子任务模型。

新用户消息通过 `ChatMessage.executionProfile` 持久化 `{ configId, model, thinkingMode?, openCodeVariant? }`；`model` 是原始模型 ID，区别于展示用 `executionModel`。交互运行时和 OpenCode 共享运行模板在解析实际模型后补齐快照，预载消息原位更新。Codex 标签以最近一次已执行消息快照优先投影其模型和思考力度；主任务记录优先于初始 Loop 路由。模型选择器手动选择仅覆盖当前 workspace / Tab / 角色的运行时草稿，下一次实际执行后由新快照替换。投影不写回共享模型偏好，切换工作区时按该工作区活动标签重新计算。配置身份与当前档案不一致、快照缺失或不能确认时保留当前档案配置和现有偏好。历史模型 ID 仍可由同档案快照提供给当前标签及后续请求，不加入持久化模型目录。其它 CLI 延续已有标签恢复方式，不应用历史档案。过期 Tab / 工作区请求不发布旧会话消息。

扩展侧会话 ID 与底层真实续接 ID 不同：

- Codex：扩展 sessionId ↔ threadId
- Claude：扩展 sessionId ↔ Claude sessionId

映射数据通过 `src/interactive/metaStore.ts` 落盘，避免切换会话或重启 VS Code 后丢失续接能力。

OpenCode 子模型通过随机 `OPENCODE_CONFIG` overlay 写入兼容字段 `small_model` 与子模型 reasoning effort；overlay 保留目标配置权限，不增加允许/拒绝，也不覆盖 `OPENCODE_CONFIG_CONTENT`。本段是插件当前实现契约，不绑定旧版 `1.17.18` CLI 观测。上下文用量和模型窗口依据见 [OpenCode 上下文占用与容量适配](opencode-context-usage.md)。

## 经典 Loop 决策 JSON 提交与 Codex 完成正文

经典主任务 helper 的每次调用使用独立上下文，冻结 `invocationId`、`requireCurrentFields`、最大派发数以及 blocked、resumable、controllable 子任务 ID。`template` 和 `build` 均使用该上下文。宿主创建回执目录并传给 build；成功时 helper 先用宿主同一字段校验器规范化决策，再原子写入完整正文，stdout 返回 `classicDecisionReceipt`。宿主核对本轮身份、随机文件引用和 SHA-256，读取并复验正文，然后按最新任务状态再次核验。只有一个完整 JSON 或一个回执候选可提交；混合提交仅在规范化决策相等时接受。回执失效、缺失、不可读、内容变化、歧义和内联不一致均给出阶段与错误码并触发纠错。文件写入失败时 helper 将完整规范化 JSON 写入 stdout，供兼容入口提交。成功回执消息最终显示完整 JSON，Webview 的通用 JSON 树负责展示。

JSON 语法错误诊断由 `diagnoseJsonFormat` 提供解析器错误码、可用行列位置和有界附近文本。决策字段诊断指出字段路径、原因及有界实际值。协议/提交错误移除无效回复并基于当前调用冻结上下文重新决策；新的任务状态仍在宿主现有最新状态门禁处复核。helper 的真实成功 stdout 在 `loopMainDecisionHelperContract.test.ts` 中逐份经过 `JSON.parse` 和 `validateLoopMainDecisionText(..., requireCurrentFields=true)`，涵盖六种状态。

Codex item 完成正文是带 thread、turn、item 身份的完整快照，宿主按该身份替换消息全文并持久化。重复完成不重复发布，已完成 item 的迟到增量忽略。普通 delta 仍追加，子 agent 仍用既有 delta 路径。证据见 `codexRunnerRuntime.test.ts`、`codexRunnerLifecycle.test.ts` 和 `promptInteractiveRuntime.test.ts`。真实 CLI、图形 Extension Development Host 和全仓回归由整体验收另行覆盖。

## 7. 当前平台注意事项

### Windows

如果出现 `spawn <cli> ENOENT`：

1. 先用 `where codex` / `where claude` / `where opencode` 验证命令
2. 官方 Codex 安装器默认把可执行文件放到 `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin`；插件会搜索该目录，必要时仍可把 `sinitek-cli-tools.commands.codex` 配成 `.cmd` / `.exe` 绝对路径
3. 也会搜索 `%USERPROFILE%\.local\bin`、`%USERPROFILE%\scoop\shims`、Volta 和 WinGet Links；从开始菜单启动的 VS Code 仍可能看不到用户 PATH
4. 用户级配置在 `%USERPROFILE%\.codex`，不要把 `~/.codex` 写进 Windows 环境变量后指望系统展开
5. 插件初始化会自动修复一次仍是裸命令且扩展宿主找不到的 Codex/Claude/OpenCode，并把绝对路径写入 `sinitek-cli-tools.commands.<cli>`；修改 PATH 后重启 VS Code 会再试一次。没修好的项仍在工具设置“自动修复”里，左侧是 `spawn <cli> ENOENT`，右侧“一键修复”会重新读取当前用户/系统 PATH
6. Loop 子任务临时根在 Windows 上对目录使用 junction、对顶层文件优先 hardlink；跨盘时写到工作区 `.sinitek-loop-tmp`
7. Loop 临时执行根不得递归删除。宿主记录根和每个链接的设备号、inode、创建时间，清理前用 `lstatSync` 校验身份；junction 仅非递归 `rmdirSync`，其他符号链接和仍对应源文件的 hardlink 仅 `unlinkSync`，最后只删除空根。未知内容、身份变化或占用均保留并记录 `loop-subtask-execution-root-cleanup-skipped`（临时根、目标路径、错误码和错误摘要）；成功清理以调试日志 `loop-subtask-execution-root-cleaned` 记录。不自动递归清扫旧版残留 `.sinitek-loop-tmp`，不要在未拆除链接前手动强删该目录。

### macOS

如果默认 shell 环境与 VS Code 环境不一致，可切换：

- `sinitek-cli-tools.macTaskShell = zsh`
- `sinitek-cli-tools.macTaskShell = bash`

如果日志显示 `spawn <absolute-cli-path> ENOENT`，但该 CLI 文件和 symlink 都存在，还要检查同一日志行的 `cwd` 是否存在；Node 在 `cwd` 已被清理或不可达时也会抛出同形态 ENOENT。

## 8. 更新本文档时的原则

只有下面两类内容应进入这里：

- 当前仓库已经落地、可被代码验证的行为
- 对使用者排障有高价值的运行事实

不要把未来方案、未实现提案或纯猜测放进来；那类内容应进入设计文档或技术债跟踪。

## 补充：2027-01-02 Loop 成员通信 CLI 版本与安装状态

以下仅记录本轮已经核实或由对应 CLI 子任务报告的版本及安装事实。CLI 版本、npm 包版本和插件 runner 的成员通信能力分别判断；候选接入仍在实测时，不将其列为已支持。

| CLI / 发行项 | 本轮版本事实 | 本机可用性与成员通信状态 |
| --- | --- | --- |
| Codex CLI | 0.178.0 升至 0.180.0 | 真实 CLI 通过 `CodexInteractiveRunner` 使用隔离的本地 Responses 夹具验证 `exchange` 的 `list`、一次同回合 wake、`inbox` 及同一 `messageId` 的 `ack`，功能断言通过并完整输出。临时探针随后因清理后的 app-server 句柄未退出而挂起，脚本进程被中断。使用合成同伴，未覆盖远程模型、真实并行派发及全套 Loop / Loop+ 集成。 |
| Pi | 0.73.1 升至 1.12.0 | 经典 Loop 和 Loop+ 隔离宿主夹具均通过 FD 3 成员问答、`inbox`/`ack` 及 `steer`。Vibe 只读委派仍受原有版本限制。使用合成同伴，不覆盖远程模型或真实并行派发。 |
| DSH | 0.2.2-rc.5 升至 0.4.0-rc.2 | 真实 `dsh --profile acp` 通过 session-scoped MCP 使用当前 runner 注入的 `LoopPeerMcpLaunch`；本地 SSE fixture 触发同父 `list/question/inbox/ack` 闭环和关联合成 peer reply。关闭租约可用性后 MCP 调用返回 `inactive-execution`，旧令牌复查返回 HTTP 403。没有活动回合 wake 证据。Node 24.22.2 低于 DSH 声明最低版本 24.22.3，部分安装脚本按策略跳过。 |
| Kimi Code | 2.8.1 升至 2.12.0 | 真实 ACP CLI 复用项目构建后的 `loopPeerCommunicationRuntime`，在 classic 和 Loop+ `event_driven` 合成任务中由模型触发 `list`、`question`、`inbox`、`ack`；关联 reply 被读取并由双方 ACK。关闭 lease 后旧 MCP 请求返回 HTTP 403。没有 `_session/steering` `injected` 证据。 |
| ZCode CLI | 4.2.0-54 升至 4.2.1-57；runtime 仍为 0.18.4 | 真实 app-server 的 session-scoped MCP 与本地 SSE fixture 验证模型触发 `list/question/inbox/ack`，完成同父消息与确认，结束后 binding 失效。没有可证实的 append/steer 接口，`session/send` accepted 不作为提醒送达。 |
| Grok | 1.0.122 已是稳定最新版 | 真实 ACP CLI、项目 `createLoopPeerCommunication` 服务与本地 synthetic provider 验证模型生成的 `list`、`question`、`inbox`、`reply`、`ack`；撤销 lease 后模型生成的 `inbox` 在 Loop MCP 路由返回 HTTP 403。本轮没有活动回合提醒回执。 |
| Claude Code | 无全局安装；隔离官方 CLI 2.1.358，项目锁定 SDK 0.2.12 | Agent SDK native tool/subscription 核对工具与 MCP server connected；本地 synthetic Messages API 下完成同父交换、过期租约拒绝。`UserPromptSubmit` / `PreToolUse` / `PostToolUse` query hook 的当前回合提醒有后续请求上下文和 native hook receipt。 |
| OpenCode | 无全局安装；npm `opencode-ai@latest` 为 v1.19.6，`@opencode/cli@latest` 为 v2.7.0 | v1.19.6 的真实 `run --attach` 已在隔离源码构建中复现：本地 Chat Completions fixture 驱动模型完成 `list`（发现 synthetic receiver）和 `question`（CLI JSONL 标记 completed 并返回 messageId）；receiver 经同一 lease service 完成 inbox、关联 reply 和 ack，sender dispose 后旧 URL/token 的 tools/call 返回 HTTP 403。TypeScript 快照构建退出 0，受影响定向测试 23/23 通过；无筛选的合并运行曾因临时构建目录旁缺少 `.agents` prompt-rule fixture 失败 1 项，筛选 peer readiness 后 2/2 通过。隔离构建使用独立 worktree 与当时 53 个未提交/未跟踪 TypeScript 文件，未覆盖真实远程模型或完整 VS Code UI / Extension Host，也没有活动回合 wake 证据。v2.7.0 的标准 client-MCP 握手和 `tools/list` 成功，已消费单次票据重放返回 HTTP 403；受控 `initialize` 错误会以 1011 / `attach failed` 关闭，但早先失败的具体原因未定。源码显示 MCP 默认注册为 Code Mode 工具，由模型可见的 `execute` 通过精确 namespace/path 按需调用；但 MCP attach / Tool 服务为 Location 级 scope，没有 session 或执行租约隔离。Responses 顶层工具列表没有直接列出 `exchange`，但 Code Mode 可通过 `execute` 和 `search(...)` 调用已注册 MCP，这一目录表现不能证明 exchange 不可达。Round 33 仅做静态源码核查，没有模型生成的 Loop 工具调用、receiver ACK 或旧租约拒绝证据；当前也没有 per-attempt Location、transport 或 per-call header 独占绑定证据，因此 v2 暂未接入，也没有 wake 证据。v2 首次 session 漏指定模型，触发远程请求、429 重试和中断；后续有效核查显式指定本地模型。早期 v1 探针可能读取全局配置，源码复现已在隔离配置文件与外连约束下执行。 |

Claude、DSH、Grok、Kimi 与 ZCode 的隔离或本地 fixture 运行证据分别见 [round-3-claude-peer.md](/Users/fangjiawei/.sinitek_cli/loop-communications/msg_1798821656418_4d6ca49b94a7e/subtasks/round-3-claude-peer.md)、[round-18-dsh-peer-model-call.md](/Users/fangjiawei/.sinitek_cli/loop-communications/msg_1798821656418_4d6ca49b94a7e/subtasks/round-18-dsh-peer-model-call.md)、[round-22-grok-peer.md](/Users/fangjiawei/.sinitek_cli/loop-communications/msg_1798821656418_4d6ca49b94a7e/subtasks/round-22-grok-peer.md)、[round-22-kimi-peer.md](/Users/fangjiawei/.sinitek_cli/loop-communications/msg_1798821656418_4d6ca49b94a7e/subtasks/round-22-kimi-peer.md) 和 [round-11-zcode-peer.md](/Users/fangjiawei/.sinitek_cli/loop-communications/msg_1798821656418_4d6ca49b94a7e/subtasks/round-11-zcode-peer.md)。Codex 与 Pi 的隔离结果见 [round-16-codex-probe-record.md](/Users/fangjiawei/.sinitek_cli/loop-communications/msg_1798821656418_4d6ca49b94a7e/subtasks/round-16-codex-probe-record.md) 和 [round-4-pi-peer-current.md](/Users/fangjiawei/.sinitek_cli/loop-communications/msg_1798821656418_4d6ca49b94a7e/subtasks/round-4-pi-peer-current.md)。OpenCode v1 dist runtime 联调见 [round-24-opencode-peer-live-e2e.md](/Users/fangjiawei/.sinitek_cli/loop-communications/msg_1798821656418_4d6ca49b94a7e/subtasks/round-24-opencode-peer-live-e2e.md)，源码构建复现见 [round-30-peer-host.md](/Users/fangjiawei/.sinitek_cli/loop-communications/msg_1798821656418_4d6ca49b94a7e/subtasks/round-30-peer-host.md)，v2 握手与 Code Mode/Location scope 核查见 [round-26-opencode-v2-compat.md](/Users/fangjiawei/.sinitek_cli/loop-communications/msg_1798821656418_4d6ca49b94a7e/subtasks/round-26-opencode-v2-compat.md) 和 [round-33-opencode-v2-location-isolation.md](/Users/fangjiawei/.sinitek_cli/loop-communications/msg_1798821656418_4d6ca49b94a7e/subtasks/round-33-opencode-v2-location-isolation.md)。除 Codex/Pi/Claude 的活动回合送达回执外，不把消息 ACK、queued 或新 prompt 解释为 wake。OpenCode v1/v2 都没有 wake 证据。各本地合成 provider 不代表远程模型或 VS Code UI / Extension Host 全链路。Kimi 早期失败 harness 曾复制父进程环境，无法确认其中是否带有 ambient credential 变量；没有读取或输出凭据值。最终成功探测使用固定最小环境，未访问外部模型。本记录子任务未重跑 CLI、build 或单测。
