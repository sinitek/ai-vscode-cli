# Loop+ 多 CLI 克隆审核技术方案

> 2026-12-02 核对。macOS 的 Codex 适配器已接入原生 `thread/fork`。安装包已验证 `gpt-6.2-sol` / `low` 的真实供应商回执。Grok 1.0.97 已通过命令行原生分叉接入。

## 结论

克隆审核**不局限于 Codex**。这里需要区分两种能力：

1. **原生会话分叉**：CLI 提供接口，把已有会话的对话历史分出一个新会话。它能较完整地继承上下文，但接口形状和可恢复方式因 CLI 而异。
2. **宿主创建独立审核会话**：携宁用同一 CLI、配置档案和模型创建新会话，把冻结的验收材料作为审核输入。它不要求 CLI 提供 fork，是更通用的兼容路径。

截至核对日，Codex、Claude Code、OpenCode、Grok Build 和 Kimi Code 都有可从 CLI 调用的原生会话分叉入口；ZCode 有面向 TUI 的检查点分叉；DSH profile 含进程内 subagent fork 工具，但不提供当前 Loop+ ACP runner 可调用的会话分叉。当前 Loop+ 已接入 Codex 和 Grok。其它 CLI 的批次交由主任务验收。CLI 原生能力、适配器协议/隔离证据、真实供应商回执和生产端到端接入是不同层次：不得用前者替代后者。Codex 按主会话当前配置的 Provider、模型和思考档发出请求。供应商可以在完成响应中返回规范模型名或省略模型名。宿主核对响应完成状态、冻结事件身份及逐项证据。Grok 沿用其主会话确认的响应模型。

同一个模型复制多个会话不会让单个判断本身更快；并行的收益主要是同时审阅一个批次中的多个独立交付。对同一交付开多个 reviewer 可以增加复核意见，但会增加 token 成本，且同模型的错误相关性较高，不能把多数票当作正确性保证。

## 并行验收与分级门槛

并行 reviewer 是其所分配事件的验收人。每个完成的 attempt 取得一份与普通验收同规格的个人报告，宿主按冻结顺序校验身份、材料版本、依赖和报告结构，提交结论。新事件使用 V3，六项基线含九条互不重复的细则，每个已选专项再增加一条。reviewer 在对应细则写一次证据，宿主汇总组级结果。任一适用项缺证或失败，事件进入返工；确实不适用须说明范围依据。已有 V1 和 V2 冻结批次沿用原协议。

每份报告覆盖六项基础检查和全部已选专项。适用的必要证据缺失时，reviewer 在报告中判失败并给出返工与复验指引。已有四次正式失败且本次仍失败时，同时提交需求差异、此前修复方向与复验预期。主任务只收到已提交 attempt 的通过或失败通知，继续调度依赖、返修和父任务收口。

并行返修使用当前工作区生效的“Loop/Loop+ 单次派发上限”。宿主扣除正在运行、已排队和已预留的自动返修后分配剩余名额。超额事件在同次保存失败结果时标为“等待返修”。名额释放、配置调高或扩展重启后，主任务仍须显式选择原逻辑 ID 派发。在决策 helper 的 `dispatch` 或 `accept` 中填写 `repairSubtaskIds`，例如 `["api-check"]`。可选 ID 和本轮可用名额见 `context.waitingRepairs`。

## 能力矩阵

本机版本是核对时的快照，不是最低支持版本。CLI 原生入口、插件当前所用协议，以及 Loop+ 是否已调度 reviewer 是三个独立状态。

