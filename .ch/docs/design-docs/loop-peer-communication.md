# Loop 子任务成员通信服务

经典 Loop 与 Loop+ 共用扩展宿主中的一个通信运行时。组合根在共同执行入口 `runPromptNow` 中为具备通信入口的交互式子任务登记租约。父任务的工作区键、任务 ID、子任务 ID 和 attempt ID 来自宿主运行状态。宿主将确切的 runner、会话和父任务状态绑定到同步 `isCurrent`，并在确切 Tab 执行登记后允许工具确认就绪。运行结束、停止或替换时释放绑定，扩展停用时关闭服务。新绑定获得独立租约，同一 attempt 沿用会话时也重新生成。

## 子任务调用

交互式 Codex 子任务通过专属 app-server 的 `thread/start` 或 `thread/resume` 内存配置注册 Streamable HTTP MCP 工具 `mcp__sinitek_loop_peer__exchange`。首次执行和续跑沿用现有线程分配及交接流程。工具接收以下 JSON 参数，返回 `{ok:true,result}` 或 `{ok:false,code,message}`。

宿主核对当前线程的工具目录及该租约的 MCP 发现请求，成功后才在送给模型的当轮指令中说明能力。工具发现失败或超时时，执行指令显示本回合能力不可用。独立 Node 助手保留供受控调用和服务验证。

服务监听本机回环临时端口，每次 MCP 请求均验证凭据，写入前核对可信执行状态及存储中的精确租约。认证头经私有 app-server 标准输入传递。工具标注明示其作用范围和副作用，工具许可仅适用于本机通信服务的 `exchange`。模型的 shell 继续使用原沙箱和审批设置。

macOS 的 Codex 0.178.0 验证中，工作区沙箱内直接启动的助手无法访问回环服务。MCP 工具发现成功后，`approval_policy = "never"` 仍要求为该工具设置专用许可。可按实际工具调用的原生回执区分发现、审批和服务拒绝。

Pi 子任务使用官方的临时 `--extension` 和 `registerTool` 加载 `sinitek_loop_peer_exchange`。专属 Pi RPC 进程沿用原生会话路径。扩展通过该进程继承的双向管道调用同一宿主租约，管道无需端口、令牌或档案配置。扩展在 `session_start` 核对工具来源和启用状态，宿主以原生 `get_state` 复核会话，再在 `before_agent_start` 确认可用并追加当轮系统说明。在模型上下文更新时核对工具启用状态，每次工具调用再次核对。进程、回合结束或切换时关闭通道。Pi 和 Codex 成员可互相发现和收发。Pi 使用原生 `steer` 在活动回合提示查收。

Pi 保留原档案的工具限制。已验证的 Pi 0.73.1 中，`--tools read`、`--no-tools` 不启用本工具，`--no-extensions` 仍按原生语义接受显式加载。缺少已确认的原生工具或专属通道时，本回合继续原任务，且该执行不可供同伴发现和投递。

## 各 CLI 的当前证据与活动回合提醒

所有 CLI adapter 都绑定宿主创建的精确执行 lease，并按其原生会话机制确认本回合工具可用。表中的本地 provider / fixture 证据证明指定模型工具调用经过对应 runner 或项目通信服务，不代表远程模型或 VS Code UI / Extension Host 全链路。消息问答、inbox/ack 闭环与活动回合提醒是分别核验的能力。

