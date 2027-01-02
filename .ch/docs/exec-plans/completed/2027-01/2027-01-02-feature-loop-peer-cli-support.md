# Loop / Loop+ 按实际 CLI 能力接入成员通信

- 日期：2027-01-02
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex / 协作
- owner：
- claimed_at：
- claim_ttl：
- handoff_to：主任务

## 背景

共享宿主已按实际交互 runner 接入多种 CLI 的成员通信 adapter。已确认的工具消息能力和活动回合提醒能力并不相同。OpenCode v1.19.6 的真实 attach / 合成 lease 交互已通过 dist runtime 和隔离源码构建复现；v2.7.0 的 client-MCP 握手成功，Code Mode `execute` 调用语义已由源码核实，但 attach scope 尚无 session 或执行租约隔离证据。本计划记录最新稳定证据与剩余事项，不根据 CLI 版本、同名 npm 包或候选实验推定已支持。

## 目标

把已完成 adapter 与真实 CLI / 隔离 fixture 证据同步到 runtime reference、成员通信设计、功能清单和 ontology，区分工具消息闭环、当前回合提醒和 live Extension Host 边界，并保留 OpenCode 的未完成事项。

## 范围

- 保留旧版运行时协议核验，增补本轮版本及本机安装状态事实。
- 对 Kimi Code、ZCode CLI、Grok、Claude Code、OpenCode 的版本来源和实际可用性分别记录。
- 同步 Codex、Pi、Claude、DSH、Grok、Kimi 与 ZCode 的 adapter、工具消息和 lease 证据。
- 单独记录只有 Codex、Pi 与 Claude 具备当前活动回合送达回执及提醒接线的事实。
- 记录 OpenCode v1.19.6 经项目 dist runtime 和隔离源码构建的合成 shared lease 联调。
- 记录 OpenCode v2.7.0 client-MCP handshake、ticket replay、Code Mode `execute` 语义与缺少 session/执行租约隔离证据；暂不接入。
- 记录 Codex 0.180.0、Pi 1.12.0 和 DSH 0.4.0-rc.2 升级后的实际验证覆盖与限制。

## 非目标

- 本计划的文档记录子任务不改 runner、adapter、公共宿主或 CLI 探针。
- npm 包版本、上游版本或 CLI 稳定最新版本身不构成成员通信已支持的证据。
- 不把仍在隔离实测的候选登记为已支持。

## 验收标准

- [x] 旧版核验保留，新增版本事实区分可执行 CLI、npm 包和 runtime 版本。
- [x] 没有全局安装的 CLI 与其上游版本信息分开记录。
- [x] 记录 Codex 0.180.0 和 Pi 1.12.0 的隔离成员通信验证范围及其合成环境边界。
- [x] 记录 DSH 0.4.0-rc.2 的握手/空会话结果、Node 版本前置条件和安装脚本限制。
- [x] Codex、Pi、Claude、DSH、Grok、Kimi 与 ZCode 的 runner/adapter 有工具发现、模型触发通信或隔离执行和 lease 失效证据；共享宿主 build 与定向回归通过。
- [x] 在设计、功能清单和 ontology 中区分工具消息闭环与活动回合提醒；wake 只对有当前执行送达证据的 Codex、Pi、Claude 开放。
- [x] OpenCode v1.19.6 `run --attach` 经项目现有 dist runtime 与合成 classic lease 由模型触发 `list/question`；合成 receiver 完成关联 reply、ack 与清空，换绑后旧 lease 返回 HTTP 403。
- [x] OpenCode v1.19.6 隔离源码构建与本地 Chat Completions fixture 完成模型触发 list/question、同 lease receiver reply/ack 与撤销后 403；定向测试 23/23。
- [x] OpenCode v2.7.0 标准 client-MCP 握手和 `tools/list` 成功；Responses 顶层只暴露 `execute`，Code Mode 可经 `execute` / `search(...)` 调用已注册 MCP，顶层未列 `exchange` 不证明其不可达。
- [x] 核实 OpenCode v2.7.0 内置 `execute` 语义：Code Mode MCP 工具可通过精确 namespace/path 按需调用，模型 Responses 顶层只暴露 `execute`。
- [x] 核实 OpenCode v2.7.0 是否存在可按 session 或执行 lease 独占绑定 Location、MCP transport 或 per-call header 的受支持路径；Round 33 官方源码核查未发现此类受支持路径，现有 API 不接收 sessionID，也没有独占绑定证据，因此当前不接入。
- [x] 更新稳定文档与 ontology 并完成对应校验。

## 影响面