| CLI | 核对版本 | 原生会话/上下文分叉 | 当前携宁接入边界 | Loop+ 克隆审核现状 |
| --- | --- | --- | --- | --- |
| Codex | `codex-cli 0.172.0` | **支持**：App Server `thread/fork`，可从指定 thread/turn 分出新 thread，并可指定模型、sandbox 和 ephemeral 属性 | reviewer 使用隔离 `thread/start` 种子后调用 `thread/fork`；每次 fork 前在主会话连接重新读取 `config/read` 与 `account/read`，仅在版本化用户层配置确认后补写缺少的 `wire_api="responses"`，并复核任务、会话和路由 | macOS 已接入；已在隔离的已安装扩展中验证单项真实任务与九项恢复批次的三个真实 reviewer |
| Claude Code | `2.1.311` | **支持**：`claude --resume <session-id> --fork-session`；也可对最近会话使用 `--continue --fork-session` | 当前 runner 管理 Claude 会话，但没有为 Loop+ 验收传入 `--fork-session` | 未接入 |
| OpenCode | `1.19.5` | **支持**：`opencode run --session <id> --fork`，先分叉指定会话再处理新消息；可显式选 `--model` | 当前走 `opencode run` 路径，能传 session ID，但没有传 `--fork` | 未接入 |
| Grok Build | `1.0.97` | **支持**：`--resume <id> --fork-session`；fork 标志适用于恢复/继续会话 | 主任务通过 ACP 运行。宿主为每个 reviewer 创建隔离种子，用 `--resume <seed> --fork-session --session-id <reviewer>` 分叉并核对继承的历史 | 已接入，同批至多三个 reviewer，宿主核实回执后按冻结顺序处理 |
| DeepSeek Harness（DSH） | `0.2.2-rc.1` | **部分支持**：当前 ACP 不接受 `session/fork`；安装 profile 中有 `subagent-fork-in-process` / `subagent_fork`，这是 agent 内部子代理能力，不是宿主可指定父会话、稳定取回新会话 ID 的通用会话 fork | DSH ACP adapter 明确将 `session/fork` 列为禁止方法 | 不支持经当前宿主协议原生 fork；可评估 DSH 内部 subagent，但不等同于 Loop+ 可控 reviewer |
| Kimi Code | `2.5.2` | **支持**：CLI 提供 `kimi fork [sessionId]`，分叉已有会话到新会话 | 当前接入使用 `kimi acp`；ACP adapter 明确禁止 `session/fork`，尚未实现 `kimi fork` 后识别新 ID 并恢复 | CLI 层可分叉，当前 ACP/Loop+ 未接入 |
| ZCode | `zcode-app-cli 3.16.3-41`, runtime `0.17.0` | **部分支持**：TUI 有 `/fork`（`latest` 或 `checkpointId`），从 workspace checkpoint 分叉；本次未确认可由 app-server 稳定调用的等价 RPC | 插件使用 ZCode app-server；当前协议适配器没有已验证的 fork 操作 | TUI 有限原生能力；宿主侧未接入 |

“未接入”不表示技术上不能并行启动新任务，而是指携宁当前没有把该 CLI 的克隆 reviewer 作为 Loop+ 验收执行者，也没有对应的隔离适配、聚合和恢复逻辑。CLI 是否能独立创建会话，不能单独证明整个验收流程已经支持并行。

## 实现边界与后续扩展

### 当前实现：Codex 与 Grok 的独立只读审核会话

宿主在 Loop+ 冻结当前可审核批次后，为批次内彼此可独立审核的交付启动 reviewer 会话。共享调度与材料契约不绑定于单一 fork RPC；Codex 使用隔离种子及原生 `thread/fork`。Grok 则从临时 HOME 中的种子会话调用命令行原生分叉，随后恢复已验证的新会话进行验收。Grok 1.0.97 的 ACP `session/fork` 返回 `Method not found`。验收子进程只持有本机中转凭据；会话初始化、标题和摘要由宿主本地应答。只有本批冻结材料会按主任务绑定的模型与思考档发给供应商。

工具设置中的「并行验收」开关默认开启。群聊在能力提示中说明当前 CLI 是否接入并行验收；冻结材料后显示「准备并行验收」。每个原生 reviewer 启动后，对应成员显示「并行验收中」。面板分别显示交付项数、已启动会话数和计划会话数。收到回执后显示「核对并行验收回执」，核验报告后显示「验收回执确认」。已准入的批次启动或核验失败时显示「已转普通验收」。Reviewer 提示也明确标识「Loop+ 并行验收（独立 reviewer）」。回退详情包含涉及项数和原因码。