| CLI | 已验证的成员通信路径 | 活动回合提醒 |
| --- | --- | --- |
| Codex 0.180.0 | `CodexInteractiveRunner` 的 MCP exchange；隔离 Responses fixture 和 Loop/Loop+ 路径分别验证。 | 开启；同回合 wake 有原生送达结果。探针的功能断言通过，后续 app-server 句柄退出曾挂起。 |
| Pi 1.12.0 | 经典 Loop、Loop+ 隔离宿主夹具通过 FD 3 extension 工具完成成员问答、inbox/ack。 | 开启；原生 `steer` 已验证。 |
| Claude Code 2.1.358 / SDK 0.2.12 | Agent SDK native tool/subscription，核对 `system/init` 工具及 connected server；同父交换使用隔离的本地 Messages API。 | 开启；同一 query 后续请求上下文中观察到 hook 投递并取得 native hook receipt。 |
| DSH 0.4.0-rc.2 | 真实 ACP session-scoped MCP；本地 SSE fixture 驱动 `exchange`，同父发现、question、关联 reply、inbox/ack 与 lease 关闭拒绝均有回执。 | 关闭；没有活动 turn wake 证据。 |
| Grok 1.0.122 | 真实 ACP CLI、本地 fixture、项目 `createLoopPeerCommunication` 服务；模型触发 list/question/inbox/reply/ack，lease 撤销后的 MCP inbox 返回 HTTP 403。 | 关闭；本轮无活动回合提醒回执。 |
| Kimi Code 2.12.0 | 真实 ACP CLI 复用项目 runtime lease；classic 与 Loop+ `event_driven` 下模型触发 list/question/inbox/ack，关联 reply 和双方 ACK 成功，关闭 lease 后旧请求返回 HTTP 403。 | 关闭；没有 `_session/steering` `injected` 证据。 |
| ZCode 4.2.1-57 / runtime 0.18.4 | 原生 session-scoped MCP 与本地 SSE fixture；同父 list/question/inbox/ack 闭环，结束后 binding 失效。 | 关闭；没有可证实的 append/steer 接口，`session/send` accepted 不算送达。 |
| OpenCode v1.19.6 | 隔离源码构建中的真实 `run --attach` 与本地 Chat Completions fixture 完成模型驱动 `list/question`；receiver 经同一 lease service 完成 inbox、关联 reply 和 ack，sender dispose 后旧 URL/token 请求返回 HTTP 403。定向测试 23/23 通过。 | 关闭；没有活动回合 wake 证据。 |
| OpenCode v2.7.0 | 标准 client-MCP 握手和 `tools/list` 成功，单次 ticket 重用返回 HTTP 403。受控 `initialize` 错误以 1011 / `attach failed` 关闭，具体原因未定。源码确认 MCP 默认注册为 Code Mode 工具，由 `execute` 按精确 namespace/path 调用；attach / Tool 服务为 Location 级 scope，没有 session 或执行租约隔离证据。Responses 顶层工具列表只暴露 `execute`，但 Code Mode 可通过 `execute` 和 `search(...)` 调用已注册 MCP，因此缺少顶层 `exchange` 不证明其不可达。Round 33 静态源码核查没有模型生成的 Loop 调用、receiver ACK 或失效 lease 拒绝证据。 | 暂未接入；没有活动回合 wake 证据。 |

Codex、Pi 和 Claude 的提醒只在各自当前回合送达证据成立时开放。其它 CLI 的消息工具 ACK、队列接受或新 prompt 都不替代活动回合提醒回执。工具或 lease 检查失败时，该执行退出 peer 发现与投递；任务结束或替换后旧 lease 失效。经典 Loop 与 Loop+ 都通过 `runPromptNow` 按 CLI 选择 adapter，共享登记、lease 和释放边界；工具呈现及提醒策略由 adapter 单独确认。OpenCode v1 的 dist runtime 和隔离源码构建均有合成 shared lease CLI 交互证据；v2 的 Code Mode 可经 `execute` / `search(...)` 调用已注册 MCP；Responses 顶层未列出 `exchange` 不证明不可达。静态核查未验证真实 Loop 调用和 ACK，且 Location scope 没有 per-attempt 独占绑定证据，暂不接入。