- 代码目录：本记录子任务不修改源码。
- 文档目录：`.ch/docs/references/cli-runtime-reference.md`、`.ch/docs/design-docs/loop-peer-communication.md`、`.ch/docs/product-specs/FEATURE_INVENTORY.md` 与 `.ch/docs/ontology/domains/cli-plugin-runtime.json`。
- 配置与脚本：无。

## 风险与缓解

- 风险：将最新版或协议表面能力误认为插件 runner 已具备通信能力。
- 缓解：将版本、全局安装、候选实测和最终集成分别记录，只有集成证据覆盖后才更新支持结论。

## 验证计划

- 最小相关验证：核对变更文档及工作树差异。
- 单元自测命令：此文档记录子任务不新增或修改单元测试。
- 扩展验证：由各 CLI 实际接入子任务提供；本记录子任务不重复 CLI 调查。

## 测试与清单同步

- 单元测试新增/更新：本记录子任务未修改测试。共享宿主此前 `npm run build`、161/161 项 extensionHost/OpenCode 定向测试，以及修复 fixture 后 `loopPeerCommunication.test.ts` 的 6/6 结果复用。
- 单元自测结果：复用共享宿主和各 CLI 子任务已交接结果；本轮文档同步没有重跑 build 或产品单测。
- 失败处理记录：Codex 0.180.0 通过 `CodexInteractiveRunner` 和隔离的本地 Responses 夹具完成 `exchange` 的 `list`、一次同回合 wake、`inbox` 和同一 `messageId` 的 `ack`。功能断言已通过并完整输出，随后临时探针因清理后的 app-server 句柄未退出而挂起，脚本进程被中断。实测报告未发现产品回归，临时验证目录已清理，项目源码未改。OpenCode v1 源码复现定向检查通过 23/23；未经筛选的合并测试曾因隔离构建目录旁缺少 `.agents` prompt-rule fixture 失败 1 项，筛选 peer readiness 后 2/2 通过。
- 功能清单：已按各 adapter 证据更新支持范围，单独标注 wake、OpenCode v1 源码构建复现与 v2 lease 隔离边界。
- 相关文档同步：已同步 runtime reference、成员通信设计、功能清单和 ontology。OpenCode v1 源码构建复现已有 round-30 报告；v2 session/lease 隔离仍待后续证据。

## 任务列表

- [x] 核对既有 Loop 成员通信设计和版本核验记录。
- [x] 记录本轮已给出的 CLI 版本与安装状态，保留旧版协议证据。
- [x] 补记 Codex、Pi、DSH 的升级版本及实际隔离验证范围、局限和 DSH 安装环境限制。
- [x] 收集并整理 Codex、Pi、Claude、DSH、Grok、Kimi、ZCode 的 runner/adapter 证据及共享宿主回归结果。
- [x] 按当前可用能力更新设计、功能清单和 ontology，完成文档与 ontology 校验。
- [x] 完成 OpenCode v2 session/执行 lease 隔离可行性核验，记录当前不接入的依据并完成归档判断。

## 决策记录