1. 为每次审核生成不可混淆的 `reviewRunId`，并绑定 `parentTaskId`、`eventId`、`attemptId`、目标 CLI、配置档案快照和模型身份。
2. 冻结审核输入：验收标准、交付说明、相关 diff/文件、已有测试结果和本轮要求。审核者只读同一冻结快照；不能仅依赖共享工作区路径，因为其他子任务可能仍在写入。
3. 默认沿用主任务的 CLI、配置档案、模型和思考档位，创建不同 session ID 的独立会话。支持的路由必须来自普通主 Tab 的活动配置绑定；不能用全局默认档案替代任务路由。
4. 路由、材料和冻结事件核实后，新并行批次最多九项，按冻结顺序均分给至多三个 reviewer，每个至多三项。并行正式报告批次先启动 reviewer，宿主提交报告后按剩余工作唤醒主任务。单项只占一个槽位。普通新批次最多四项。其它子任务可继续执行；其写入范围与待审文件冲突或未知时，由主任务处理。冷启动恢复时先按需接回原主会话，再核对冻结前缀或领取已有待审项。同一主 Tab 正在自动压缩时，宿主等待压缩结束并重新核对会话、配置和账号。macOS 上主会话与压缩都以解析后的 Codex 可执行文件路径识别连接。Codex 的绑定随主连接身份有效，批次由用户停止、宿主释放或实际运行结果结束。隔离种子启动与每次绑定刷新各允许 30 秒，发出原生 `thread/fork` 后单独等待最多 60 秒。Grok 的准入和 reviewer 执行各有 120 秒预算。真实身份变化、取消、超时、缺料仍会触发普通验收。当前批次按冻结顺序核对，晚到事件留给下一批。

5. Reviewer 为每个事件填写一段 `buildReceipt <eventId>` 至 `endReceipt`。正式报告逐行填写结论与证据，原文中的引号和反斜杠可直接使用。宿主中继通过标准输入调用扩展自带的 `loopPlusReviewReceiptHelper.js`，由脚本绑定父任务、批次、快照、子任务和 attempt，按事件冻结的 V1/V2/V3 策略校验并生成 JSON。正式失败报告包含 `repairGuidance`，达到历史失败门槛时还包含 `repairAnalysis`。
6. 回执缺失、重复、格式或字段错误时，中继只向该 reviewer 追加一次该事件的纠错请求，附上校验原因、字段模板和该事件已读取的证据。修复成功的回执可正常提交，再次失败的事件交给普通验收。同一 reviewer 和其他 reviewer 的有效报告按冻结顺序提交。旧式 JSON 中可独立解析且身份匹配的回执也逐项核验。

每个冻结事件归属一个 reviewer。正式失败报告按返工流程处理。原生会话启动失败或供应商未交付可用回复时，主任务接手该会话的待审事件。取消、主会话路由或共同快照失效会撤销整批旧结果。

### 后续扩展：按 CLI 增加 fork adapter

Codex 和 Grok 共用 reviewer 调度接口。其它 CLI 只有在插件当前执行模式可安全调用、能验证隔离与会话身份并覆盖恢复边界后，才可增加独立 adapter。fork 只用于复制对话上下文；审核提示仍需限定验收范围、只读权限、输出 schema 和禁止提交状态。原生 fork 不能替代审核输入冻结、结果关联或正式验收校验。合成协议测试不等同于真实 CLI 路由、供应商回执或端到端验收。

Kimi 的 CLI `kimi fork` 可能与 `session/resume` 组合，但宿主还需验证 fork 命令如何返回/发现子 session ID，以及新会话能否通过当前 ACP runner 按正确 `cwd` 恢复。ZCode TUI `/fork` 与 app-server 的关系也需通过官方接口或协议实测后再决定是否适配。DSH 的内部 subagent fork 则应作为另一类 runner 能力评估，不应伪装为 ACP 会话 fork。

## 安全与一致性约束