共同宿主回归已通过 `npm run build`、161/161 项 extensionHost/OpenCode 定向测试，以及修复 fixture 后 `loopPeerCommunication.test.ts` 6/6。OpenCode v1 的源码复现使用独立构建 worktree，并复制当时 53 个未提交/未跟踪 TypeScript 文件，受影响定向测试 23/23；未筛选的合并运行因临时构建目录旁缺少 `.agents` prompt-rule fixture 为 49/50，筛选 peer readiness 后 2/2 通过。这些结果不代表远程模型或完整 UI / Extension Host 验证。v2 首次核查漏指定模型，触发远程请求、429 重试后中断；后续有效核查显式指定本地 fixture。OpenCode 两个版本均无 wake 证据。隔离 CLI 证据与限制见[CLI runtime reference](../references/cli-runtime-reference.md#补充2027-01-02-loop-成员通信-cli-版本与安装状态)及 round-1/3/4/11/18/22/24/26/30/33 对应子任务报告。既有混合宿主验证记录见[此前的联调与验证](../exec-plans/completed/2026-12/2026-12-31-feature-loop-peer-communication.md)。

| 操作 | 输入字段 | 行为 |
| --- | --- | --- |
| `list` | `op` | 列出同一工作区和父任务下当前可联系的同伴 ID 及标题 |
| `question` | `op, to, requestId, text` | 向一个有效执行提问 |
| `reply` | `op, questionId, requestId, text` | 以原问题关系向当时实际提问的执行答复 |
| `notify` | `op, to, requestId, text` | 原子提交影响一组同伴的变更通知，`to` 为成员 ID 数组 |
| `inbox` | `op` | 读取当前租约尚未确认的前 20 条收件消息，`more` 表示仍有后续 |
| `ack` | `op, throughMessageId` | 确认当前收件箱截至该消息的前缀 |
| `progress` | `op, requestId, text` | 更新本成员的一行简短业务进度 |

同一次执行重试原请求时沿用原 `requestId`。首次成功提交才产生消息或进度通知。收件顺序按提交顺序，处理后才确认。新租约仅接收发给自己的消息，原消息仍可在同一父任务的群聊内查看。消息正文是纯文本数据。派工、授权、需求调整和验收由原主任务流程处理。Codex 凭据仅经独立 app-server 的私有线程配置传递。Pi 管道的另一端直接绑定宿主执行对象。界面状态、提示词和会话记录只使用公开成员标识。其信任边界与扩展宿主和本机 CLI 的运行用户一致。

## 持久化与宿主读取

数据存于 `~/.sinitek_cli/loop-communications/<taskId>/peer-communication/<scope-digest>.json`，沿用任务沟通目录留存。按工作区和父任务分区，提交复用进程级文件锁与原子替换。缺少旧记录时查询为空。内容损坏或身份不一致时返回不可用。替代执行的旧凭据失效。静默进度保存每个逻辑成员最新的一条摘要，并带实际提交的 attempt ID。同一次执行重放较早的进度请求时返回原回执，当前最新摘要保持原值。

`onMessage` 返回精确接收租约，宿主通过原生回合追加提醒对应活动执行查收。宿主可以通过 `binding.execute` 使用相同的收件与确认边界。`onProgress` 只公布工作区键和父任务 ID，供对应群聊刷新。进度提交没有报告、验收、完成计数或主模型调度动作。`readConversation(scope)` 为已核验归属的群聊提供消息和进度只读快照，`readProgress(scope)` 为主任务按需查询提供进度只读快照。快照按存储提交读取，消息含逻辑成员 ID，进度保留原 attempt ID 供界面和按需查询匹配。

Classic Loop 和 Loop+ 主提示词只说明可按需运行只读命令 `node <扩展 dist 目录>/loopMainDecisionHelper.js running-subtasks --task-id <父任务 ID>`。helper 读取指定父任务与其工作区范围内的进度，只返回仍运行的 Classic Loop attempt 或 Loop+ 当前调度快照中的 running attempt，并按 attempt ID 匹配进度；没有匹配进度时保留子任务并返回 `progress: null`。不读取已结束、待启动或历史 attempt 的进度。主提示词构造不读取或注入业务进度，主任务只在明确调用 API 时取得结果。进度以不可信状态数据呈现，只辅助理解执行情况，不替代正式完成汇报或验收证据，不参与父任务百分比，也不改变调度和完成门禁。进度提交本身不会唤醒主模型。

服务验证位于 `src/test/loop/loopPeerCommunication.test.ts` 与 `src/test/loop/loopPeerCommunicationHelper.test.ts`。两种调度模式的执行身份和撤销回归位于 `src/test/extensionHost/loopPeerCommunicationIntegration.test.ts`。宿主 MCP、Pi 管道及混合成员覆盖位于 `src/test/extensionHost/loopPeerCommunicationRuntime.test.ts`。CLI 回合接入覆盖见 `src/test/interactive/codexRunnerReuse.test.ts` 与 `src/test/extensionHost/interactiveTurnPi.test.ts`。
