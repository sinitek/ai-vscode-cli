# Loop 子任务成员通信服务

经典 Loop 与 Loop+ 共用扩展宿主中的一个通信运行时。组合根在共同执行入口 `runPromptNow` 中为具备通信入口的交互式子任务登记租约。父任务的工作区键、任务 ID、子任务 ID 和 attempt ID 来自宿主运行状态。宿主将确切的 runner、会话和父任务状态绑定到同步 `isCurrent`，并在确切 Tab 执行登记后允许工具确认就绪。运行结束、停止或替换时释放绑定，扩展停用时关闭服务。新绑定获得独立租约，同一 attempt 沿用会话时也重新生成。

## 子任务调用

交互式 Codex 子任务通过专属 app-server 的 `thread/start` 或 `thread/resume` 内存配置注册 Streamable HTTP MCP 工具 `mcp__sinitek_loop_peer__exchange`。首次执行和续跑沿用现有线程分配及交接流程。工具接收以下 JSON 参数，返回 `{ok:true,result}` 或 `{ok:false,code,message}`。

宿主核对当前线程的工具目录及该租约的 MCP 发现请求，成功后才在送给模型的当轮指令中说明能力。工具发现失败或超时时，执行指令显示本回合能力不可用。独立 Node 助手保留供受控调用和服务验证。

服务监听本机回环临时端口，每次 MCP 请求均验证凭据，写入前核对可信执行状态及存储中的精确租约。认证头经私有 app-server 标准输入传递。工具标注明示其作用范围和副作用，工具许可仅适用于本机通信服务的 `exchange`。模型的 shell 继续使用原沙箱和审批设置。

macOS 的 Codex 0.178.0 验证中，工作区沙箱内直接启动的助手无法访问回环服务。MCP 工具发现成功后，`approval_policy = "never"` 仍要求为该工具设置专用许可。可按实际工具调用的原生回执区分发现、审批和服务拒绝。

Pi 子任务使用官方的临时 `--extension` 和 `registerTool` 加载 `sinitek_loop_peer_exchange`。专属 Pi RPC 进程沿用原生会话路径。扩展通过该进程继承的双向管道调用同一宿主租约，管道无需端口、令牌或档案配置。扩展在 `session_start` 核对工具来源和启用状态，宿主以原生 `get_state` 复核会话，再在 `before_agent_start` 确认可用并追加当轮系统说明。在模型上下文更新时核对工具启用状态，每次工具调用再次核对。进程、回合结束或切换时关闭通道。Pi 和 Codex 成员可互相发现和收发。Pi 使用原生 `steer` 在活动回合提示查收。

Pi 保留原档案的工具限制。已验证的 Pi 0.73.1 中，`--tools read`、`--no-tools` 不启用本工具，`--no-extensions` 仍按原生语义接受显式加载。缺少已确认的原生工具或专属通道时，本回合继续原任务，且该执行不可供同伴发现和投递。其它 CLI、非交互路径及客户端只支持提醒的情形均无成员通信能力。

两种调度模式均由 `runPromptNow` 根据实际交互式子任务的 CLI 注入 `loopPeerMcp` 或 `loopPeerPi`，共用执行登记、原生查收提醒及释放路径。Loop+ 真实宿主通过现有前后端模型路由混合派发。经典 Loop 初始派发按父任务的子任务 CLI 设置选择，混合宿主验证在隔离副本中为一个成员指定 Pi 路由。[联调与验证记录](../exec-plans/completed/2026-12/2026-12-31-feature-loop-peer-communication.md)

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