- **冻结输入**：每批审核绑定一致的代码状态和验收材料。可用只读快照/隔离工作区；若不能隔离，应等待会影响该批结果的写入任务结束。审核过程中新增的交付进入后续批次。
- **强制只读**：提示词不是权限边界。为 reviewer 配置工具白名单/写入拒绝、只读 sandbox 或受限 agent；测试命令可能产生文件时，应使用隔离目录或由宿主提供已生成的测试结果。OpenCode 的 `--auto`、Grok 的 `--always-approve` 等自动批准模式不能直接复用于 reviewer。
- **模型身份**：同一主 CLI + 配置 + 模型是实现“主模型克隆”的优先方式。跨 CLI 通常意味着不同模型、系统提示、工具权限或采样设置，属于多模型评审，不应标记为同模型克隆。
- **权限隔离**：clone 与主会话分配独立 session/thread ID，不能共享可写会话租约；reviewer 不得拥有验收提交、任务派发或改写结果的工具。
- **结果防串线**：持久化 `reviewRunId` / `attemptId` 并校验父任务与事件版本。父任务停止、重试生成新 attempt 或批次变更后，旧结果作废，不能被新 attempt 采纳。
- **恢复与停止**：父任务取消、CLI 崩溃、部分 reviewer 超时或重载恢复时，保留已完成证据；未完成审核可按策略重试，但重试必须绑定原冻结输入或明确建立新审核批次。
- **成本与限流**：为并发 reviewer 设置上限、总 token/调用预算和超时；优先并行审不同事件，避免对所有事件无差别复制多份模型调用。

## 与当前 Loop+ 调度的关系

`LoopPlusScheduler` 用 `currentReview` 和有序 `reviewQueue` 管理待审项，用 `submitReviewBatch` 提交裁决。恢复后的冻结前缀重新准入，可独立验收的最新完成项进入 reviewer，未确认项及其未满足的依赖留给主审。原 Codex runner 或绑定上下文缺失时，宿主对同一批首项至多发起一次补充恢复，恢复后重新核对冻结前缀。已有普通主审请求和晚到事件遵守原顺序。Reviewer 各自持有只读会话，宿主直接保存有效的个人报告，主会话处理普通验收队列和后续编排。恢复时，宿主用匹配最新 attempt 的原生终态凭证重建材料许可；文件交付沿原工作区和声明的路径大小写读取，原记录或材料无法验证时保留回退原因。

并行验收会在宿主本地核对本次执行回执声明的交付文件 SHA-256。路径和校验和都匹配时，reviewer 可将回执记录的命令、退出码和实际输出与对应冻结文件关联，独立判断测试覆盖。

## 核对依据与待验证项

- 携宁支持 CLI 清单：`src/cli/types.ts`。
- 当前 CLI 生命周期与 ACP 恢复边界：`.ch/docs/references/cli-runtime-reference.md`。
- Codex 当前只启动/恢复 thread 的路径：`src/interactive/codexRunnerCore.ts`；Codex `thread/fork` 能力按本机 `codex app-server` schema 核对。
- OpenCode session 参数构造：`src/cli/openCodeRunArgs.ts`；`opencode run --help` 显示 `--fork` 需结合 `--session` / `--continue` 使用。
- DSH 与 Kimi ACP 协议边界：`src/interactive/dshAppServerProtocol.ts`、`src/interactive/kimiAppServerProtocol.ts`；Kimi 当前会话调用清单也见 `docs/cli-reference.md`。
- ZCode app-server 启动/协议约束：`src/interactive/zcodeAppServerProtocol.ts`。
- 当前路由沿用主 CLI、配置、模型和思考档位：`src/subtaskCliRoute.ts` 中的 `resolveGeneralAnalysisExecution`。
- 当前 Loop+ 审核状态机与提交边界：`src/loopPlusScheduler.ts`、`src/extensionHost/loopPlusOrchestration.ts`。
- Claude、Kimi 与 ZCode 的 fork 能力本次按本机对应 CLI `--help` 核对；DSH 内部 subagent 能力按 `dsh --profile acp --dump-config` 中加载的 profile 组件核对。它们的具体参数/协议行为仍需在实际实现时对目标版本做无付费模型调用的协议测试。
- Grok 的原生回归入口为 `src/test/extensionHost/loopPlusGrokReviewTransport.test.ts`。构建后将 `GROK_REVIEW_TEST_EXECUTABLE` 指向本机 Grok，运行 `node --test dist/test/extensionHost/loopPlusGrokReviewTransport.test.js`。本地供应商同时等到三个请求后才释放回执，并核对每路只有三项冻结输入。另在 macOS 的隔离扩展宿主使用 Grok 1.0.97 从群聊恢复九项待审交付，三个 reviewer 调用真实 Responses 供应商，主审使用固定答复验证 FIFO 提交与任务收口。
- macOS 安装包验证在独立 HOME 中点击群聊「继续执行」。九项场景预置交付并控制主审答复，三个 reviewer 各自从真实供应商取回回执；另用 Java 原提示从主面板发起任务，主、子和 reviewer 均使用真实供应商。测试入口为 `scripts/fixtures/loop_plus_installed_review.cjs`，加 `--live-review` 使用配置的供应商审阅合成材料，`CODEX_REVIEW_TEST_MODEL` 选择请求模型。`--single --queued` 覆盖绝对路径和临时目录的单项交付，`--broken-slot` 在双事件槽中让一项连续两次返回无效字段，核对普通验收只收到这一项，其余三项均保存正式报告。`--missing-evidence --queued` 要求交付测试命令、退出码和实际输出，但只提供文件状态；校验 reviewer 提交正式失败报告和返工指引，主任务只收到失败通知。`--queued --close-and-continue` 从群聊停任务、关主会话再继续，断言已保存全部报告且普通验收请求数为零。`--queued --watchdog` 验证不点击继续、由巡检接回待验收队列；`--compact-before-review` 验证原主会话在真实自动压缩完成后启动 reviewer。