- 2027-01-02：旧版 CLI 核验与本轮成员通信接入是不同能力问题。保留原有版本和协议证据，新增版本表只记录本机版本/安装与候选实测状态，不推定支持。
- 2027-01-02：Claude、Kimi、Grok 询问公共 peer-host 端口或契约。既有设计只确认 `runPromptNow` 按实际 runner 注入 `loopPeerMcp` 或 `loopPeerPi`，未定义这些候选 CLI 的公共接线契约。已向对应成员说明不推定端口，要求将具体宿主接口需求交回主任务。
- 2027-01-02：DSH 子任务询问 `loopPeerMcp` 契约。CodeGraph 与当前源码核对显示 `InteractiveTurnAttemptPort.loopPeerMcp` 是 `LoopPeerMcpLaunch`，其 `configure`、`isDiscovered`、`setAvailable` 目前只在 `peerExecution && cli === "codex"` 时注入；Pi 使用独立通道，DSH 没有当前注入。向 DSH 成员说明此类型不能视作已确认的通用 ACP 契约。
- 2027-01-02：OpenCode npm 包 `opencode-ai@latest` 为 1.19.6、`@opencode/cli@latest` 为 2.7.0；二者均无全局安装。v1 `run --attach` 的 dist runtime 联调通过 round-24 记录；round-30 隔离源码构建使用当时 53 个未提交/未跟踪 TypeScript 文件和本地 Chat Completions fixture，模型完成 list/question，receiver 经同一 lease service 完成 inbox/关联 reply/ack，sender dispose 后旧 URL/token 返回 403，定向测试 23/23。早期探针可能读取全局配置，成功联调限制了文件读取和外连；本地 fixture 结果不代表完整 Extension Host 或远程模型验证。
- 2027-01-02：OpenCode v2.7.0 的标准 client-MCP handshake 与 tools/list 成功，单次 ticket 重用返回 403；受控 initialize 错误返回 1011 / attach failed，早先失败具体原因未定。Round 33 只做官方 tag v2.7.0 静态源码核查。Code Mode 可由 execute 和 search(...) 调用已注册 MCP，顶层 Responses 工具列表缺少 exchange 不证明其不可达；MCP attach/catalog/Tool registry 由 Location 管理，attach API 不接收 sessionID，未发现 per-attempt Location、transport 或 per-call header 独占绑定证据。该轮没有真实 Loop 工具调用、receiver ACK 或旧 lease 拒绝证据。首次 session 漏指定模型后触发远程请求、429 重试并中断；后续有效核查显式指定本地 fixture。v2 暂不接入。
- 2027-01-02：复用 Codex 0.180.0 的真实 CLI/runner 本地夹具结果，以及 Pi 1.12.0 在经典 Loop 和 Loop+ 的隔离宿主夹具结果；两者均使用合成同伴，不能外推为远程模型或真实并行派发验证。Codex 探针退出情况见失败处理记录，本轮未复测全套 Loop / Loop+ 集成。
- 2027-01-02：复用 DSH 0.4.0-rc.2 的 ACP 握手与空会话检查。Node 24.22.2 低于声明的 24.22.3 最低版本，部分安装脚本按策略跳过；成员通信工具实测由对应 DSH 子任务负责。
- 2027-01-02：复用 Claude Code 2.1.358 / SDK 0.2.12 的 native tool/subscription 与同 query hook receipt、DSH 0.4.0-rc.2 的 ACP session MCP、Grok 1.0.122、Kimi 2.12.0 和 ZCode 4.2.1-57 的本地 fixture 模型工具调用证据。它们不代表远程模型或完整 VS Code UI/Extension Host 联调。
- 2027-01-02：活动回合提醒只有 Codex、Pi、Claude 有当前执行送达证据；DSH、Grok、Kimi、ZCode 和 OpenCode v1 的消息 ACK、queued 或新 prompt 均不能代替 wake receipt，策略保持关闭。
- 2027-01-02：共享宿主接线完成，`npm run build` 和 161/161 项 extensionHost/OpenCode 定向测试通过；Loop peer storage fixture 修复后定向测试为 6/6。OpenCode v1 合成 shared lease CLI 联调和隔离源码构建复现已有证据；v2 标准握手成功，Code Mode execute 语义已核实，但没有 session/执行 lease 隔离证据，因此暂不接入；本计划收尾时将该项记录为后续上游能力条件。
- 2027-01-02：Round 38 依据项目执行计划归档规则收尾。OpenCode v2 的受支持 per-attempt Location、MCP transport 或 per-call header 独占绑定路径已完成核查，当前没有可接入路径的证据，结论为暂不支持。该项是未来上游能力出现后的条件性复核，不是本计划当前 adapter 接入交付的未完成实现；不影响已定义验收标准。计划状态更新为 completed 并归档至 `completed/2027-01/`。如上游后续提供可验证的按 attempt 隔离机制，再通过新工作项评估接入。

## 当前结论

Codex、Pi、Claude、DSH、Grok、Kimi 和 ZCode 的 adapter 与当前证据边界已同步到设计、功能清单、ontology 和 CLI runtime reference。OpenCode v1.19.6 已通过 dist runtime 与隔离源码构建中的本地模型 fixture、合成 classic lease 验证模型触发 list/question、receiver 关联 reply/ack 和撤销后 403；源码定向测试 23/23。OpenCode v2.7.0 标准 client-MCP 握手和 tools/list 成功。Code Mode 可通过 execute/search(...) 调用已注册 MCP，顶层未列 exchange 不证明其不可达；当前缺少 per-attempt Location/transport/header 独占绑定证据，Round 33 也没有业务调用、ACK 或旧 lease 拒绝验证，因此暂未接入。隔离 fixture / synthetic provider 结果不代表远程模型或完整 VS Code UI/Extension Host 链路。wake 仅在 Codex、Pi 和 Claude 有当前执行送达回执时启用，两个 OpenCode 版本均无 wake 证据。OpenCode v2 暂不接入是已有核查结论，未来上游若提供可验证的 per-attempt 隔离绑定能力，再单独复核；本计划的当前交付和验证均已完成。