## 本地诊断

在 `~/.sinitek_cli/logs/sinitek-cli.YYYY-MM-DD.log` 及当天的分段文件中搜索 `loop-plus-clone-review-`。这些验收诊断在关闭 debug 后仍以 INFO 写入，沿用大小轮转和历史保留期。按 `taskRef` 筛选任务，再按 `batch` 筛选单次批次。`taskRef` 是任务 ID 的 SHA-256 前 16 位，不记录原始任务 ID。`batch` 是宿主新生成的随机 UUID，独立于账号和审核协议 ID。`count` 是批次实际项数（并行 1–9，普通新批 1–4），`slot` 为 0 表示批次，为 1–3 表示 reviewer 序号，`slotItems` 记录该 reviewer 的启动和回执各含几项，`elapsedMs` 为从选择该批起经过的毫秒数。普通槽位日志按阶段和原因去重，供应商诊断再区分调用序号和字段，回执诊断再区分事件与纠错次数。主提示刷新时可先读到报告，再因复查失效记录一次回退。

| 事件后缀 | 原因码和检查依据 |
| --- | --- |
| `admission` | `eligible` 表示路由、最新完结 attempt 及材料通过冻结检查。`disabled` 表示设置关闭，`unverified-cli` 表示 CLI 不支持，`unverified-route` 表示宿主未确认当前路由或隔离能力。`main-tab-busy`、`runner-unavailable`、`task-inactive` 和 `identity-mismatch` 细分准入复核失败。`missing-snapshot` 表示读不到获准快照，`invalid-request` 表示冻结请求未通过结构检查。 |
| `freeze` | `frozen` 表示宿主已保存本批有序前缀，并行批最多九项。`active-write-conflict` 表示活动 attempt 与本批已授权读取路径冲突或其写入范围不明，`missing-readonly-delivery` 表示只读 `general` attempt 没有可冻结的交付文本。`material-drift`、`material-limit`、`material-read-failed` 和 `material-conflict` 分别表示授权版本变化、材料超过限制、材料读取失败和验收方案冲突。日志只保存原因码，不包含路径、正文或异常消息。 |
| `freeze` 的材料准入 | `completion-unobserved` 表示缺少匹配本次 attempt 的完成凭据。`material-declaration-invalid` 表示材料声明超出范围。工作区内绝对路径先转换成相对路径，再检查白名单；`.tmp` 和其下的临时路径只核对路径状态。 |
| `start` | `opening` 表示开始尝试建立该槽位的隔离会话。`reviewer-started` 表示已取得隔离会话并开始消费审核响应流。 |
| `receipt` | `verified` 表示通过回执核验。`startup-failed` 表示尝试打开隔离会话后未取得有效绑定。`invalid-receipt` 表示编码、结构、身份绑定或检查项核验失败。`receipt-json/count/identity/checks/evidence/ratings/verdict` 分别对应 JSON、项数、身份、检查、证据、分级或结论校验失败。正式个人报告字段、策略或返工诊断不合格时记录 `receipt-report`。`duplicate` 表示重复绑定的回执或复用的会话。`output-limit` 表示输出超过字节上限。 |
| `receipt` 的单项纠错 | 用 `eventRef` 关联同一事件。首次错误为 `repairAttempt=0`，随后记录 `receipt-repair-requested`。纠错结果为 `repairAttempt=1` 和 `receipt-repair-succeeded` 或 `receipt-repair-exhausted`。字段错误可查看 `receiptField`，JSON 语法错误可查看 `receiptFormat.code` 及可定位的行列。脚本执行失败为 `receipt-helper-failed`，纠错请求供应商失败为 `receipt-repair-provider-failed`。 |
| `transport` 的供应商响应 | `provider-stream-ended` 表示流在完成事件前结束，`provider-stream-interrupted` 表示读取连接中断。`provider-stream-failed` 和 `provider-incomplete` 分别表示上游明确返回失败和未完成状态。 |
| `late` | `late` 表示实际在取消、截止或会话结算后观察到响应数据。仅触发计时器不会产生此记录。 |
| `main` | `reports-read` 的 `count` 为宿主本次读取的有效回执项数。`route-refresh-failed` 表示普通主 Tab 的绑定刷新失败，保留实际原因而不覆盖成笼统路由错误。回退记录使用实际失败原因。`stale` 表示最新 attempt、所有权、冻结前缀、路由或材料复查失效。`timeout` 表示达到时限，`cancelled` 表示取消信号，`capacity` 表示运行记录容量已满，`failed` 表示其它执行异常。 |
| `panel` | `activity-active` / `activity-inactive` 表示编排层并行验收活动标志切换。`loop-plus-clone-review-panel-state` 记录面板投影出的 `activity`、`parallelReviewPhase`、`parallelReviewActive`、活动事件数量及 `html-installed`、`waiting-dom-ready`、`content-patch-sent`、`content-patch-failed` 或 `content-patch-stale`。`taskRef` 和 `reviewRef` 都是短哈希，不记录任务 ID 或事件 ID。 |

同一 `batch` 内，三个槽位的 `reviewer-started` 在第一份回执之前出现、每槽 `slotItems=3`、三份 `verified` 及主审 `reports-read`，共同证明九项实际走过并行验收。直接提交另查 `loop-plus-clone-review-settled` 和任务记录中对应 attempt 的 `parallelReviewed`、`acceptance`、`reviewReport`。仅看到能力提示或 `opening` 无法判断回执是否有效。用 `parallelReviewPhase=main-verdict` 查主审收到有效报告的显示阶段，用同批 `main.reason` 查实际回退原因。日志仅记录本地诊断字段，避免记录材料正文、凭据和账号。

安装包复验可在 macOS 运行：

```sh
node scripts/fixtures/loop_plus_installed_review.cjs "$VSIX" .tmp/review-live --fresh-live
node scripts/fixtures/loop_plus_installed_review.cjs "$VSIX" .tmp/review-event --broken-slot
node scripts/fixtures/loop_plus_installed_review.cjs "$VSIX" .tmp/review-recovery --recover-next-batch
```

将 `CODEX_REVIEW_TEST_EXECUTABLE` 设为原生 Codex 可执行文件路径。`--fresh-live` 从 VS Code 面板发起新任务，主任务、执行者和 reviewer 均调用已配置的 Responses 供应商，校验面板的并行验收状态、最终文件和每次验收的个人报告。`--recover-next-batch` 使用可控的模型答复，故意令第一批回执无效，核对同一任务仅将第一批交给普通验收，第二批重新启动 reviewer 并独立提交结论。
