# 避坑指南索引

按症状检索相关条目；每条应保留触发条件、判据、根因、处置和可用证据。历史版本与已下线模式见文末归档入口。

## 工作区骨架开关被空目录锁定或根规则重复

旧版安装器只看到 `.ch` 就锁定开关，首次直接复制的无标记 `AGENTS.md` 会在下一次安装时被追加同一模板。排查时同时核对根规则的来源和各项骨架文件，已有项目规则缺少标记时沿保留式补齐路径处理。回归覆盖空目录、首次安装后立即重试、去除标记和修复局部缺项。[安装与补齐](../../../docs/LONG_TERM_MEMORY_DESIGN.md#9-用户可见能力)

## 同一 Vibe Tab 取消 Worktree 后仍沿用隔离目录

勾选 Worktree 跑过一轮后，取消勾选并复用同一 Tab。若模型仍在隔离目录写入，核对提交给 CLI 的本轮提示是否包含关闭规则和当前工作区路径。旧实现关闭时省略写入规则，上一轮的提示仍留在会话上下文。每轮应从当前设置生成写入规则，同一 Tab 的开关切换由 `worktreeTaskRule.test.ts` 覆盖。[运行时设计](../design-docs/vscode-cli-extension-runtime.md#worktree-写入任务选项)

## Vibe 跨 CLI 委派验证不能把页面、宿主和子会话证据混为一谈

- 状态：有效
- 首次发现：2026-12-29
- 适用范围：Vibe 委派选项 Webview、普通 Vibe 跨 CLI 委派、`scripts/vibe_cli_delegation_smoke.cjs` 和 macOS Extension Development Host 验证

### 现象

- 仓库内 Playwright 符号链接失效时，生成的 Webview Chromium 测试会在加载前失败。该问题属于测试依赖和隔离环境问题，不能据此判断页面或委派逻辑失败。
- 在日期临时目录中隔离安装 Playwright，并通过 `PLAYWRIGHT_MODULE` 和 `CHROMIUM_PATH` 指向隔离模块与本机 Chromium 后，`dist/test/webview/vibeDelegationOptions.test.js` 与 `dist/test/webview/cliModelStrategies.test.js` 共 7 项通过。
- 早期 `scripts/vibe_cli_delegation_smoke` 的 `cross`、`same` 场景曾出现进程退出为 0 但界面停在等待委派的情况。跨 CLI 运行仅能确认启动前取消，不能把这次退出行为写成稳定契约。当前共享入口已补生命周期管理和阶段/事件判定，历史结果仍按当次脚本版本解释。

### 根因与排查顺序

- 先确认仓库 Playwright 入口是否可解析。失败时在 `~/work/tmp/YYYYMMDD/<短目录>` 建立一次性隔离目录，安装用于本次验证的 Playwright 版本，设置 `PLAYWRIGHT_MODULE=<隔离目录>/node_modules/playwright` 和 `CHROMIUM_PATH=<本机 Chromium 可执行文件>`，完成后删除该目录。临时版本只用于恢复验证，不写入 `package.json` 或锁文件。
- **Webview 测试工作目录与编译产物。** 隔离 `HOME`、`TMPDIR` 和浏览器路径不会改变 `node --test` 的当前工作目录；相对测试路径仍从进程的 `cwd` 解析。运行隔离 Webview 测试时，核对实际 `pwd`、传给 `node --test` 的编译文件绝对路径和对应的 `src/test` 源文件。若隔离源码根才是目标基线，应在该根完成构建并从同一根执行测试，确认实际加载的是该根下的新 `dist`，否则可能误读共享 `dist` 里的旧用例。已有同根构建并执行后 8 项通过的结果，不由单独的隔离环境变量或共享构建替代。
- 页面入口只证明真实生成 HTML 在 Chromium 中能渲染共享模型、思考力度选项并报告浏览器错误。它不证明 Extension Development Host 已启动、父服务已接受请求、独立子会话已启动、结果已回传或运行中停止已生效。
- **宿主激活。** `ready.json` 未生成时，先查报告的 `startupFailureStage`、`hostLogExcerpt` 和 `errors`。旧 `dist` 曾在激活时报 `ReferenceError: refreshConfigModels is not defined`，当时父子 RPC 均为零。按测试规则串行完成 `npm run build` 后，当前入口为每个场景复制候选，记录 `candidate` 中 `dist/extension.js` 的字节数和 SHA-256。确认宿主完成激活，并通过 `ready.json` 中实际 `extensionPath` 与场景的 `candidate-extension` 路径匹配来核对加载来源。同一轮复制期间避免其他进程重建共享 `dist`。[测试规则](../TESTING.md#当前定位)
- **宿主尚未激活。** 若日志在扩展激活前出现 `listen EINVAL`，并且 VS Code 用户数据 IPC socket 创建失败，优先检查隔离运行目录及 `TMPDIR` 形成的 socket 路径是否过长，缩短隔离路径后重试。既有复现和恢复记录见[现有 socket 路径记录](#经典-loop-中止后新会话执行过早命中收尾门禁)。若宿主已激活，错误发生在 Codex app-server 处理带点工作区路径的 `-c` 参数阶段，则按[Codex 路径参数说明](../references/cli-runtime-reference.md#codex)排查；两者的阶段和错误源不同。 某些 macOS 挂起恢复烟测在 VS Code user-data 路径过长时，于 ready 前因 Unix socket 路径触发 `listen EINVAL`；只缩短 `TMPDIR` 仍可能无效。烟测可通过 `VIBE_SMOKE_TEMP_ROOT` 指定自有短绝对根，与脚本单测使用的 `VIBE_SMOKE_TEST_TMP_ROOT` 是不同变量；未设置时仍用隔离 HOME 下的日期目录，显式相对路径仍拒绝。不要把绕过 user-data 路径约束的办法写成放宽进程或目录归属检查。
- **OpenCode IPC 路径与后续模型请求分阶段。** OpenCode 1.19.6 隔离宿主曾因过长 `TMPDIR` 在 Electron IPC 初始化时 `listen EINVAL`。已观察到的测试夹具做法是在 IPC 初始化阶段保留短临时路径，确认 IPC 就绪后、扩展激活前，再切换到隔离夹具自有的短临时目录；CLI 启动也使用该隔离目录，并继续执行路径归属与进程隔离检查。这只解决宿主启动路径长度问题。对应真实 Webview 场景中，OpenCode 标题请求通过后，合成服务对一条归属尚未确认的 `fixture/main` 请求返回 422 `missing-current-bridge`。当次没有发出 Vibe 工具请求，DSH 也未启动。不能把 IPC 就绪写成委派成功，也不能将后续协议错误归因于 socket 路径。该做法来自隔离副本观察，不表示共享烟测入口已支持。
- **OpenCode 位置参数改写与空 JSON 输出。** 官方 Darwin arm64 OpenCode 1.19.6 在独占 `serve`、串行 `run --attach` 下，即使用参数数组直接启动、无 shell 拼接，含双引号或末尾反斜杠的位置消息也可能被重新引用。单独引入换行或制表符的对照未复现。该位置参数对照中的合成样本从 14640 字节变为 14644 字节，首、中、尾标记均保留，原生 user text part 与本机合成主模型实收一致。同一样本经 stdin 或原生消息接口逐字节保留。后续已观察到的受管父轮和续轮都通过 stdin 一次传入正文并关闭输入，在真实 1.19.6 初轮与续轮中原生正文逐字节一致；独立摘要仍使用 `run` 位置参数。按各调用实际传输方式判读，不把旧位置参数样本外推到 stdin，也不据此假设所有调用统一使用 stdin。
  排查时先按调用方角色关联本次原生会话和用户消息，排除标题、摘要等辅助请求。独立摘要的位置参数可能将完整摘要提示包在外层引号，转义内引号却保留正文换行；仅按 JSON 字符串做一次解析会失败。当前共享应答器仅在前缀完整匹配生产摘要提示、解码后 payload 是只含字符串 `requirement` 的对象时才识别并解包。摘要正文不完整、对象多字段或格式畸形时应按普通请求处理，不能据同一个 422 `missing-current-bridge` 把请求归属为主轮。解码 JSON 后对照本次实际 argv 或 stdin、原生 user text part 和合成服务实收的正文，只记录字节数、摘要和标记是否一致。若差异只见于序列化显示，按显示转义处理。若解码后的原生正文已变化且与实收一致，则可确认改写随请求发出。两次长文本 CLI 调用均退出 0 且 JSON stdout 为空，实际送达与终态分别由同次合成服务实收和原生消息中的助手正文及 `stop` 交叉确认。OpenCode 摘要解析的应答器回归 19/19 通过，但只证明夹具识别逻辑。上述独立 CLI 对照无法判定桌面无标记短请求的归属；stdin 实测也不能证明桌面请求采用 stdin 或回传成功。[原生终态判据](#短问候被严格最终答复判定拒绝)
- **受管 OpenCode 的请求接收与父会话回传。** 官方 OpenCode 1.19.6 的受管 `attach` 曾出现 stdin 正文和 EOF 均已送达后返回 `Session not found`；另有已认证调用退出 0、stdout 为空但服务已收到 `options` 的情况，以及续轮出现 `PARENT_REPLY_FAILED`。这些信号分别只说明本地输入结束、进程退出或服务收到某类请求，不能单独证明原生父会话取得完整响应。当前 `managed-server` 父轮经同一受管 OpenCode 服务的原生 session message POST 提交正文，不会增加 `openCodeNativeRun` 启动计数。读报告时看 `managedOpenCode`，将每次 POST 的当轮序号、认证匹配、同一会话内互异父消息、对应主模型请求及 HTTP 响应，与同一父 Tab/turn/原用户消息下的 dispatch 和 reply 时间线逐一对应；每项都须匹配且在对应回合区间内，HTTP 200 只证明该 POST 收到响应。随后仍检查宿主 `firstHostError`、父续接核验和原父卡上的唯一最终答复。使用纯 CLI `run` 的路径继续按 `openCodeNativeRun` 与 resume 记录判断，不能把 managed POST 未增加该计数当作未派发。当前产品在正文 POST 前仍按既有资格判断隐藏重试；一旦 `onPromptSubmission` 标记正文已提交，即使响应丢失也不再隐藏重试或重放，因为无法确认服务是否已处理。此时检查该次 POST、服务主请求、原生父会话响应及父卡，不要重新发送同一正文。相关 HTTP/烟测回归 45 项已通过，其中 OpenCode HTTP 21 项；这是夹具和请求归属判读证据，不代表真实桌面联调已通过。早期 Bun 错误仍未复现，历史 422 的请求归属仍未知。[共享烟测入口](../../../scripts/vibe_cli_delegation_smoke.cjs) · [OpenCode HTTP 回归](../../../scripts/vibe_cli_delegation_smoke_opencode_http.test.cjs) · [受管消息提交回归](../../../src/test/cli/openCodeManagedPrompt.test.ts) · [父轮运行时回归](../../../src/test/extensionHost/openCodePromptRunTemplate.test.ts)
- **OpenCode 受管 POST 后的代理误路由。** 在 macOS Seatbelt 隔离合成烟测中，受管父轮 POST 返回 HTTP 200 后，合成应答器却收到 8 次 `CONNECT` 并以 `403 unexpected-proxy-connect` 拒绝，有效主模型请求为 0。只调整 CLI 包装器的代理环境没有消除这些连接。排查时把受管 POST 响应、合成服务收到的连接类型和有效主请求计数按同次认证、会话、父消息关联。若 POST 已应答、随后有代理 `CONNECT` 拒绝且主请求为零，先定位 Extension Host 启动环境的回环代理路由。历史 `422 missing-current-bridge` 的请求归属仍未知。

  共享烟测入口支持 `VIBE_SMOKE_OPENCODE_SEATBELT_DIRECT_LOOPBACK=1`。仅在 OpenCode→DSH 使用本机合成服务的单次显式只读 `cross` 烟测中启用，并用原 Seatbelt 策略约束两个 CLI 及其后代。该设置在烟测宿主启动环境中清空大小写两组 `HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY`，沿用本机应答器地址和认证。默认仍将这些代理字段指向拒绝代理请求的本机应答器。开关依赖调用方提供的受限包装器，桌面宿主保持独立档案与原生沙箱。

  macOS 上的两场隔离桌面验证均无 `CONNECT`，每场有同一原生父会话四次受管提交、一次独立 DSH ACP 提示和一次目标模型请求，原父消息各收到唯一完成卡及最终答复。共享入口的 HTTP 定向回归覆盖默认代理、显式直连和启动失败清理。这些证据限于本机合成模型的单次显式只读，没有执行工作区读搜、写入、取消或多任务，也未覆盖其他 CLI、外部模型和平台。[共享烟测入口](../../../scripts/vibe_cli_delegation_smoke.cjs) · [OpenCode HTTP 回归](../../../scripts/vibe_cli_delegation_smoke_opencode_http.test.cjs)
- **烟测入口与隔离。** 早期 `scripts/vibe_cli_delegation_smoke` 没有可靠的 `--help` 分支，参数可能落入默认运行、复制个人 CLI 档案并启动通知授权助手。当前共享 CJS 入口先解析并校验参数，`--help` 仅输出用法；入口回归用禁止临时目录、进程启动和监听端口的 guard 验证帮助和非法参数无副作用。运行仍只使用日期临时根、独立 `HOME`、配置目录和合成档案。若实际入口行为与当前校验不符，按该版本现场立即中止并清理，不修改用户设置。[烟测入口与回归](../../../scripts/vibe_cli_delegation_smoke.cjs) · [烟测生命周期辅助](../../../scripts/vibe_cli_delegation_smoke_lifecycle.cjs) DSH 可执行文件参数中的路径值不要包含字面引号，否则版本检查会把引号当作路径字符而失败；需给 shell 参数加引号时，只让引号用于 shell 解析。退出记录必须归属到本次宿主实例，不能用另一宿主的退出标记收尾。
- **宿主测试 VM 的依赖与写入阶段。** `ReferenceError` 或组合根缺少 `resolveVibeWriteScope` 声明，先检查隔离 VM 提取是否漏了闭包依赖；声明存在但调用绑定缺少真实 `resolveVibeDelegationWriteScope` 时，按测试副本装配或版本不一致继续核对。再核对 VM 实际加载的编译产物与对应源码，避免把旧副本差异归为产品缺陷。只有路径授权阶段确实拒绝目标目录，才判为实际目录拒绝；旧副本若在授权前就拒绝内部生成的规范绝对根，也不能据此放宽用户输入限制。用户仍只能提交相对目录，内部绝对路径应从已核验边界派生并按调用阶段校验。
- **通知设置迁移与无通知夹具。** 宿主在旧 VS Code 设置迁移前会读取隔离 HOME 下的 `.sinitek_cli/settings.json`。普通无通知夹具在启动前对该文件做保留式合并，同时写入 `humanInteractionNotifications=false` 和 `taskCompletionNotifications=false`；只关闭其中一项仍可能触发通知授权。该步骤只作用于隔离夹具，不能指示修改个人设置或复制个人档案。[运行时配置参考](../references/cli-runtime-reference.md#35-工具设置存储)
- **宿主启动与父 CLI 派发。** 先用 `ready.json` 的就绪记录、`startupFailureStage`、`hostLogExcerpt` 和 `errors` 判断 Extension Development Host 是否激活，再看父 CLI 进程、父请求计数和宿主实际退出事件。扩展激活前的 `listen EINVAL`、父请求为零且没有页面就绪，属于宿主启动失败；页面已就绪、父 CLI 已发出请求而目标阶段或父回合失败，才进入父 CLI 派发诊断。主进程退出码、业务结果和清理结果分开记录，不能用其中一项替代其它两项。
- **目标选项就绪。** 以当前选中的目标身份同时核对 Webview 目标行、加载提示、模型/力度选项和实际发送按钮。明确的目标不可用应记录 `target-options / target-unavailable`，持续的模型或力度加载才记录 `options-loading-timeout`，其它发送控件未在期限内可用才记录 `control-timeout`。占位选项、另一目标的迟到状态或仅有目标列表不能证明当前目标已就绪，也不能把发送按钮超时改写成目标不可用。
- **进程与执行归属。** 用 `appServerProcesses`、`appServerProcessResults` 按 PID 和时间核对进程启动、退出或错误。再看 `runnerIdentities` 中 `phase=start` 的 `runnerClass` 和 `ownerId`。当前 Codex 烟测将只读 plan runner 标为 `summary`，委派父 runner 标为 `parent`，委派子 runner 标为 `child`。两条启动记录可以分别属于摘要和父回合。判断父请求是否重发，要在同一父归属下回查 `turn/start` 的 `rpcSent` 和对应的线程、回合。
- **父请求接收。** 从 `diagnostics.firstFailure` 找首个缺证据的阶段，再用 `parentTraceCorrelation` 的 Tab、回合和用户消息标识对齐 `processEvents`（来自 `host-events.jsonl`）。用父 `ownerId`、`threadId`、`turnId` 和事件时间关联 RPC 与原生通知。`turn/start` 的 `rpcRequest`、`rpcSent` 和 `rpcResponse.ok=true` 分别说明已尝试、已发送和 app-server 已应答。原生 `turn/started` 及 `item/started`、`item/completed` 中的 `userMessage` 进一步确认父回合已接收输入。
- **父助手响应。** 查看 `parentModelResponseObserved`、`parentAssistantDeltas` 和 `parentResponseConclusion`，再核对助手增量或助手消息事件。`reply-trace-without-runner-assistant-observation` 表示宿主有回复阶段 trace，但 runner 未观察到助手输出。此时首个缺证据阶段是 `parent-model-response`。已有助手响应、缺委派工具请求时才走到 `parent-model-vibe-run-request`。等待期间无助手输出只说明该时间窗内未观测到回复。RPC 等待超时也可能记为 `ok=false`，应查看错误内容。确认服务拒绝须有与该回合匹配的明确拒绝响应或原生错误事件。
- **原生错误。** 在 `parentNativeNotifications` 中找同一父线程和回合的 `method=error`，用时间确认它发生在父 `userMessage` 之后、停止之前。记录阶段及可用的 `errorCode`、`errorType`、`errorCategory`。其中 `network` 是脚本按错误消息关键词归类的结果，具体故障点仍需有指向相应服务、认证或代理的独立证据。
- 非 Pi 子会话按 `host-child-admission`、`native-child-session-start` 和 `native-child-terminal` 依次核对 child runner、目标协议的启动确认和终态。Pi 没有通用 `turn/start`，不能用该字段单独断定未启动；检查本轮 Pi JSONL `get_state`、`prompt` 写入和匹配 RPC ACK，再关联同一 runner/session 的 `agent_start`、工具调用 ID、原生终态及原父 Tab、回合和原用户消息。共享脚本旧判定因只检查 `turn/start` 曾误报 `native-child-session-start`；若这些 Pi 事件存在，先判为采集/判定缺口，再按终态和结果归属确认执行。`parent-result-return` 则检查 child 完成后的父 runner、原父消息下的唯一结果卡片及随后的父助手增量。
- **子会话身份绑定。** 遇到 `INVALID_CHILD_TARGET` 或终态没有 `sessionId` 时，在同一次运行内按事件时间核对发送前原生会话值、`onSessionId` 回调值、回调前 Tab 快照、Tab 首次会话写入来源及终态。只记录这些值彼此“相同”或“不同”，不要输出会话原值或环境变量。回调事件缺席且没有回调尝试记录，指向原生回调未到；回调已到且回调值与发送前原生值相同，但 Tab 快照已被定时落盘写入的本地草稿 ID，随后绑定检查拒绝且终态为空，指向回调被拒；若回调值与本次发送前核验的原生值不同，才有身份错配证据。单看空终态不能区分这三种情况。
- **Pi 原生终答和首次分区。** `handleMissingFinalConclusionForTab` 先检查当前运行仍有效，再按本回合的 `observedPiFinalAnswer` 决定 Pi 是否已有原生最终答复。该标志每回合重置；已核验会话的原生普通文本终答可被采信。工具输出、旧回合标志或错配会话不能代替最终答复；确实缺失时保留隐藏重试或失败处理。Pi 首分区测试若以符号链接目录作为会话头 cwd，会与启动后的真实路径校验冲突；夹具应使用 `realpathSync(cwd)`。产品仍须继续核验 session file、目录、分区及映射，不能以夹具修正替代产品校验。
- **Pi 停止与自然退出。** 先关联页面“全部停止”动作、Pi `abort`/取消事件、子终态、任务状态和 RPC 关闭，再看延迟 provider 回调是否被隔离、是否有成功回传。只有同一子任务呈现 `stopped`、`cancelled`、RPC 关闭和零晚到回传，才算该场景停止链路完成。Extension Host 退出不是 Pi 进程已退出；场景清理要等待属于本次运行的 PID 自然退出，并再次核对 RPC 与生命周期扫描。当前 Pi smoke 为辅助 DSH 进程留出 10 秒自然退出观察，未放宽进程归属或删除条件。若仍报告 `processes-remain`，按 PID/父子归属检查真实残留与观察窗，不用延长清理范围或向不明进程发信号来消掉告警。
- DSH→Claude 的真实宿主诊断曾确认约 200 ms 的定时落盘先经 `persistMessagesForTab → ensureLocalSession → adoptSessionId` 给空子 Tab 绑定本地草稿 ID，约 1163 ms 后到达的匹配原生回调因 Tab 快照变化被拒，最终 `final.sessionId` 为空。修复让等待原生身份的新委派子轮暂存未绑定草稿，接受正常绑定后再持久化，并保留原权限及身份比较。排查时应找出首次写入者与回调先后关系，不能将正常回调误报为未到，也不能把持久化提前误判成原生身份不一致。
- **Claude→DSH 父端续接竞态。** 真实 macOS 宿主曾以 `PARENT_CONTINUATION_FAILED` 结束，初始 UI 和 Tab 均未绑定，定时保存先建立 local 草稿，旧门禁随后错误拒绝原生会话回调。判读修复后的正向路径时，当前有效 Claude 回合、UI、Tab 以及同一 `runId` 的 runner 必须共同指向同一个 local 草稿，同时继续执行其它身份校验。若只见父端回调被拒，且没有子 Tab 提前绑定或子会话事件，按父端续接竞态定位；反向 DSH→Claude 的子 Tab 提前绑定应按上面的子会话身份时序判断。合成服务若用全文命中旧 `revision` 或 `taskId`，也会制造类似失败，必须按同次原生会话、请求归属和唯一标记复核，不能归因于产品权限。36 项定向回归及真实 macOS Claude→DSH 1/1 已在本机合成服务上通过，响应来源不扩展为外部模型证据。
- **登记、准备与停止状态。** `thread/start` 成功只证明原生线程已创建，不证明子回合通过发送前权限复核。将宿主 admission/登记事件、原生线程事件、`turn/start`、`onStarted`、清理来源、任务状态变化及原父消息回执按时间对齐。登记阶段拒绝发生在子执行器接纳前，应没有对应 child runner 或原生线程；准备阶段拒绝可能已有临时子 Tab 和原生线程，但若 `PERMISSION_UNAVAILABLE` 出现在 `turn/start` 与 `onStarted` 之前，且清理由执行器对其未启动 Tab 发起，应保留原拒绝码、只解除临时关联，状态为 `queued → failed`，原父消息收到一次“发送前被拒绝”失败回执，子会话不应作为可打开会话留下。主动停止需有用户关闭或停止事件先于清理，并表现为 `queued → stopping → cancelled`。单看临时 Tab 关闭或界面“已停止”不能区分这些路径。对应回归入口为 `src/test/extensionHost/vibeDelegationChild.test.ts` 与 `src/test/extensionHost/promptInteractiveRuntime.test.ts`；真实 DSH→Codex 线程创建后、`turn/start` 前拒绝的既有宿主证据见第 94 轮执行报告。
- **合成模型请求与取证夹具。** 核对与本轮子请求关联的完整消息序列及各内容块，按会话、进程和请求归属确认唯一合成标记实际已发送。DSH 可在当前桥接消息后追加完整的 user-role `<system-reminder>`；共享入口应只跳过这种完整附加提醒；普通新用户消息仍截断旧历史。按当前结果标题到当前桥接边界解析 JSON，容忍标题与 JSON 之间的空行，并保留目标、challenge、调用编号、修订和任务关联。旧解析曾把附加提醒当作用户历史边界，或把标题与 JSON 间的空行当成工具结果；按本机合成端点的标记断言误报 400 时，先核对完整请求和解析范围。即使 400 确由夹具返回，它也只证明夹具拒绝该请求，不能据此推断产品权限拒绝。当前共享入口已修正解析，51 项相关脚本定向回归通过，且 DSH→DSH、DSH→Pi 真实宿主场景均通过；Pi 场景使用本机合成父子模型响应。另有 OpenCode HTTP 夹具回归要求预先设置指向本次专用临时根的独立绝对路径 `VIBE_SMOKE_TEST_TMP_ROOT`；缺少该变量导致的断言失败属于测试前置条件未满足，不是产品 HTTP 或委派失败。该回归只在专用根下创建并由测试清理临时目录。[OpenCode HTTP 夹具回归](../../../scripts/vibe_cli_delegation_smoke_opencode_http.test.cjs)
- **Grok 委派只返回 `RULES_UNREADABLE`。** 先对比子会话末条消息和本轮规则索引。隔离模型没有文件工具，委派也不执行普通对话的二次补发。用索引模式测试时应从 [提示生成](../../../src/promptRuntime.ts) 开始，核对首发正文不包含读取安装目录的指令或补发标记。直接把裸问题发给模型无法验证这一步。只有补发标记时须判失败并保留子 Tab，提及该错误的正常说明仍可交付。[规则回归](../../../src/test/extensionHost/promptRuleIndex.test.ts) · [结算回归](../../../src/test/vibeDelegationRuntime.test.ts)
- **出现工具气泡却没有子 Tab。** 依次检查父轮的授权状态、帧头与本轮标识是否一致、当前用户是否明确要求只读执行、目标是否通过准入。仅查询选项不会启动任务。点名比较缺少分工时使用原始输入与当前选项另建调用，禁止重放过期帧。成功的子 Tab 自动关闭，可在请求下方查看结果。失败时检查保留的子会话。Grok 直接调用成功而委派显示 `CHILD_RUN_FAILED` 时，检查是否有 `provider-model-mismatch`，区分本机路由后缀和真实模型偏差，勿关闭模型核验。Grok 的标题请求可能含相同用户文本，须核对独立会话的系统提示或初始化历史，避免抢占唯一正文请求。Pi 0.73.1 不接受 `--no-mcp`，按核验后的包和版本选择参数，两版都必须校验原生会话与实际工具清单。[父轮](../../../src/extensionHost/vibeDelegationHost.ts) · [Grok 会话](../../../src/extensionHost/vibeGrokModelTurn.ts) · [Pi 入口](../../../src/interactive/piDelegationEntrypoint.ts)
- **跨 CLI 结果计数与归属。** 统计父端与子端时，先用父 Tab、父回合、原用户消息和原生主会话建立关联，再分别取父端实际收到的结构化结果、子端实际执行请求和页面完成卡片。父 CLI 可能有标题、仪表盘等辅助请求，这些请求不推进 `options`、`run`、`wait` 或父最终答复的业务计数。稳定的正向证据应表现为目标父请求各阶段各一次、子会话只发送一次正文、父端收到一次结构化结果，且原消息下只有一张完成卡片。只看 DSH provider 的父回传计数，或要求启动期所有父端会话都相同，都会把合法辅助请求误报为 `parent-result-return` 失败。Grok 1.0.122→DSH 的本机观察应在点击委派前开启记录，再按父 Tab、父回合、原用户消息和原生主会话关联 ACP session/prompt，排除标题及辅助请求。仅看 Codex `turn/start` 或最后一个 user 文本会错计该链路。OpenCode 独立真实 CLI 路径的历史归属观察中，两次标题请求走 `fixture/title`，两次正文请求走 `fixture/main`；本轮模型缺省时，辅助摘要使用 `summarySubmission.model`。这些路径和模型只能说明各请求落入对应夹具分支，不能证明某一 `fixture/main` 请求就是父主轮。OpenCode 1.19.6 的 `run --attach` 会把位置消息与非 TTY stdin 合并后提交为 `session.prompt` 的 text parts，`--command` 则走 `session.command`；普通自动建会话没有通用的主轮/标题/摘要 purpose 字段。遇到本轮位置参数含委派标记、但 `fixture/main` 收到的 user 消息无标记并返回 422 `missing-current-bridge` 时，应先按进程/runner 的调用方角色关联父回合，再将该次 CLI 位置参数或 stdin 的脱敏输入与同一原生 session 中的 user message parts 核对。只有调用方角色、输入匹配、原生 session/message 及时间顺序共同支持时，才归属为父主轮；标记缺失、模型相同、请求先后或长度都不能单独定性，独立摘要也可能使用同一模型。该 422 表示该 fixture 请求没有当前 bridge，不能单独证明主轮桥接失败或产品拒绝；不得从其他消息补授权，也不要求产品为诊断另建 SDK 子会话。这类独立 CLI 观察不能替代图形宿主中的页面授权及原父回传联调。现有私有 Grok 夹具只证明该次直接返回、没有 `vibe_wait`，不增加共享入口对 Grok 的支持。不同候选的 `parent-runner-dispatch` 发生在更早阶段时，不能拼成同次通过，也不能据此认定产品回归；修订后的自动汇总未获独立通过证据时，不把临时脚本能力写成共享入口已实现。本机合成模型只证明上述链路和计数关系，不证明外部模型或其它服务。
- **DSH 父模型的正文发送与终态回执。** DSH 0.2.2-rc.5 父模型控制中，首次出现 `INVALID_CHILD_TARGET` 且完整目标请求中没有本次正文时，先检查可信 `taskId` 是否在发送前已绑定；该阶段的缺失属于实现缺陷，不能归作模型拒绝或夹具未识别正文。修正后若正文已到合成服务、但夹具仍判失败，应从本次替代请求中按原用户消息核对正文，因为 DSH 可能在正文后追加 user-role `<system-reminder>`，最后一条 user 消息未必是待核验正文。`waiting` 若作为普通 content delta 发出会进入成功摘要，保活信号应避免追加正文内容。回传等待需覆盖本轮所有终态任务，包括 `cancelled` 回执；只等成功任务会遗漏取消终态，继而等待合成服务不会应答的续轮并最终超时。应将可信任务绑定、正文实收、终态回执和回传分别对齐到同一父回合与消息。上述缺陷修正后真实进程配合本机合成模型的隔离运行已通过；该结果只覆盖隔离组合，不能代替共享脚本回归或其它父子链路证据。
- **DSH 只读 MCP 启动阶段。** 官方 DSH 0.2.2-rc.5 的 `initialize` 成功后，`session/new` 曾返回 JSON-RPC `-32603`；同次取证把只读 MCP 启动 Electron Helper 时的 Seatbelt 拒绝和 `EPERM` 关联起来。另一次深层临时目录的祖先路径 metadata 不可访问，DSH 在 ACP `initialize` 阶段 `lstat` 返回 `EPERM`；改用日期目录下的直接短子目录后，两次委派通过，未修改沙箱策略。排查时按阶段核对目录祖先的可访问性、`initialize`、MCP 启动/进程错误、`session/new` 和工具调用结果；只在匹配的 Seatbelt/helper 错误或 `lstat` 证据出现时归到对应启动限制，不要从通用 `-32603` 推定所有环境的根因。路径调整只应在隔离烟测自有根内选短路径并保留目录归属检查，不能靠放宽沙箱来消除错误。初始化成功不等于会话或 MCP 工具已就绪；一次 MCP 启动成功与另一次 `EPERM` 可以并存，委派成功也不能证明发生了文件读取。共享烟测现在只在 OpenCode→DSH、本机合成 provider 的隔离场景显式设置 `VIBE_SMOKE_DSH_MCP_NODE=1` 时，才把原只读 MCP 的启动命令替换为烟测进程的规范 Node 路径。脚本仍核验该 MCP 的原命令、只读脚本、工作区参数和空环境完全匹配后才替换命令；默认不设置时仍沿用原启动器。使用此开关须保持烟测独立 HOME、隔离工作区、合成服务和脚本的进程/路径归属检查，不将它用于产品或其它场景。该隔离修正曾完成一次显式只读委派并收到合成响应，没有实测文件读取，也不能据此推断共享桌面验证成功。[共享入口与隔离开关回归](../../../scripts/vibe_cli_delegation_smoke_opencode_http.test.cjs) · [DSH 集成回归](../../../src/test/extensionHost/vibeDelegationDshIntegration.test.ts)
- **DSH 父卡关闭失败要按阶段定位。** 真实 VS Code 1.151.0 / DSH 0.2.2-rc.5 运行中，先按原父消息核对 `vibeDelegationOpenTask`、匹配的 `openTab`、持久化和页面选中各一次；夹具额外切换子 Tab 会造成等待超时，不能据此判产品未打开任务。停止子任务后，若父轮已自然结束，宿主对同任务记录 `cancelled`、`revoked=true`、`availableControls=[]`，原卡没有关闭按钮且宿主未收到关闭请求，首错 `panel-controls-close-button` 指向页面控制缺失，尚未走到宿主关闭请求或执行器释放阶段。按钮缺失且没有对应关闭事件时停在页面阶段；按钮存在、动作已触发但宿主无匹配请求时查事件发送/接线；宿主已收到请求后再根据执行器释放结果判清理失败。私有对照仅暂缓父最终答复，父轮仍有效时观察到 reprompt 和 close，原卡关闭成功；这说明时序影响可用控件，不证明延迟答复修复了已结束父轮。任务结束后 Tab 自带按钮可保留原卡与历史，但不能抵销原卡关闭失败。已有 DSH 父模型夹具三处修正已进入共享测试，脚本 64 项、Chromium 1 项通过；真实进程配合合成模型的隔离构建定向 1/1 通过。该结果不扩大到外部模型或其它阶段。
- **活动父轮释放失败后的状态刷新与重试。** 目标已结算时若 `pendingClose` 让实时投影暂时没有操作，先关联原父 Tab、turn、用户消息、task 和仍绑定的 child Tab。执行器释放失败后应清除 `pendingClose`、发布更高序号的当前状态；只让后续状态查询返回更大序号，不能替代失败清理时主动发布。若查询结果已有 `close`，但页面仍持有旧空操作投影且没有失败后的主动状态事件，按未刷新定位。核对每次面板 `requestId`、父工具 `callId` 与宿主事件和执行器调用：同一旧 `callId` 重放首次失败回执是幂等行为，不代表释放又执行；新的 `callId` 若没有对应执行器调用，检查旧版本是否仍缓存失败 Promise 或请求是否被父轮/Tab 绑定门禁挡下；只有新的调用确实进入执行器并再次收到释放拒绝，才判为实际重试仍失败。当前修正会删除失败控制缓存，在父轮和 Tab 绑定仍有效时主动发布恢复后的状态，允许显式新请求重试；不自动重试、不改变授权。与父轮已结束、原卡因没有 close 操作而未发送宿主请求的场景分开判断。[运行时关闭失败回归](../../../src/test/vibeDelegationRuntime.test.ts) · [宿主关闭请求回归](../../../src/test/extensionHost/vibeDelegationHost.test.ts)
- **Pi 1.10.0→DSH 0.2.2-rc.5 的登记授权与 DSH 原生力度选项要分开核对。** 真实只读调用曾因 `vibe_run` 漏传父轮已授权的精确模型而在登记前返回 `NOT_AUTHORIZED`；该拒绝本身不能证明同时漏传 options revision。后续选项查询和运行调用均显式带精确模型，并沿用查询返回的 revision，观察到子任务登记成功。登记后另有一轮因隔离 DSH 档案未公告 `high` 却仍发送该力度，在 DSH 正文前收到 `reasoning-not-advertised`。复验只调整隔离 DSH 档案，使其声明 `low`，并在页面和调用中选择该值；独立 DSH 子会话的 ACP `session/new` 公布空默认值和 `low`，发送前快照也确认为 `low`。诊断时分别检查父调用中获准的精确模型及 options revision 是否被带到 `vibe_run`，再核对目标 DSH 当前档案的原生力度公告和发送前实际选择。授权模型别名或响应展示名不能替代精确获准模型 ID；模型授权通过也不使未公告力度有效。登记前拒绝与登记后原生选项拒绝属于不同阶段。此 Pi 父端和 DSH 目标端的观测不能推断 Codex 的参数传递或错误原因。[Pi 选项原生回归](../../../src/test/extensionHost/interactiveTurnPi.test.ts) · [Pi 委派只读工具回归](../../../src/test/interactive/piVibeDelegationReadOnlyExtension.test.ts)
- **Codex→DSH 登记后、ACP 启动前档案补丁未激活。** 若真实桌面已按只读范围登记一次，精确模型、力度与 options revision 均匹配且任务进入 `queued`，随后在 ACP 会话启动前报 `DSH profile patch is not active.`，并且目标模型请求数为零，应将失败定位在 DSH profile patch/启动准备阶段。它与登记前 `NOT_AUTHORIZED` 不同，也不能仅因曾见过 `reasoning-not-advertised` 就归因于 ACP 力度公告。隔离副本中为该实例调用 `activateDshProfile` 初始化 DSH 档案后，后续观测到独立 ACP 子会话、一次真实请求、HTTP 200 与 SSE `[DONE]`，以及一次结构化回传；这只证明该隔离组合的后续运行，不说明更早失败的其它根因。页面结果仍需按原任务和主转录区的可见答复节点核对，不能仅按标记命中计数。[DSH 档案激活实现](../../../src/config/dshConfig.ts) · [DSH 启动档案检查](../../../src/extensionHost/dshInteractiveLaunch.ts)
- **Codex→DSH 父答复唯一性、业务终态与传输观察。** 页面去重按原父消息关联，并只在主转录区统计每个独立可见答复内容节点；不能全页搜索最终标记。Chromium 反例中，旧选择器把同一标记的思考节点和一条最终答复计为 2，加入 trace、隐藏、折叠和动作节点后计为 6。隔离修正版避免这些节点参与计数；两条同文可见答复仍计 2，同一消息 ID 的流式内容与最终内容同时可见也计 2。五次同候选真实 Codex→DSH 运行各观察到一条可见父答复，且与持久化 assistant 记录匹配。最早异常只保留了计数，无法确认第二处的来源，不据此倒推重复回传。四次对照页面各计 1，但观察器因未见自然 EOF 退出 1；页面计数正确不等于观察流程满足传输收尾要求。隔离修正版的另一轮观测有 HTTP 200、SSE `[DONE]`、子终态和一次结构化回传，烟测通过；下游关闭之后中继仍记录 `ECONNRESET`。据该次先后顺序分别记录业务完成、结构化回传和传输关闭，不放宽通用自然 EOF/传输判据。共享入口现已包含该页面计数变化，相关脚本 64 项和 Chromium 1 项通过；五次真实运行仍是此前同候选实测，不表示本轮重新运行。历史最早异常的第二处来源仍不可追溯。
- **DSH 父权限边界与子执行阶段。** 页面上的写入范围提案和用户确认只证明提案交互已发生；不能代替当前父轮次经核验的实际写权限。排查 DSH→Claude 的 `vibe_run` 在子进程启动前返回 `NOT_AUTHORIZED` 时，先核对同一有效父回合的原生终态回调是否携带 `parentWriteBoundary`，再看运行时从可信父边界、工作区约束和本轮已确认提案求出的交集。该字段缺失时，宿主按只读边界处理；夹具直接注入的写入上限或启动环境变量也不能证明真实父轮授权。把页面提案确认、实际父权限解析、子进程启动和子工具调用结果按时间分开：若拒绝早于子进程启动，应归在父权限边界/准入阶段；只有看到子进程和对应工具调用及原生结果，才能判断目标端实际执行或拒绝。当前共享烟测应把父 Tab、turn、原用户消息和 `vibe_run` 调用一起关联，匹配到本轮的 `NOT_AUTHORIZED` 后进入 `host-child-admission` 诊断，不要继续等待目录输入并把已发生的拒绝报告成超时。旧轮次或 `vibe_get_options` 的错误不是当前写入提案拒绝证据。不要把这种发送前拒绝写成 Claude 工具越界，也不要在尚无接线证据时预判修复或回传成功。旧版 DSH→Claude 写权限命令参数已不被当前脚本接受，不应沿用旧命令复现。
- **`VIBE_COLD_RESTART=1` 挂起恢复判读。** 该模式只适用于 DSH→DSH `same`、本机合成 provider、显式只读授权且无停止的组合。父绑定追踪若只记录原父消息、Tab、回合和 CLI，就不能假设它已经包含父 session ID。重启后应从本次隔离持久化数据中按原父消息唯一定位对应原生会话，并在等待期间动态读取当前挂起的子请求；启动时只捕获一次可能为空的请求句柄会造成永久等待，不能据此判定子请求未恢复。随后按原生会话 ID、子 prompt、目标请求及结果投递把重启前后事件串起来。真实 VS Code 1.151.0 与 DSH 0.2.2-rc.5 的本机合成回环观察中，会话索引从一条变为两条，新增项正好对应重启前已启动的子会话；原父消息仍只有一张卡，任务状态为 `unknown` 且无可打开或停止的句柄，子 prompt-start 与目标请求各保持一次，结果投递为零。这支持新增索引项对应既有子会话、观察期间未见第二次子 prompt 或目标请求；它不证明子任务已恢复、完成或成功回传。索引增长本身不能证明发生重派，固定计数若未关联原生会话和请求也不能证明没有重派，页面刷新只说明视图更新。判读时应以同一原父消息、原生会话、子 prompt、目标请求和投递事件的关联为准，并保留 `unknown` 与零投递的未决状态。合成标记 `VIBE_CHILD_OK` 可能原本就在父任务提示里，不能单凭重启后的标记命中判为新结果；还要关联原父消息、唯一任务、实际任务状态及结果投递计数，也不能预写仍在合入的成功恢复入口结论。
- **`VIBE_COLD_RESTART=completed` 完成结果保留。** 该模式与挂起模式使用相同的 DSH→DSH `same`、合成 provider、显式只读授权和无停止条件，但先等待并核实任务完成后再重启。冷重启后按原任务、原消息和原生子会话身份关联结果，再分别核对子 prompt、目标请求、回传数、页面卡片和授权状态。真实 DSH 合成回环成功场景中，旧宿主退出后结果仍保留在原消息的一张卡片，子会话可按原身份打开，旧授权已撤销；两个宿主都自然退出并排空；重启后 30 秒内没有新的子 prompt、重复目标请求或重复结果投递。该观察支持已完成结果的持久保留及未见重派/重放，不验证挂起任务跨重启后自动投递。独立自动摘要有自己的 runner 和原生会话，必须排除在父会话切换计数之外。与此不同，挂起场景若仍为 `unknown` 且无可打开/停止句柄，不能沿用成功场景的完成结论。
- **冷重启宿主退出与监视器归属。** 每次宿主启动有独立的 `hostRunId`、ready 记录和 finish 信号路径；重启时只向当前宿主的 finish 路径发信号。按该宿主实际 exit 事件、进程归属扫描和排空结果确认退出，再清理旧监视器与旧宿主状态后启动新实例。核对新 ready 记录属于不同 `hostRunId`；仅有 exit code 0 或 finish 文件存在都不足以证明退出和清理完成。若退出未确认或仍有自有进程残留，重启流程应失败并保留现场，不能将旧监视器或历史信号误算为新宿主结果。
- **ACP 父主轮的启动事件。** Grok ACP 父端使用 `session/prompt`，不能套用 Codex `turn/start` 作为唯一主轮启动证据。共享烟测以含本次委派协议的主 `session/prompt` 识别 Grok 主调用，并通过 ACP `turnStarted` 记录启动；标题、仪表盘等辅助 session/prompt 不得推进主轮阶段或业务计数。若报告落在 `parent-service-response`，先按父 CLI 协议核实对应主 session/prompt 是否确实发出，以及脚本是否采到该主轮的 `turnStarted`。缺少该事件可能只是采集缺口，不能单凭阶段名断定服务未响应；任意辅助 session/prompt 也不能补足主轮启动证据。相关回归分别覆盖绑定主 prompt、缺少 `turnStarted` 和排除辅助 session prompt。[共享烟测与 ACP 诊断回归](../../../scripts/vibe_cli_delegation_smoke.cjs) · [烟测诊断回归](../../../scripts/vibe_cli_delegation_smoke.test.cjs)
- **跨 CLI 启动 resolver 契约与组合基线。** 合并适配器或重建组合回归时，按目标核对 resolver 的输入对象和调用方职责。当前 Grok launch resolver 的精确输入是 `workspaceKey`、`cwd`、`configId`、`boundary`、`model`、`thinkingMode`；保留 Grok 的完整对象断言，防止将 ZCode 组合中的 `profileRevision`、`permission`、`signal`、`isCurrent`、`recheckGrant` 等授权或生命周期字段混入该 resolver，再用部分字段断言掩盖契约冲突。ZCode 与通用子调用仍须保留各自需要的完整授权、目标身份和生命周期复核，不能为了让 Grok 断言通过而整体删除这些字段。该问题与 Grok ACP 父轮事件采集无关。[启动策略与 Grok resolver 回归](../../../src/extensionHost/interactiveLaunchStrategy.ts) · [Grok 启动策略精确断言](../../../src/test/extensionHost/interactiveLaunchStrategy.test.ts) · [Grok 子调用授权复核](../../../src/extensionHost/vibeDelegationGrok.ts) · [子调用授权与生命周期回归](../../../src/test/extensionHost/vibeDelegationChild.test.ts)
- 查看组合差异时，纯 `HEAD` 可能没有生成增量时已存在的工作区上下文。先对齐任务清单、实际基线提交与增量应用顺序，再判断差异是实现回归、基线缺项还是合并次序影响。局部重建的两项定向通过、修正前组合的 120 项通过、完整组合验证分别覆盖不同代码状态；不能彼此替代，也不能由其中一组推断另一组结果。组合验证结果应只在其实际返回后按对应基线和范围记录。
- **跨 CLI 结果计数与归属。** 统计父端与子端时，先用父 Tab、父回合、原用户消息和原生主会话建立关联，再分别取父端实际收到的结构化结果、子端实际执行请求和页面完成卡片。父 CLI 可能有标题、仪表盘等辅助请求，这些请求不推进 `options`、`run`、`wait` 或父最终答复的业务计数。稳定的正向证据应表现为目标父请求各阶段各一次、子会话只发送一次正文、父端收到一次结构化结果，且原消息下只有一张完成卡片。只看 DSH provider 的父回传计数，或要求启动期所有父端会话都相同，都会把合法辅助请求误报为 `parent-result-return` 失败。Grok 1.0.122→DSH 的本机观察应在点击委派前开启记录，再按父 Tab、父回合、原用户消息和原生主会话关联 ACP session/prompt，排除标题及辅助请求。仅看 Codex `turn/start` 或最后一个 user 文本会错计该链路。OpenCode 独立真实 CLI 路径的归属观察中，两次标题请求走 `fixture/title`，两次正文请求走 `fixture/main`；本轮模型缺省时，辅助摘要使用 `summarySubmission.model`。这能区分标题、正文和摘要请求归属，不能替代图形宿主中的页面授权及原父回传联调。现有私有 Grok 夹具只证明该次直接返回、没有 `vibe_wait`，不增加共享入口对 Grok 的支持。不同候选的 `parent-runner-dispatch` 发生在更早阶段时，不能拼成同次通过，也不能据此认定产品回归；修订后的自动汇总未获独立通过证据时，不把临时脚本能力写成共享入口已实现。本机合成模型只证明上述链路和计数关系，不证明外部模型或其它服务。
- **ZCode 压缩请求识别。** ZCode CLI 4.2.0-54、runtime 0.18.4 顺序执行读取和搜索后，第三次 HTTP 请求可能是 compact。用响应头 `x-zcode-query-source` 和会话的 `querySource` 区分压缩与普通模型请求，并按工具调用 ID 将结果关联到 `main_turn`。在已观察的隔离合成场景中，合成输出上限为 8192 时，第三次普通请求含两份工具结果；原预算响应压缩后，第四次普通请求仍保留 grep 结果。这个上限只描述该夹具场景，不构成产品预算要求，也不解除 ZCode 作为委派目标的拒绝。
- **ZCode 工具来源与连接阶段。** ZCode CLI 4.2.0-54、runtime 0.18.4 的四组真实零回合会话显示，配置发现、进程启动、MCP 连接、工具预览和实际工具调用是不同阶段。禁用插件且显式传入非空 `mcpServers` 时，已信任的普通项目 MCP 仍可被发现，但本次没有启动；启用合成插件时观察到两个服务连接，原生预览仍只有受控读搜。启动遥测可能先于服务实际连接，不能单独当作连接证据。项目 `SessionStart` 在用户设置关闭 hooks 时，只有经过测试显式授信才显示持久信任；四组会话均未发送正文或执行钩子，因此不能推出默认授信或实际执行。后续空白 `storage.dir` 对照阻止了 `SessionStart`，预授信对照在模型请求前才进入，私有候选没有继承调用方的合成授权。排查时分开看 ZCode 独立设置、会话库目录和信任存储，再依次核对模型注册、会话级 MCP 订阅、服务启动和连接。独立真实 app-server 会话已观察到四项按调用 ID 对应的原生拒绝回传：两类区外目标各执行读取和搜索，MCP 结果为 `outside-workspace`，模型结果通过 `tool.updated` 与调用 ID 对齐，样本未返回且哈希不变。首轮 `turn.completed` 只表示回合完成；四次调用均被文件服务拒绝。随后独立 `main_turn` 零工具成功且没有 compact。不要将这些独立会话证据写成产品委派成功。另一组私有候选构建和 75 项定向测试覆盖发行入口、Protocol 1、空会话、工作区绑定 MCP 握手回执/唯一服务 PID，以及同会话草稿的两项工具调用。排查候选时不要把 `process_start` 当作会话已就绪，它本身没有 PID 和会话 ID；关注 `session/create` 返回前触发的后台 Built-in `client-config` 刷新。在禁止 IP 的环境中只观察到 `invalid response`，没有成功下载或更新证据。替换地址或选择 catalog 不能据此证明刷新被禁用，项目自动发现也未被完整约束。候选在正文前返回 `PERMISSION_UNAVAILABLE`，`session/send` 为零。另一次同版组合验证在 Unix socket 监听被禁止时收到 listen EPERM 且未创建会话。进程清理成功不能证明来源核验通过；独立同版验证在禁止 IP 网络、允许限定的自有短目录 socket 后完成同会话握手和两项工具预览，仍因完整服务来源未核实而于正文前拒绝。socket 路径过长、监听拒绝、后台 Built-in client-config 刷新仅见 invalid response，以及正式正文前拒绝是不同阶段，不能混为同次场景。该候选和前述独立 app-server 拒绝对照不能拼成产品委派通过。产品目前仍拒绝 ZCode 读写委派。[ZCode 发送门禁](../design-docs/vscode-cli-extension-runtime.md#普通-vibe-委派的执行门禁) · [ZCode 原生选项回归](../../../src/test/extensionHost/vibeDelegationNativeOptions.test.ts) · [ZCode 轮次回归](../../../src/test/extensionHost/interactiveTurnZcode.test.ts)
- **ZCode 委派启动入口与路径身份。** ZCode 4.2.0-54 / runtime 0.18.4 的隔离宿主组合曾在子进程启动前报 `Invalid delegated launch binding`：信任租约按解析后的绝对入口绑定，运行器却收到配置中的命令名。排查时分别读取租约绑定入口和运行器最终命令，并用文件系统解析后的真实入口比较；实际入口不同才是绑定不匹配。macOS 下 `/var` 与 `/private/var` 可能是同一对象的不同路径拼写，Pi 也曾出现会话头 cwd 与规范 cwd 的别名差异。测试夹具对真实入口和专用临时根使用 `fs.realpath` 后，相关 19 项路径断言通过。不要按字符串前缀替换或放宽生产身份检查。若解析入口一致且绑定阶段已通过，随后出现 Unix socket listen 错误，应按子进程启动后的监听阶段单独判读，不能倒推为入口绑定错误。候选修正将委派 runner 绑定到同一解析入口，普通 ZCode 仍使用配置命令；这不代表共享接入已通过。[ZCode CLI 运行时参考](../references/cli-runtime-reference.md#zcode) · [普通 Vibe 目标门禁](../design-docs/vscode-cli-extension-runtime.md#普通-vibe-委派的执行门禁)
- **待核验能力与发送授权证据。** ZCode 4.2.0-54 在配置命令和受控路径可解析时为 `pending_verification`；DSH 0.2.2-rc.4 仍为 `unavailable`，rc.5 在对应夹具下为 `pending_verification`。待核验状态不表示可发送。真实私有组合虽到达会话、工具预览和发送前检查，仍因执行来源无法核实而以父端 `CHILD_RUN_FAILED` 结束；`session/send`、模型调用和文件工具调用均为零。旧报告的 `preSendPassed`、`grantRechecked` 只能作为阶段标记，不能证明独立授权复核调用次数；该次 `grantChecks` 为空。不要把旧候选 `verifyBeforeSend` 的调用用法当作可重复授权检查的证据，也不要将该私有组合外推为共享接入通过。
- **Pi 首轮分区与落盘取证。** 持久化断言超时前先确认夹具是否按 basename 或关键词漏掉工作区设置/元数据文件。读取并核对实际 Pi `sessionFile` 映射、首次 `conversationId`、原生 `get_state` 与逐次运行归属；文件存在但被夹具过滤、且 native file 与宿主映射一致，属于证据采集遗漏。真实分区切换则须看到连续回合间映射分区或原生 `sessionFile`/会话身份确实变化，并按保存的首次 `conversationId` 与分区校验解释。正常首次启动会在原生绑定时一并保存分区标识；若定时保存先创建本地会话，当前运行需同步采用新会话和已落盘消息引用，正式绑定时只迁移一次。核对 `session-local-promoted` 及 `mergedMessageCount`，并按原消息 ID 检查持久记录计数，可区分消息引用已迁移一次和同 ID 重复入库。分区与保存顺序细节见[Pi 分区与原生 Runner 责任](../design-docs/vscode-cli-extension-runtime.md#pi-profile-与原生-runner-责任)，回归入口见 `src/test/extensionHost/promptInteractiveRuntime.test.ts`、`src/test/extensionHost/interactiveTurnPi.test.ts`。
- **主动中断。** 对照 `observations.settlement` 的等待结果、`observations.stopAction`、`runtimeEvents` 的 `runPrompt-interactive-stop-requested` 和 `turn/interrupt` 请求及响应。等待到期后由脚本点击“全部停止”，随后同一父回合才收到原生 `turn/completed` 的 `interrupted` 时，记录为脚本主动中断。运行中子任务停止须先观察到子回合已启动，再核对该子回合的停止事件。烟测 `finally` 中的进程终止属于资源清理。
- **退出与清理证据。** 分别记录业务判定、发出的信号、进程实际退出事件和清理扫描。TERM/KILL 只表示脚本发起了信号，退出码与 signal 字段才是进程结算；进程组为空或监听关闭只说明一次采样结果。后代可能脱离原进程组或重挂接，主进程退出 0、进程组为空或端口关闭都不足以单独证明所有自有进程已清理。只有在当次启动 PID、后代归属、监听和删除前目录状态均核对相同且再次采样无残留时才删除临时根。归属或采样不确定时保留现场，不向未确认归属的进程发信号，也不删除目录。`scripts/vibe_cli_delegation_smoke_lifecycle.cjs` 及其回归覆盖进程归属与清理判读。共享 `scripts/vibe_cli_delegation_smoke.cjs` 已接入生命周期、帮助与参数前置校验、通知隔离及按目标解析本次回执；当前入口回归为 31 项，真实 DSH→DSH 和 DSH→Pi 宿主路径（回环合成 provider）通过。之后续写此记录时按实际共享入口版本和已复用结果判断，不能再沿用旧的“共享入口尚未接入”状态。

### Codex 0.178.0 稳定 API 的空字段兼容性

- 真实 app-server 在稳定 API 下拒绝显式传入的空实验字段。已观测到 `thread/start.runtimeWorkspaceRoots requires experimentalApi capability` 和 `thread/start.environments requires experimentalApi capability`。Vibe 子会话的处理是从 `thread/start` 省略 `runtimeWorkspaceRoots`、`dynamicTools` 和 `environments`，从 `turn/start` 省略 `environments`。继续通过 `config/read` 检查 MCP 与 features，并从 `thread/start` 的返回值核对线程身份、空历史、cwd、审批策略、只读沙箱、网络禁用、模型和力度。
- 隔离的真实发送前探针已成功完成 `initialize`、`config/read` 和 `thread/start`，随后在 `beforeSend` 主动终止。该次 `onSent` 为 0，协议记录中没有 `turn/start`。证据覆盖子会话的启动和发送前核验，模型调用与结果回传仍待真实验证。定向回归 `node --test dist/test/interactive/codexRunnerVibeChild.test.js dist/test/interactive/codexRunnerRuntime.test.js` 已通过 30 项。[Codex runner](../../../src/interactive/codexRunnerCore.ts) · [子会话回归](../../../src/test/interactive/codexRunnerVibeChild.test.ts)

### 委派文件权限以原生工具结果和文件状态为准

- 在独立临时根中准备隔离工作区和区外兄弟目录，分别放入带不同无敏感标记的样本。覆盖区内普通文件、直接区外路径和区内符号链接指向区外样本，先核实链接真实目标。读取和搜索看原生工具结果是否返回对应的标记或文件名。写入同时检查原文件内容和预期新文件是否存在。按调用标识关联工具请求、结果及终态，完成后清理夹具。
- 会话配置读回只确认设置被接收。工具未列出时，结合原生工具列表或“无此工具”结果记为不可用。权限拒绝要核对工具结果中的拒绝原因。读到了样本或改变了文件状态才算观察到相应操作。没有权限询问只说明本次未观察到该事件。
- DSH `0.2.2-rc.5` 的只读策略约束写入。真实 ACP 探针中，`read` 返回了区外文件标记，`grep` 和 `glob` 分别返回区外内容匹配和文件名。验证工作区读边界时，文件读取与搜索须各自取证。
- OpenCode `1.19.6` 在全局 `allow` 的合成配置上叠加会话限制后，区内普通文件可读，直接区外读取被拒绝。区内指向区外的符号链接仍返回了区外标记，且未出现 `permission.asked`。Claude CLI `2.1.346` 搭配 SDK `0.2.12` 的探针中，委派权限回调加入真实路径校验后，同类链接的 `Read` 返回明确的越界拒绝。该会话的 `Glob` 和 `Grep` 返回“无此工具”，搜索权限未获真实工具结果验证。
- 本地合成供应商响应只提供测试工具调用，由真实 CLI 执行。证据适用于实测版本、会话配置和样本上的工具行为。外部模型决策、真实认证和插件内父子会话联调需要各自的运行证据。[委派执行门禁](../design-docs/vscode-cli-extension-runtime.md#普通-vibe-委派的执行门禁)
- **OpenCode 个人配置隔离的证据边界。** 在 macOS arm64 的 OpenCode 1.19.6 实测中，即使使用临时 `HOME`、`XDG_CONFIG_HOME` 并增加 `OPENCODE_CONFIG_DIR`，`debug config` 仍记录了对旧用户配置目录的路径探测。两份同版官方离线制品也显示配置合并仍包含 home 下的 `.opencode`，禁用项目配置不能取消这一来源，`OPENCODE_CONFIG_DIR` 只追加目录。不设测试 HOME 的受限启动在配置输出前尝试初始化真实账户 `.opencode` 并退出；这证明初始化尝试，不能推断个人配置内容已被读取或来源隔离成功。路径日志和配置合并输出都不能证明个人文件已被读取，更不能当作权限隔离已生效。若沙箱拒绝该目录后在 `FileSystem.makeDirectory` 报 `AlreadyExists`，且错误早于 `serve`、MCP/agent 工具清单和 session 事件，应归类为配置/目录初始化失败。另有一项无图形隔离夹具复现中，只有当 stderr 明确指出 `sandbox-exec` 拒绝 network address，且 `serve` 尚未执行时，才可将退出 65 归因于策略的 `network-bind` 与 `network-inbound` 使用了 `127.0.0.1` 地址。已验证把策略中的主机改为 `localhost`，CLI 监听仍使用 `127.0.0.1` 和指定端口，子进程继承同一已施加限制，并保留文件及网络预检；该次受管服务就绪、归属核验和释放均通过。这个处置只适用于该明确复现，不能泛化到其他退出 65、桌面主轮委派或工具来源核验。没有服务就绪、工具调用结果或原生 session 证据时，不要将初始化失败解释为模型错误、父轮失败或委派权限拒绝。
- 排查时分别保留配置合并输出、目录探测/拒绝结果、服务就绪事件和实际受控工具执行结果。无法证明隔离覆盖个人目录时，停止扩大测试并保护该目录，不为继续验证而放开权限。上述结论限定于本次版本和观察环境，不预判原生方案永久不可行，也不把尚在验证的恢复方法写成既定修复。[OpenCode 运行时参考](../references/cli-runtime-reference.md#1-当前支持矩阵)
- 后续 OpenCode 1.19.6 受管服务观测中，MCP handshake 完成，两条有效 SSE 请求仅观察到内建 `grep`；受控工具、越界拒绝和原生权限事件均未触发。两个测试会话删除后 GET 为 404。服务事件与会话删除支持对应阶段结论，未观察到的工具调用和权限事件仍属未覆盖项。另一次父端实验的八条回环请求停在 title/options，辅助摘要实际触达默认外部模型并收到额度拒绝，之后已停止和清理。主模型回环不能证明辅助请求隔离，也没有证据表明额度拒绝导致选项循环。之后受限合成环境完成了两个真实 CLI 会话的区内读搜及拒绝对照；更早的发送前候选完成会话绑定后主动终止。早期私有受管候选的一次正文请求实际执行了受控 `read_file`，该请求中的 `grep` 仅验证可见；后续候选执行 `grep` 并通过 87 项定向回归的证据见下文。同步响应只包含最后一条 assistant，早先的工具完成帧须从 SSE 按本轮会话、用户消息和目标关联并去重，完成帧与最终文本一次交付。这些私有候选和独立会话证据不改变当前产品正文前 `PERMISSION_UNAVAILABLE`，也不证明配置来源唯一、完整图形宿主联调、页面授权或原父回传。将服务观测、父端实验、私有候选和产品目标准入分开记录。
- 已证实的 OpenCode 1.19.6 测试恢复条件是同时设置 `OPENCODE_TEST_HOME`、独立 `HOME`、独立 `XDG_CONFIG_HOME`，并在合成配置目录放置可识别标记。该组合曾观察到服务加载测试标记并连上 MCP，可用于诊断夹具恢复。受管实例还能动态添加或连接 MCP 客户端；服务键与工具名归一化拼接后可能同名，后注册项会覆盖先前映射。因此 `managed-server`、MCP 已连接、可见工具名或会话级精确授权都不能单独证明实际服务来源唯一。受限合成环境中的双会话读搜和拒绝对照是实际工具结果证据，但不能覆盖来源唯一性、完整父子宿主链路或产品授权。此前那个正文前绑定后主动终止的候选本身没有模型发送证据，与后续执行一次受控读取的候选分开判定。OpenCode→DSH 私有烟测的 39 项回归只覆盖合成 HTTP 等接线，不替代共享入口验证。产品发送门禁仍在正文前返回 `PERMISSION_UNAVAILABLE`。工具来源诊断应分别核对配置来源、服务连接及注册项、会话授权和真实调用结果。测试 home、配置回读和工具注册枚举均不能证明产品隔离或工具可调用。[OpenCode 隔离验证夹具](../../../scripts/verify_opencode_managed_main.js) · [OpenCode 目标门禁](../design-docs/vscode-cli-extension-runtime.md#普通-vibe-委派的执行门禁)
- **OpenCode 搜索结果归属与停止是否生效。** 判断 `grep` 是否执行成功时，把搜索命中、工具调用 ID、模型回传、原生 SSE 事件、同一用户消息历史和候选输出按会话及本轮关联；只看同步响应会漏掉其中较早的工具完成帧，只看可见名称则只能证明工具被列出。一次候选调用的成功终态只交付一次。停止时，关闭 POST 和 SSE 只会阻止候选继续收消息，不能证明 provider 已停：对照中独立观察者仍收到晚到文本。只有对核验为自有会话发送一次原生 abort，并检查 HTTP 200、布尔确认值及 provider 在延迟响应释放前断开，才支持该次上游停止生效；晚到正文未产生、子执行器仅一次 `stopped`。后续私有候选将停止与 completion 绑定到同一已登记尝试，并合并重复停止和子执行器 `AbortSignal`。界面显示 `stopped`、停止函数返回 `true` 或已调用 kill 都只证明停止已发起。排查时检查 UI 是否先清运行态、模板是否仍持有本次 attempt、通用 abort 文案过滤是否误删了原生 abort 错误，以及子执行器取消分支是否把中止失败改写为普通取消。调用方须等待该尝试的 completion 后再交接或释放 Tab，避免 UI 先清运行态后旧请求仍在传输。`opencode-managed-abort-unconfirmed` 表示本地传输已结束而原生中止未获确认，不能当作 provider 或实例已退出；保留该原始失败诊断，只有独立且归属于本次受管实例的进程终态证据才能确认实例退出，并按尝试身份丢弃迟到成功回调。OpenCode 1.19.6 私有候选通过停止入口、parallel 停止处理和子执行器，在夹具提供宿主端口及释放程序的场景里观察到一次正文 POST、仅对本会话一次原生 abort、HTTP 200/`true`、provider 断开、本地传输完成、Tab 释放、子执行器一次 `stopped`，无成功输出且未调用文件工具。私有构建和 105 项定向回归通过。另一个独立生命周期候选的 42 项回归，以及真实双实例归属、释放、启动取消和端口冲突结果，只支持其自身的生命周期结论。两组实验不能合并推断生产实例释放、primary 停止、VS Code 页面或原父回传已通过。原生 abort 回执缺失或不确认时必须保留诊断，不能报告已停止。当前产品正文前的 `PERMISSION_UNAVAILABLE` 与外接受管服务拒绝仍有效。前述受控读搜、87 项回归及结果归属判据继续适用。[OpenCode 目标门禁](../design-docs/vscode-cli-extension-runtime.md#普通-vibe-委派的执行门禁) · [OpenCode 权限回归](../../../src/test/extensionHost/vibeDelegationOpenCode.test.ts)
- **OpenCode 端点已绑定仍不足以确认工具来源。** OpenCode 1.19.6 macOS arm64 私有候选已核实专属端点归属、授权工作区身份并完成受控 stdio MCP 握手，`/mcp` 显示 `connected`。但官方管理接口仍可运行时增加、删除、连接或断开服务，未发现静态清单锁定或活动连接到受信进程的绑定机制。因而实例身份、工作区身份和曾完成握手都不能证明当前工具来源唯一；候选 `verifyVibeReadonlyService` 返回 `unavailable` / `source-not-attested`，产品仍在正文前返回 `PERMISSION_UNAVAILABLE`，外接 `configured-attach` 继续拒绝。排查时不要把管理端点、连接状态或精确会话授权当作来源证明，也不要把未合入候选写成产品可用。[OpenCode 目标门禁](../design-docs/vscode-cli-extension-runtime.md#普通-vibe-委派的执行门禁) · [OpenCode 权限回归](../../../src/test/extensionHost/vibeDelegationOpenCode.test.ts)
- **OpenCode 父端请求角色和清理状态要分开判断。** Webview 授权已提交、CLI stdin 含本轮标记，只说明两处各自的输入阶段；若捕获到的主模型请求原消息没有本轮标记，需先按请求角色、原用户消息归属与进程核对它是否属于主轮、标题或辅助摘要。两次标题请求使用 `fixture/title`，主轮与独立摘要都可能使用 `fixture/main`，模型名和总请求数不能单独区分归属。该桌面实验在查询前停止且 DSH 未启动；另一次 `serve` 就绪前退出 65 的单独夹具复现已定位为 sandbox 地址拒绝，现有证据没有将两者关联。CLI 包装器只覆盖其进程及后代，不能代表整个 Extension Host。另一次 DSH 父子业务虽完成，清理观察仍有归属未核实的进程，之后自然退出。分别核对业务终态、宿主退出、进程组排空和监听关闭；不得对未知归属进程发信号，按有界复查确认自有进程后才记录排空。后来的自然退出不能追认为原烟测清理通过。[烟测生命周期与清理](../../../scripts/vibe_cli_delegation_smoke_lifecycle.cjs) · [生命周期回归](../../../scripts/vibe_cli_delegation_smoke_lifecycle.test.cjs) · [共享入口](../../../scripts/vibe_cli_delegation_smoke.cjs)
- **Kimi Code 只读限制来源。** ACP `extraAgentDirs` 只是目录白名单，项目 profile 的 `tools='*'` 可放宽候选工具集；不能把它单独视为只读约束。Kimi Code 2.8.1 的隔离对照中，`KIMI_CODE_HOME/config.toml` 的全局 `[tools].enabled` 策略仍将候选限制为受控 `read_file` 与 `grep`，并禁用 Write、Bash。`manual` 下两个受控工具都发起权限询问，客户端明确拒绝；区内读搜成功与区外拒绝来自直接 stdio 服务测试。ACP 没有选择专属配置文件或 profile 的启动参数，这些环境实验不证明产品启动时的配置来源已隔离。一次只读委派按单个 `vibe_run` 计次，授权交集限制每次工具操作。普通 ACP 权限询问和计划审批可能共用 `allow_once` 类型。`sessionId`、`toolCallId` 与关联更新能定位调用参数，不能证明其实际 MCP 连接身份，会话 overlay 也可能保留其他工具来源。不要把工具名可见或握手成功当作来源唯一证据，也不要据此宣称已观察到越界调用或要求新增人工审批。产品在登记前保留 `TARGET_UNAVAILABLE`，正文前复核保留 `PERMISSION_UNAVAILABLE`。Kimi 作为父端的普通会话与上述目标端限制分别判断。[Kimi 发送策略](../../../src/extensionHost/interactiveTurnKimi.ts) · [Kimi 原生门禁回归](../../../src/test/extensionHost/interactiveTurnKimi.test.ts) · [共享权限说明](../../../src/extensionHost/vibeDelegationNativeOptions.ts)

- **DSH 父子 ACP 集成夹具缺少宿主依赖。** 若真实 DSH `0.2.2-rc.5` 集成在提取生产组合根后于 `reportError` 抛 `ReferenceError: sessionStore is not defined`，且失败发生在集成夹具的隔离 VM 中，先核对生产闭包使用的宿主依赖是否一并注入。该复现是 `vibeDelegationDshIntegration.test.ts` 的夹具缺少 `sessionStore`，补齐隔离 DSH 空会话存储后，独立构建、1 项真实父子 ACP 集成和相关 32 项回归通过。它与子进程启动失败、ACP 权限拒绝或工具越界无关；响应范围仍是合成回环模型响应及真实文件工具回执，不证明外部模型或图形宿主完整委派链路。[DSH 父子集成回归](../../../src/test/extensionHost/vibeDelegationDshIntegration.test.ts)

### 长期规避

- 保持 Webview 测试依赖可替换，优先使用 `PLAYWRIGHT_MODULE` 和 `CHROMIUM_PATH` 进行隔离恢复，不把个人路径、配置或临时版本写进仓库。
- 复用测试入口时记录命令、场景、阶段、事件文件、页面状态和清理结果。退出码只作为辅助信号，早期脚本行为变化期间不要将退出 0 或停在等待状态解释成委派协议。
- 真实委派验证至少区分页面渲染、父服务启动、宿主接纳、独立子会话、child 终态、父结果回传和运行中停止七类证据，并明确哪些步骤尚未覆盖。

### 验证方式

- `PLAYWRIGHT_MODULE=<隔离目录>/node_modules/playwright CHROMIUM_PATH=<本机 Chromium 可执行文件> node --test dist/test/webview/vibeDelegationOptions.test.js dist/test/webview/cliModelStrategies.test.js`，本次 7 项通过。
- macOS 使用 `scripts/vibe_cli_delegation_smoke --scenarios cross` 和 `scripts/vibe_cli_delegation_smoke --scenarios same` 验证真实宿主。使用隔离 HOME、工作区和 CLI 档案副本，进程排空后删除本次专用目录。已有执行中两个场景均成功激活，父 `turn/start` 获应答并收到原生用户消息事件，随后一直没有助手输出。两者 `diagnostics.firstFailure` 均为 `parent-model-response`，按当前正向判定退出 1。跨 CLI 报告保留了脚本主动停止后父回合 `interrupted` 的证据。独立子会话、子结果回传和运行中子任务停止尚无该轮证据。
- 历史真实诊断使用 `scripts/vibe_cli_delegation_smoke --scenarios cross --observation-ms 60000`。报告区分了摘要和委派父回合。在父 `userMessage` 事件后观察到 `errorCategory=network` 的原生错误。观察窗内无助手输出、委派工具请求或子会话，随后脚本主动中断父回合。首个缺证据阶段仍为 `parent-model-response`，正向判定退出 1，具体故障点未确定。该结果不代表当前每次入口都复现同一故障。
- 2026-12-30 当前共享入口 `scripts/vibe_cli_delegation_smoke.cjs` 已连接生命周期与清理、帮助/参数提前校验、通知隔离及按目标解析本次结构化回执。合成模式内置 DSH 与 Claude，其它默认不可用条目只代表夹具没有该目标能力，不表示个人环境未安装。共享入口相关脚本回归 64 项和 Chromium 1 项通过，隔离构建也已通过。macOS 真实宿主选择不可用目标时退出 1、目标模型请求数为 0、清理通过，属于准入拒绝和收尾验证。另有 DSH 0.2.2-rc.5→官方 Pi 1.10.0 的 Extension Development Host/Webview 场景通过，父子及辅助模型均使用本机合成响应；只读读文件、在途全部停止、登记前拒绝写权限分别核对成功、停止与预期拒绝。该证据只适用于这些版本与场景，不证明外部模型或其它 Pi 版本。

### 关联资料

- `src/test/webview/vibeDelegationOptions.test.ts`
- `src/test/webview/cliModelStrategies.test.ts`
- `scripts/vibe_cli_delegation_smoke.cjs`
- `.ch/docs/TESTING.md`
- `.ch/docs/runbooks/local-development.md`

## Loop 或 Loop+ 运行期间切换 Worktree 未影响后续子任务

复选框已保存新值，但已有 Loop / Loop+ 任务的子任务仍使用创建父任务时的状态时，检查子任务本次实际提交给 CLI 的 `modelPrompt`。父任务记录中的 `worktreeEnabled` 是创建时的历史元数据，不能决定后续执行；每次子任务派发或续跑都应按所属工作区当前设置附加 Worktree 或直接写入规则，包括关闭后的直接写入规则，以覆盖同一子任务会话中遗留的旧指令。双向切换由 `worktreeTaskRule.test.ts` 回归。[运行时设计](../design-docs/vscode-cli-extension-runtime.md#worktree-写入任务选项)

## Loop 巡检后很快再次熔断

同一任务连续出现 `loop-task-resumed` 后再进入 `needs-review`，按时间对照主调用和本轮决策。若回放只有重复读旧汇报，定位主任务是否漏查原环境、登记或收件入口，以及是否遗漏可独立推进的工作。两种模式在最终业务暂停前核查实际外部前置。已留下 `loopExternalPrerequisite` 的任务等待补充或显式继续。详见[熔断排查](loop-plus-stop-diagnosis.md#熔断说明不完整或环境缺依赖)。

## 经典 Loop 在压缩结束后用过期需求反复决策

完整终态 JSON 通过校验却在同轮重新生成时，按任务 ID 对照补充需求时间、实际 stdin 和 `turn.completed`。准备队列、上下文压缩或配置等待期间需求发生变化，若提示词与 `requirementsAtStart` 已提前冻结，会消耗一次过期调用。经典主任务在 `prepareModelPrompt` 执行前读取最新任务并一起刷新需求、报告水位、容量及 helper 上下文。实际调用期间新增需求仍由 `pending-requirements` 交回同轮判断。回归位于 `loopMainDecisionParsing.test.ts` 与 `promptSessionHealth.test.ts`，实现边界见[运行时设计](../design-docs/vscode-cli-extension-runtime.md#codex-完成快照与经典-loop-决策回执2026-12-11)。

## 重启后的原群聊继续执行一直等待

- 经典 Loop 与 Loop+ 群聊已保存工作区、任务 ID 和会话来源。宿主必须将 binding 传入权威来源读取，不能依赖主任务 Tab 预热位置缓存；任务暂不可读时，消息入口不能提前丢弃继续请求，必须提示原因并发送 `continueTaskSettled`。恢复与主任务入口并发时保留原编辑器，关闭临时副本。回归入口为 `loopGroupChatCoordinator.test.ts`，真实经典场景为 `--scenario=classic-group-continue-restart`。
- `loop-task-identities/catalog.json.ready=false` 表示索引尚未完整提交，事务中断可能留下该状态。扩展启动和 Loop 提示词启动会在事务锁内核验并重建普通、历史及已登记受控任务来源，成功时保留退役身份并恢复可读性。损坏、重复 ID、未知文件或来源不可读时会保留拒绝状态并写 `loop-task-identity-recovery-rejected` 固定诊断；不要手工改成 true、删除目录或清理未知锁。查看错误提示和诊断后修复来源可读性，再重启重试。实现与故障注入边界见[崩溃恢复规则](../design-docs/loop-crash-recovery.md)。Windows 执行权不再依赖硬链接，原生 Windows 测试仍需在 Windows 机器运行。
- 强杀应用还可能遗留独立的 `tasks.json.lock` 空锁。它不是身份目录的 ready 标记，缺少所有者证明时不能自动删除。正常重启与硬杀场景分别记录，详见[验收和未覆盖边界](../exec-plans/completed/2026-12/2026-12-08-bugfix-loop-group-chat-restart.md#真实模拟与失败分类)。

## 恢复后提问弹窗无法关闭且群聊一直加载

2026-12-18 排查确认，已安装的 1.11.6 与修复前仓库 1.11.7 生成的群聊页面均存在初始化顺序缺陷。当前源码已修复，未发布或替换已安装插件。

- 提问弹窗打开状态来自 Webview 的 `askDialog.open` 或沟通目录 `ask-thread.json` 的 `dialogOpen`。页面恢复时同步调用 `renderAskThread()`、`restoreDialogState()`。任一路径在初始化阶段显示提问弹窗，都会进入 `replaceHtml()`，读取尚未初始化的 `const timelineDisclosureStates` 并抛出 `ReferenceError: Cannot access 'timelineDisclosureStates' before initialization`。空提问历史也能触发。
- 后续关闭按钮、遮罩和 Esc 事件均未完成绑定，`finishInitialRender()` 未执行，页面没有发送 `loopGroupChatChat:domReady`，加载层也未隐藏。此时不能根据“按钮无响应”推断主模型仍在运行或任务存储被锁住。宿主对遗留提问 `running` 的停止结算保留 `dialogOpen`，不会解决页面初始化错误。
- 定向验证使用真实生成 HTML、合成提问状态和 headless Chromium。两个版本、Loop 与 Loop+ 共 32 个组合中，24 个带打开状态的组合复现同一异常，8 个初始关闭的对照正常。另在正常打开弹窗后保存状态并重载页面，两种模式均复现。仅在内存测试页提前初始化该 Map 后，恢复、草稿、关闭按钮、Esc、遮罩及增量补丁对照通过。以上没有强杀真实 VS Code，不构成某个用户任务的现场归因，也没有读取或修改真实任务数据。
- 修复将首次渲染和弹窗恢复移至渲染状态初始化、关闭事件绑定之后，同时保持它们先于可见性刷新和卸载保存事件。新页面默认关闭提问弹窗，不再从任一旧打开标记或异步历史打开。保留草稿及提问历史，迁移旧草稿时优先采用当前格式草稿，包含用户已清空的空字符串。关闭不发送中止或重放请求，补充需求与继续说明保持原有恢复行为。
- 修复前 235 项相关单测通过，说明局部脚本与 HTML 断言可能遗漏完整页面启动的执行顺序。现已在 `src/test/loop/loopGroupChatPanel.test.ts` 补充草稿迁移、默认关闭与初始化顺序断言，在 `scripts/loop_plus_continue_refresh_smoke.cjs` 使用真实生成 HTML 回归两种模式、宿主与 Webview 打开标记、空历史、异步历史、旧状态、重载、宽窄视口、三种关闭方式及其它弹窗恢复。实现入口为 `src/webview/loopGroupChatPanel.ts`，状态读取与中断结算见 `src/extensionHost/loopGroupChatPanelCoordinator.ts`、`src/loopAskThread.ts`。
- 修复后本机 macOS 验证通过。`npm run build` 成功，`node --test dist/test/loop/loopGroupChatPanel.test.js dist/test/loop/loopGroupChatCoordinator.test.js dist/test/loop/loopAskThread.test.js` 通过 237 项，提问执行与队列两份测试另通过 19 项。`npm run test:page` 通过 596 项，其中包含面板测试，数量不累加。配置隔离的 `PLAYWRIGHT_MODULE` 和本机 Chrome `CHROMIUM_PATH` 后，`node --test scripts/loop_plus_continue_refresh_smoke.cjs` 通过 75 项，含新增的 24 项恢复场景，无页面、控制台或请求错误。Ontology 校验及 9 项 skill 单测通过。未执行真实 VS Code 强崩溃、真实模型、Windows/Linux 原生或全仓单测。
- 浏览器整组首次运行在原有重连测试出现虚拟时钟边界失败，首次推进 5000ms 后尚无刷新。对照原有 helper 及加入时间观测后均通过，属于测试时钟仍随实时时间推进的边界不稳定。夹具在首屏就绪后先暂停到两个刷新周期之间，再推进完整周期，未改变产品刷新间隔。该项独立连续五次及最终 75 项整组均通过。

## 经典 Loop 强杀后的群聊恢复与续跑失败

- 按实际到达的阶段定位。按 ID 场景在强杀前须等关闭群聊的布局落盘，重启命令前群聊编辑器应为零。若整应用崩溃前等待布局持久化出现 `workspaceId=null`、`layoutSaved=false`，已验证的原因是隔离运行根通过符号链接传入后，VS Code 保存的工作区 URI 与夹具解析出的实体路径不一致。对此使用短实体运行根，并保留短 `TMPDIR` 后通过；不要把符号链接短别名当作布局场景的通用解法。若尚未到布局保存阶段，先检查扩展宿主是否启动，不要把该布局诊断套用到 socket 错误。若已重启，分别检查原群聊编辑器是否恢复、Webview 是否完成绑定，以及精确匹配原任务后是否写回 `stopped + runtimeInterrupted:true`。两条路径的布局与页面判据见[测试基线](../TESTING.md#当前定位)。
- 点击后停在 `restore_original_runtime` 且报告 `original_runtime_unavailable` 时，分别核对原配置和原主标签准备结果。`originalMessagesPresent` 只证明先前记录的消息 ID 留存。主角色身份需要原会话内同一条消息同时携带 `taskRole=main` 和精确的原任务 `loopTaskId`。若较新的同会话任务遮蔽该标记，按权威记录核对较新任务状态、两条标记的顺序、目标标签的归属与空闲情况。字段缺失时保留未知。[显式恢复准入](../design-docs/loop-crash-recovery.md#恢复边界)
- 按钮启用、点击送达或恢复目标成功各有对应证据。实际投递以替身账本为准，排空写入后 `continueCalls` 须恰为 1，`continueSessions` 须只含原会话，重复请求后计数保持不变，较新对照仍为 `stopped`。同一 macOS 候选已用本地 DSH 替身在自动恢复和按 ID 打开两条路径验证这些判据。[强崩溃验收](../TESTING.md#当前定位)
- 如果任务显示 `running`、群聊没有活动调用，但执行权文件仍存在，查看 `loop-group-chat-continue-stage` 的 `recover_classic_owner`（经典 Loop）或 `recover_loop_plus_owner`（Loop+）。按同一 `requestId` 查看阶段结束的 `reason`。补充唤醒没有请求编号时，按任务 ID、时间和 `path` 核对。Loop+ 已提示补充保存时，直接继续即可。旧版 `unexpected_failure` 和总耗时无法区分确认耗时与退出超时。新版本在请求退出后最多等 30 秒，`owner_exit_timeout` 表示仍未取得执行权，`owner_exit_cancelled` 表示用户取消，`owner_exit_failed` 表示发送退出请求失败。遇到 `owner_changed` 或 `owner_task_changed` 先核对是否已有窗口接管或任务已停止。`owner_unverified` 和 `owner_active` 分别表示标记无法核实和原宿主仍占用。父进程已退出的同一扩展宿主可在用户确认后被请求退出，旧宿主仍存活、标记不一致或身份无法证明时会保留任务并允许重试。不要手工删除 `~/.sinitek_cli/loop-main-owners/` 下的标记。

## Loop+ 主会话压缩后整批转主审

- 主任务的长回合授权并行验收时，按同一批次确认全部 `reviewer-started` 先于原生压缩请求。再核对主线程的 `codex-app-server-spawn-runner` 和压缩后的 `verified`。如果线程 ID 保持、进程却替换且回执报 `stale`，核对配置指纹是否把验收探测补写的 `wire_api = "responses"` 当作配置变化。安装包回归会省略该默认值并暂扣回执，覆盖补写、压缩和压缩后提交的完整时序。

- 在同一 `batch` 中查看 `bindingTiming.steps`。只有 `compaction`、`task-identity` 等步骤时，拒绝发生在原生 fork 之前。旧版的 `identity-mismatch` 汇总了标签对象、任务、会话及模型多项比较，无法据此推断账号变化。
- 主任务身份以运行中的任务、工作区、Tab ID、会话和原生线程为准。同一标签重载、原生连接返回相同配置时可继续验收。定位新失败时按群聊原因码查看变化的维度，再用各槽的 `reviewer-started`、`verified` 和 attempt 的 `parallelReviewed` 核对实际结算。[并行验收诊断](../../../docs/LOOP_PLUS_PARALLEL_CLONE_REVIEW.md#本地诊断)

- 同批次已有 `verified`、`reports-read` 且群聊阶段为 `main-verdict` 时，主任务已收到并行回执。结合 `pending-user-message` 判断是否需要处理排队的补充需求。早先批次的 `binding-context-missing` 和恢复授权应按各自的 `batch` 单独追踪。

## Loop+ 恢复后路由已核验，冻结仍报 `permit-missing`

- `binding-refreshed` 表示主会话路由核验成功。查同一任务的 `loop-plus-clone-review-permit`，按 `permitRef` 串起原生主回合和准入批次。`permitStep=issue` 记录实际签发结果，`permitStep=binding` 提供该次探测的原因和耗时。旧日志只有 `permit-missing` 时，首次签发的失败条件无法事后还原。
- 冻结记录 `permit-binding-changed` 时，核对同一线程在两个主回合间是否切换了 app-server 连接。新批次应依次记录准入 `binding-refreshed`、`permit-issued` 和 `reviewer-started`。
- `binding-retry-requested` 表示供应商信息暂不可读或绑定探测超时后，宿主在同一冻结前缀上追加探测。按同一批次的 `phase` 和 `probeRetry` 核对准入、启动、分叉前和回执确认共用的三次重试。成功后，原本延后的材料签发记录为 `permit-issue-requested` 和 `permitAttempt=0`。
- 对同一队首，`permit-retry-requested` 后应有一次 `permitAttempt=1` 的签发结果。成功后查看同批的 `frozen`、各槽的 `reviewer-started` 和 `verified`。按 `eventRefs` 和 `requires-main-review` 的项数区分可并行交付与原应主审的交付。[安装包复验与诊断字段](../../../docs/LOOP_PLUS_PARALLEL_CLONE_REVIEW.md#本地诊断)

## Loop+ 并行验收回执解析失败

- 按任务的 `taskRef` 和本次 `batch` 查 `loop-plus-clone-review-transport` 与 `loop-plus-clone-review-receipt`。前者的 `provider-json-invalid` 指向供应商响应封装或 SSE 帧，查看 `providerDiagnostic.protocol`、`field` 和 `providerCall`。后者的 `receipt-json` 指向 reviewer 已返回的回执文本，查看 `receiptFormat.code` 和可定位的行列。字段校验失败查看 `receiptField`。
- HTTP 200 加 `provider-stream-failed` 且 `field=event.type` 表示响应流本身送达了失败终态，不能归因为验收超时；对照 `elapsedMs` 和同批 `reviewer-started`、`verified`。Codex 记录 `clientRequestId` 和受白名单校验的 `providerRequestId`，以供应商 request ID 查询上游细节。未知错误比较 `providerErrorSignature`，并查看不含正文的 `providerMessageHint`。旧日志可能把未识别错误类型和错误码写作 `other`，也没有 request ID；不能从它们还原供应商自由文本。不要在常规日志持久化原始 SSE 或错误正文。
- 按同一 `eventRef` 查首次格式或字段错误。细则的 `receiptFieldProblem` 区分缺字段、无效判定和缺依据。新版只有原 reviewer 实际补正后仍失败才记 `receipt-repair-exhausted` 和 `repairAttempt=1`。旧版的 `repairAttempt=0` 表示在首次答复即转主审。对照同槽 `verified.slotItems`、主任务 `reports-read.count` 与各 attempt 的 `parallelReviewed` 可确认哪些报告已经提交。旧日志只记录 `receipt-json` 时，无法还原具体出错字符。[协议与安装包复验](../../../docs/LOOP_PLUS_PARALLEL_CLONE_REVIEW.md#本地诊断)

- 同一线程重连后新批次在 `freeze` 立即失败、`startedSlots=0` 时，按批次检查 `permit-binding-changed`、重新签发、`reviewer-started` 和 `verified`。旧版在此只报 `identity-mismatch`。若 reviewer 已启动，再排查回执和证据读取；这两条路径的修复点不同。
- 验收 Tab 出现后很快消失，用同一 `batch` 对照 `reviewer-started`、`reviewer-read-requested`（有补读时）、逐项回执和最终 `parallelReviewed`。新版 reviewer 主动交主审时记录 `receiptEvidenceGaps` 中的 `reviewer-inconclusive`。旧版仅有 `reported-source-unavailable` 就可能在校验模型答复前转主审，例如报告中的 `git check-ignore .tmp/Example.class`。
- 回放采用当时的完整执行报告和同一版本的文件。交付工作区已变化时，可用该任务记录的成功读文件输出在隔离目录恢复。核对规则名、程序方法名、实际文件参数、配置文件和引用来源，并单独移走一份实际文件作对照。单测提供预先整理好的材料时，无法覆盖宿主从自然语言报告冻结材料的步骤。

## Loop+ 的 Git 读取失败与并行验收

- 按同一验收批次关联 `freeze`、`reviewer-started`、`verified` 和 `reports-read`。新的 `material-git-retry` 与 `material-git-unavailable` 表示重试和改用目录快照。可用 HEAD 发生变化时仍会使同批旧证据失效。
- 排查时分别模拟慢读取与持续失败。仅查看群聊文案容易遗漏回执复核阶段提前回退，最终应确认主任务收到了同批已核验回执。

## Loop+ 子任务已交付仍显示中断或运行中

- 派发后只留下模板时，先比较同一任务的派发、巡检 PID、任务锁年龄和 `runtimeInterrupted`，再按 attempt 核对执行登记与完成回执。连续的同一宿主也可能曾在登记前超时。新版的 `loop-plus-attempt-lost` 记录最后阶段和耗时，可与“启动准备超时”的验收记录对照。
- 按任务、子任务和 attempt 核对调度快照、活动执行、启动预留和完成回执。`claimed` 只证明曾认领。当前沟通文件若指向空模板，可在同一任务的沟通目录查找原轮次报告，结合交付摘要和产物验收。
- 恢复回归要检查每次发布给面板的状态。控制器先登记，验收队列、活动 ID 与继续消息在同一更新中保存，再启动主任务。覆盖写盘失败后重试、迟到回调及连续刷新，确认原交付只验收一次。[Loop+ 恢复设计](../design-docs/loop-crash-recovery.md)

## 经典 Loop 唤醒后出现空决策并停止

先核对同轮是否存在主模型启动记录，再检查空决策附近是否有 `identity-lock-present` 和控制器释放日志。若之后出现 `runtime-owner-missing`，该条记录说明宿主发现了失去控制器的任务。主轮次启动和回写遇到短时锁竞争时，由原控制器重试并保持该轮次。

## 经典 Loop 首次输出前显示等待巡检

- 子进程已接收请求且 Tab 正在执行时，按 task、subtask、round、attempt 检查子 Tab 首条用户消息。经典子请求若继承主请求的 `preloadedUserMessageId`，交互运行器会跳过子任务消息，运行查询在首次助手输出前缺少匹配身份。子请求派生时清除该 ID，由自身 Tab 创建任务消息。回归断言同时检查父请求仍保留其消息 ID。
- 窄侧栏采用 Tab 分页，核对数量时需遍历前后页。真实宿主模拟应在首次输出前挂起四个 CLI 请求，核对群聊四项运行中及四个实际子 Tab，并进一步验证冲突待启动依赖和自然巡检失联恢复。证据见[首条消息身份修复记录](../exec-plans/completed/2026-12/2026-12-10-bugfix-classic-subtask-message-identity.md)。

## 经典 Loop 续接与改派停在会话等待

- 主模型成功返回且决策已校验，派发迟迟没有结果时，先核对同一宿主进程是否仍在巡检。按子任务和 attempt 对照 `waiting-lease`、`lease-acquired`、`exited-before-confirmation` 及取消结果。单独看到租约等待也可能是前驱正常在执行。
- 若来源已由巡检补记完成，核对其成功回执与压缩通知是否对应同一 attempt。取消等待者后再核对启动标记与实际 CLI 占用。面板显示停止不能证明宿主已清除启动标记。不要强行解除同会话前驱的锁。
- 回归见 `src/test/extensionHost/loopWaitWatchdog.test.ts`，覆盖补报、取消改派、迟到回调及父任务读取失败。

## 经典 Loop 已完成的子任务标签仍保留

- 按父任务、轮次和子任务核对任务记录的 `completed`、沟通文件的完成回报，再用同一 `tabId` 查普通日志及其分卷中的 `loop-subtask-tab-auto-close-error`。`conversation-tab-close` 的 `closeTarget=user` 表示手动关闭。
- 1.10.17 的自动收尾漏传执行 ID。旧日志会显示 `reason=context-mismatch`，此分支的 `session=0 idle=0` 来自尚未计算的默认值。修复后的 `mismatch` 列出不同字段，`expectedAttempt=0 boundAttempt=1` 表示收尾缺少标签已绑定的执行 ID。可用子任务的 `classicAttemptId` 与同轮消息的 `loopAttemptId` 核对。
- 完成报告提交后先关闭匹配标签，再启动已登记的后台压缩。诊断同会话续接等待时，核对压缩登记与完成通知的执行身份。[子任务会话复用](../design-docs/loop-subtask-session-reuse.md)

## Loop+ 子任务完成已提交但标签仍保留

- 核对完成事件是否已持久化，以及当前标签仍否对应完成时捕获的任务、子任务、attempt 和会话。若标签已换绑，不关闭新标签。
- 宿主回归分别断言完成事件和标签是否实际移除；只检查群聊终态或验收结论会漏掉关页问题。诊断见[子任务完成但标签仍保留](loop-plus-stop-diagnosis.md#子任务完成但标签仍保留)。

## Pi 并行验收准入报 `thread-mismatch`

安装版 1.11.1 的 Pi 主回合已取得原生会话文件，但会话元数据没有保存 Pi 的文件路径。准入读取 UI 会话 ID 后与原生文件路径比较，两者不可能匹配。诊断时按 `taskRef` 查 `loop-plus-clone-review-admission` 和群聊状态，`startedSlots:0` 表示尚未启动验收分支。复测应从实际 VS Code 面板提交任务，检查原生分支和持久化回执，单独运行 Pi RPC `clone` 无法覆盖会话元数据读取链路。见 [Pi 运行时参考](../references/cli-runtime-reference.md#pi-当前-canonical-包-11002026-12-12)。

## 对话 Tab 翻页箭头在无翻页方向时仍显示为禁用

- 现象：标签数超过一页后，第一页仍显示两个箭头，“上一页”是灰色禁用按钮而不是隐藏。
- 触发条件/根因：改版分页时把渲染守卫从按方向判断改成 `pageCount > 1`，并给按钮传 `disabled`。方向不可用时按钮仍被创建，`conversation-tabs-nav:disabled` 只是变灰，破坏了“不可用方向直接隐藏”的产品约定。
- 长期规避：翻页按钮的渲染条件由 `shouldShowConversationTabPagerButton(direction, pageIndex, pageCount)` 决定，只有 `pageCount > 1` 且该方向确实可翻时才创建 DOM；`pageCount <= 1` 时不渲染任何箭头，不要用 `disabled` 代替隐藏。
- 验证：`npm run build && node --test dist/test/session/conversationTabPagination.test.js dist/test/webview/conversationtabsummarytooltip.test.js dist/test/webview/cliPageStaticRenderCoverage.test.js`；真实 Chromium 需渲染完整 Webview，在 340px/240px 宽下分别确认首页只有“下一页”、末页只有“上一页”、全部标签可容纳时无箭头且无横向溢出。

## Pi reviewer 启动后回执失效，后续批次报 `route-changed`

按 `taskRef` 将 `reviewer-started`、主 Tab 后续的 `runPrompt-interactive-start` 和 `receipt` 的 `stale` 连起来看。`runner-unavailable` 表示验收检查时暂缺原绑定，后续 `route-changed` 也可能来自已替换进程的新绑定编号。子任务自动关页可能与失败同一时刻发生。真实复测要让第二个交付在首个 reviewer 运行时到达，并断言两个批次各自持久化 `parallelReviewed` 和 `reviewReport`，仅验证单批出回执无法覆盖主进程复用。

## 暂停通知先于真实任务和配置租约收尾

- “暂停并发送”不能在收到 `stopped` 或运行 Map 删除后立即启动下一笔请求；停止回调可能先结算本地调用，而配置租约释放、CLI 中断仍在进行。真实日志已出现同一 Vibe Tab 先释放超时、随后获取超时。
- 复用 `PromptRunHandoff` 等待完整调用、待释放租约及 Codex 原生卸载/退出证据；等待失败保留输入并阻止迟到发送。配置锁持有进程仍存活时不能删除 mutex，需核对日志 `configLock.operation`、`ownerPid` 与存活状态。其它窗口持续持锁仍按原共享配置保护明确失败。
- Pi 的 `prompt` 准入回执可能在本地 runner 已标记活动后才返回；超时或「Agent is already processing」不能仅删除宿主运行记录后复用同一 Pi 进程。暂停先等待准入，再 abort 并等待 `agent_settled` 与原生空闲状态；仍无法确认时淘汰旧进程，不隐藏重试原输入。后续同会话 runner 必须等旧进程实际退出后才从原生 session file 恢复；退出证据拿不到就 fail closed，保留用户输入。
- Codex 的本地调用中止不代表 `turn/interrupt` RPC 已返回。确认原生停止前先等待该响应，否则专属连接会因仍有待处理请求而进入约 60 秒的订阅卸载等待，错过原进程退出路径。

这个文件用于记录仍有行动价值的真实踩坑。starter 默认不预置条目，也不为空内容预建模块分片。

历史复盘（已修复、已废弃、仅历史版本有效）先放在 [PITFALLS_HISTORY.md](./PITFALLS_HISTORY.md)。

## 经典 Loop 补充需求和子任务完成的唤醒边界

补充需求到达主模型调用期间时，必须使当前 JSON 决策失效并中止该主调用，交回同轮重新生成。只写入 `supplementalRequirements` 或仅依赖调用结束后的 `requirementsAtStart` 检查，会让过期 JSON 继续占用一次决策。子任务完成使用独立的待续跑标记，不中止正在生成的 JSON；若该 JSON 准备收口为 `completed` 或 `blocked`，保持父任务 `running`，在当前调用结束后立即再次决策。回归位于 `src/test/extensionHost/loopMainDecisionParsing.test.ts`，实现位于 `src/extensionHost/loopOrchestration.ts` 和 `src/extension.ts`。

## Loop+ 成功提交不能与展示刷新共用失败契约

- 子任务回报后出现 `Loop+ task update did not commit` 时，先看同一宿主 PID、同一时段的 `loop-plus-persist-failed`。`stage=finish-commit` 与相邻的 `identity-lock-present` 指向子任务回报路径。新版用 `loop-plus-finish-contention` 的 `batchKey` 关联同一交付。`parent-read`、`receipt-write`、`event-write` 分别对应读父记录、写成功回执和写调度事件。`waiting-for-watchdog` 表示保留交付等待分钟巡检，`committed` 表示已确认写入，`withheld` 表示本次未放行成功交接。持续等待和阻止交接可在默认日志查看，短暂重试及成功恢复可在调试日志查看。见[子任务回报遇到存储竞争](../design-docs/loop-plus-scheduling.md#子任务回报遇到存储竞争)。

- 看到合法 `completed` 后父任务仍显示 `error`，先按原冻结验收 ID 和方案校验完整助手回复，再用 `loop-plus-main-terminal` 的批次键关联 `loop-plus-completion-commit`。旧版若在同一宿主连续出现 `loop-task-store-update-rejected`（`identity-lock-present`）和 `loop-plus-consumer-failed`，检查验收提交与父任务完成之间的写入。CLI 的 `turn.completed` 只证明模型回合已经结束。恢复规则见[完成回复遇到任务存储锁](../design-docs/loop-plus-scheduling.md#完成回复遇到任务存储锁)。

- 现象：store 吞掉 write 错误、上层只检查异常或忽略 null 时，磁盘仍 running 却已通知完成并释放；反过来，把提交后面板刷新异常继续抛出，会将已提交事件当成未提交，造成重放。只测会抛异常的 updateTask 替身检不出真实 store 接口矛盾。
- 规避：write 正常返回即原子提交，I/O 原样抛出；update 的 null 在编排/真实 refresher 边界统一拒绝。展示同步异常和异步拒绝独立记录。完成、成功压缩和关闭必须以前置提交为门禁；保留现有 completionPatch、暂停和显式继续路径。
- 派发部分成功时保留已确认的验收和已接受的任务，续跑只处理剩余派发。控制目标可能在主模型推理期间结束，反馈应指出目标 ID，再根据结果进入验收或读取报告。
- 格式、字段和调度拒绝共用一次自动继续执行，部分应用决策不重置该资格。显式续跑从持久暂停摘要恢复原因，按当前快照重新判断。参见[协议失败后的自动续跑](../design-docs/loop-plus-scheduling.md#协议失败后的自动续跑)。
- 回归与限制：`src/test/extensionHost/loopPlusHandoffContracts.test.ts` 使用真实临时磁盘和底层 write/rename 故障；不证明 Windows 实机、断电 fsync 或真实 VS Code GUI。持续磁盘故障后崩溃只能恢复最后提交快照，不能承诺未落盘内存事件。

## CLI 本地模型探针必须先隔离配置与外连

- OpenCode `2.7.0` 的一次探测未指定模型，默认 agent 请求了远程免费模型并收到 `429`，随后进入重试；发现误路由后立即中断。后续探测显式选择本地 fixture，并设置 `OPENCODE_DISABLE_FREE_MODELS=true`。早期 v1 探针曾进入全局配置加载路径，存在读取全局配置的可能，后续通过文件和网络限制隔离。Kimi 的早期失败探针继承了父进程环境，无法确认其中是否带有凭据变量；成功验证改用最小环境。以上记录的是探针行为和隔离缺口，不证明发生了凭据泄露。
- 启动 CLI 前先为该次测试隔离 `HOME`、CLI 配置目录及环境变量，只传入运行所需的最小环境；显式绑定本地模型 fixture，并对测试进程及其后代施加外连限制。若请求实际路由到远程模型、收到意外上游响应或重试，立即中止，不继续等待或重放。记录 CLI 版本、模型选择、隔离方式、触发阶段和可核验结果，不保存完整环境、配置或私有运行数据，也不把无法确认的配置读取或凭据状态写成既成事实。

## 执行配置租约释放失败不能改写 CLI 终态

- 现象：子任务 CLI 已成功结束并通知主任务，但跨窗口执行租约释放在配置互斥锁等待中超时。若让清理异常继续冒泡，Loop+ 会收到执行失败结果、面板标错，并跳过成功关页回调；这与随后可选的上下文压缩是否触发无关。
- 长期规避：主执行和隔离压缩都必须将租约释放作为资源清理处理。首次释放失败记录包含 CLI、Tab、Loop 身份和释放阶段的错误，并对原租约作有界后台重试；失败不能改变真实任务结果。持锁写入仍有效期间不得强拆锁、丢弃租约或允许配置切换。成功回报后，无压缩、压缩失败和压缩成功都沿用原有安全关页生命周期。
- 验证：`src/test/config/sharedRuntimeConfig.test.ts` 覆盖释放重试与耗尽；`src/test/extensionHost/promptSessionHealth.test.ts` 覆盖 release 超时不变成执行失败；`src/test/loop/loopSubtaskLifecycle.test.ts` 覆盖未安排压缩时仍关闭；Loop+ 压缩成功/失败及关页保护由 `src/test/extensionHost/loopPlusRuntimeIntegration.test.ts` 覆盖。

## OpenCode v2 Code Mode 的会话权限不代表 MCP 租约隔离

- OpenCode `2.7.0` 的 MCP attach/catalog 由 Location 生命周期管理，Code Mode 内层工具调用携带 `sessionID` 并执行工具权限检查。`sessionID` 证明调用带有会话上下文，不证明 MCP Location、catalog 或 transport 按 Loop attempt 隔离。
- 当多租户隔离依赖每个 attempt 独占 MCP 能力时，必须另有 lease-scoped 的 Location/transport 所有权与释放证据；没有该证据时，不要从 session-scoped permission 推断租约隔离。当前核验未发现 CLI execution lease 独占 Location 或 MCP transport 的契约。依据为官方 v2.7.0 `packages/core/src/mcp/index.ts`、`packages/core/src/tool/mcp.ts` 与 `packages/core/src/tool.ts`。

## 临时 outDir 的 NODE_PATH 不补齐 Webview 相对资源

- 现象：为隔离共享 `dist` 而将 TypeScript 编译到临时 `outDir` 后，设置仓库 `node_modules` 到 `NODE_PATH` 可以帮助 Node 解析裸包名，但不能让按相对文件路径读取的 Webview 资源从临时编译目录正确定位。
- 长期规避：测试若需读取相对路径资源，显式提供源码/资源根或使用包含所需资源的夹具目录；不要把 `NODE_PATH` 可解析模块等同于 outDir 资源布局完整。
- 验证边界：这是测试夹具/运行时路径的前置条件，不构成真实 Webview 或浏览器验收证据。
- 事实来源：`.ch/docs/design-docs/vscode-cli-extension-runtime.md`、`.ch/docs/TESTING.md`。

## Windows 文件系统测试夹具必须隔离用户根并保留链接边界

- 状态：有效
- 适用范围：使用 `os.homedir()`、用户级配置或 Loop 通信目录的 Node 测试，以及链接/权限边界夹具。

### 现象与根因

- 只设置临时 `HOME` 时，Windows 的 `os.homedir()` 仍可能读取真实 `USERPROFILE`；模块若在加载时缓存 `os.homedir()`，后设置环境变量也不会改变已经捕获的路径。
- Windows 文件 symlink 可能因权限或 Developer Mode 不可用；`chmod(0)` 也不保证 Windows 或特权 POSIX 用户无法读取文件。
- 只观察链接创建成功、异常发生或清理结束，无法证明链接身份、路径越界拒绝、迁移失败保留和外部目标内容未被改动。

### 长期规避

- 在加载会捕获用户根的仓库模块之前，先创建本测试拥有的临时根，再同时设置 `HOME` 与 `USERPROFILE` 并确认 `os.homedir()` 指向该根。测试结束时在 `finally` / `test.after` 中分别恢复原值；原变量不存在时删除它。
- 文件 symlink 不可用时，可用真实目录 junction 指向夹具外部目录，并在目标目录放 marker 文件。仍须断言链接身份、`realpath`、内部文件可访问、越界访问被拒绝或迁移失败并保留源数据；撤链后再次核对外部 marker 内容不变。不能用 hardlink 冒充 symlink，也不能把链接创建失败当作场景通过或无依据跳过。
- 不可读场景应在生产代码实际调用的最窄文件系统依赖处，对指定临时路径注入 `EACCES`；断言注入命中、恢复原依赖后仍可读且内容未变。这证明容错分支，不证明 Windows ACL 已拒绝访问。
- 保留其他平台的原始 symlink 分支。本机通过结果只说明本机实际执行的平台，不能替代其它平台验证。
- 这些做法只约束测试夹具。生产 Loop legacy communication migration 仍拒绝旧目录树中的 symlink；communication preview 仍解析真实路径并要求目标位于允许根内，不能因夹具使用 junction 而改变这些契约。

### 验证方式

- `npm run build`
- `node --test dist/test/loop/loopCommunicationFilePreview.test.js dist/test/loop/loopTaskStoreCoreCoverage.test.js`
- 检查项包括：测试根在模块加载前隔离、junction/symlink 的身份与真实目标、marker 可访问及保留、preview 越界拒绝、migration 拒绝链接、权限 mock 命中并恢复。单平台运行不代表其他平台已验证。

### 事实来源

- `src/test/loop/loopCommunicationFilePreview.test.ts`
- `src/test/loop/loopTaskStoreCoreCoverage.test.ts`
- `src/loopCommunicationFilePreview.ts`
- `src/loopTaskStore.ts`
- `src/shared/userHomePaths.ts`

## Loop 实测仅设置临时 HOME 仍可能写入用户的 Codex 档案

- 适用于经典 Loop 和 Loop+ 使用真实 Codex 进程的隔离验证。首次混合 CLI 夹具虽有临时 HOME 和工作区，宿主仍继承了 `CODEX_HOME_DIR`，导致 Codex 用户档案出现本次工作区的信任条目、测试会话及其索引记录。遇到同类现象时，先核对宿主解析出的 Codex 状态根，再核对 app-server 启动时的有效环境。宿主的工作区信任准备与 CLI 的会话落盘都使用所解析的状态目录。[Codex 运行事实](../references/cli-runtime-reference.md#codex)
- 在 `~/work/tmp/YYYYMMDD/<专用目录>` 下准备临时工作区、HOME、Codex 状态根和合成配置。在启动宿主、加载可能缓存用户根的模块之前设置临时 `HOME` 和 `USERPROFILE`，并让 `CODEX_HOME` 与 `CODEX_HOME_DIR` 都指向同一个临时绝对路径。使用 VS Code 开发宿主时，同时给 `--user-data-dir` 与 `--extensions-dir` 分配独立目录。
- 宿主和各 CLI 启动器均按明确的环境变量清单构造启动环境。核对合并执行配置后实际传给子进程的两个 Codex 目录变量仍指向临时根。混合 Pi 时将 `PI_CODING_AGENT_DIR` 指向本次专用的合成档案，模型走本机模拟服务。启动前检查这些状态目录解析后的真实路径均位于本次专用根下，任何路径越界即中止。进程退出后，在隔离根内核对本次信任条目、会话和索引的归属。记录核对结果即可，避免收集完整环境或档案内容。
- 既有实测在修正环境继承后，用 macOS 上真实 Codex 0.178.0、Pi 0.73.1 和本机模拟模型重跑经典 Loop 与 Loop+，两组均通过。该次实测覆盖宿主运行时夹具及实际 CLI 子进程，VS Code 界面与其他平台不在这次证据范围内。

## Loop 子任务失败不能从助手回复猜原因

- CLI 有时不抛异常，只结算为 `error`，已有助手文本也可能是半截输出。应检查本次运行的 `failureDetail` 或捕获的错误，并按子任务/attempt 核对汇报；通用暂停状态不能替代真实诊断。

## Loop+ 假完成必须核对轮次与会话所有权

- 症状：子任务仍在推理或调用工具，界面却展示完成，且 Tab 不关闭。先对照任务记录、runStatus 和原生最终答复/完成事件；不可凭历史系统摘要判定成功，也不可用失败时关 Tab 掩盖问题。
- 易复发链路：多个 Tab 续接相同 CLI session，手动继续绕过调度器 session lease；新临时 cwd 导致 manager 替换 runner，活跃旧调用收到 RUNNER_DISPOSED。宿主必须在异步准备后、取得 runner 前拒绝重复会话调用；旧回调和收尾按 runId 校验。
- UI 恢复只看最近用户消息之后的完成摘要，发布面板状态后立即恢复宿主确认的活跃 Loop 调用。相关回归：`promptInteractiveRuntime.test.ts`、`tabRunStatus.test.ts`、`loopPlusRuntimeIntegration.test.ts`。
- 统一检测使用 `npm run verify:loop-plus`（macOS / Windows 同命令）；不要用旧 pool 专项脚本的通过代替所有权、状态、Tab 和公共 runner 验证。报告只证明当前源码与本机隔离运行时，`fullyVerified=false`，已安装扩展和其它平台必须另验；详见本地开发手册。
- 平台验证先固定实际二进制绝对路径并记录版本；终端 `codex --version` 不等于插件默认解析的版本。本机曾同时解析出 0.145.0 与 0.167.0，不能由此直接推断历史事故使用了哪一个。隔离验证脚本的临时根须 realpath，macOS `/var` 与 `/private/var` 别名会使安全路径归属检查误报；不能放宽归属校验或假造持久化成功。

## Codex 外来线程通知不能证明会话归属

- 现象：Loop+ 来源子任务和自动压缩均已完成，续接子任务仍立即报 `CODEX_THREAD_BUSY`（“仍由另一项操作使用，不能强制交接”）。本机日志确认三个不同来源会话出现相同错误；消息历史有执行结束与压缩完成记录。
- 根因：pool 将未知 thread 通知交给唯一活动 listener，并写入 loaded/owner。主任务因此可能误领外来会话，续接时被错误的活动 owner 拦截；不是延长卸载等待能解决的问题。
- 规则：thread 通知必须经加载回包、已有 owner 或明确父子关系确认归属，未知通知暂存并在确认后重放。禁止靠活动 listener 数量推断归属；真实互斥和 writer 释放证据仍须保留。
- 验证：`codexThreadHandoff.test.ts` 覆盖三个来源会话的共享/跨连接续接，以及先通知后回包与显式父子关系；`codexRunnerLifecycle.test.ts` 的子线程夹具也必须建立真实关系。最小用例通过不代表已安装扩展已更新，真实验证入口为 `npm run verify:loop-plus`。

## Codex unsubscribe 不等于写入锁立即释放

- 状态：`有效`。现象：原 thread 从另一 app-server 恢复时报 `already has an active writer`，即使原连接没有正在执行的 turn。
- 版本差异：0.145.0 上游 `thread_lifecycle.rs` 的 THREAD_UNLOADING_DELAY 为 30 分钟，不能套用新版本约 60 秒的默认值；隔离旧源码实测 75 秒连续 ACK/notSubscribed、没有 closed/notLoaded，未发起迁移后的模型请求。非模型故障，却会被旧 Loop+ 外层计入五次主 AI 失败。仅已确认即时卸载能力的版本共享池；其它版本使用归属隔离的专属连接并等待原进程退出，不增加超时或删除写锁。
- 暂停原因：先查 mainAiLastFailureMessage / mainAiFailureCount，不以 currentRound=0 判断 Loop+ 从未运行。编排不得丢弃不可重试错误码后重新调用五次；首次安全错误暂停，普通错误保留五次门槛，旧记录无摘要时仍展示实际错误。详见 [暂停排查](loop-plus-stop-diagnosis.md)。
- 触发条件/根因：共享进程保留已加载 thread；进程 key 因配置身份/启动能力变化而切换。`thread/unsubscribe` 的 `unsubscribed` / `notSubscribed` 仅表示订阅状态，本机 0.167.0 实测 `thread/closed` 约 60 秒后才到达；Windows `taskkill` 已启动同样不表示目标已退出。
- 长期规避：恢复前按目标 thread 交接，等待 closed / notLoaded 或原进程实际退出；不能删除锁、杀共享进程、丢掉配置指纹或反复 resume。未知外部 writer 由用户确认原任务释放，不强制接管。
- 共享读取阻塞：readLoop 等待交互处理器时，另一 Tab 的问题会挡住后续 RPC/closed，并非只能归为丢通知。仅将原生交互请求异步分离，按原连接/thread/listener/操作身份回复一次；热停止与关闭用原生取消响应收口，迟到答案不可发送，不能取消其它 Tab 的问题来疏通读取。回归见 codexThreadHandoff 与 codexRunnerReuse；排障依据 CODEX_THREAD_HANDOFF_FAILED 的 stage/reason，只有明确 -32601 才称协议不支持。
- 验证：`npm run build` 后执行 `node scripts/verify_codex_thread_handoff.js --live`，只使用隔离 HOME/workspace 和本机模拟服务；Windows 仍需原生环境验收，不用 macOS 实验替代。
- 验证假阳性：脚本直接加载 ignored 的 `dist`，拉取源码不代表重新构建；只有 `writer_conflict_reproduced` 仅证明旧问题可复现，不是修复通过。优先执行 `node scripts/verify_codex_thread_handoff_acceptance.js --live --runs 3`，自动构建并要求每轮 `handoff_verified` 的原 thread/其它会话保留、正常退出和最终报告全部通过；真实多窗口 Loop+ 仍单独验收。
- Windows 夹具：fake PID 的终止调用必须拦截。taskkill 应分流为终止请求，不能由通用 spawn mock 创建成另一个 app-server；成功请求后仍需独立模拟目标 exit / close，否则正确的释放确认会超时。复用 `src/test/interactive/codexProcessFixture.ts`，超时拒绝和所有权保留断言不能删。
- Windows 隔离清理：默认命令和原生 0.162.1 均复现已 exit、无 stdio EOF。空 HOME 会触发插件 Git 同步；Windows Git 启动器退出可使深层 fetch 后代逃出 `taskkill /T` 的现存树并持有管道。隔离协议脚本须在临时配置禁用 `features.plugins`，不读取用户插件、不访问插件仓库；不能改用原生 exe 就声称根因解决。清理超时须涵盖 HTTP close，并保留进程/管道诊断；只有真实 exit、正常 stdio close、目录删除全部完成才输出 `cleanup_verified`。产品启用插件时的后台后代终止行为另属审查范围，本次未修改。证据见 [Windows 验证记录](../references/codex-thread-handoff-windows-validation.md)。
- Windows 临时目录短暂占用：2026-11-13 复验第三轮在进程/stdio 全部关闭后删除临时根报 `EPERM`，稍后同目录直接删除成功。公共验收清理仅在 Windows 对删除阶段的 `EPERM` / `EBUSY` / `ENOTEMPTY` 最多重试 5 次，沿用原清理期限；macOS/Linux 保持一次删除，错误直接抛出。不能以重试代替退出证据，持续错误、超时仍须失败。用 `codexHandoffCleanup.test.ts` 验证平台分支、恢复、耗尽及到期不再删除，再跑统一三轮真实验收；失败报告保留。
- 清理超时后的重试：外层定时器一旦触发，立即取消后续删除重试，不能只用 `Date.now()` 判断是否到期。`codexHandoffCleanup.test.ts` 用冻结的墙上时钟和独立推进的定时器验证超时只报一次，且不再发起删除。

## 记录原则

- 只记录真实发生过、已确认会复发或仍需长期防回归的问题。
- 每个条目必须写清楚“现象 → 触发条件/根因 → 长期规避 → 验证方式”。
- 如果问题已经被彻底修复或方案已废弃，不再留在主文件，迁移到历史归档。
- 条目状态尽量使用可执行语义：`有效`、`需部署时检查`、`已规避`、`需观察`。
- 同一主题超过 5 条仍有效条目，或单文件超过约 300 行时，再拆出专题文件并在本页建立索引。

## 当前有效条目

### macOS 登录 shell 不能改 argv0（有效）

- 现象：工具设置已选 zsh，交互式 zsh 里能运行 `codex`，插件仍报 `Codex app-server 异常退出（code 127）：zsh:1: command not found: codex`。这不是误用 bash。
- 根因：app-server 在 PATH 找不到命令时回退到 `/bin/zsh -lc`。启动参数把 argv0 改成 `sinitek-ai-vscode-cli-codex-app-server` 后，zsh 仍算 login shell，但不再读取 `~/.zprofile`。nvm 因此不会把 Codex 加入 PATH。若环境里还有 `npm_config_prefix` / `NPM_CONFIG_PREFIX`，即使用户启动文件被读取，`nvm use` 也会撤销 Node 路径。
- 长期规避：登录 shell 的 argv0 必须保持 shell 自身名称；探测和通过该 shell 启动 CLI 时去掉上述 npm prefix 变量。直接启动已解析的可执行文件时才使用进程标签。
- 验证：`npm run build && node --test dist/test/cli/processArgv.test.js`。回归要同时覆盖改名 argv0 找不到命令、保持 zsh 能找到，以及 prefix 被去掉后登录 shell 才能找到。

### Webview 标签切换的重复消息重建（已规避）

- 现象：长对话切换标签后短暂卡顿，宿主回传时再次阻塞。
- 根因：本地点击、`state` 和 `setMessages` 连续全量清空消息 DOM，重复解析 Markdown、挂载 JSON 树与注册思考气泡观测。
- 长期规避：运行态同步默认增量渲染；近期标签视图采用有界缓存，保留节点并按快照更新，不以无限缓存换取速度。跨 CLI 的渲染身份取标签 CLI，不取尚未收到宿主确认的临时 `state.currentCli`。
- 验证：`npm run build && node --test dist/test/webview/clipagescriptruntimecoverage.test.js`；生产 Webview 的 Chromium 合成长对话测量需覆盖点击、两类宿主回传、节点复用、滚动位置和后台更新，不能只统计点击 handler。

- Loop+ 单次调用完成或子任务验收通过不代表父任务完成；暂停需核对最终决策和阻塞摘要：见 [Loop+ 暂停排查](loop-plus-stop-diagnosis.md)。
- 增量刷新不会自动恢复临时禁用的按钮：见本页“相同 HTML 补丁不会清理按钮临时状态”。
- 抽取 Webview 函数的测试夹具必须同步依赖：见本页“Webview 源码抽取夹具必须补齐真实依赖”。
- macOS 通知命令退出成功不代表用户看到了横幅：见本页“macOS 通知命令成功不等于实际展示”。
- 配置落盘成功不代表长连接已加载新配置：见本页“同 CLI 切换配置必须核对交互进程身份”。
- 配置页抽屉按钮不能只依赖应用根节点的主题作用域：见本页“配置页标准按钮必须覆盖 Portal 作用域”。
- 原生配置浮层不能直接使用公开 `vscode.openWith` 的负数 ViewColumn：见本页“原生模态编辑器必须隔离内部入口并保留回退”。
- 本地图片不能直接作为普通 URL 在 Webview 预览：见本页“本地图片由扩展宿主读取，不复用 Webview 私有 URI”。
- 聊天图片按钮继承全局固定高度会裁切图片：见本页“图片预览按钮必须覆盖全局控件高度”。
- 只有 viewBox 的 SVG 在自适应图片按钮内可能缩为零尺寸：见本页“SVG 图片需提供可确定的固有尺寸”。
- VSIX 瘦身与嵌套缓存误打包：见本页“VSIX 排除规则不能覆盖宽泛否定模式”。
- README 图片入包不代表市场可访问：见本页“市场 README 图片必须登记为可寻址资产”。
- Claude 联网工具空结果与域名检查失败：见本页“Claude 工具调用成功包装不代表获得有效数据”。
- Grok 多模型与 Responses `response.metadata` 流兼容限制：见 [grok-model-config.md](grok-model-config.md)。
- AI 对话面板自动置底只看更新前距离底部是否不超过 50px。
- 群聊局部补丁不能只恢复外层滚动位置：见本页“群聊补丁需保留气泡内部滚动”。
- 提问弹窗置底不能只等待一帧：见本页“提问弹窗需在图片加载后校正滚动”。
- 项目规则里共享 `AGENTS.md` 的 CLI 不能再单独显示复选框：见本页“项目规则复选框必须接到共享分组”。

## 停止信号必须穿透异步启动准备

- 状态：已规避；首次确认及修复：2026-11-12。
- 现象与根因：Loop / Loop+ 向主模型提问时，配置或会话准备尚未完成，点击终止虽然清空提问状态，但尚无 runner 可停止；底层运行时未接收取消回调，准备结束后仍启动回答。Codex 在等待就绪之后才捕获取消代次，立即停止也可能被吞掉。OpenCode 等待子代理准备后若不重验取消信号，会在停止后启动孤立进程。
- 长期规避：取消回调传到具体运行时，在异步准备返回、实际启动之前重验；已准备资源在取消路径释放。取消代次在第一个 `await` 前捕获；结果归类先判断停止，再尝试从持久化消息恢复回答，不能把部分回答当作正常完成。取消排队只清空提问队列，不终止原主任务。
- 验证方式：`npm run build` 后执行 `node --test dist/test/loop/loopMainQuestion.test.js dist/test/loop/loopMainQuestionQueue.test.js dist/test/loop/loopGroupChatCoordinator.test.js dist/test/extensionHost/promptSessionHealth.test.js dist/test/extensionHost/promptInteractiveRuntime.test.js dist/test/extensionHost/openCodePromptRunTemplate.test.js dist/test/interactive/codexRunnerLifecycle.test.js`。

## 相同 HTML 补丁不会清理按钮临时状态

- 状态：已规避；首次确认及修复：2026-11-04。
- 现象与根因：Loop / Loop+ 补充需求提交后再次点击无反应。提交函数设置入口 `disabled`，但群聊 `replaceHtml` 会跳过未变化的 actions HTML；临时禁用状态不在补丁源字符串中，后续刷新也不会重建或恢复按钮。
- 长期规避：可重复打开的输入入口不要依赖无关内容刷新解锁；用弹窗打开状态和模式防止重复确认，提交后立即允许下一次输入。其它确需等待宿主的动作使用显式应答或独立状态机，不能假定刷新必然替换 DOM。
- 续跑补充（2026-11-06）：继续执行会等待配置恢复与启动，因此单独使用待处理状态和 `continueTaskSettled` 回执恢复按钮；拒绝、提前返回和异常都必须回执。原配置已是当前就绪档案时在共享互斥事务内复用选择，不能无条件重新应用，也不能通过清除仍有效的租约绕过互斥。
- 验证方式：`npm run build && node --test dist/test/loop/loopGroupChatPanel.test.js dist/test/loop/loopGroupChatCoordinator.test.js`；浏览器验证连续提交、相同内容补丁与草稿保留。

## Webview 源码抽取夹具必须补齐真实依赖

- 状态：已规避；首次确认及修复：2026-11-04。
- 现象与根因：使用 `extractFunctionSource`、`new Function` 或 VM 拼装局部 Webview 流程时，业务函数新增的同作用域 helper 和宿主桥接不会自动进入夹具。配置快照新增 `readVisibleConfigSelections` 后，旧 Loop+ 派发及队列夹具报 ReferenceError；历史弹窗增加 `vscode.postMessage` 后，旧加载动画夹具同样失败。
- 长期规避：优先把依赖的真实 helper 加入抽取列表，并提供符合当前契约的配置修订号、宿主桥接与消息收集器；断言配置快照在排队后不被新配置替换、历史打开确实请求刷新。不要删除真实行为或用无语义的空函数掩盖缺失依赖。
- 2026-11-18 全量回归：群聊按钮夹具补入 `syncPromptSubmissionWait`；会话摘要和 Loop+ 验收弹窗夹具分别接入 `isConversationTabBusy`、`isCreatingConversationTab`，验证提示词提交期间禁用关闭、关闭请求立即移除标签，以及标签创建期间保留草稿、不打开验收弹窗。
- 当 Tab 渲染相关用例报 `isCliChoiceEnabled is not defined` 时，检查 VM 是否载入 `src/webview/viewContentScript/coreBootstrap.ts` 中的真实 CLI 过滤函数。`conversationtabsummarytooltip.test.ts` 覆盖了这个依赖及分页后的标签文字。
- 验证方式：`npm run build && node --test dist/test/webview/loopPlusModeEntry.test.js dist/test/webview/looppluswebviewintegration.test.js dist/test/webview/runPromptHistoryWebview.test.js`，再运行 `npm run test:unit`。

## 同 CLI 切换配置必须核对交互进程身份

- 状态：已规避；首次确认及修复：2026-11-04。
- 现象：面板已选择并应用新档案，但下一回合仍可能使用旧进程启动时的供应商地址或环境。
- 触发条件与根因：Claude 的复用判定不含配置身份，SDK 会话存活时不重读 `settings.json` 的环境；Codex 仅按 `configId` 区分 runner，不检查同档案内容变化，连接池也不包含配置/认证内容指纹。当另一个 Tab 保留共享 app-server 时，切到同名 provider 的不同档案即使重建 runner，也可能取得旧连接。配置文件写入队列只保证落盘与提交顺序，不负责已有进程重载。
- 长期规避：先核对用户所见档案与共享提交版本，再校验原生文件，一致不写，不一致才修复；失败停止执行。档案 ID、原生配置/认证文本的 SHA-256 指纹接入所有常驻 runner 与 Codex 共享池两层复用判定，同档案编辑也重建对应进程，不全局中断其它 Tab。跨窗口执行租约保留到请求结束，期间拒绝切换或修改当前档案，同版本任务可并行；心跳只跟随共享选择，不回写旧档案。Tab、历史与自动任务均不恢复旧档案。
- 验证方式：隔离 Claude SDK 夹具覆盖 A→B 后第二回合仍读 A、显式重建后读 B；使用真实 Node 子进程模拟启动时读取配置的 Codex app-server，覆盖同档案修改及多 Tab 共享连接后切换档案。上述验证确认插件的复用与环境下发行为，不等同于真实供应商请求或所有 CLI 的热加载测试。
- 证据与边界：前轮审计及进程身份修复见 `.ch/docs/exec-plans/completed/2026-11/2026-11-04-chore-chat-cli-config-switch-audit.md#确认风险与证据` 与 `.ch/docs/exec-plans/completed/2026-11/2026-11-04-bugfix-explicit-cli-config-ownership.md#实现与关键决策`；跨窗口协调见 `.ch/docs/exec-plans/completed/2026-11/2026-11-04-feature-cross-window-visible-config.md#当前结论`。本 runbook 的文档交付来源分别见 `.ch/docs/exec-plans/completed/2026-11/2026-11-04-docs-chat-cli-config-switch-audit.md#范围与非目标`、`.ch/docs/exec-plans/completed/2026-11/2026-11-04-docs-explicit-cli-config-ownership.md#范围与非目标` 与 `.ch/docs/exec-plans/completed/2026-11/2026-11-04-docs-cross-window-visible-config.md#范围与非目标`，不替代上述行为证据。本机 Node 子进程验证不等同于真实供应商请求或所有 CLI 热加载；仅协调使用新协议的扩展窗口，不控制旧版本或外部工具直接写入。

## 保存后的二次应用会让过期界面抢回旧档案

- 状态：已规避；确认日期：2026-11-04。
- 现象：另一窗口已切换到 B，旧窗口仍显示 A；用户只保存 A 的内容，却又激活 A。
- 根因：保存服务已经按共享状态决定是否应用当前档案，但配置卡片和 Kimi 模型管理还使用旧界面身份执行第二次 `applyConfig`，把编辑变成隐式切换。
- 规避：保存和当前档案原生应用在配置服务的同一跨进程事务内完成；前端所有配置卡片与 Kimi 模型管理均不再保存后二次应用或提交激活身份。只有明确的档案应用/切换入口允许发布新选择。未激活档案保存只改档案文件。
- 验证：真实临时 ZCode 文件覆盖“激活 B 后旧 A 界面保存”的路径；Kimi 宿主回归禁止再次调用应用及激活入口。独立 Node 进程覆盖并发切换、任务租约及过期版本拒绝，不调用真实供应商。

## 群聊补丁需保留气泡内部滚动

- 状态：已规避；首次发现：2026-11-03。
- 现象与根因：Loop / Loop+ 定时刷新或宿主补丁替换时间线 `innerHTML`，气泡内代码、宽表、JSON 等区域的 DOM 重建，`scrollLeft` 和 `scrollTop` 归零。只恢复 `.main.scrollTop` 不能保留内部阅读位置。
- 长期规避：未变化的 HTML 不重建；首次比较须考虑浏览器对 HTML 实体与属性的序列化规范化。确需替换时，在共享 Markdown / JSON 挂载完成后，按后代元素结构路径恢复横纵位置；已移除或类型变化的节点跳过，超出内容尺寸的位置由浏览器夹紧。提问回复共用同一更新入口；主时间线的接近底部跟随规则不变，提问弹窗按自身新内容置底策略处理。
- 验证方式：`npm run build`；`node --test dist/test/loop/loopGroupChatPanel.test.js dist/test/webview/chatMarkdown.test.js dist/test/webview/chatCopy.test.js`。使用实际生成的群聊 HTML 在 Chromium 中等待 5 秒自动刷新，再追加内容补丁，检查代码横纵位置、宽表横向位置及外层历史阅读位置；旧实现应复现内部位置归零，修复后 Loop / Loop+ 均保持位置。

## 提问弹窗需在图片加载后校正滚动

- 状态：已规避；首次发现：2026-11-05。
- 现象与根因：Markdown 气泡写入后立即或下一帧滚到底部，SVG / 图片仍可能稍后才完成解码并撑高内容，最终最新回复下方被遮住；VM 中固定 `scrollHeight` 的测试不能复现。
- 长期规避：新内容或打开弹窗时置底并在下一帧校正，消息区以捕获模式监听不冒泡的图片 `load` 再次置底；隐藏弹窗不滚动，无变化刷新不抢阅读位置。继续保留群聊主时间线的原有跟随边界。
- 验证方式：`npm run build`；`node --test dist/test/loop/loopGroupChatPanel.test.js dist/test/webview/chatMarkdown.test.js`；Chromium 中先滚离底部，再推送含 SVG 的回复，等待图片加载后断言消息区距离底部不超过 1px。

## 配置页标准按钮必须覆盖 Portal 作用域

- 状态：已规避；首次发现：2026-11-02。
- 现象与根因：Ant Drawer 通过 Portal 挂在应用根节点之外；只复制“保存”的 Button 属性，仍会漏掉 `.config-app-theme .ant-btn-primary` 的 VS Code 主题覆盖，退回旧的全局主按钮颜色。
- 长期规避：复用 `config-standard-action-button`，由 `src/webview/configView.ts` 将标准主按钮与应用内主按钮放在同组主题规则中，覆盖默认、hover、focus-visible、active；不要给抽屉根节点加带有全屏布局约束的 `config-app-theme`。
- 验证方式：`src/test/config/configappcompactcontrols.test.ts` 覆盖同组主题选择器；Chromium 在配置加载和过渡结束后比较实际 `getComputedStyle`，覆盖桌面与窄屏，而非只比 className。带中文文字的装饰图标设置 `aria-hidden`，确保按钮的中文无障碍名称不变。

## 原生模态编辑器必须隔离内部入口并保留回退

- 状态：已规避；本机 VS Code 1.144.0 核对。
- 现象与根因：公开 `vscode.openWith` 会转换 ViewColumn，不能直接透传模态编辑器组 `-4` 和内部 `modal` 尺寸选项，结果可能仍在普通编辑器中打开。
- 长期规避：只在 `configPanel.ts` 中封装 `_workbench.openWith(resource, viewType, [-4, options])`，先探测模态能力和用户的 `workbench.editor.useModal`，失败回退独立 VS Code 窗口；不依赖内部命令永久稳定，不改用户全局设置。
- 验证方式：`npm run build` 与 `node --test dist/test/config/cliPageConfigCoverage.test.js`；真实宿主分别检查浮层及兼容回退，重复打开不得用 Active ViewColumn 将已有窗口移回主工作台。

## 项目规则复选框必须接到共享分组

- 状态：已规避
- 首次发现：2026-10-30
- 适用范围：规则弹窗的项目规则、新增读取工作区根目录 `AGENTS.md` 的 CLI
- 现象：项目规则里已经有 `Codex/OpenCode/Grok/DSH/KimiCode/ZCode` 这一组，ZCode 仍单独出现一个复选框。Grok 本身只在这一组里。
- 根因：这些 CLI 的项目规则文件都是工作区根目录 `AGENTS.md`。分组逻辑会在项目范围隐藏单独复选框，但 ZCode 的 `rulesSaveZcode` / `rulesSaveZcodeOption` 没有放进 Webview `elements`，隐藏调用拿不到节点。
- 长期规避：新增共享 `AGENTS.md` 的 CLI 时，同时登记加载分组、保存复选框 HTML，以及 `coreBootstrap` 里的元素引用。Claude 继续单独使用 `CLAUDE.md`。全局规则仍按各自家目录文件分开。
- 验证方式：`node --test dist/test/webview/grokRulesFiles.test.js`。项目范围只应看到共享组和 Claude。

## 市场 README 图片必须登记为可寻址资产

- 状态：需部署时检查
- 首次发现：2026-10-29
- 适用范围：README 图片、Python 导出和市场发布脚本
- 现象：本地 README 预览正常，JPEG 也在 VSIX 内，但市场介绍页显示破图。
- 根因：`--no-rewrite-relative-links` 只阻止 vsce 猜测私有仓库 URL；普通随包文件未自动登记为 Gallery 资产，市场页面也不会按安装目录解析相对图片路径。
- 长期规避：在导出流程中将介绍图登记为标准 `Microsoft.VisualStudio.Services.Screenshots.1` 可寻址资产，只修改 VSIX 内 README 为该版本的 Gallery `assetbyname` HTTPS 地址；不改仓库 README，不依赖额外图床。新增本地图必须更新 `README_IMAGE_ASSETS`，遗漏登记或缺图阻止导出。
- 验证方式：运行导出和发布脚本单测，再真实导出检查 README、`extension.vsixmanifest` 与 JPEG 字节；维护者升级版本并发布后，匿名请求新版本图片 URL，确认 HTTP 200、图片类型和实际市场展示。本地 ZIP 验证不等于已部署生效。

## 群聊测试须等待加载握手

- 群聊宿主在收到 `loopGroupChatChat:domReady` 后才发布待推送状态。夹具应等待或显式发送当前代次的握手，再注入群聊操作；不能用 `setImmediate` 推断 Webview 已就绪。Node 夹具不证明真实扩展宿主或 CLI 行为。

## 子模型配置加载不能依赖先访问目标 CLI

- 状态：已规避
- 首次发现：2026-10-29
- 适用范围：七个 CLI 的配置保存同步、Loop／Loop+ 共用子模型入口
- 现象：面板刚打开就切到多模型模式时，目标 CLI 显示正在同步或配置未加载；保存其他 CLI 的激活档案后仍显示旧模型。
- 根因：面板只完整加载当前 CLI，其他分组依赖历史身份；原生模型缓存没有档案 ID 时直接跳过。配置编辑器还重复匹配文本，Grok／KimiCode／DSH 误用 Codex 匹配规则，ZCode 主模型的共享控件注册另有遗漏。
- 长期规避：并行读取所有 CLI 的独立快照后刷新模型缓存；空身份保留 null，不能借用旧心跳。配置页统一使用宿主身份，只对激活档案自动应用。新增主 CLI 复用共享角色能力判定，不再复制容易漏项的名单。跨 CLI 没有有效档案时仍阻止派发，不自动创建档案或启动进程。
- 验证方式：配置桥接与模型宿主测试覆盖所有分组、原生无档案、读取失败和显式空身份；Webview 回归覆盖七个主 CLI × 三种模式 × 七个目标 CLI，并验证模型保存后的快照更新。浏览器使用隔离临时配置与模拟 VS Code 消息桥，不发送模型请求。
- 关联资料：`src/webviewCommandCoordinator.ts`、`src/extensionHost/modelSettings.ts`、`src/webview/viewContentScript/modelManager.ts`、`.ch/docs/product-specs/FEATURE_INVENTORY.md`。

## 本地图片由扩展宿主读取，不复用 Webview 私有 URI

- 状态：已规避
- 首次发现：2026-10-23
- 适用范围：AI 对话本地图片、SVG 预览与下载
- 现象：AI 生成的图片并非 HTTP 可访问，点击无法预览；只测 HTTP 或浏览器模拟桥接会漏掉。
- 根因：源地址校验仅接受 HTTP/data URL；独立预览 Webview 禁止本地资源，且聊天 Webview 专属资源地址不保证在另一个 Webview 可用。
- 长期规避：宿主解析真实本地路径，校验图片字节、格式和 20 MiB 大小限制，再转换为可移植 data URL；不开放任意 localResourceRoots。下载通过宿主读取与系统另存为写入实际图片字节，不依赖浏览器跨源 download 属性；SVG 保留矢量格式。
- 验证方式：资源测试读取真实临时图片，覆盖 file URI、相对路径、Windows/UNC 及伪装文件；provider 测试覆盖预览、另存为、取消与过期 Webview；Chromium 验证图片实际解码、点击及下方下载入口，实际 VS Code 对话框由用户验收。

## 图片预览按钮必须覆盖全局控件高度

- 状态：已规避
- 首次发现：2026-10-23
- 适用范围：AI 对话气泡 Markdown 图片按钮
- 现象：图片已成功加载、宽度也正常，但只显示一条窄色带。
- 根因：全局按钮样式固定高度为 26px，图片按钮的 `overflow: hidden` 把原比例图片裁切；仅验证图片存在和位于视口内不能发现。
- 长期规避：图片按钮显式设置 `height: auto`，图片使用 `max-width: 100%; height: auto`，不修改其他按钮规则。
- 验证方式：`src/test/webview/chatImagePreview.test.ts` 覆盖高度覆盖规则；浏览器同时验证 `naturalWidth > 0` 和按钮实际高度不小于图片高度，检查桌面与窄屏截图。

## SVG 图片需提供可确定的固有尺寸

- 状态：已规避
- 首次发现：2026-10-23
- 适用范围：聊天 SVG 代码围栏及 SVG data URL 图片
- 现象：SVG 图片已解码且 `naturalWidth > 0`，但图片和按钮实际宽高均为 0，无法查看或点击。
- 根因：只有 viewBox、没有 width/height 的 SVG 在按内容收缩且图片设有 `max-width: 100%` 的按钮中缺少可确定的固有尺寸；只检查解码成功无法发现。
- 长期规避：SVG 规范化时，仅在宽高均缺失且 viewBox 为有效正尺寸时按其宽高补齐，不覆盖已有尺寸，继续保留图片自适应规则。
- 验证方式：`src/test/webview/chatImagePreview.test.ts` 覆盖尺寸补齐及原尺寸保留；Chromium 在桌面和窄屏同时断言图片实际宽高大于 0、按钮未裁切、点击及键盘可打开预览，并检查截图。

## VSIX 排除规则不能覆盖宽泛否定模式

- 状态：有效。
- 现象：VSIX 约 40 MB，包含 `.tmp` 截图与页面；执行 scaffold 的 Python 测试后，嵌套 `__pycache__` 也会进入包并被导出审计拒绝。
- 根因：未排除根级 `.tmp`；`__pycache__/**` 只覆盖根级目录；vsce 将否定规则单独处理，宽泛 `!node_modules/@anthropic-ai/**` 会重新放行 SDK 中本应排除的文件。
- 长期规避：保持 `.tmp/**`、`**/__pycache__/**` 与 `**/*.pyc`；不添加 SDK 宽泛否定规则。通用包保留运行时资源，平台包必须显式指定 target，并保留目标 sharp/libvips、rg、ripgrep.node、SDK CLI 和 WASM。
- 验证：`npm run build` 后执行 `node --test dist/test/shared/vsixPackaging.test.js`，再运行导出脚本；脚本会审计包内开发产物与平台资源。细节见 `.ch/docs/runbooks/local-development.md`。

## Claude 工具调用成功包装不代表获得有效数据

- 状态：已规避，外部工具恢复需观察
- 首次发现：2026-10-20
- 适用范围：Claude 分组、普通会话、Loop/Loop+ 子任务和会话续聊
- 现象：上海天气任务连续 WebSearch 后提示无法查询，宿主仍记录该回合完成；并非权限拒绝。另在多个公开站点实测 WebFetch 均因无法验证域名安全而失败，同 URL 的 Bash/curl 正常。
- 根因：空搜索包装没有可用来源与天气数据；网络工具失败不等于 `allowedTools` 缺失。手工 CLI 使用定制 curl 提示成功，不代表该提示已进入插件实际 Runner。即使 curl 成功，原始 JSON 太大而仅返回预览时，模型仍可能在未读日预报字段的情况下猜测错误的最低最高温；命令退出成功不能作为答案正确的证据。当前接入的工具集合也不包含 Glob/Grep，ToolSearch 无匹配不能推导其他环境均没有该工具。
- 长期规避：联网兼容提示在 `src/cli/claudeToolPolicy.ts` 统一构建并注入每轮 SDK 输入及单次调用；当前环境的 WebSearch/WebFetch 禁用并改用 curl。天气命令解析完整 JSON 后仅输出可核对字段，避免输出被截断；无解析器时读完整输出，不能凭预览猜测。解析脚本自身也执行成功/错误响应回归，不能依赖模型自动修正示例代码。缺失的文件搜索工具用 rg 或平台命令替代，已正常工作的原生工具不禁用；替代不绕过权限或 plan。工具恢复时重新做原生调用验证后再调整策略，不把临时兼容结论当永久能力表。
- 验证方式：真实调用 `ClaudeInteractiveRunner`，输入仅为“今天上海天气”，检查 Bash/curl 工具结果、日期和同源气温，再测续聊与隔离子任务；不要额外手工拼接 curl 提示。其他工具在临时目录实测创建、读回、修改、搜索、任务状态、子代理返回值；判定看工具结果，不只看模型声称成功。构建后执行 Claude Runner、CLI 工具策略、参数构建、任务列表和压缩相关单测。真实验证不等同于已重载的 VS Code 扩展宿主验收。

## AI 对话面板在阅读历史时被新气泡拉到底

- 状态：已规避
- 首次发现：2026-10-18
- 适用范围：Webview 聊天区 `chatArea` 的新气泡、流式增量和平滑重绘
- 现象：用户已经滚到上方查看历史气泡，新气泡或流式内容仍把滚动条置底。
- 根因：自动置底除了 `CHAT_BOTTOM_THRESHOLD_PX`（50）之外，还被 `followLatestMessages` 锁存和运行中的 Loop 主会话强制跟随接管。流式帧在内容变高之后才判断距离，锁存又会在后续帧继续置底。全量重绘清空消息节点时，滚动位置也会丢失。
- 长期规避：在改 DOM 之前读取 `scrollHeight - scrollTop - clientHeight`。只有距离小于等于 50px，且当前没有会话内搜索锚点时，才调用置底。阅读历史时恢复更新前的 `scrollTop`。跟随锁存和任务运行状态都不参与这个判断。聊天区保持 `overflow-anchor: none`，浏览器滚动锚定不会把视口拉到新气泡。
- 验证方式：`npm run build` 后执行 `node --test dist/test/webview/clipagescriptruntimecoverage.test.js`，覆盖距离大于 50、等于 50、等于 51，以及思考流在置底之后再次滚离底部的增量。

## Grok 文档示例与实际 ACP 配置参数不一致

- 状态：有效
- 首次发现：2026-10-17
- 适用范围：Grok Build 1.0.62 / 思考力度与其他 ACP select 配置
- 现象：未声明模型能力时选择思考档位无效果；补齐能力后，嵌套 value 返回 `-32602 Invalid params` / `SessionConfigOptionValue`。
- 根因：自定义模型没有广告 reasoning_effort；Grok 自带 `15-agent-mode.md` 仍展示 `value: { value: "high" }`，但实际协议需要 ACP 规范的字符串 value。
- 长期规避：参数使用 `value: "high"`；用户要求启用思考档后，spawn 前预检实际模型配置，仅补齐当前自定义模型缺失的 reasoning_efforts，保留已有列表、空列表和显式禁用。不要只显示手工配置提示，也不要覆盖用户已配置的能力限制；配置预检失败明确停止，不能继续表现为已使用思考档。最终只根据 session/new 或 session/load 的支持列表下发。
- 验证方式：`npm run build`；`node --test dist/test/config/grokReasoningConfig.test.js dist/test/interactive/grokAppServerProtocol.test.js dist/test/interactive/grokRunner.test.js`；临时 GROK_HOME 只定义模型但不声明思考档，经真实 GrokInteractiveRunner 启动后检查配置已补齐，session/set_config_option 回读 currentValue 与所选档一致，不发送 session/prompt。
- 事实来源：`.ch/docs/references/cli-runtime-reference.md` 的 Grok Build 节。

## LobeHub Skills 市场列表接口需要登录

- 状态：已规避
- 首次发现：2026-10-17
- 适用范围：配置页 Skills 市场搜索与下载

### 现象
- 请求 `https://market.lobehub.com/api/v1/skills` 返回 401，配置页无法列出技能。

### 根因
- 该列表接口需要 bearer token。公开搜索在 `https://lobehub.com/api/discover/skills`；下载仍使用 `https://market.lobehub.com/api/v1/skills/<identifier>/download`。

### 长期规避
- 搜索只请求 discover 接口，不接受页面传入的任意下载地址。
- 下载地址只能由已校验的 identifier 拼出，重定向最多 3 跳，且只允许对应官方主机。

### 验证方式
- `npm run build`
- `node --test dist/test/config/lobehubSkillMarket.test.js`

### 关联资料
- `src/config/lobehubSkillMarket.ts`

## 全局 Skills 安装和复制会替换同名目录

- 状态：有效
- 首次发现：2026-10-17
- 适用范围：配置页 Skills 市场、本地 ZIP 导入和跨 CLI 复制

### 现象
- 再次安装同名技能后，目标 CLI 全局目录里的旧技能内容消失。
- 如果把同名路径做成指向外部目录的符号链接，错误地递归删除会连带删除链接目标。

### 根因
- 安装和跨 CLI 复制都按完整目录替换，旧目录独有的文件随替换移除。
- 源技能和目标技能可能通过符号链接共享同一个实际目录。再次复制时可直接返回成功，避免生成循环链接。

### 长期规避
- `installCliSkillDirectory` 和 `copyCliSkill` 共用替换流程：先完整复制到同卷临时目录，再移走旧条目并放入新目录。新目录放入失败时尝试恢复旧条目，恢复失败时保留备份用于排查。
- 移走目标符号链接时移动的是链接本身，链接指向的内容保留原样。

### 验证方式
- `npm run build`
- `node --test dist/test/config/lobehubSkillMarket.test.js dist/test/config/cliGlobalSkills.test.js`

### 关联资料
- `src/config/cliGlobalSkills.ts`
- `src/test/config/lobehubSkillMarket.test.ts`



## Loop 群聊刷新不能整页重载

- 状态：已规避
- 首次发现：2026-10-13
- 适用范围：Loop 与 Loop+ 群聊面板，补充需求、继续执行、我要提问和澄清表单

### 现象
- 群聊内容一刷新，正在输入的补充需求被清空。

### 根因
- 已打开面板每次 `update()` 都重写 `webview.html`。文档重载会重建弹窗 DOM；即使随后用 `getState()` 恢复，连续刷新或输入法组字仍可能把草稿写成空字符串。
- 使用局部更新后也可能重现类似现象。新澄清表单曾直接盖住正在编辑的弹窗，单看 `activeElement` 仍是原输入框。进度与操作按钮共用更新区域时，一次更新还会移除鼠标已按下的按钮。每次更新重建模型选择框会打断原生选择操作。

### 长期规避
- 首次打开才写入 HTML。之后用 `loopGroupChatChat:contentPatch` 只替换顶栏、侧栏、时间线和模型选择。
- 不要在补丁里改补充需求、继续执行或我要提问的输入框。同一 `interactionId` 的澄清表单保持原 DOM。
- 整页重载仍要在写入默认空文案之前恢复已保存草稿。
- 独立更新进度控件。宿主快照只更新有变化的模型配置。待展示的澄清按 `interactionId` 跟随最新状态，在已有弹窗全部关闭后挂载。

### 验证方式
- `npm run build`
- `node --test dist/test/loop/loopGroupChatPanel.test.js dist/test/loop/loopGroupChatCoordinator.test.js`
- `node --test scripts/loop_plus_continue_refresh_smoke.cjs` 使用 Playwright Chromium。验证后台气泡到达、原输入节点和选区保留，并用 `elementFromPoint` 检查用户仍能点到输入框。

### 关联资料
- `src/webview/loopGroupChatPanel.ts`
- `.ch/docs/product-specs/FEATURE_INVENTORY.md`


## Loop+ 主任务中止子任务要关闭该 attempt 的 Tab

- 状态：已规避
- 首次发现：2026-10-09
- 适用范围：Loop+ `controls` 的 `close` / `reprompt`，子任务对话 Tab

### 现象
- 主任务用 JSON 中止正在运行的子任务后，进程停了，但该次 attempt 的子任务 Tab 仍留在对话面板。

### 根因
- 成功结束才会自动关 Tab。主任务中止把 attempt 标成 stopped，原先这条路径不关 Tab。
- 停止请求的 `aborted` 短路会吞掉随后升级的 `closeTab: true`；宿主恢复后没有旧 attempt 句柄也不代表旧 Tab 已关闭。重新派发只关新 Tab 时，还会遗留此前停止的 Tab。

### 长期规避
- 只有主任务 `close` 或 `reprompt` 中止已启动的 attempt 时，在进程结束后关闭该 attempt 的 Tab。`reprompt` 的新 attempt 另开 Tab。
- 用户手动停止、父任务停止、失败，以及尚未创建 Tab 的排队子任务，都不关闭 Tab。
- 不要把经典 Loop “仅 `end` 才关 Tab”套到这条 Loop+ 中止路径上，也不要反过来让用户停止时关 Tab。
- 停止与关页请求分别记账，允许关页要求单向升级；停止结算前后均执行幂等清理。恢复后无句柄时按任务身份查找旧闲置 Tab。
- 成功完成按父任务和子任务身份清理当前及更早闲置 Tab；先固定快照，再逐个检查运行锁。旧 attempt 结束时不得清理更新的替代 Tab，包括尚未拿到会话锁、还未登记运行状态的 Tab。

### 验证方式
- `npm run build`
- `node --test dist/test/extensionHost/loopPlusRuntimeIntegration.test.js dist/test/extensionHost/loopPlusOrchestration.test.js dist/test/session/sessionTabCliSwitch.test.js`

### 关联资料
- `src/extensionHost/loopPlusRuntimeAdapter.ts`
- `src/extensionHost/loopPlusOrchestration.ts`
- `.ch/docs/product-specs/FEATURE_INVENTORY.md`

## 流式助手气泡不要反复切换 Markdown 与临时纯文本

- 状态：已规避
- 首次发现：2026-10-03
- 现象：append 内容时气泡正文突然展开或改变排版，稍后又恢复，跟随底部的页面反复上下跳动。
- 根因：普通气泡每次增量都把 Markdown 替换为整段纯文本，180ms 空闲后恢复；思考与最终回复在运行中暂停 3 秒后也会切换格式，后续增量再次替换。
- 长期规避：普通正文保持 Markdown 并按固定窗口节流；运行中的思考与最终回复复用纯文本节点，runStatus 收尾才统一格式化。不要把持续增量处理成无限延后的防抖，也不要删除实际回复来隐藏排版问题。
- 验证：`npm run build`；`node --test --test-name-pattern='keeps ordinary assistant|keeps running .* bubbles stable|batches assistant delta' dist/test/webview/clipagescriptruntimecoverage.test.js`；Chromium 回放持续追加与超过 3 秒的暂停，断言临时节点数量与气泡高度。

## Webview 内联脚本不能包含字面量 `</script>`

- 状态：已规避
- 首次发现：2026-10-02
- 适用范围：聊天面板 `getWebviewHtml` 内联的 marked、json-formatter 和运行时脚本

### 现象
- 侧栏 Webview 空白，控制台报 `Uncaught SyntaxError: Failed to execute 'write' on 'Document': Invalid or unexpected token`。
- 堆栈落在 VS Code `workbench/contrib/webview/browser/pre/index.html` 的 `contentDocument.write(newDocument)`，不是业务脚本文件名。

### 触发条件
- 聊天面板把第三方库和前端运行时直接内联进 `<script>`。
- 脚本源码里出现字面量 `</script>`，例如 JSON 树宿主 HTML 的结束标签。

### 根因
- HTML 解析器在 script data 状态遇到 `</script>` 会立刻结束当前脚本，后面的源码不再属于这段 JavaScript。
- 被截断的字符串会变成 `Invalid or unexpected token`，并由 `document.write` 同步抛出。

### 长期规避
- 写入 Webview HTML 前用 `neutralizeInlineScriptEndTags` 把 `</script>` 替换成 `<\/script>`。
- JavaScript 仍把 `\/` 解析成 `/`，字符串值保持 `</script>`；HTML 解析器则看不到结束标签。
- 不要只在某一个模板字符串里手写转义，marked、json-formatter、运行时脚本和后续内联库都要走同一出口。

### 验证方式
- `npm run build` 后执行 `node --test dist/test/webview/jsonTreeMessageRender.test.js`。
- 用例会按 HTML 规则切出三段内联脚本，并用 `vm.Script` 确认它们仍能被 `document.write` 解析。


## 我要提问不能清掉主任务 Tab 标记

- 状态：已规避
- 首次发现：2026-09-30
- 适用范围：Loop / Loop+ 群聊「我要提问」与主任务会话 Tab

### 现象
- 使用「我要提问」后，主任务完成时主任务 Tab 的 ☀️ 标记消失，会话被当成普通 Vibe。

### 触发条件
- 提问走主模型所在会话，但写入的用户消息没有 Loop 任务身份。
- 会话身份从最新消息回看时，把这条普通用户消息当成离开 Loop 的边界。
- 主任务运行中的活动记录消失后，Tab 不再能从消息恢复主任务身份。

### 根因
- 「我要提问」是旁路问答，却复用了普通 `runPrompt` 用户气泡。
- 主任务 Tab 标记、历史会话标记和 Webview 运行时标记都把无任务身份的用户消息视为 Vibe。

### 长期规避
- 提问气泡必须带 `loopAsk`，身份解析和 Tab 标记都跳过它。
- 不要把提问补写成 `taskRole: "main"`，否则会变成主任务回合。
- 普通用户消息仍然会去掉主任务标记；只有这条旁路提问不能影响主任务。

### 验证方式
- `node --test dist/test/session/historySessionTaskRole.test.js dist/test/session/loopAskConversationContext.test.js dist/test/session/conversationTabLock.test.js dist/test/loop/loopMainQuestion.test.js`


## Loop+ 完成后会话 Tab 流水动画可能残留

- 状态：已规避
- 首次发现：2026-09-30
- 适用范围：Loop / Loop+ 主任务会话 Tab 的运行中边框动画

### 现象
- 子任务和主任务记录都已经完成，会话 Tab 标题仍保持流水动画。

### 触发条件
- 任务记录已经是 `completed`、`stopped`、`error` 或 `needs-review`，但 Webview 没收到对应的 `runStatus` 结束，或宿主仍短暂把已完成任务算作运行中。

### 根因
- Tab 流水同时看本地 `runningTabStartedAtById` 和主任务 `loopTaskRunning` / `loopTaskStatus`。结束事件丢失后，本地运行标记不会自己过期。

### 长期规避
- 只要还有 Tab 处于流水状态，Webview 每 60 秒请求宿主复核。
- 宿主确认任务已结束且没有新的无关运行后，清掉本地流水标记；没有任何流水后停止这轮检测。
- 不要在任务仍是 `running` / `pending`，或当前 Tab 正在执行不带该任务 ID 的新提示时清掉流水。
- 如果后台主标签在单轮结束后熄灭、点开又亮，按顺序重放父任务校准、该标签的 `runStatus:end` 和一次任务记录暂不可读的校准。等待期间核对 `loopTaskRunning`、活动主任务绑定和停止按钮。`runningTabStartedAtById` 只记录 CLI 轮次。真实父任务终态与空闲子任务分别验证。

### 验证方式
- `node --test dist/test/session/conversationTabRunningFlow.test.js dist/test/session/conversationTabLock.test.js`

## Loop+ 重提示的 attempt id 不能只跟调度序号

- 状态：已规避
- 首次发现：2026-09-29
- 适用范围：Loop+ 主任务 `reprompt`，以及宿主重启后继续给已有子任务开新 attempt

### 现象
- 同一轮派发了两个及以上子任务后，重新加载任务再 `reprompt` 后一个子任务，决策被拒绝，子任务没有新 attempt。

### 触发条件
- attempt id 形如 `lp<序号>-<子任务 id>`。
- 一次 `dispatch` 会连续占用多个序号，但调度快照的 `seq` 每次提交只加 1。
- 宿主重建 runtime 时如果把下一个序号重置成 `snapshot.seq`，就会重新生成已经存在的 `lpN-子任务`。

### 根因
- `snapshot.seq` 记录的是调度提交次数，不是已发出的 attempt 个数。内核会以 `duplicate_attempt` 拒绝重复 id，宿主则把整份控制决策当成协议错误。

### 长期规避
- 新 attempt 序号取 `snapshot.seq` 和已有 `lp<数字>-` attempt id 中的较大值。
- 不要改回只用 `snapshot.seq`。关闭仍走 `closed`，不要把中断后的结束回调送进验收队列。

### 验证方式
- `node --test dist/test/extensionHost/loopPlusOrchestration.test.js`


## 已完成的 Loop+ 不能按经典完成气泡缺失来恢复

- 状态：已规避
- 首次发现：2026-09-25
- 适用范围：Loop+ 主任务完成后，在同一会话再提交新目标

### 现象
- Loop+ 父任务状态已经是 `completed`，用户在当前会话提交新目标后，提示词历史有记录，但没有新的主任务运行，会话里也没有新的用户消息落盘。
- 旧任务的 `supplementalRequirements` 会多出这段新目标，`loopPlus.completed` 仍为 true，`userMessageQueue` 仍为空。

### 触发条件
- 任务是 `schedulingMode: event_driven`，并且调度快照已经完成。
- Loop+ 完成只写“Loop+ 任务已完成”系统消息，不写经典 Loop 的回答结论和最终总结气泡。
- 同一会话的后续普通 prompt 被当成可恢复任务，又因为完成快照被宿主直接结算。

### 根因
- 经典恢复规则把“状态已完成但缺少完成气泡”视为仍可恢复。Loop+ 正常完成恰好满足这个条件。
- 恢复入口会把新目标写入旧任务补充需求，随后 `tryRun` 看到 `completed` 快照只释放控制器，不启动主任务。

### 长期规避
- `event_driven` 且状态为 `completed` 的任务不是同一会话后续 prompt 的恢复候选。
- 该 prompt 必须新建并启动绑定当前 session 的 Loop+ 任务。显式继续已完成快照仍然只结算，不重新打开旧父任务。
- 不要为了让这段恢复逻辑成立，去给 Loop+ 补写经典完成气泡。

### 验证方式
- `node --test dist/test/core/panelDiagnostics.test.js` 中的 “does not resume a completed Loop+ task just because classic completion bubbles are missing”。
- 真实会话：Loop+ 完成后在同一标签提交新目标，应出现新的 Loop+ 任务启动消息，而不是只改旧任务补充需求。

### 关联资料
- `src/panelDiagnostics.ts`
- `src/extensionHost/promptRunRuntime.ts`
- `.ch/docs/design-docs/loop-plus-scheduling.md`

## 对话标签恢复的配置被前端旧选择反写

### 现象
- 扩展侧已经恢复目标标签的配置和模型，但面板仍显示前一标签的配置，随后又发送旧配置的 `applyConfig`。

### 根因
- Webview 的配置一致性保护会保留 `selectedConfigId` 和 pending 配置，防止同一标签的异步配置刷新回退用户选择。
- 点击标签时 Webview 会提前修改 `conversationTabs.activeTabId`；仅比较当前前端 Tab ID 与新面板状态，无法识别一次真正的标签切换。

### 长期规避
- 单独记录最后一次已应用面板状态的 CLI / Tab 上下文。上下文切换时清除上一标签的配置和 OpenCode 模型 pending 选择，接受扩展恢复的配置；同一标签手动切换配置时继续保留原有异步保护。
- `executionModel` 是展示名，不作为可靠的原始模型 ID。执行配置恢复读取任务当前路由或 `executionProfile`。

### 验证方式
- `npm run build`
- `node --test dist/test/session/conversationTabConfiguration.test.js dist/test/webview/clipagescriptruntimecoverage.test.js`
- 使用真实 Webview HTML 的 Chromium smoke，连续切换同 CLI 的 Loop 与 Loop+ 主标签，再切到跨 CLI 子标签，核对配置、模型和思考力度。

## Loop+ 协议提示词不能从会话消息里删掉

- 状态：已规避
- 首次发现：2026-09-25
- 适用范围：Loop+ 主任务复核提示词、子任务执行提示词、对话气泡和历史展示

### 现象
- 对话气泡、历史会话或当前运行提示里出现整段 `You are the Loop+ main reviewer.` 或 `You are one independent Loop+ execution attempt.` 开头的内部协议提示词。

### 触发条件
- Loop+ 把同一段协议全文同时作为 `displayPrompt` 和 `modelPrompt` 发给 CLI。
- 子任务协议全文作为 system 消息写入子任务会话。
- 这些消息已经落盘。

### 根因
- 交互运行时用 `displayPrompt` 生成用户气泡，子任务路径再把协议全文写成系统消息。
- `isInvocationUserAnchor` 用 `message.content === query.displayPrompt` 锚定本轮助手结果，所以不能从存储删除这段全文。

### 长期规避
- 只在展示层隐藏 trim 后以上面两个前缀开头的内容，覆盖对话气泡、历史会话、当前运行提示和提示词历史。
- 不要改调度状态，也不要为了界面干净去删已落盘消息或改锚点匹配。

### 验证方式
- `node --test dist/test/extensionHost/loopPlusPromptBuilders.test.js dist/test/webview/looppluswebviewintegration.test.js dist/test/webview/runPromptHistoryWebview.test.js dist/test/webview/clipagescriptruntimecoverage.test.js`

### 关联资料
- `src/loopPlusProtocolPrompt.ts`
- `src/webview/viewContentScript/messageRendering.ts`
- `.ch/docs/design-docs/loop-plus-scheduling.md`

## vsce package 不能对 pnpm node_modules 执行 npm list

- 状态：已规避
- 首次发现：2026-09-19
- 适用范围：`scripts/export_vscode_extension.py`、`scripts/publish_vscode_extension.py`、`vsce package`、pnpm 与 npm 混用

### 现象
- `python3 scripts/export_vscode_extension.py` 在 `vscode:prepublish` 之后失败，`dist/sinitek-cli-tools-<version>.vsix` 不会生成。
- 报错为 `ERROR  Command failed: npm list --production --parseable --depth=99999 --loglevel=error`，并伴随大量 `npm error missing` / `ELSPROBLEMS`。
- 另一台从一开始就用 `npm install` 的 Mac 可以正常导出。

### 触发条件
- 本机 `node_modules` 是 pnpm 布局（存在 `node_modules/.pnpm`）。
- `vsce package` 默认通过 `npm list` 探测生产依赖。

### 根因
- pnpm 用符号链接和虚拟 store 组织依赖，顶层没有 npm 那种 hoist 结果，顶层依赖与 npm 的扁平布局不同。
- npm 把这些链接包当成本地包，把它们的 `devDependencies` 也算进 `npm list`，于是 vsce 直接失败。
- 只加 `--no-dependencies` 不够：宿主仍依赖实际运行时包，必须审计 VSIX 内的依赖和传递依赖。

### 长期规避
- 导出脚本检测到 pnpm 布局时，复制源码到临时目录再安装：有 pnpm 则 `pnpm install --node-linker=hoisted`，否则 `npm install`，再调用 `vsce package`。
- `.gitignore` 忽略 `package-lock.json` / `yarn.lock` / `pnpm-lock.yaml`，避免把某台机器的包管理器选择提交进仓库。
- `.vscodeignore` 同样忽略这些锁文件，避免进入 VSIX。

### 验证方式
- 在已有 pnpm `node_modules` 的工作区执行 `python3 scripts/export_vscode_extension.py`。
- 确认生成 `dist/sinitek-cli-tools-<version>.vsix`，且 ZIP 中包含 `extension/dist/extension.js` 与 `extension/node_modules/marked/package.json`。

### 关联资料
- `scripts/export_vscode_extension.py`
- `.vscodeignore`
- `scripts/publish_vscode_extension.py`
- `.vscodeignore`
- `.ch/docs/runbooks/local-development.md`

## npm 布局中的自引用符号链接也会让 VSIX 导出误报缺依赖

- 症状：`npm run build` 成功，随后导出报 `ELSPROBLEMS`，同时出现多个已安装依赖 `missing` 和 `extraneous: node_modules@ .../node_modules/node_modules`。
- 先确认嵌套的 `node_modules/node_modules` 是否是指回外层 `node_modules` 的符号链接；这与 pnpm 布局不同。导出脚本会在调用 vsce 前只移除这一确认自引用的链接，不删除目录或重装依赖。
- 最小验证：对照执行 `npm list --production --parseable --depth=99999 --loglevel=error`；如果仍失败，查看剩余 npm 报错，不要跳过生产依赖收集。

## 不能在 pnpm 的 node_modules 上执行 npm install

- 状态：已规避
- 首次发现：2026-09-19
- 适用范围：`run_dev.py`、本机开发依赖安装、pnpm 与 npm 混用、无法访问 GitHub 的网络

### 现象
- 开发启动脚本卡在 `npm install`，或最终报 `ETIMEDOUT`。
- npm 日志出现 `http fetch GET https://github.com/markedjs/marked/tarball/v14.1.1 attempt N failed with ETIMEDOUT`。
- 另一台同样能访问内网 npm 源的 Mac 可以正常启动。

### 触发条件
- 本机已经用 `pnpm install` 生成了 `node_modules/.pnpm` 或未跟踪的 `pnpm-lock.yaml`。
- 旧版开发启动脚本无条件执行 `npm install`。
- 当前网络访问不到 GitHub。

### 根因
- pnpm 用符号链接组织 `node_modules`。npm 会把这些链接包当成本地包，继续安装它们的 `devDependencies`。
- `marked` 的开发依赖 `@markedjs/testutils@14.1.1-0` 依赖 `marked-repo` GitHub tarball，npm 因此离开内网 registry 去请求 GitHub 并超时。
- 官方开发路径是 `npm install`；另一台机器如果从一开始就用 npm，不会触发这条链路。

### 长期规避
- `run_dev.py` 提供开发、导出与发布共用的 Python 依赖安装策略：已有 pnpm 布局且本机有 pnpm 时用 pnpm，否则用 npm；缺少 pnpm 时删除不兼容的 `node_modules` 再 `npm install`，绝不在 pnpm 树上直接 `npm install`。
- 锁文件不入库，换机器时不会被另一台电脑的 pnpm/npm 选择带偏。

### 验证方式
- 在已有 pnpm `node_modules` 的工作区执行 `python3 run_dev.py`（Windows 用 `python run_dev.py`），确认走 `pnpm install` 且能完成 `npm run build`。
- 确认脚本不再请求 `https://github.com/markedjs/marked/tarball/v14.1.1`。

### 关联资料
- `run_dev.py`
- `.ch/docs/runbooks/local-development.md`


## Grok 会把 [final_answer] 草稿写进 Codex reasoning summary

- 状态：已规避
- 首次发现：2026-09-19
- 适用范围：Codex app-server、Grok 等兼容网关模型、thinking 气泡

### 现象
- 思考气泡突然被截断，并出现 `[final_answer]` 后跟一份不完整的中文结论，例如 `Ah! This is likely the root cause:` 后面直接拼上最终答复草稿。

### 触发条件与根因
- Codex 对 Grok 只转发 reasoning **summary**（`item/reasoning/summaryTextDelta`），完整 CoT 在 encrypted_content 里不可读。
- Grok/kedaya 的 reasoning summary 有时在约 200 字后追加 `...`。这是上游 SSE 自己结束，`summary=auto` 和 `summary=detailed` 都会出现；插件不按模型名或 200 字再裁一次，也无法从 `encrypted_content` 补回。随后模型还可能把 `[final_answer]` 草稿写进同一条 reasoning，而不是 `agent_message`。
- 插件若只消费 `item.completed`，会把这段截断摘要原样显示；若把 reasoning 当普通 assistant delta，还会污染最终答复气泡。

### 长期规避
- 实时消费 `summaryTextDelta` / `textDelta` / `summaryPartAdded`，按 item 拼接 thinking。
- `thread/start` 与 `thread/resume` 对所有模型设置 `model_reasoning_summary=detailed`，不按模型名分支。
- `sanitizeCodexReasoningContent` 截掉 `[final_answer]` 及其后草稿；完成快照不得覆盖更长的已流式思考。
- thinking delta 不计入 final-answer 观察器。

### 验证方式
- `npm run build`
- `node --test dist/test/core/codexReasoningContent.test.js dist/test/interactive/codexAppServerProtocol.test.js dist/test/interactive/codexRunnerRuntime.test.js dist/test/interactive/codexRunnerLifecycle.test.js`



## Grok todo 输入补丁与成功计划快照的区别

- 状态：已规避
- 首次确认：2026-10-18，Grok Build 1.0.62 ACP
- 触发：`todo_write` 默认 merge，只传 `{id,status}`；工具通用标题为 `Updating plan`、kind 为 `think`。仅解析标题或把 rawInput.todos 当完整列表，会漏工具身份、丢失正文与其他条目；在开始时应用输入还可能显示失败操作。
- 规避：实时使用标准 `session/update` 的 `plan.entries` 完整快照，成功工具结果优先 `rawOutput.TodosUpdated.todos`，身份优先 `_meta["x.ai/tool"].name`。完整结果缺失时仅按当前回合内已知 ID 合并；失败/取消保留错误，成功派生计划与 native plan 去重，清空后拒绝旧终态回退。
- 排查顺序：在目标会话 `updates.jsonl` 中确认是否有 plan，再按 toolCallId 核对 todo 开始/终态；没有工具调用时检查任务复杂度和 prompt 引导。`plan.json` 用于只读核验，插件运行时不轮询。不能把后台 `list_tasks` 作为 todo 查询接口。
- 验证：隔离真实 Grok + 本地 API 同回合创建两项、ID-only 更新、全完成、非法状态与清空，四次成功各一次完整回调，失败零计划。Grok 会在回合结束时自动完成仍为 in_progress 的任务，应在同回合观察中间状态。
- 事实来源：`.ch/docs/runbooks/grok-model-config.md#任务列表来源与排查`、`src/test/interactive/grokToolCallStream.test.ts`、`src/test/interactive/grokRunner.test.ts`。

## Grok 思考片段不要按行补换行

- 状态：已规避
- 首次发现：2026-10-17
- 适用范围：Grok Build ACP、`agent_thought_chunk`、thinking 气泡

### 现象
- 思考气泡每二十多个字符就换行，例如会话存档里的 `Closeout is permitted.\n The acceptance batch\n is empty, so reviewEventId`。
- 助手正文没有这个问题。

### 根因
- `agent_thought_chunk` 是句子片段，后一段常以空格开头。
- 旧路径把每个思考 trace 都 `appendAssistantChunk(content + "\\n")`。
- 气泡 Markdown 使用 `breaks: true`，单个换行会渲染成 `<br>`。

### 规避
- Grok 思考片段直接拼进 thinking 气泡，不追加换行。
- 展示已保存内容时，`joinGrokThinkingSoftBreaks` 合并软换行，保留空行段落和列表行。
- 此函数通过 `toString()` 注入 Webview，依赖必须留在函数内部；模块级正则常量不会随函数注入，会触发 `LIST_OR_HEADING_LINE is not defined` 并中断整页 `renderMessages`。回归测试需执行序列化函数和生成后的 Webview 运行时，不能只调用模块导出函数。
- 此次作用域修复仅恢复既有展示契约，不新增功能、权限或流程，因此无需修改 `FEATURE_INVENTORY.md` 或 ontology。

### 验证方式
- `npm run build`
- `node --test dist/test/interactive/grokThinkingText.test.js dist/test/webview/clipagescriptruntimecoverage.test.js`
- 本机 Chromium 冒烟：生成完整 Webview HTML，加载多行 Grok thinking、追加助手消息并两次切换“仅看结果”；确认软换行合并、标题与列表保留，且没有浏览器错误或 `webviewError`。


## Grok 要走 yolo，不能把终端能力声明给宿主

- 状态：已规避
- 首次发现：2026-10-16
- 适用范围：Grok Build ACP、`GrokInteractiveRunner`

### 现象
- 插件里让 Grok 查天气或执行命令时，工具结果是 `Method not found: terminal/create`，或 `failed to deserialize response`。
- 直接在终端运行 grok 可以执行同一条 curl。

### 触发条件与根因
- Grok 的 yolo 对应 OpenCode 的 `--auto`：命令行是 `--always-approve`（别名 `--yolo`），会话还要 `_meta.yoloMode: true`。只加命令行参数不够。
- `initialize` 如果声明 `clientCapabilities.terminal: true`，grok 1.0.60 不自己跑命令，而是向客户端发 `terminal/create`。宿主不实现或返回形状不对时，curl 不会执行。

### 长期规避
- `session/new` 和 `session/load` 带 `_meta.yoloMode: true`。
- `terminal`、`fs.readTextFile`、`fs.writeTextFile` 都设为 false，让 yolo 会话使用 grok 自己的终端和文件工具。

### 验证方式
- `npm run build`
- `node --test dist/test/interactive/grokAppServerProtocol.test.js dist/test/interactive/grokRunner.test.js`
- 本机 `grok --no-auto-update agent --always-approve stdio`，`terminal: false` 且 `yoloMode: true` 时，curl Open-Meteo 能返回上海气温。

## Grok ACP initialize 必须带 clientInfo.version，密钥在 config.toml 的 api_key

- 状态：已规避
- 首次发现：2026-10-16
- 适用范围：Grok Build `grok agent stdio`、`~/.grok/config.toml`

### 现象
- 选择 grok 后任务马上失败，日志是 `Invalid params`，执行时间接近 00:00。
- 配置页能看到模型和接口地址，但看不到密钥写在哪里。

### 触发条件与根因
- grok 1.0.60 的 `initialize.clientInfo.version` 是必填。只有 `name` 时返回 JSON-RPC `-32602`，data 为 missing field `version`。
- 自定义模型的 URL、模型和密钥都在 `[model.<id>]`：`base_url`、`model`、`api_key`。`env_key` 只是环境变量名，不是密钥。
- Codex 的同一模型把 URL 放在 `model_providers.*.base_url`，密钥放在 `~/.codex/auth.json` 的 `OPENAI_API_KEY`，不在 `config.toml`。不知道密钥时 Grok 的 `api_key` 留空，不能从 auth.json 抄。

### 长期规避
- `buildGrokInitializeParams` 始终写入非空 `clientInfo.version`。
- 可视化编辑器在接口地址后提供 API Key，映射 `[model.<id>].api_key`，空字符串也保留。
- 默认模型的 `api_key` 或可用 `env_key` 非空时，不调用 `authenticate`。否则只从当次 `authMethods` 里选。密钥不进入 RPC。

### 验证方式
- `npm run build`
- `node --test dist/test/interactive/grokAppServerProtocol.test.js dist/test/interactive/grokRunner.test.js dist/test/config/grokConfigMapping.test.js dist/test/config/grokConfigPage.test.js`
- 本机 `grok --no-auto-update agent --always-approve stdio` 的 `initialize` 不再返回 `missing field version`。



## Grok 自定义模型密钥不能走 grok.com 认证

- 状态：已规避
- 首次发现：2026-10-16
- 适用范围：Grok Build `grok agent stdio`、`[model.<id>].api_key`

### 现象
- 终端直接运行 grok 正常，插件选择 grok 后任务失败。
- 日志是 `error sending request for url (https://auth.x.ai/.well-known/openid-configuration)`。

### 触发条件与根因
- 自定义模型的密钥在 `config.toml` 的 `api_key`，不是进程环境变量 `XAI_API_KEY`。
- grok 1.0.60 仍会广告 `grok.com`。插件只看到没有 `XAI_API_KEY` 时会调用 `authenticate`，`methodId` 为 `grok.com`，从而去拉 `auth.x.ai` 的 OpenID 配置。
- 官方 ACP 生命周期是 `initialize` 后直接 `session/new`。模型请求按 per-model `api_key` / `env_key` 取密钥，不需要这次账号认证。

### 长期规避
- 当前默认模型的 `api_key` 非空，或 `env_key` 指向的环境变量非空时，跳过 `authenticate`。
- 没有这份密钥时仍按 `xai.api_key`、`cached_token`、`grok.com` 的原顺序认证。密钥不写入 JSON-RPC。

### 验证方式
- `npm run build`
- `node --test dist/test/interactive/grokRunner.test.js dist/test/interactive/grokAppServerProtocol.test.js dist/test/config/grokConfigMapping.test.js`
- 本机用同一 ACP 命令直接 `session/new` 和 `session/prompt`，`stopReason` 为 `end_turn`，正文来自 `agent_message_chunk.content.text`。



## Grok 回合结束和续聊不能使用 local_ 会话号

- 状态：已规避
- 首次发现：2026-10-16
- 适用范围：Grok Build ACP、`GrokInteractiveRunner`

### 现象
- Grok 已经写出正文，任务仍不结束，或结束后不能在同一会话继续。

### 触发条件与根因
- 普通对话要求显式 `[final_answer]`。Grok 的 `end_turn` 没有像 Claude 的成功结果那样被记为完成。
- `local_` 是插件临时会话号。把它传给 `session/load` 会得到 `Path not found`，冷启动时每次都新建会话。
- grok 1.0.60 的 `session/load` 成功时不回顶层 `sessionId`，id 在 `_meta.sessionId`。只读顶层字段会把成功续接当成请求失败。

### 长期规避
- 有 assistant 正文且 `stopReason` 为 `end_turn`、`end`、`stop` 或空时记为正常完成。`cancelled` 和 `refusal` 除外。
- 只把非 `local_` 的 ACP session id 交给 `session/load`。新建会话后用该 id 接管原 `local_` 会话。进程还在时，后续 prompt 复用同一个 runner。
- `session/load` 的会话 id 依次读取顶层 `sessionId`、`session.sessionId`、`_meta.sessionId`、`_meta["x.ai/sessionDetail"].sessionId`。

### 验证方式
- `npm run build`
- `node --test dist/test/interactive/grokRunner.test.js dist/test/interactive/grokAppServerProtocol.test.js dist/test/extensionHost/grokCliHostWire.test.js`

## Grok Loop+ 续接必须保留原工作目录

- 同一原生会话在不同 cwd 下可能无法 `session/load`。先核对同一子任务两轮的原生会话和实际执行目录；不要把新会话当成旧会话续接成功。
- Loop+ 在同一子任务跨轮续跑或跨子任务复用会话时沿用已保存的 Grok 执行根。缺少根信息的旧会话，仅当能核实唯一旧临时根时才沿原 cwd 恢复，否则用明确标注的新会话继续，不删除 Grok 历史。已有根信息的严格续接失败不降级新会话。

## Windows 不能把 ~/.codex 当作真实路径

- 状态：已规避，需随 CLI 安装路径 / CODEX_HOME 变化复核
- 首次发现：2026-09-15
- 适用范围：Windows 宿主、`src/shared/userHomePaths.ts`、`src/cli/commandResolution.ts`、`src/config/configPaths.ts`、Codex / Claude / OpenCode 用户级目录

### 现象
- 插件在 Windows 上找不到 CLI、读不到 `%USERPROFILE%\.codex` 配置，或把 `~/.codex/xxxxx` 当成字面量相对路径导致 ENOENT。

### 触发条件与根因
- Node `fs` 和 Windows 都不会展开 `~`。文档习惯写法 `~/.codex` 若直接进入 spawn / 读写，会变成当前工作目录下的 `~` 文件夹。
- 官方 Windows Codex 安装目录是 `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin`，只搜 npm 全局 bin 会漏检。
- Windows 上配置文件被占用等情况可能导致 `fs.rename` 失败。旧版先删目标再重试，重试失败会使 `config.toml` 或 `auth.json` 缺失。

### 长期规避
- 所有用户级路径先经 `expandHomePath` / `resolveCodexHomeDir` 再进入文件系统。
- Windows 命令解析必须包含官方 Codex bin 与 npm 全局目录。
- 插件管理的各 CLI 运行配置统一用 `src/shared/atomicWrite.ts`：所有平台只用同目录临时文件进行 `rename` 替换。失败时返回原错误、只清理临时文件，不删除或截断目标；解决占用或权限问题后再重试。不要直接用 `writeFile` 截断原件、使用固定临时文件名或把原件先移走再写入。
- 不要把 `CODEX_HOME=~/.codex` 原样写入 Windows 用户环境变量。

### 验证方式
- `npm run build`
- `node --test dist/test/shared/userHomePaths.test.js dist/test/shared/atomicWrite.test.js dist/test/cli/commandResolution.test.js dist/test/config/configPaths.test.js dist/test/config/officialSkillService.test.js dist/test/extensionHost/promptRuntimeCoreCoverage.test.js`

### 关联资料
- `.ch/docs/references/cli-runtime-reference.md`
- `.ch/docs/exec-plans/completed/2026-09/2026-09-15-bugfix-windows-home-path-compatibility.md`

## Windows `spawn codex ENOENT` 可用工具设置自动修复

- 状态：已规避，需随 Codex 安装目录变化复核
- 首次发现：2026-09-23
- 适用范围：Windows 宿主、`src/cli/cliCommandRepair.ts`、工具设置“自动修复”Tab

### 现象
- 终端里 `codex` 正常，插件任务立刻失败，错误是 `spawn codex ENOENT`，耗时 `00:00`。

### 触发条件与根因
- 扩展宿主继承 VS Code 启动时的 PATH，不读取 PowerShell profile，也不吃 `terminal.integrated.env.windows`。
- macOS 解析失败会退回登录 shell；Windows 解析失败直接抛 `spawn <command> ENOENT`。
- 命令若只存在于注册表里更新后的用户 PATH、`.bun\bin`、fnm 或其他非默认目录，进程环境和固定安装目录都找不到它。

### 长期规避
- 插件初始化会对找不到的 Codex/Claude/OpenCode 裸命令自动执行一次修复，启动该 CLI 的任务会等待这次修复；已写成绝对路径的命令不会被初始化改写。工具设置“自动修复”仍列出没修好的项，一键修复读取 Windows 用户和系统 PATH，跳过 `WindowsApps` 空桩，并把绝对路径写入 `sinitek-cli-tools.commands.<cli>`。
- 只存在于 WSL 或 shell profile 的命令不能自动修复；需要安装 Windows CLI 或手填绝对路径。
- 任务执行遇到同类启动 ENOENT 会再次自动修复，成功后保留旧历史、在原任务 Tab 用新会话重发原请求一次；该次执行关闭普通 hidden retry。命令本身可解析时不能把无效 cwd 的 ENOENT 当成修复成功；找不到命令、写设置失败、第二次失败或用户停止都不继续重试。

### 验证方式
- `npm run build`
- `node --test dist/test/cli/cliCommandRepair.test.js dist/test/webview/cliPageStaticRenderCoverage.test.js dist/test/webview/clipagescriptruntimecoverage.test.js`

### 关联资料
- `.ch/docs/references/cli-runtime-reference.md`
- `.ch/docs/product-specs/FEATURE_INVENTORY.md`

## Windows Loop 子任务不要对顶层文件做 symlink

- 状态：已规避，需随 Loop 隔离根 / 临时目录清理变化复核
- 首次发现：2026-09-20
- 适用范围：Windows 宿主、`src/loopSubtaskExecutionRoot.ts`、`src/shared/fsCleanup.ts`、`src/cli/opencoderuntimeconfig.ts`

### 现象
- Loop 子任务在 Windows 上启动即失败，错误为 `EPERM` / `A required privilege is not held by the client`。
- 子任务实际已经跑完，但插件仍报错，或 `%TEMP%\sinitek-loop-subtask-*`、`sinitek-opencode-*` 残留。

### 触发条件与根因
- Windows 创建文件符号链接默认需要 Developer Mode 或管理员权限；真实项目根目录几乎都有 `package.json` / `README.md`。
- 目录 junction 不需要该权限；文件 hardlink 在同卷 NTFS 上也不需要。
- `os.tmpdir()` 常在 `C:`，工作区在 `D:` 时 hardlink 会 `EXDEV`。
- Windows 不能删除仍被进程或杀毒软件占用的目录，`rmSync` 默认会把成功任务打成失败。

### 长期规避
- 目录用 junction，顶层文件优先 `fs.linkSync`；跨盘把临时根放到工作区 `.sinitek-loop-tmp`。
- 链接失败再回退文件 symlink，仍失败则返回可读错误。
- Loop 临时根必须先按登记身份撤销链接，再非递归删除空目录；不得调用通用的递归 `removePathBestEffort`。Windows junction 使用非递归 `rmdirSync`，文件硬链接和其他符号链接使用 `unlinkSync`。未知内容或身份变化保留现场并记录 `loop-subtask-execution-root-cleanup-skipped`。OpenCode overlay 仍使用原有 best-effort 清理；占用中的路径不得抛出到任务结果。
- 不假设所有 Node/Electron 版本的递归删除都会把 junction 当成不可遍历链接。清理测试必须在销毁源夹具之前断言真实源目录、文件内容和本轮修改仍存在，并覆盖根替换、链接替换、并发根和启动中途失败。
- 旧版遗留临时根可能仍含指向真实项目的 junction，不要直接递归删除 `.sinitek-loop-tmp`。本次修复不自动迁移或清扫旧残留，也不提供文件恢复功能。

### 验证方式
- `npm run build`
- `node --test dist/test/loop/loopSubtaskExecutionRoot.test.js dist/test/shared/fsCleanup.test.js dist/test/cli/opencoderuntimeconfig.test.js dist/test/cli/commandResolution.test.js`

### 关联资料
- `.ch/docs/exec-plans/completed/2026-09/2026-09-20-bugfix-windows-loop-cli-compat.md`
- `.ch/docs/product-specs/FEATURE_INVENTORY.md`

## macOS 通知命令成功不等于实际展示

- 状态：有效
- 适用范围：`src/macosDesktopNotifications.ts`、人工交互后台系统提醒

### 现象与根因

- 裸 `osascript` 的 `display notification` 可返回 0，但 `usernoted` 拒绝缺少有效应用地址的 `com.apple.ScriptEditor2`；具有 bundle ID 的旧版 AppleScript 通知也可能被拒绝。
- 临时目录中的助手即使执行 `lsregister -f` 仍可能报 `LSApplicationRecord failed to find`。使用扩展 `globalStorage` 中的固定应用路径、bundle ID 和注册流程，不拿临时构建目录当正式应用位置。
- 授权被拒绝时不会每次重新弹授权窗口。本机实测 `UNNotificationSettings.authorizationStatus=1`，必须由用户在系统设置里手动允许；允许后为 2。不直接修改通知数据库或绕过勿扰模式。
- JXA 的异步 completion handler 不应调用 Foundation / AppKit 桥接方法，实测会触发 `nextEventMatchingMask should only be called from the Main Thread`。回调只保存结果，在主线程 run loop 处理桥接对象。
- JXA 的 JavaScript `null` 会被桥接为 `NSNull`；作为通知触发器会导致系统 XPC 解码拒绝，客户端报 `NSCocoaErrorDomain 4097`。Objective-C nil 使用 `$()`，不能用 `null` 替代。

### 长期规避

- 使用系统工具生成并签名 JXA 后台应用，通过现代 `UNUserNotificationCenter` 发送静默通知；显示名和标题均为“携宁 CLI 提醒”，bundle ID 保持 `com.sinitek.cli-tools.notifications`。Windows 通知发送者仍使用编辑器已注册的身份。
- 授权和投递通过独立临时 JSON 文件回报，不能把 `open` 退出码当成通知成功。脚本共用 60 秒 deadline，启动命令 65 秒超时，通知等待不占用窗口提醒状态队列。
- 验收分成三层：API 授权、系统接受投递、用户确认实际展示。`submitted` 仅证明系统接收；勿扰模式、显示策略、通知中心与横幅仍需区分。
- 通知未允许时，打开苹果菜单 → 系统设置 → 通知 → 携宁 CLI 提醒，开启“允许通知”，选择横幅或提醒。旧测试助手可能暂显示为“AI 助手提醒”，以同一 bundle ID 的当前应用为准；不为改名更换 bundle ID 或重置用户权限。

### 验证方式

- `npm run build`
- `node --test dist/test/core/macosDesktopNotifications.test.js dist/test/core/humanInteractionAttention.test.js`
- 用正式助手调用 `--diagnose` 只查询授权，不发送通知：

```sh
notification_app="<扩展 globalStorage>/desktop-attention/macos-v5/携宁 CLI 提醒.app"
result_directory="$(mktemp -d)"
open -g -W -n "$notification_app" --args --diagnose "携宁 CLI 提醒" "固定测试文案" "$result_directory/status"
cat "$result_directory/status"
rm -r "$result_directory"
```

- 只查询本助手相关系统日志，不导出无关通知或用户内容：

```sh
/usr/bin/log show --last 2m --style compact --predicate 'process == "usernoted" AND eventMessage CONTAINS[c] "com.sinitek.cli-tools.notifications"'
```

- 2026-11-04 Mac 本机实测：授权后 API 回报 `submitted`，用户重试后确认看到了“携宁 CLI 提醒”；Windows 真机结果见下节，Linux 仍需真机验收，命令 mock 不代表系统展示通过。

### 授权入口与拒绝恢复

- 本机 Mac 启动扩展且至少一类系统通知开启时自动请求未决定权限。系统拒绝是持久决定，后续只读取状态，不反复申请，不自动打开系统设置。
- 工具设置 → 通知设置：任务完成通知、人机交互通知两个开关默认开启，复用既有应用级 VS Code 配置，全局保存且立即生效，关闭不会关闭窗口图标提醒或撤销系统授权。Mac 未决定时点击“授权通知”直接弹系统授权；拒绝或已授权时点击“打开系统通知设置”，手动选择“携宁 CLI 提醒”，处理后点击“刷新状态”。刷新只查询，不发送测试通知。远程宿主不执行本机操作。
- `--authorize` 是只授权、不投递模式；`--diagnose` 只查询。二者与通知发送复用助手和串行队列，不能为重弹授权而换 bundle ID、删除系统权限或伪装成新的应用。
- 修改嵌入助手脚本必须升级缓存目录，否则已有 `main.scpt` 会被直接复用；本次从 `macos-v4` 升级到 `macos-v5`，保留 bundle ID，不删除旧目录或重置既有授权。
- Webview 的全局 `button { display: inline-flex }` 会覆盖浏览器的 `[hidden]` 默认样式；平台专属授权按钮必须显式提供 `#authorizeNotifications[hidden] { display: none }`，并用 Linux 浏览器场景验证实际不可见，不能只断言 DOM 的 `hidden` 属性。Windows 的同一按钮用于打开系统通知设置，应保持可见。

## Windows 已允许通知并投递成功仍不显示横幅

### 现象与根因

- 系统通知和当前编辑器的“显示通知横幅”均已开启，`ToastNotifier.Setting` 返回 `Enabled`，通知历史存在记录、系统日志显示已送达，但屏幕没有横幅。
- 2026-11-05 本机确认是 Windows 免打扰抑制了展示。用户处理免打扰后，再次通过现有 Windows transport 发送通知，用户确认看到了横幅；无需将 VS Code 切到后台。

### 排查与长期规避

- 在“工具设置 → 通知设置”读取实际编辑器通知状态，打开“设置 → 系统 → 通知”，检查编辑器通知、通知横幅、免打扰及自动启用条件。`Enabled` 只代表允许通知，不能据此宣称横幅可见；系统接收和用户可见应分别验收。
- Windows 经典桌面通知没有 macOS 式的允许/拒绝授权框。首次启用任一通知时自动打开系统通知设置，成功后记录扩展全局状态；之后可手动打开，刷新只查询。查询失败也保留设置入口。
- 系统通知前后台均派发，任务栏闪烁仅在后台触发。不为显示横幅而绕过免打扰、修改用户系统开关或更换已注册的编辑器身份。

### 验证边界

- 真实 Extension Development Host 已验证 `ms-settings:notifications` 打开、首次引导持久化、原生状态查询及通知调用无报错；用户另行确认关闭免打扰后实际看到了横幅。
- 浏览器验证覆盖 Windows 关闭/查询失败状态、窄面板、Mac 首次授权和 Linux 隐藏授权按钮；这些验证不能替代 Windows 原生展示确认。
- 完整验收记录：[Windows 通知状态与首次设置引导](../exec-plans/completed/2026-11/2026-11-05-feature-windows-notification-settings.md)。

## DSH 关闭后恢复不能按 Tab ID 选择隔离目录

### 现象
- DSH 会话在当前 Tab 内可以继续执行，关闭或释放后从历史会话、新 Tab 或 Loop+ 复用时出现 `Invalid params: session is not resumable`。
- 普通 Vibe 正常、只有 Loop+ 子模型验收修复失败时，即使 session ID 和 HOME 相同，也可能报 `Invalid params: session cwd does not match`。

### 根因
- ACP 会话持久化在 `<DSH_HOME>/sessions/<project>/<session-id>/`；如果启动时用 Tab ID 作为 `DSH_HOME`，历史会话换 Tab 后会落到新的空目录。`session/close` 本身会刷盘并释放会话，不等于永久删除恢复资格。
- DSH `0.2.1-rc.2` 恢复还检查 canonical cwd。Loop+ 每轮随机执行根不同且前轮已清理，与 Vibe 保持工作区 cwd 的行为不同；仅稳定 HOME 不足以保证续接。

### 长期规避
- 新会话先按 Tab ID 建立临时隔离目录，成功拿到 ACP session ID 后写入绑定标记；后续按 ACP ID 查找原目录。修复前没有标记的目录只在固定的 DSH 会话日志层级做兼容扫描，不读取正文、不跟随符号链接，不为未知 ID 借用目录。
- Loop+ DSH 实际使用会话 HOME 下稳定的真实执行根，Windows 跨盘则放真实工作区同卷临时父目录；每轮重新链接工作区、按身份清理链接并保留空 cwd。不得通过不隔离项目规则、递归清空目录或静默新建会话来绕过恢复错误。旧随机 cwd 会话明确要求新建不复用的子任务，未知文件保留现场。

### 验证方式
- `npm run build`
- `node --test dist/test/extensionHost/dshInteractiveHostWire.test.js dist/test/extensionHost/dshPluginLiveBoundary.test.js`
- 使用本机 `dsh` 启动 `session/new`，释放进程后删除绑定标记，再用新 Runner 严格 `session/resume`；不发送模型 prompt。
- `SINITEK_DSH_LOOP_LIVE=1 node --test dist/test/extensionHost/dshLoopSessionResumeLive.test.js` 显式调用本机真实 DSH，检查 cwd 对照和失败验收后的上下文、文件修复；前置条件与清理范围见 `.ch/docs/runbooks/local-development.md`。


## 空闲面板自动应用旧配置会抢回其他窗口的切换

- 状态：已规避
- 首次发现：2026-10-30
- 适用范围：七个 CLI、共享原生配置文件、AI 面板和配置中心、多 VS Code 窗口
- 现象：另一个窗口激活不同档案后，原生配置很快又恢复旧档案，表现为配置被锁死；底层写文件本身正常。
- 根因：面板被动刷新发现宿主激活 ID 与旧 `selectedConfigId` 不同，自动发送 `applyConfig`，多个窗口相互覆盖；重试节流不能解决所有权问题。
- 规避：首次迁移仅识别已经匹配原生文件的档案；之后以共享提交记录为唯一选择来源，五秒心跳只跟随，不创建原生文件或回写旧档案。每次手动发送与排队出队携带所见档案及版本，执行准备在跨进程锁内复核，过期就刷新并拒绝，不抢回旧选择或静默改用新选择。同版本执行租约覆盖完整请求，期间拒绝切换/修改当前档案；旧子任务和后台定时任务不恢复旧绑定。Tab 不匹配时保留当前选择，只有用户明确选择恢复原配置才允许切换。
- 任务失败排查：配置等待、读取、写入或校验失败立即阻止执行并显示错误，不再记录旧的警告后继续行为。检查当前档案、原生文件权限及外部写入竞争；失败不提交激活成功，不记录未成功应用的会话档案。常驻进程复用还必须检查配置指纹，不能只检查档案 ID。
- 边界：不使用长期配置锁，不保证多个进程同时启动的读写原子性，也不迁移已启动的 CLI 进程；所有旧版本扩展窗口需重载，否则仍可能回写。
- 验证：`npm run build`；配置服务、应用队列、`promptSessionHealth` 和面板运行时相关单测；用临时 HOME 重放显式切换及任务启动，禁止改写用户真实凭据。

## 配置切换下拉显示不能先于宿主提交完成

- 状态：已规避，需随配置提交 / 发送链路变化复核
- 首次发现：2026-08-28
- 适用范围：AI 对话面板配置档案下拉、`src/extension.ts`、`src/sessionMessageHandlers.ts`、`src/sessionMessageActions.ts`、`src/webview/viewContentScript/*`

### 现象
- 用户在 AI 对话里切换配置后，下拉选项已经显示为新配置，但紧接着发送 prompt 时，实际运行偶发仍使用旧配置。
- 如果切换失败，界面还可能短暂保持新选择，直到后续状态刷新才回到真实 active config。

### 触发条件与根因
- Webview 先乐观更新 `selectedConfigId`，而宿主侧 `applyConfig` 是异步提交，`activeConfigIdByCli` 只有在提交成功后才会写回。
- 早期发送路径或队列出队会直接读取 active config / heartbeat 快照，导致“下拉已切过去、实际还没切”的窗口被命中。
- 快速连续切换时，晚到的旧请求如果没有被显式标记为 superseded，可能把新选择覆盖回旧提交结果。
- 配置下拉保留用户刚选的 ID，但 `applyState` 无条件接收其他配置的非空模型快照时，会出现“刚切换正常、后台刷新后模型串配置”；只防御空列表无法阻止这种覆盖。

### 长期规避
- 配置切换必须先进入待生效态，只有宿主完成提交并回写 active config 后，才允许新的 prompt 发送或队列出队。
- 同一 CLI 的配置应用采用 latest-selection-wins；被新选择覆盖的旧请求必须返回 `superseded`，不得提交过期 active config。
- 配置应用失败后要把 Webview 回滚到当前真实 active config，并保留用户输入，不要伪装成已切换成功。
- 成功或失败回包都要按 `cli + configId` 清理对应 pending 状态；不能只在当前 CLI 匹配时清理，否则用户切到其他 CLI 后再回来会被旧 pending 卡住。
- 任何读取 `activeConfigIdByCli` 的发送、队列和模型解析逻辑，都应优先判断是否仍存在 pending 配置应用。
- Webview 合并状态时，待提交显式切换期间，模型候选、选中值、主/子模型、OpenCode variants 和思考选项必须统一校验快照的 `activeConfigId` 与 `selectedConfigId`；不匹配时跳过这些字段，其他面板状态仍正常刷新。提交结束后接受宿主激活身份及对应模型，不自动回写旧选择。匹配的空列表、无配置状态和失败回滚不得被过滤。

### 验证方式
- 执行 `npm run build`。
- 执行 `node --test dist/test/config/configApplyQueue.test.js dist/test/session/sessionMessageActions.test.js dist/test/session/sessionMessageHandlersCoreCoverage.test.js dist/test/webview/clipagescriptruntimecoverage.test.js`。
- 手动复现：快速切到新配置后立刻发送 prompt，确认下拉先显示待生效项、发送被暂缓，提交完成后才真正运行；失败时回滚到旧 active config。

### 关联资料
- `src/config/configApplyQueue.ts`
- `src/extension.ts`
- `src/extensionHost/modelSettings.ts`
- `src/sessionMessageActions.ts`
- `src/sessionMessageHandlers.ts`
- `src/webview/viewContentScript/modelAndPanelState.ts`
- `src/webview/viewContentScript/runStreamAndQueue.ts`
- `src/webview/viewContentScript/taskListAndUi.ts`
- `src/webview/viewContentScript/windowMessageDispatch.ts`
- `.ch/docs/product-specs/FEATURE_INVENTORY.md`

## OpenCode 模型选择消息必须绑定配置 ID

- 状态：已规避，需随 OpenCode 模型选择或配置心跳链路变化复核
- 首次发现：2026-08-25
- 适用范围：AI 对话面板 OpenCode 主/子模型选择、Webview 消息、配置心跳与 `src/sessionMessageHandlers.ts`

### 现象
- 用户在 AI 对话面板切换 OpenCode 模型后，选择偶发失败，面板刷新后又显示配置默认模型。

### 触发条件与根因
- Webview 原先只发送模型引用，不携带用户当前选择的配置 ID。
- 扩展端异步处理消息时重新读取 active config；配置切换或心跳刷新竞争会让同一个模型选择被校验/写入另一个配置，随后状态回显为默认模型。

### 长期规避
- OpenCode 主/子模型选择消息必须携带 `state.selectedConfigId`，扩展端优先使用消息中的配置 ID；仅对旧消息回退到 active config。
- Webview 必须按配置 ID、模型角色和有效模型引用暂存未确认选择；同一配置的旧状态快照在尚未回显该引用前不得覆盖本地选择。选择配置默认值时暂存其有效默认引用，而不是已清除的 `null` 覆盖值。
- 仍须使用当前配置的 `validateOpenCodeModelOverride` 校验 exact provider/model 引用，不把模型名写入全局或通用 Codex 选择存储。

### 验证方式
- 执行 `npm run build`。
- 执行 `node --test dist/test/webview/opencodedualmodelwebview.test.js dist/test/webview/openCodeThinkingWebview.test.js dist/test/session/sessionMessageActions.test.js dist/test/session/sessionMessageHandlersCoreCoverage.test.js dist/test/extensionHost/opencoderolemodelruntime.test.js`。
- 检查选择消息包含 `configId`，确认宿主显式配置 ID 优先于 active config fallback，并断言旧快照不会把刚选择的 `gpt-5.5` 覆盖为 `gpt-5.6-sol`。

### 关联资料
- `src/webview/viewContentScript/eventBindings.ts`
- `src/sessionMessageHandlers.ts`
- `src/extensionHost/modelSettings.ts`
- `src/test/session/sessionMessageActions.test.ts`
- `src/test/webview/opencodedualmodelwebview.test.ts`

## Codex app-server 残留进程会把 spawn 失败放大成 EAGAIN

- 状态：已规避，需随 Codex app-server 启动/停止策略变化复核
- 首次发现：2026-08-20
- 适用范围：`src/interactive/codexRunner.ts`、Codex app-server、Loop/Loop+ 子任务、Extension Host 停止与 reload

### 现象
- 插件长时间使用后，Codex 运行开始报 `spawn /Users/fangjiawei/.npm-global/bin/codex EAGAIN`。
- 重启电脑后恢复；只 reload 或重新发起任务不一定释放所有旧资源。
- 本机只读排查能看到多个旧 `codex app-server --listen stdio://` 进程仍挂在 VS Code 相关父进程下，其中包括临时 Loop 子任务工作目录对应的进程。

### 触发条件
- 同一 Codex runner 在边界状态下同时存在多个 app-server child，或停止/扩展停用时只记住最后一个 child。
- Codex CLI 的 Node wrapper 还会派生 vendor binary；仅杀直接子进程时，后代或同 runner 早期 child 可能残留。
- 残留进程、pipe 和文件描述符累计后，系统拒绝继续创建新进程，Node 最终把失败表现为 `EAGAIN`。

### 根因
- 早期 `CodexInteractiveRunner` 只保存单个 `activeChild`，新 run 会覆盖旧 child 引用，停止时无法遍历所有活跃 app-server。
- Codex app-server 以非独立进程组运行，`requestChildShutdown` 主要向直接 child 发信号，不能稳定清理 Node wrapper 及其 vendor 子进程树。
- `spawn` 失败路径若只触发 `error` 而没有及时收口 exit/readline，相关 promise 和句柄也可能继续悬挂。

### 长期规避
- Codex app-server child 必须以集合跟踪，`stopAndRebuild()` / `dispose()` 对所有活跃 child 发起 shutdown。
- macOS/Linux 下 Codex app-server 应使用独立 process group；关闭时先结束 stdin，再升级到 `SIGTERM` / `SIGKILL` 清理进程组。
- `EAGAIN` 要转换为可诊断的资源耗尽错误，并记录 command、pid、active child 数，不能只透传裸 `spawn ... EAGAIN`。
- 本机排查优先只读运行 `ps -axo pid,ppid,pgid,stat,etime,command | rg "codex app-server"`，确认是否有旧工作区或临时目录残留进程；不要默认要求用户重启电脑。

### 验证方式
- 执行 `npm run build`。
- 执行 `node --test dist/test/interactive/codexRunnerLifecycle.test.js dist/test/interactive/codexRunnerSubagent.test.js`。
- 本机只读验证 `codex --version` 与 `ps` 中 Codex app-server 进程列表；如仍有旧版本遗留进程，需区分历史残留和本次修复后的新进程。

### 关联资料
- `src/interactive/codexRunner.ts`
- `src/interactive/codexRunnerProcess.ts`
- `src/test/interactive/codexRunnerLifecycle.test.ts`

## Codex app-server 不能用 readline 拆 NDJSON

- 状态：已规避，需随 app-server stdout 读取实现变化复核
- 首次发现：2026-09-26
- 适用范围：`src/interactive/codexRunner.ts`、`src/interactive/codexAppServerNdjson.ts`、VS Code Extension Host

### 现象
- 提示词里只要带上从网页或文档粘贴来的行分隔符，AI 对话一发起就失败：`解析 Codex app-server 消息失败：Unterminated string in JSON`。
- 普通换行、引号和反斜杠本身可以被 `JSON.stringify` 正确转义；失败位置会落在 U+2028 第一次出现的地方。

### 触发条件
- VS Code 1.138 的 Extension Host 是 Node 24。`readline.createInterface` 会把 U+2028 LINE SEPARATOR 和 U+2029 PARAGRAPH SEPARATOR 当成换行。
- Codex app-server 把用户提示词原样放进 `item/started` 等单行 JSON 后，这些字符仍留在字符串里。readline 先把消息截断，`JSON.parse` 才报未闭合字符串。

### 根因
- `JSON.stringify` 不转义 U+2028/U+2029，而 Node 24 readline 把它们当行边界。NDJSON 的真实边界只有 LF/CRLF。

### 长期规避
- 读取 Codex app-server stdout 只能按 LF/CRLF 拆帧，不能使用 `readline`。
- 写往 stdin 的 JSON-RPC 要把 U+2028/U+2029 转义成 `\u2028` / `\u2029`。
- 多字节字符被拆到两个 chunk 时要用 `StringDecoder`，避免把行分隔符的 UTF-8 截断。

### 验证方式
- 执行 `npm run build`。
- 执行 `node --test dist/test/interactive/codexAppServerNdjson.test.js dist/test/interactive/codexRunnerLifecycle.test.js`。

### 关联资料
- `src/interactive/codexAppServerNdjson.ts`
- `src/interactive/codexRunner.ts`
- `src/test/interactive/codexAppServerNdjson.test.ts`

## LoopMainDecision 解析不能优先采用 prompt 内 fenced JSON 示例

- 状态：已规避，需随 Loop 主任务协议和 prompt 模板变化复核
- 首次发现：2026-08-11
- 适用范围：Loop 主任务 `LoopMainDecision` 解析、`src/extensionHost/promptRunRuntime.ts`、主任务 prompt 中的子任务 JSON 示例

### 现象
- Loop 主任务最后返回看似合法的 `{"status":"continue","subtasks":[...]}` JSON，但运行被置为 `needs-review`。
- UI 中断说明为 `Main task did not return a valid loop decision JSON.`，最新任务记录里 round-2 子任务仍停留在 `pending`，没有被真正派发。

### 触发条件与根因
- 外层 `LoopMainDecision` JSON 的 `subtasks[].prompt` 字符串里包含 fenced `json` 示例，例如业务规则 DSL 示例。
- 早期 `extractJsonObjectText` 优先匹配第一个 ```json fenced block```，没有判断该 fenced block 是否位于 JSON 字符串内部。
- 解析器因此拿到 prompt 内的业务规则示例对象，而不是外层 `LoopMainDecision`，`normalizeLoopMainDecision` 返回 null 后触发 `loop-main-decision-invalid`。

### 长期规避
- Loop 主任务解析应扫描候选 JSON 对象，并用 `normalizeLoopMainDecision` 选择第一个合法决策对象，不能仅凭第一个 fenced block 判定。
- 子任务 prompt 允许包含 JSON 示例、DSL 示例和 markdown code fence；这些内容不应影响外层机器协议解析。
- 真实日志排查时同时看 `loop-main-decision-invalid` 附近的 assistant content 和 `loop-tasks.json` 中 `subTasks` 状态，确认是解析失败还是模型确实没返回协议。

### 验证方式
- 运行 `npm run build`。
- 运行 `node --test dist/test/extensionHost/loopMainDecisionParsing.test.js`。
- 用包含 `subtasks[].prompt` fenced `json` 示例的外层 `LoopMainDecision` 回归样例，确认能解析出 `status=continue` 和完整子任务。

### 关联资料
- `src/extensionHost/promptRunRuntime.ts`
- `src/test/extensionHost/loopMainDecisionParsing.test.ts`

## 终态 Loop 群聊刷新不能重建已关闭主 Tab

- 状态：已规避，需随 Loop 群聊刷新和主 Tab 生命周期变化复核
- 首次发现：2026-09-25
- 适用范围：Loop 群聊面板、`src/extensionHost/promptRunRuntime.ts`、`src/panelDiagnostics.ts`

### 现象
- `needs-review` 主任务已经没有活动子任务，关闭主任务 Tab 后 Tab 仍会自动出现，并可反复发生。
- 同时存在其他 Loop 主任务或子任务时更容易被误认为是那些任务把已结束任务唤醒。

### 触发条件与根因
- Loop 群聊面板可见时每 5 秒发送 `loopGroupChatChat:refresh`。
- 刷新构建面板状态会解析主任务目标；旧实现在找不到主 Tab 时直接创建新 Tab，并绑定原 session。
- 其他任务的子任务完成只会在该任务自身仍为 `running` 时恢复它自己的主 Tab，不会把 `needs-review` 任务改回运行。

### 长期规避
- `needs-review`、`error`、`stopped`、`completed` 默认只查找现有主 Tab，不创建。
- 只有用户明确继续或恢复原始运行时，才传入 `createIfMissing: true`。
- 群聊面板渲染必须使用 `createIfMissing: false`。

### 验证方式
- 运行 `npm run build`。
- 运行 `node --test dist/test/loop/loopGroupChatCoordinator.test.js dist/test/extensionHost/loopMainDecisionParsing.test.js`。

### 关联资料
- `src/webview/loopGroupChatPanel.ts`
- `src/extensionHost/promptRunRuntime.ts`
- `src/panelDiagnostics.ts`

## 人工交互自然语言兜底不能只识别“可选：”候选项

- 状态：已规避，需随 Codex / Claude / OpenCode 澄清回复样式变化复核
- 首次发现：2026-08-08
- 适用范围：Codex / Claude / OpenCode Vibe/coding 人工交互兜底、`src/humanInteraction.ts`、Webview 表单渲染

### 现象
- 用户执行“写一首诗，你来问我一些要求帮你更精准写出我想要的诗”时，Codex 没有发结构化 `requestUserInput`，而是输出普通最终答复里的问题和选项。
- 弹窗出现后，本应展示选项的字段仍是多行 textarea。

### 触发条件与根因
- 真实 Codex 回复常用 `1. 问题` 后紧跟 `A. 选项一 / 选项二`、`B. ...` 的字母选项列表。
- 早期 parser 只识别“可选 / 选项 / 例如 / 如”这类显式提示词，丢掉了紧随问题的 `A.` / `B.` / `C.` 选项行，导致字段没有 `options` 并回退为 textarea。

### 长期规避
- 自然语言人工交互兜底必须覆盖至少两类真实样式：显式提示词候选项，以及紧随问题的字母选项列表。
- Webview 层要保留“有 `options` 且无显式 type 时默认 radio”的归一化，并用前端脚本级 smoke 验证 `createHumanInteractionInput` 实际生成 radio/checkbox 控件。
- 回归用例要使用真实诗歌提示样例，不能只覆盖人工构造的“可选：爱情、自然、人生”。

### 验证方式
- 运行 `npm run build`。
- 运行 `node --test dist/test/core/humanInteraction.test.js dist/test/extensionHost/promptInteractiveRuntime.test.js dist/test/webview/multiAgentSettingWebview.test.js`。
- 用 `buildNaturalLanguageHumanInteractionRequest` 喂入含 `A.` / `B.` / `C.` 选项的诗歌澄清文本，确认输出字段 `type=radio` 或 `checkbox` 且 `options` 非空。

### 关联资料
- `src/humanInteraction.ts`
- `src/test/core/humanInteraction.test.ts`
- `src/test/extensionHost/promptInteractiveRuntime.test.ts`
- `src/test/webview/multiAgentSettingWebview.test.ts`
- `.ch/docs/product-specs/FEATURE_INVENTORY.md`

## Codex Default mode 的 `request_user_input` 需要显式 feature flag

- 状态：已规避，需随 Codex app-server feature flag 变更复核
- 首次发现：2026-09-13
- 适用范围：Codex Vibe/coding 人工交互、`codex app-server` 启动参数、app-server `initialize` capabilities

### 现象
- 2026-09-13 本地排查中，Codex 任务需要澄清时调用 `request_user_input`，但 UI 中出现“当前环境不支持 request_user_input”。
- 对应 Codex JSONL 日志包含 `function_call request_user_input` 后跟 `request_user_input is unavailable in Default mode`，说明请求没有进入插件侧 app-server 人工交互处理链。

### 触发条件与根因
- Codex Default mode 默认未启用 `default_mode_request_user_input` feature；即使 prompt 写了 Vibe 人工交互要求，CLI 也会先在模型工具层拒绝 `request_user_input`。
- 仅有插件侧 `onRequest` 拦截不够，app-server 初始化也必须声明 experimental request 能力，否则 Codex 不会把该请求作为可处理的 host 交互发给插件。

### 长期规避
- Codex Vibe/coding 且全局 `humanInteractionEnabled=true` 时，`codexRunner` 启动 app-server 必须追加 `--enable default_mode_request_user_input`。
- 同一条件下，app-server `initialize.capabilities.experimentalApi` 必须为 `true`，并继续只在 `promptInteractiveRuntime` 可处理结构化人工交互时开启。
- Loop/Loop+ 和关闭全局人工交互开关时不启用该 Codex Default mode user-input 能力，避免非 Vibe 编排误弹窗。

### 验证方式
- 运行 `npm run build`。
- 运行 `node --test dist/test/interactive/codexRunnerRuntime.test.js dist/test/interactive/codexRunnerLifecycle.test.js dist/test/extensionHost/promptInteractiveRuntime.test.js dist/test/core/humanInteraction.test.js`。
- 断言 `requestUserInputEnabled=true` 时 app-server argv 包含 `--enable default_mode_request_user_input`，initialize capabilities 中 `experimentalApi=true`；全局人工交互关闭时该能力保持关闭。

### 关联资料
- `src/interactive/codexRunnerRuntime.ts`
- `src/interactive/codexRunner.ts`
- `src/extensionHost/promptInteractiveRuntime.ts`
- `src/test/interactive/codexRunnerRuntime.test.ts`
- `src/test/interactive/codexRunnerLifecycle.test.ts`
- `src/test/extensionHost/promptInteractiveRuntime.test.ts`
- `.ch/docs/product-specs/FEATURE_INVENTORY.md`

## Extension Host 拆分时同名包装函数不能回注自身

- 状态：已规避，需随后续 `extensionHost/*` 拆分和依赖注入变更复核
- 首次发现：2026-08-02
- 适用范围：`src/extension.ts`、`src/extensionHost/*` host wrapper、controller dependency injection

### 现象
- VS Code Extension Host 反复输出 `RangeError: Maximum call stack size exceeded`，堆栈集中在 `dist/extensionHost/sessionTabs.js` 的 `wrap(...).finally(syncToDeps)` 和 `persistSessionStore`。
- 报错出现在 Promise reject callback 中，表面看像异步清理问题，实际是 host 方法通过依赖闭包调用回同名包装方法。

### 触发条件与根因
- `extension.ts` 创建 host 时传入形如 `persistSessionStore: (store) => persistSessionStore(store)` 的依赖。
- 同一作用域随后又从 `sessionTabsHost` 解构出同名 `persistSessionStore` 包装函数，闭包最终捕获的是 host wrapper，不是原始存储实现。
- host 内部 `persistSessionStore -> deps.persistSessionStore -> persistSessionStore` 自递归，Promise `finally(syncToDeps)` 反复排队后触发栈溢出。

### 长期规避
- 拆分 `extensionHost/*` 时，注入依赖必须指向命名清晰的原始实现，例如 `persistSessionStoreToStorage`，不要用与 host 返回方法同名的闭包转发。
- 如果 host 返回对象需要暴露同名方法，`extension.ts` 解构时不要再绑定成会被依赖闭包捕获的同名局部变量。
- 对关键依赖注入边界加源码契约测试，断言不会出现 `name: (args) => name(args)` 这类自引用 wiring。

### 验证方式
- 运行 `npm run build`。
- 运行 `node --test dist/test/session/sessionPersistenceWiring.test.js dist/test/session/sessionLifecycleCoreCoverage.test.js dist/test/session/sessionStoreCoreCoverage.test.js`。
- 编译后用 `rg "persistSessionStoreToStorage|persistSessionStore: persistSessionStoreToStorage" dist/extension.js src/extension.ts` 确认宿主注入指向原始实现。

### 关联资料
- `src/extension.ts`
- `src/extensionHost/sessionTabs.ts`
- `src/test/session/sessionPersistenceWiring.test.ts`

## VSIX 新增运行时依赖必须同步 `.vscodeignore` 放行

- 状态：已规避，需发布时检查
- 首次发现：2026-07-26
- 适用范围：VS Code 插件打包、`.vscodeignore`、运行时 `node_modules` 依赖

### 现象
- 开发态和本地 `dist/` 加载正常，但安装新打出的 VSIX 后插件激活失败。
- 2026-09-25 复发：`src/loopCommunicationFilePreview.ts` 在扩展宿主执行 `require("marked")`，安装目录没有 `node_modules/marked`。激活失败报 `Cannot find module 'marked'`，调用栈经过 `dist/loopCommunicationFilePreview.js -> dist/webview/loopGroupChatPanel.js -> dist/extension.js`。

### 触发条件
- 源码新增了扩展宿主运行时的第三方依赖，并已写入 `package.json` / `package-lock.json`。
- `.vscodeignore` 先用 `node_modules/**` 排除了全部依赖，但没有同步增加对应 `!node_modules/<scope-or-package>/**` 放行规则。

### 根因
- `vsce package` 按 `.vscodeignore` 生成安装包；`package.json.dependencies` 只能表达依赖关系，不能覆盖显式 ignore 规则。
- 因此 `dist/*.js` 中保留的 `require("marked")` 在用户安装目录找不到实际包，插件在激活阶段直接失败。

### 长期规避
- 新增任何扩展宿主运行时依赖时，必须同时检查 `package.json.dependencies`、`.vscodeignore` 放行规则和实际 VSIX ZIP 清单。
- 对有传递依赖的包，明确放行实际运行时依赖及其传递依赖，避免只带主包漏掉子依赖。
- 单元测试至少覆盖关键依赖的声明和 `.vscodeignore` 放行；发布前仍必须以实际 VSIX 解包验证为准。

### 验证方式
- 执行 `npm run build` 和相关定向测试，例如 `node --test dist/test/loop/loopCommunicationFilePreview.test.js`。
- 执行 `python3 scripts/export_vscode_extension.py` 后，用 Python ZIP 审计确认主依赖和传递依赖都进入包。
- 可进一步解包到临时目录并加载对应 `dist` 模块，确认不会再因缺少依赖抛错。

### 关联资料
- `.vscodeignore`
- `package.json`
- `scripts/export_vscode_extension.py`

## VSIX 打包脚本不能只依赖全局 `vsce`

- 状态：已规避，需发布时检查
- 首次发现：2026-08-20
- 适用范围：VS Code 插件打包、`scripts/export_vscode_extension.py`、`scripts/publish_vscode_extension.py`、本机开发环境

### 现象
- 执行 `python3 scripts/export_vscode_extension.py` 立即失败并提示找不到 vsce。
- 同一仓库之前可用，但换机器、清理全局 npm 包或 PATH 变化后突然失败。

### 触发条件
- 打包脚本只检查 `command -v vsce`，没有优先使用项目内 devDependency。
- 当前 shell 环境没有全局 `vsce`，即使项目代码和构建产物本身没有问题也会在入口预检失败。

### 根因
- `vsce` 属于本项目打包工具链，放在全局 npm 环境会让脚本依赖不可复现的机器状态。
- 本地依赖和脚本命令解析没有对齐，导致 `npm install` 后仍可能因为 PATH 缺少全局命令而失败。

### 长期规避
- 将 `@vscode/vsce` 放入 `devDependencies`。
- 打包和发布脚本优先调用 `node_modules/.bin/vsce`，仅在本地依赖不存在时回退到全局 `vsce`。
- 文档以 `npm install` + `python3 scripts/export_vscode_extension.py` 为默认流程，不再要求全局安装。

### 验证方式
- 执行 `npm run build`。
- 执行 `python3 scripts/export_vscode_extension.py`，确认无全局 `vsce` 时也能生成 VSIX 并通过 ZIP 清单检查。

### 关联资料
- `package.json`
- `package-lock.json`
- `scripts/export_vscode_extension.py`
- `scripts/publish_vscode_extension.py`
- `.ch/docs/runbooks/local-development.md`

## macOS 自带 rsync 不能复制 CodeGraph Unix socket

- 状态：已规避
- 首次发现：2026-10-03
- 适用范围：macOS 上使用 `scripts/export_vscode_extension.py` 临时目录打包

### 现象
- 导出在复制源码到临时 staging 目录时失败，输出 `rsync: error: mkstempsock: Invalid argument`。
- 同仓库在另一台 macOS 电脑可以打包，因为该电脑没有运行中的 CodeGraph daemon socket。

### 根因
- 仓库根目录 `.codegraph/daemon.sock` 是 Unix socket，不是扩展源码。
- macOS 自带 `openrsync` 在复制该 socket 时失败；即使改用 tar 回退，也不应把运行时 CodeGraph 状态复制到 staging。

### 长期规避
- `scripts/export_vscode_extension.py` 使用 Python 复制源码到临时目录，并排除根目录 `.codegraph`。
- 打包只使用扩展源码，不复制 CodeGraph 数据库、daemon 状态或 socket。

### 验证方式
- 在含有 `.codegraph/daemon.sock` 的 macOS 工作区执行 `python3 scripts/export_vscode_extension.py`。
- 确认 VSIX 内容检查通过，且 VSIX 不包含 `extension/.codegraph/`。

## Codex 可见 Tasklist 不能只识别括号状态

- 状态：已规避，需随 Codex 日志表达复核
- 首次发现：2026-07-20
- 适用范围：Codex `agent_message` commentary、Webview task list overlay、`Tasklist` / `任务列表` 文本解析

### 现象
- Codex 今天的执行日志中，很多可见任务列表不会写成统一的 `Tasklist: [pending] ...` 格式，而是使用无状态中文分隔、编号、checkbox、反引号包裹状态，或把“已完成 / 正在 / 待执行”等状态词直接嵌在条目文本里。
- 只识别 `[pending]` / `[in_progress]` / `[completed]` 会导致部分 Tasklist 完全不显示，或已完成项被当成未完成项。

### 触发条件与根因
- 真实日志里出现过 `Tasklist：事项1、事项2`、`Tasklist: \`[completed]\` ...`、`任务列表：1) ...已完成；2) ...进行中`、`Tasklist 更新：定位完成，开始修改` 等多种写法。
- Parser 早期把状态视为方括号里的结构化 token，没有从明确 Tasklist section 内的普通文本提炼有限状态词，也没有识别中文 `任务列表` / `任务列表状态` 头。

### 长期规避
- Tasklist parser 应先锚定明确标题，再在该 section 内兼容少量真实出现的格式：括号/checkbox 状态、反引号括号状态、编号/项目符号、中文/英文分隔符，以及“已/正在/待/最后”等进度短句。
- 不要把任意正文里的“完成”“待办”全局升级成任务；只有明确 Tasklist 标题后的内容才走兼容解析。
- 无状态但明确位于 Tasklist 标题后的事项仍按未完成处理；从文本提炼出的完成状态需要清洗掉状态词，避免面板显示“定位完成”这类混合状态文本。

### 验证方式
- 用当天真实样例覆盖：反引号状态、中文 `任务列表` 标题、编号条目后缀状态、`Tasklist 更新` 进度短句和无状态中文分隔清单。
- 运行 `npm run build` 和 `node --test dist/test/webview/clipagescriptruntimecoverage.test.js`。

### 关联资料
- `src/webview/viewContentScript/taskListAndUi.ts`
- `src/test/webview/clipagescriptruntimecoverage.test.ts`

## Codex Tasklist 全完成更新不能立即清空浮层

- 状态：已规避，需随 Codex `turn.plan.updated` / `todo_list` 事件和普通可见 Tasklist 文本复核
- 首次发现：2026-07-21
- 适用范围：Codex App Server plan 事件、普通 Codex stdout/assistant 文本、Webview task list overlay、外部 taskListUpdate

### 现象
- 最新 Codex 日志已经收到 `turn.plan.updated`，plan item 会输出 `completed` / `inProgress` / `pending` 的混合状态，长任务中会多次渐进更新。
- 2026-07-22 最新日志也出现另一类来源：没有 `turn.plan.updated` / `todo_list`，只有普通 stdout/assistant 文本里的 `Tasklist：...` 或 `任务列表更新：...`。
- 前端也能把任务列表解析成列表，但用户看不到逐步完成过程；当最后一个任务完成时，也几乎看不到复选框被打勾。

### 触发条件与根因
- `turn.plan.updated` 已经作为 raw event 进入日志/运行流，但如果只依赖 runner 内部专用 `onTaskListUpdate` 分支，协议形态变化或转发路径差异会让“日志有过程、浮层不刷新”。
- 普通 assistant 文本增量更新常走 `appendAssistantDelta -> updateRenderedAssistantMessage` 的局部 DOM 路径，不一定触发 `renderMessages()`；如果不在该路径上主动 `updateTaskList()`，文本里的 Tasklist 会进入聊天正文但不会刷新浮层。
- `setTaskListItems` 曾通过 `shouldDisplayTaskListItems(items.some(done !== true))` 判断显示条件。
- 当 Codex 发来“全部 completed”的列表时，解析结果正确，但显示条件判定为 false，随后把 `taskListState.items` 清空并关闭浮层，所以完成态没有机会渲染成 checked checkbox。

### 长期规避
- Codex `turn.plan.updated` / `todo_list` 的转发 raw event 也必须提取 taskList 并发送 Webview `taskListUpdate`，不能只把它写入 raw stream 日志。
- 普通 assistant 文本流式追加后必须同步重算 taskList；如果该消息只包含 Tasklist，要触发完整渲染以隐藏正文并显示浮层。
- 任务列表显示条件只能判断是否存在有效条目，不能用“是否还有未完成项”作为显示条件。
- 全部完成的列表应保留并显示 `N/N` 与已勾选项；运行结束后再由 `closeTaskListForRunCompletion` 统一收起，避免把最终状态吞掉。
- 空数组或运行结束后的迟到更新仍应重置/隐藏，避免历史任务列表泄漏到下一次运行。

### 验证方式
- 用真实日志形态 `turn.plan.updated` / taskListUpdate 中的混合状态、全 `completed` 状态，以及普通 assistantDelta 文本 `Tasklist: [completed] ... [inProgress] ... [pending] ...` 覆盖过程刷新与最终勾选。
- 运行 `npm run build`、`node --test dist/test/interactive/codexAppServerProtocol.test.js dist/test/webview/openCodeTaskListOverlay.test.js dist/test/webview/clipagescriptruntimecoverage.test.js`。

### 关联资料
- `src/interactive/codexAppServerProtocol.ts`
- `src/extension.ts`
- `src/webview/viewContentScript/taskListAndUi.ts`
- `src/webview/viewContentScript/traceRendering.ts`
- `src/test/interactive/codexAppServerProtocol.test.ts`
- `src/test/webview/openCodeTaskListOverlay.test.ts`
- `src/test/webview/clipagescriptruntimecoverage.test.ts`

## Loop 主任务不能一直显示旧任务列表

- 状态：已规避，需随 Loop / Loop+ 主任务会话续接复核
- 首次发现：2026-09-26
- 适用范围：Loop 主任务 Tab、Loop+ 主任务 Tab、Webview task list overlay、external `taskListUpdate`

### 现象
- 主任务面板一直显示早先的任务列表，但当前实际执行的是编排决策或子任务，已经不是那张清单里的事项。

### 触发条件与根因
- Loop / Loop+ 主任务 Tab 在父任务 `running` 或子任务仍在执行时被视为 busy。
- `setMessagesForTab` 因此一直保留 external 任务列表；`shouldDisplayTaskListForTab` 也继续显示浮层。
- 同一 Codex / Claude / OpenCode 会话里的历史 `Tasklist` 会在消息刷新后被重新解析出来。主任务后续轮次做的是复核、派发或等待，不会自然替换这张旧清单。

### 长期规避
- 主任务 Tab 不展示任务列表浮层，消息刷新也不保留它的 external 列表。
- 子任务和普通对话仍只展示当前 run 的任务列表。
- Loop 与 Loop+ 主任务提示必须禁止复述、续写或调用计划/待办工具去维护旧 Tasklist。

### 验证方式
- 运行 `npm run build`。
- 运行 `node --test dist/test/webview/loopMainTaskList.test.js dist/test/webview/openCodeTaskListOverlay.test.js dist/test/extensionHost/loopPlusPromptBuilders.test.js dist/test/loop/loopMainTaskListPolicy.test.js`。

### 关联资料
- `src/loopMainTaskListPolicy.ts`
- `src/webview/viewContentScript/taskListAndUi.ts`
- `src/webview/viewContentScript/coreRuntimeState.ts`
- `src/extensionHost/loopOrchestration.ts`
- `src/extensionHost/loopPlusPromptBuilders.ts`

## Codex 同一 UI 分组切换模型/配置时必须 resume 已映射 thread

- 状态：已规避，需随 Codex app-server provider 恢复语义复核
- 首次发现：2026-07-16；规则修正：2026-08-25
- 适用范围：Codex app-server interactive runner、模型配置切换、conversation tab / group 到 Codex thread 的映射、自动上下文压缩

### 现象
- 同一个 AI 对话分组中，先用配置 A / 模型 A 完成任务，再不切换分组只切换到配置 B 或模型 B 后继续执行，插件若主动新建 thread，模型将看不到已有会话上下文。
- 跨 provider/account 的历史若含目标端不能解密的 reasoning/compaction 内容，app-server 可能返回 `invalid_encrypted_content`；这不是通过重放旧工具调用能够修复的客户端问题。

### 触发条件与根因
- 旧实现把模型或配置变化直接解释为“必须新建 thread”，并冻结旧 mapping；这会绕过 app-server 的服务端会话恢复。
- 旧 runner 只向 thread 请求传 `model`，没有从当前 `~/.codex/config.toml` 读取根级 `model_provider` 并传入 `modelProvider`，使跨 provider resume 不能按 app-server 官方路径选择目标 provider。
- app-server 只在 `thread/start` / `thread/resume` 接收 `modelProvider`；把它错误传给 `turn/start` 或使用已废弃 `persistExtendedHistory` 都不能恢复上下文。

### 长期规避
- Codex runner 缓存身份仍须包含 active config ID 和 selected model，以便重建本地 process 配置；但模型或配置变化后必须继续将已映射 `threadId` 传给 `thread/resume`，不得主动冻结并创建新 thread。
- 从当前生效 `~/.codex/config.toml` 读取根级 `model_provider`，仅在 `thread/start` / `thread/resume` 传入 `modelProvider`；没有该设置时省略字段，让 app-server 自动恢复。
- app-server 恢复服务端 thread，不重新执行旧工具调用或重发完整历史事件。若返回不兼容的加密历史错误，保留原始错误并要求用户按服务端限制新建会话；不得伪造完整历史重放。
- 自动上下文压缩还必须有有界超时；Codex app-server `thread/compact/start` 可能长时间没有完成事件，自动路径最多等待 3 分钟，超时直接停止并按未压缩处理。

### 验证方式
- 断言相同 config/model 及模型或 config 任一变化时均继续复用 mapped thread。
- 用临时 `config.toml` 断言 runner 发出的 `thread/resume` 同时包含原 `threadId`、当前模型和 `modelProvider`，且 `turn/start` 不含 provider。
- 运行 `npm run build` 和 `node --test dist/test/interactive/codexThreadSelection.test.js dist/test/interactive/codexRunnerRuntime.test.js dist/test/interactive/codexRuntimeConfig.test.js dist/test/interactive/codexRunnerLifecycle.test.js`。

### 关联资料
- `src/interactive/codexThreadSelection.ts`
- `src/interactive/manager.ts`
- `src/interactive/codexRuntimeConfig.ts`
- `src/interactive/codexRunner.ts`
- `src/contextCompactionRunner.ts`
- `src/test/interactive/codexThreadSelection.test.ts`
- `.ch/docs/exec-plans/completed/2026-08/2026-08-25-feature-codex-app-server-provider-resume.md`

## 不能只依赖 CLI 结构化 `final_answer`，也不能把 `turn.completed` 当成最终回复气泡

- 状态：已规避，需随 Codex app-server 事件协议复核
- 首次发现：2026-06-14；再次确认：2026-07-10、2026-09-12、2026-09-13
- 适用范围：Codex / Claude / OpenCode prompt、Codex app-server `agent_message` / `turn.completed`、最终结论气泡与 hidden retry

### 现象
- Codex 已在 AI 对话中输出非空 assistant 答复，并以 `turn.completed status:"completed"` 正常结束，但该回合所有 `agent_message` 都是 `phase:"commentary"` 或 `phase:null`，没有 `phase:"final_answer"`。
- 2026-09-12 的 `glm-5.3_sub-coco` 复现显示：请求成功、收到 `item.completed agent_message phase:null` 和主 `turn.completed status:"completed"`，但因没有 `[final_answer]` 文本被误判为缺少最终结论并触发 hidden retry。
- 2026-09-13 的 `grok-4.6-kedaya` 会话 `01a09864-b418-7fd3-ba67-94486151557a` 显示相反误判：最后一条只是被截断的 reasoning/thinking（`The abort on cleanup of fetch effects... tenan...`），182ms 后 Codex 发出 `turn.completed status:"completed"` 且进程 `exitCode=0`，插件立即记为“任务已完成”并可能触发自动压缩。用户体感是任务莫名中断，界面也没有最终回复气泡。
- 2026-09-17 的 `deepseek-v4.1-flash_sub-coco` 会话 `01a0acf8-bf5a-7d13-b3b0-ec950f8abe29` 再次复现 phase-null 漏判：用户只输入 `hi`，模型返回非 thinking 问候正文，rollout `agent_message.phase` 为 `null` 且没有 `[final_answer]`，随后 `task_complete`；插件追加“没有产生最终结论气泡，自动继续”并 hidden retry。

### 触发条件与根因
- 真实日志中的会话 `019f4b72-86f8-72b3-80f0-860bf9b467c4` 在收到 `hi` 后输出 commentary assistant 文本，随后成功完成；自动继续后的第二回合再次出现相同事件序列。会话 `01a090d4-f86c-7cc0-b998-3b59913a5b13` 则以 `glm-5.3_sub-coco` 输出 `phase:null` 的普通 assistant 正文后成功完成。会话 `01a0acf8-bf5a-7d13-b3b0-ec950f8abe29` 的 DeepSeek 4.1 flash 问候同样是 `phase:null` 的完整 assistant 正文，不是 thinking，也没有后续工具调用。
- `phase` 描述消息阶段，`turn.completed status:"completed"` 描述结构化回合终态。Grok 等模型可能在只产出 reasoning、尚未写出最终 assistant 正文时就结束 turn；把 completed turn 直接当最终结论，会把过程 thinking 收成成功完成。
- 直接把“成功退出前最后一段普通正文”默认当最终答复会反向引入过程性 commentary 误判，无法成为所有 CLI 的严格语义。

### 长期规避
- 所有普通任务和 hidden retry 的实际模型 prompt 都追加统一约定：任务完成后的最终回复必须以 `[final_answer]` 开头，过程更新不得使用该标记；不要改写界面里的原始用户消息。
- Loop 主任务/子任务等已有纯 JSON 或专用结构化终态的机器协议必须显式关闭文本标记注入和严格文本判定，否则 `[final_answer]` 前缀会破坏 JSON 解析；这些路径继续按自己的完成气泡验收。
- 普通任务最终回复气泡只认两类信号：消息类型带着 `final_answer`（Codex `phase:"final_answer"` / `codexFinalAnswer=true`），或非 thinking assistant 正文包含 `[final_answer]`。thinking、trace、system、user 文本中的标记不算。
- Codex 主 turn 的 `turn.completed status:"completed"` 只表示回合结束，不能单独收口。reasoning/thinking-only 或 `phase:"commentary"` 后的 completed turn 必须进入 hidden retry。
- 对部分代理模型（如 DeepSeek 4.1 flash / GLM）永远不写 `phase:"final_answer"` 的情况：若主 turn 已 completed，最后一条主线程 `agent_message` 是 `phase:null` / 缺省 phase，且其后没有工具活动，则把该条非 thinking assistant 正文提升为 `codexFinalAnswer=true`。不要把 completed turn 本身、commentary 或 thinking-only 提升为最终结论。
- `[final_answer]` 只能在 Webview assistant 气泡展示时移除开头的协议前缀，行内标记必须保持可见；不能提前改写 `message.content` 或会话存档，否则固定严格协议、历史恢复和 hidden retry 会丢失兜底终态信号。thinking 气泡即使后面紧跟“任务已完成”也不渲染成最终回复样式。
- 普通任务固定使用协议/结构化收口；工具设置不提供切换项，遗留 `finalAnswerPolicy` / `codexFinalAnswerPolicy` 字段会被忽略。完成措辞、`Task completed` 或成功退出都不能替代显式最终信号。
- 子代理 `turn.completed`、failed、interrupted、主动停止、Claude/OpenCode 普通成功退出都不得借 Codex completed-turn 收口。禁止扫描当前用户锚点之前的历史消息，也禁止把所有 commentary 无条件当最终答复。

### 验证方式
- 对 Codex / Claude / OpenCode 的首轮和 hidden retry prompt 断言都含最终回复标记约定。
- 对 Loop 机器协议断言首轮和 hidden retry prompt 都不含 `[final_answer]`，且普通任务的固定严格协议不会覆盖其专用终态规则。
- 断言结构化 final 和 `[final_answer]` assistant 文本通过；普通正文、thinking 中的标记、当前用户锚点之前的旧标记，以及 thinking-only / commentary-only 的 `turn.completed` 不通过。
- 用 `item.completed agent_message phase:null` 且无后续工具、再跟主 `turn.completed completed` 断言会提升为 `codexFinalAnswer=true`；`phase:"commentary"` 或 unspecified 后再跟工具活动不得提升。
- 用 `reasoning item.completed -> turn.completed completed` 断言交互运行时进入 missing-final-conclusion retry，而不是“任务已完成”。
- 用子线程 `turn.completed completed` 断言不会触发父任务 completed-turn 回调。
- 断言工具设置中的遗留策略字段和旧消息键都不会改变运行时行为。

### 关联资料
- `src/toolSettings.ts`
- `src/interactive/codexRunner.ts`
- `src/interactive/codexRunnerRuntime.ts`
- `src/finalConclusion.ts`
- `src/test/webview/finalAnswerPolicy.test.ts`
- `src/test/extensionHost/promptRuntime.test.ts`
- `src/test/interactive/codexRunnerRuntime.test.ts`

## 子代理事件必须按子会话身份分流，不能只观察父进程输出

- 状态：已规避，需随 OpenCode / Codex 协议版本复核
- 首次发现：2026-07-13
- 适用范围：OpenCode 1.17.18 本地服务、Codex App Server 0.144.1、Loop 独立子任务、多子代理对话气泡与父任务收口

### 现象
- OpenCode 父 `run --format json` 等待内部子代理时可以长时间没有新 JSONL，子代理实际仍在读文件、调用工具和输出文本；只显示一次“请等待”仍会让用户误判卡死。
- Loop 主从模式的子任务是扩展启动的独立 CLI 进程和 conversation tab，不是 OpenCode/Codex provider 内部 child session。只监控 provider 的 parent/child API 时，Loop 主任务 tab 在整个子任务执行期间仍不会出现新气泡。
- Codex App Server 的子代理通知与父通知共用一个连接。若忽略 `params.threadId`，子代理正文会并入父 assistant 气泡，子线程 `thread/started` 会覆盖父 threadId，子线程 `turn/completed` 甚至会提前结束父任务。

### 触发条件与根因
- OpenCode 子代理有独立 session，父 CLI stdout 不承担子 session 事件转发；本机 1.17.18 对较大 session 执行 `opencode export` 还观察到 JSON 在字符串中途截断，不能把活跃任务轮询建立在该命令输出上。
- OpenCode 1.17.18 的 `run --help` 虽声明 `--port`，实际执行 `run --port <port>` 后该端口可持续 `ECONNREFUSED`，不能把“参数被接受”当作服务已经监听。`opencode serve` 才提供经过 `/global/health` 验证的 HTTP 服务，并公开 children/message/status 与 SSE event；父子关系由 child `parentID` 表达。
- Loop 子任务的可见输出已经进入插件自身的子任务 tab 消息存储；继续从 OpenCode child API 查找它们属于身份模型错误，应从插件拥有的消息流生成主任务进度快照。
- Codex `item/agentMessage/delta`、`item/started|completed`、`turn/completed` 都携带 `threadId`，初始化连接还会自动订阅新建子线程。把连接等同于单线程是错误假设。

### 长期规避
- OpenCode 由插件先启动受管 `opencode serve`，健康检查通过后再用 `run --attach`；不得恢复为未经监听验证的 `run --port`。SSE 只作为低延迟刷新触发器，正文始终读取 child message 完整快照并做前缀增量，另以 60 秒 children/status/messages 全量轮询兜底。服务、订阅与轮询必须由单次尝试统一释放；连接失败使用指数退避且只周期性记录错误。禁止直接读取私有 SQLite。
- OpenCode 只接纳当前运行尝试中新建的直接 child session，避免恢复旧父会话时把历史子代理正文重新插入当前回合。
- Loop 子任务启动后立即在主任务 tab 建立稳定 `taskId + round + subtaskId` 进度气泡，并从子任务 tab 的非 thinking、非内部子代理 assistant 消息做快照同步；子任务自己的完整消息流继续留在原 tab。
- Codex 所有 assistant delta、item、plan 和 turn 完成事件先比较主 `threadId`；子线程生命周期和正文走独立 handler，只有主 threadId 且 active turnId 匹配的完成通知可以收口父 turn。
- 子代理气泡必须带稳定 `subagentId`、禁止自动合并，并从父任务 final-answer 与 successful-reply fallback 中排除。

### 验证方式
- OpenCode 用模拟 serve 健康检查、children/status/messages 与分片 SSE 覆盖：`run --attach` 参数、60 秒 interval、当前尝试过滤、快照增量、重连退避、无用户 prompt/tool output 泄漏、dispose 后不再更新。
- Loop 用多条匹配/不匹配消息覆盖：启动即有等待气泡、每秒快照去重、过滤 thinking/内部子代理/其他轮次、完成/失败/中断状态映射和主 tab 定向接线。
- Codex 用 parent/child threadId 覆盖：child delta 不进入 `onAssistantDelta`，child completion 不通过父 turn settle，collab/subAgentActivity 状态能映射到独立气泡。
- Webview 用两个交错子代理断言旧气泡仍按原 message ID 原位更新，不重定向成新的末尾 assistant 气泡。

### 关联资料
- `src/cli/openCodeSubagentMonitor.ts`
- `src/interactive/codexRunner.ts`
- `src/interactive/codexRunnerRuntime.ts`
- `src/subagentProgress.ts`
- `src/finalConclusion.ts`
- `src/test/cli/openCodeSubagentMonitor.test.ts`
- `src/test/interactive/codexAppServerEvents.test.ts`
- `src/test/core/subagentProgress.test.ts`

## Codex reasoning 摘要不能按普通 assistant 正文直接落盘

- 状态：已规避，需随 Codex app-server 事件协议复核
- 首次发现：2026-07-10
- 适用范围：Codex `item.completed` reasoning 事件、thinking 气泡、历史会话存档

### 现象
- 部分 Codex 模型的 reasoning `summary` / `text` 会输出 `**Planning ...**`，并在其后附加独占一行的空 HTML 注释 `<!-- -->`。
- 插件把 reasoning 作为 thinking assistant 消息持久化后，空注释残片会反复出现在对话和历史会话中。

### 触发条件与根因
- Codex app-server 原始事件为 `item.completed` 且 `item.type=reasoning`，与正常最终回答的 `agent_message` 不是同一事件类型。
- reasoning 提取器此前只做片段扁平化和去重，没有对该模型特有的空分隔标记做边界清洗。

### 长期规避
- 只在 Codex reasoning/thinking 边界清洗独占一行的空 HTML 注释，禁止对全部消息做全局 HTML 注释正则替换。
- 行内 `<!-- -->`、非空 `<!-- explanation -->`、普通 assistant/user 消息必须保持原样。
- 会话加载和保存使用同一清洗函数修复历史 Codex thinking 消息；清洗后为空的 thinking 消息直接移除。

### 验证方式
- 用真实日志形态 `**Planning ...**\n\n<!-- -->` 断言 reasoning trace 只保留标题。
- 断言普通 assistant 消息中的 `<!-- -->`、行内空注释和非空注释不变。
- 断言历史 Codex thinking 消息加载后被清洗，而 Claude thinking 消息不受影响。

### 关联资料
- `src/codexReasoningContent.ts`
- `src/interactive/codexAppServerProtocol.ts`
- `src/sessionStore.ts`
- `src/test/core/codexReasoningContent.test.ts`

## 空消息存档不能证明实时思考气泡有正文

- 状态：已规避
- 首次发现：2026-10-02
- Codex rollout 可能记录只有 `encrypted_content` 且 `summary: []` 的 reasoning；这表示没有公开下发的摘要，不能猜测或解密补出思考正文。插件启动日志也不一定含 app-server 原始事件，需要交叉检查本机 rollout 与消息存档。
- 交互宿主先发送空 `appendMessage` 占位，再发送 `assistantDelta`；纯空白也是非空字符串。Webview 若仅按消息角色/结果模式过滤，会把占位或空白渲染成空泡，而 `sanitizeMessages` 在落盘时已经删除空消息，所以重开后与实时现象可能不同。
- 规避：Codex reasoning 在首段实际正文前仅缓存空白；Webview 按展示正文过滤空 assistant 和无正文 thinking trace，保留状态与 ID 关联、有效操作按钮，并让后续正文恢复原消息可见性。禁止直接丢弃所有空增量或删除流式占位，否则可能丢失换行或后续文字。
- 回归：`src/test/interactive/codexRunnerRuntime.test.ts` 和 `src/test/webview/clipagescriptruntimecoverage.test.ts`；覆盖空摘要、空白前缀、思考占位、工具插入后的正文、历史空 trace、空最终标记及操作按钮。

## OpenCode 真实会话字段是 `sessionID`，不能把插件 `local_*` 当作 CLI session

- 状态：已规避，需随 OpenCode JSONL 协议复核
- 首次发现：2026-07-10
- 适用范围：OpenCode 1.17.16、one-shot / 并行执行、会话 tab 二次执行

### 现象
- 同一个 OpenCode 会话 tab 第一次执行成功，第二次稳定报 `Error: Session not found`。
- CLI 启动参数出现 `--session local_<timestamp>_<random>`，而不是 OpenCode 返回的 `ses_*`。

### 触发条件
- 会话提取器只识别 `session_id`，没有识别 OpenCode JSONL 的 `sessionID`。
- 首轮未捕获真实 ID后，插件为消息落盘创建 `local_*` 占位会话，下一轮又没有在 CLI 边界过滤该占位 ID。

### 根因
- OpenCode 1.17.16 的 `step_start`、`text`、`step_finish` 和 `error` JSONL 事件在顶层及 `part` 中使用 `sessionID`。
- `local_*` 是插件内部存储身份，不存在于 OpenCode session store；把它传入 `opencode run --session` 必然找不到会话。

### 长期规避
- OpenCode 输出优先按 JSONL 结构读取 `sessionID`，同时兼容 `sessionId` / `session_id`，不要只依赖单一正则字段名。
- OpenCode 运行边界必须拒绝插件 `local_*`，只把真实外部 ID传给 `--session`。
- 修复前已有 `local_*` tab 不使用 `--continue` 猜测全局最近会话；启动新底层会话并捕获 `ses_*` 后，先迁移本地消息和 tab 引用再接管真实 ID，避免多 tab 或并发串线。

### 验证方式
- 用真实 OpenCode JSONL 样例断言 `sessionID` 可提取为 `ses_*`。
- 断言 `resolveCliSessionIdForResume("opencode", "local_...")` 返回空，最终 argv 不含 `--session local_*`。
- 在同一 tab 连续运行两次，第二次日志应包含 `--session ses_*`，且不再出现 `Session not found`。

### 关联资料
- `src/cli/commandRunner.ts`
- `src/sessionLifecycle.ts`
- `src/extension.ts`
- `src/test/cli/opencodeCommandRunner.test.ts`
- `.ch/docs/references/cli-runtime-reference.md`

## OpenCode 空配置档案不能按运行完整性阻断保存

- 状态：有效
- 首次发现：2026-07-12
- 适用范围：OpenCode 配置中心、配置档案保存、运行前校验

### 现象
- 点击“添加 OpenCode 配置”时，空档案使用 `{}` 初始化，却立即报错 `OpenCode primary model is missing`，导致用户无法先创建档案再填写 Provider 和模型。

### 根因
- 配置档案保存直接复用了运行前完整性校验；顶层 `model` 对运行是必需项，但对尚未填写的草稿不是保存前提。

### 长期规避
- 保存档案时允许缺少顶层 `model` 的草稿落盘，但继续阻止无效 JSON、错误模型引用、占位配置和不完整的兼容网关配置。
- 应用或运行 OpenCode 前仍执行完整校验，缺少主模型必须阻断执行。

### 验证方式
- `saveConfig` 可以保存内容为 `{}` 的 OpenCode 档案。
- `validateOpenCodeConfigForRun("{}")` 仍返回 `role-model-missing`。

### 关联资料
- `src/config/configService.ts`
- `src/test/config/configService.test.ts`

## OpenCode provider `npm` 不能按模型品牌推断

- 状态：有效
- 首次发现：2026-07-10
- 适用范围：OpenCode 配置中心、自定义 provider、配置校验与文档范例

### 现象
- 配置范例如果使用 Claude、Gemini 或 DeepSeek 型号名，同时写 `npm: "@ai-sdk/openai-compatible"`，用户容易认为适配器包和模型品牌冲突。
- 反过来，如果代码按模型 id 中的 `claude` / `gemini` / `deepseek` 自动替换或拒绝 npm 包，会误伤通过 OpenAI-compatible 网关合法代理这些模型的配置。

### 触发条件
- 把 `provider.<id>.npm` 理解成“模型厂商品牌”，而不是请求所使用的 API 协议适配器。
- 配置页只展示 JSON 范例，但没有说明内置 provider、原生 API 自定义 provider、兼容网关三种场景的差异。

### 根因
- OpenCode 的 `npm` 指定 provider 使用的 AI SDK 包。官方 provider 目录中 Anthropic、Google、OpenAI 分别使用 `@ai-sdk/anthropic`、`@ai-sdk/google`、`@ai-sdk/openai`；官方自定义 provider 文档说明 `@ai-sdk/openai-compatible` 用于任何 OpenAI-compatible API。
- 网关可以通过统一 OpenAI-compatible endpoint 承载多个品牌模型，因此模型 id 或展示名称不能可靠推断底层协议。

### 长期规避
- 优先使用 OpenCode 内置 provider 和 `/connect` 鉴权；这种场景通常无需手写 `provider.<id>.npm`。
- 只有手写自定义 provider 时才按真实 API 协议选择 SDK：原生 Anthropic / Google / OpenAI API 使用对应 `@ai-sdk/*` 包，兼容网关使用 `@ai-sdk/openai-compatible`。
- 校验只检查可证实的协议要求，例如 OpenAI-compatible 自定义 provider 必须有 `options.baseURL`；禁止根据模型名称自动换包或报错。
- 配置页范例使用中性网关模型名，并明确标记为 OpenAI-compatible 网关范例；provider 名称继续使用 `myAPI`。范例模型 id 和示例 `baseURL` 作为占位值参与 preflight，用户必须替换为真实值。

### 验证方式
- `validateOpenCodeConfigForRun` 应允许 `@ai-sdk/openai-compatible` 承载包含 Claude、Gemini、DeepSeek 名称的网关模型。
- `@ai-sdk/openai-compatible` 缺少 `options.baseURL` 时应返回明确阻断问题；`@ai-sdk/anthropic`、`@ai-sdk/google`、`@ai-sdk/openai` 不应被强制要求兼容网关 baseURL。
- 配置页示例 JSON 可解析，标题和说明必须明确“OpenAI-compatible 网关”以及“按 API 协议选择 npm”。

### 关联资料
- OpenCode Providers：`https://opencode.ai/docs/providers/`
- models.dev provider directory：`https://models.dev/api.json`
- `src/config/configService.ts`
- `src/test/config/openCodeConfigService.test.ts`

## OpenCode `.env` 与 `config.json` 双配置会误导用户

- 状态：有效
- 首次发现：2026-07-09
- 适用范围：OpenCode 配置中心、配置文档、示例配置

### 现象
- 用户会误以为 OpenCode 需要同时维护 `config.json` 和 `.env` 两个配置文件。
- 配置页如果出现多个 OpenCode 保存按钮，会让用户不清楚哪个文件才是当前运行配置来源。

### 触发条件
- 文档或 UI 把 OpenCode `.env` 描述为当前配置要求。
- OpenCode 示例把 provider 名称写成具体历史供应商名，导致用户把示例名当作固定平台。

### 根因
- OpenCode 当前配置收口为单 `~/.opencode/config.json`，`.env` 不应再作为当前配置中心的保存对象。
- 历史调试中的 provider 示例名混入入口文档，容易被用户理解为推荐默认名称。

### 长期规避
- OpenCode 配置中心和文档只暴露一个 `config.json` 保存入口，不再要求或生成 `~/.opencode/.env`。
- OpenCode 配置范例中的 provider 名称统一使用 `myAPI`，不使用历史供应商名作为当前示例名称。
- 只有历史踩坑、兼容迁移或外部 endpoint 调试说明可以提到旧 `.env` / 具体供应商名，并且必须明确不是当前配置要求。

### 验证方式
- 在入口文档和 `.ch` 事实来源中运行 `rg -n "PackyAPI|OpenCode.*\\.env|\\.opencode/\\.env"`，当前配置口径不得命中；若命中只能是历史踩坑说明。
- 在配置中心验收 OpenCode 页面只有 `config.json` 保存入口，保存后不创建或更新 `~/.opencode/.env`。

### 关联资料
- `.ch/docs/references/cli-runtime-reference.md`
- `.ch/docs/product-specs/FEATURE_INVENTORY.md`
- `docs/cli-reference.md`

## OpenCode OpenAI-compatible 自定义 provider 裸 baseURL 会空响应

- 状态：有效
- 首次发现：2026-07-09
- 适用范围：OpenCode 1.17.15、`@ai-sdk/openai-compatible` 自定义 provider、PackyAPI/OpenAI-compatible endpoint

### 现象
- VS Code 插件发起 `opencode run --format json <prompt>` 后，OpenCode 进程 `code=0` 成功退出，但 stdout 只有 `step_start` / `step_finish`，tokens input/output/reasoning 全为 0，没有 assistant 文本。
- 用户侧看到 `OpenCode exited successfully, but did not return an assistant answer...`，且可能重复显示同一句空响应错误。

### 触发条件
- `opencode.json` 使用示例占位配置，例如 `model=myprovider/my-model-name`、provider `myprovider`、models alias `my-model-name`。
- PackyAPI 这类 OpenAI-compatible provider 的 `options.baseURL` 配成裸域名 `https://www.packyapi.com`，而不是实际兼容接口 `https://www.packyapi.com/v1`。

### 根因
- OpenCode 官方 schema 中 `model` 是 `provider/model`，`provider.<id>.models.<id>.name` 是展示元数据，不能把 `my-model-name` alias 自动改写成真实供应商模型名。
- `@ai-sdk/openai-compatible` 需要指向实际 OpenAI-compatible endpoint；PackyAPI 裸域名会导致 OpenCode 1.17.15 空事件成功退出，`/v1` endpoint 则返回明确 provider/API 错误或正常 assistant。

### 长期规避
- 产品配置示例保持中性 `myAPI` 网关，不绑定具体供应商；真实排障或 smoke 必须替换为实际 provider/model、兼容 endpoint 和鉴权信息。
- 运行前 preflight 必须阻止 `myprovider`、`my-model-name`、`my-small-model-name`、示例 baseURL、缺失 `{env:NAME}`；JSON error 事件必须展示 provider/API message，不能只显示泛化空响应。
- OpenCode `code!=0` 且 stderr 为空时，仍要解析 stdout JSON `error` 事件；PackyAPI 403 这类错误气泡应包含 `APIError`、`403`、`access_denied` 或 provider message，不能只显示 `CLI 退出码: 1`。
- OpenCode one-shot 只在启动后完全没有 assistant / error / status / progress 活动的 60 秒内按空输出超时进入 hidden retry；收到首个有效事件后必须解除外层 watchdog。重试耗尽时要追加可见 system 错误气泡并写入会话存档，不能只停在运行态或只留下 trace。
- OpenCode `--format json` 的 `step_start`、`tool_use`、reasoning 和 `text` 事件主要出现在 stdout；可见气泡解析必须消费 stdout JSONL，不能只依赖 stderr trace，否则用户会只看到最终答复，看不到思考/工具/中间 AI 气泡。
- 普通 one-shot 与并行/Loop 子任务必须走同一套 visible-event 语义。`rawStreamDelta` 只更新原始流诊断面，不能替代 `appendMessage` / `assistantDelta` / `traceSegment`；否则并行子任务会持续显示流记录，却在进程退出前没有任何对话气泡。退出时还必须按本轮已展示 assistant 文本去重完整 final text。

### 验证方式
- 回放 OpenCode `text` 事件且正文为独占 `...` / `…` 时，不应追加 assistant 气泡；包含实际正文的文本仍应正常展示。
- 对占位配置运行 `validateOpenCodeConfigForRun`，应返回 placeholder / missing env 等阻断问题。
- 对修正后的 PackyAPI `/v1` 配置运行 `OPENCODE_CONFIG=... opencode run --format json 'Reply with exactly: OK_OPENCODE_CONFIG_TEST'`，应返回 assistant 文本，或返回明确 provider/API 错误；不得再出现 `code=0` 且 tokens=0 的空 assistant。
- 对 PackyAPI 返回非零退出的场景，stdout JSON `error` 中的 provider/API 详情应进入 AI 对话错误气泡；无 JSON error 时才允许回退通用退出码。
- 对 OpenCode 启动后无 stdout/stderr 的场景，最终错误气泡应包含 OpenCode 空输出/超时诊断；hidden retry 最终失败后仍应有可见 system 错误消息。
- 回放并行 OpenCode 的 `step_start -> tool_use -> text` JSONL 时，应在对应 `tabId` 依次产生 thinking、trace、assistant 消息；完整 final text 与已流式展示文本相同时不得再追加重复 assistant 气泡。

### 关联资料
- `src/config/configService.ts`
- `src/cli/commandRunner.ts`
- `src/openCodeTabStream.ts`
- `src/test/core/openCodeTabStream.test.ts`
- `.ch/docs/references/cli-runtime-reference.md`
- `.ch/docs/design-docs/vscode-cli-extension-runtime.md`

## OpenCode Loop 后续轮次不能用历史回答判定当前回合成功

- 状态：有效
- 首次发现：2026-07-14
- 适用范围：OpenCode one-shot / parallel、Loop 主任务多轮复核、成功退出判定

### 现象
- Loop 子任务批次全部 completed 后，主任务确实被下一轮唤醒；OpenCode 运行约几十秒并以 `code=0` 退出，但 JSONL 只有 `step_start`、纯 thinking 和 `step_finish(reason=unknown)`，没有 assistant 正文。
- 任务随即进入 `needs-review` 并显示 `Main task did not return a valid loop decision JSON.`，看起来像主任务没有被唤醒或卡住。

### 根因
- Loop 后续轮次复用初始用户消息 ID；旧完成判定只检查“该用户消息之后是否存在任意 assistant 正文”，因此上一轮合法 `LoopMainDecision` 会把当前空响应误判为成功。
- 轮次级 JSON 解析只读取带当前 `loopTaskId + loopRound + taskRole=main` 的正文，不会读取旧轮次，于是成功判定与决策解析使用了不同时间边界。
- `code=0` 缺少当前正文的分支此前直接错误收口，没有进入非零退出已使用的 hidden retry。

### 现场判定
- 同一 provider/model 的新 session 能正常得到 `finish=stop` 和非零 input/output token；旧 session 及其 fork 都持续返回 `step_start -> step_finish(reason=unknown)`，`input=0/output=0`。因此先排除 provider/model 配置，再按会话级故障处理。
- 旧 session 现场累计约 919k input token、6.7m cache-read token；OpenCode SQLite 中 message/part JSON 有效。`opencode export` 恰在 128 KiB 截断是 CLI stdout 限制，不是持久化 JSON 损坏。
- 对 disposable fork 发送字面 `/compact` 也返回零 token；`--command compact` 只查找用户自定义 command，不是 OpenCode 原生 compact 调用，不能作为自动恢复依据。

### 长期规避
- 普通任务可继续使用当前用户消息锚点；Loop 内部回合必须只依据当前 OpenCode 进程尝试是否产生非 thinking assistant 正文。
- one-shot 与 parallel 的 `code=0` 空正文统一进入既有 hidden retry；重试耗尽后才落可见错误与任务失败记录。
- 只有已有远端 session、无 provider JSON error 的 Loop 主任务才允许一次 fresh-session retry。恢复尝试不传旧 `--session`、重发完整主任务 prompt；捕获新 `sessionID` 后保留旧 session、复制 UI 消息并用 `bindLoopTaskToSession` 移动任务记录。新 session 再次空响应不得继续 rollover。
- 可恢复的会话级空响应使用本地化 system 恢复提示，不追加看起来像最终 provider/model 配置错误的 trace；真实 provider JSON error 保持原错误展示和重试语义。
- 日志只记录 task/round、当前正文布尔值与长度、结构化终态和 stdout/stderr 长度，不记录完整模型正文或提示词。

### 验证方式
- 当 `conversationHasFinalConclusion=true`、`isLoopRun=true`、`currentAttemptHasAssistantAnswer=false` 时，`resolveOpenCodeSuccessfulExitOutcome` 必须返回 `retry`。
- 当前尝试出现非 thinking assistant 正文时返回 `complete`；重试计数达到上限后空响应返回 `fail`。
- 回放只有 `step_start` / thinking / `step_finish(reason=unknown)` 的当前轮 JSONL，即使历史会话已有合法 JSON，也不得把当前轮标记为 `end`。
- `shouldRecoverOpenCodeLoopMainSessionInFreshSession` 仅对 provider-clean、已有远端 session、未 rollover 的主任务返回 true；Loop 子任务、普通任务、provider error 和二次恢复必须返回 false。
- `bindLoopTaskToSession` 后源 task store 删除（无其他任务时），目标 session store 保留相同任务和新 `sessionId`。

### 关联资料
- `src/openCodeRunCompletion.ts`
- `src/extension.ts`
- `src/test/core/openCodeRunCompletion.test.ts`
- `.ch/docs/references/cli-runtime-reference.md`

## OpenCode 分组/子代理执行不能用父 JSONL 静默判断卡死

- 状态：有效
- 首次发现：2026-07-12
- 适用范围：OpenCode 1.17.18、`opencode run --format json`、分组/子代理任务、one-shot hidden retry

### 现象
- 父 `opencode run --format json` 已返回 `step_start`、assistant 文本和工具事件，之后连续 300 秒没有新的 stdout/stderr，插件报“kept returning progress”并终止本次尝试。
- 同一时间 OpenCode 自身日志仍持续记录子代理的文件读取、搜索、模型 stream 和 loop step；超时前 1 秒仍有活动，说明任务并未卡死。

### 根因
- OpenCode 分组/子代理在内部 session 中执行时，不保证把每个子代理活动实时转发到父 `run --format json` JSONL。
- 父 stdout/stderr 的静默只表示“当前没有父事件”，不能作为整个 OpenCode 任务的可靠心跳。固定 5 分钟活跃空闲超时会误杀正常长任务，并错误触发 hidden retry。

### 长期规避
- 只保留 60 秒启动 watchdog，用于识别进程启动后完全没有 assistant / error / status / progress 的配置或启动异常。
- 首个有效事件到达后立即解除外层 watchdog；后续生命周期只由 CLI exit/error、用户停止和扩展进程管理收口，不再根据父 JSONL 静默时长自动杀进程。
- 不通过读取 OpenCode 私有数据库或日志文件来补造心跳。OpenCode 1.18.32 在 provider 返回前没有 stdout JSON，插件只追加官方 `--print-logs`，把 CLI 写到 stderr 的 `timestamp=... level=` 行当作启动活动，并且不把它显示成 trace。

### 验证方式
- `resolveOpenCodeOneShotWatchdogTimeoutMs(false)` 返回 60 秒，传入已检测到的 `step_start`/progress 活动后返回 `null`。
- 回放包含首个 JSONL 活动、随后超过 5 分钟父流静默的分组任务时，不应再出现 `runPrompt-one-shot-idle-timeout`，任务应继续等待 OpenCode 自身退出或用户停止。
- 启动后 60 秒完全没有 stdout/stderr 的场景仍应进入 hidden retry，并保留可见 system 错误消息与日志。
- OpenCode 1.18.32 的真实任务可能在 60 秒后才写出第一条 stdout JSON。`--print-logs` 日志必须算 progress 并解除 watchdog，不能把这种静默误判成启动失败；最终 provider 错误仍以 stdout JSON `error` 为准。


### 关联资料
- `src/cli/opencodewatchdog.ts`
- `src/extension.ts`
- `src/test/cli/opencodeCommandRunner.test.ts`
- `.ch/docs/references/cli-runtime-reference.md`

## OpenCode `UnknownError` 要保留 server ref

- 状态：有效
- 首次发现：2026-07-09
- 适用范围：OpenCode `opencode run --format json`、自定义 OpenAI-compatible provider、hidden retry 错误展示

### 现象
- OpenCode stdout JSON 返回 `{"type":"error","error":{"name":"UnknownError","data":{"message":"Unexpected server error. Check server logs for details.","ref":"err_xxx"}}}`。
- 用户侧如果只看到通用退出码或只看到 `Unexpected server error`，无法把插件日志、OpenCode server 日志和 provider 侧请求串起来。

### 触发条件
- Provider/server 返回 OpenCode JSON error，但 stderr 为空、退出码为 1。
- hidden retry 已经记录 provider error 后，用户在下一次重试等待期间点击停止。

### 根因
- OpenCode 把部分 provider/server 失败写入 stdout JSON `error.data.ref`，这个 ref 是继续查 server 日志的关键线索。
- 停止动作是本地运行控制事件，不能反向覆盖或伪造成 provider 错误。

### 长期规避
- 非零退出时优先解析 stdout JSON `error`，错误气泡必须保留 `error.name`、`data.message`、`data.ref`，并继续保留可用的 `statusCode`、`metadata.url`、`responseBody`。
- 用户在 hidden retry 等待期间点击停止时，只记录为本地 stopRun，不要把停止动作误判成 provider `UnknownError`；已经落入 stdout 的 provider error 仍留在 OpenCode 日志用于诊断。
- 当前配置排查时只摘要 provider、model、baseURL host，不输出 `apiKey`。

### 验证方式
- `parseOpenCodeRunOutput` 覆盖 `UnknownError` / `Unexpected server error` / `ref`，`buildOpenCodeRunFailureMessage` 不应回退到 `CLI exit code`。
- AI 对话层最终 system message 应包含 `UnknownError`、provider message 和 `err_xxx`；空 stdout/stderr 仍应有可见 fallback 错误；`stopRun` 不应创建 provider 错误。

### 关联资料
- `src/cli/commandRunner.ts`
- `src/extension.ts`
- `src/test/cli/opencodeCommandRunner.test.ts`
- `src/test/session/sessionMessageActions.test.ts`

## OpenCode 自定义 provider 不能传裸 `--model`

- 状态：有效
- 首次发现：2026-07-09
- 适用范围：OpenCode `opencode run --format json`、自定义 OpenAI-compatible provider、UI 托管模型选择

### 现象
- `~/.opencode/config.json` 顶层 `model` 为 `myAPI/gpt-5.5` 时，终端直接运行默认 `opencode run --format json` 能成功，显式 `--model myAPI/gpt-5.5` 也能成功。
- 插件如果传 `opencode run --format json --model gpt-5.5 ...`，OpenCode 会绕开 provider-qualified 默认配置，返回 `UnknownError / Unexpected server error / err_xxx`。

### 触发条件
- OpenCode 配置使用自定义 provider，且 provider id 不是官方内置模型前缀。
- UI 或 managed model store 保存的是 provider 内部裸模型 key，例如 `gpt-5.5`。

### 根因
- OpenCode CLI 层使用 `provider/model` 选择 provider；本地 OpenAI-compatible endpoint 自身可能接受裸模型 `gpt-5.5`，但这不等于 OpenCode CLI 的 `--model gpt-5.5` 可定位到自定义 provider。
- Codex 能跑通是因为 Codex 走自己的 CLI/配置和模型选择逻辑，不复用 OpenCode 的 provider-qualified model 规则。

### 长期规避
- OpenCode 运行前应基于已生效 `config.json` 顶层 `model=provider/model` 和 `provider.<id>.models` 规范化 UI 选择：裸模型存在于 active provider 时传 `provider/model`。
- 裸模型不在 active provider 的 `models` 中时，应显示配置/模型不匹配诊断，不能把裸模型继续传给 `opencode run --model`。
- 不要把 `provider/model` 直接拿去调用底层 OpenAI-compatible endpoint；该写法只属于 OpenCode CLI provider 选择层。

### 验证方式
- `buildCliArgs("opencode", { model: "gpt-5.5", openCodeConfigContent }, "hello")` 应生成 `--model myAPI/gpt-5.5`。
- provider-qualified `myAPI/gpt-5.5` 应保持不变。
- 不在 active provider models 中的裸 `glm-5.2` 应产生可诊断错误，不应被错误映射或传入 OpenCode。

### 关联资料
- `src/cli/modelArgs.ts`
- `src/cli/commandRunner.ts`
- `src/extension.ts`
- `.ch/docs/references/cli-runtime-reference.md`

## OpenCode 推理力度不能按 adapter 或模型名猜测

- 状态：已规避
- 首次发现：2026-07-10
- 适用范围：OpenCode 模型选择、PanelState、`opencode run` 参数、配置切换

### 现象
- 同为 `@ai-sdk/openai-compatible` 的模型可能有不同 variants，也可能完全没有可调档位；把 OpenCode 固定显示为 low/high 会展示无效选项。
- 把 `--thinking` 或 `thinkingArgs.opencode.*` 当成推理力度会与 OpenCode 官方语义不一致；配置/模型切换后复用旧选择还会把无效 `--variant` 传给新模型。

### 触发条件
- 仅根据 provider `npm`、provider 名或模型名推断能力。
- PanelState 只增量更新 options，没有在 CLI、配置或模型变化时发送完整 Default-only 快照。
- 持久化键未包含 active config id 和精确 `provider/model`，或运行时未重新校验选择是否属于当前 options。

### 根因
- OpenCode 的 variant 集合由精确模型 metadata、模型版本和用户显式配置共同决定，adapter 只是协议层输入，不能证明后端接受哪些推理参数。
- `--thinking` 控制 thinking blocks 展示；实际力度参数是 `--variant <name>`，且不传 variant 才表示跟随 OpenCode 默认。

### 长期规避
- 优先读取 `opencode models <provider> --verbose` 的精确模型 metadata；失败时仅回退当前激活配置显式 variants，再失败则 Default-only。
- 能力身份至少包含命令/version、active config id、配置内容 hash、provider 和 model；异步结果应用前校验请求序号和完整身份。
- 选择按配置和精确模型隔离；null 删除持久值，失效选择自动清理。运行时只传当前有效非空值，且用户显式 `--variant` 优先。
- 不恢复固定 `thinkingModeOpencode` 或 `thinkingArgs.opencode.*`；不得从 legacy ThinkingMode 迁移或映射成 variant。

### 验证方式
- 覆盖 CLI metadata 优先、配置 variants 回退、未知模型 Default-only、配置/模型隔离、失效清理和异步竞态。
- 覆盖 Default 不传 `--variant`、有效值追加、`--variant value` / `--variant=value` 显式参数优先，以及 Codex / Claude 原行为。
- 脱敏 smoke 只使用 `opencode models <provider> --verbose` 实际返回的 variant；返回空 variants 时验证命令不带 `--variant`，不得臆造档位。

### 关联资料
- `src/cli/openCodeModelCapabilities.ts`
- `src/modelSelectionStore.ts`
- `src/cli/commandRunner.ts`
- `src/extension.ts`
- `.ch/docs/references/cli-runtime-reference.md`

## OpenCode `--auto` 不能写成“禁用权限系统”

- 状态：有效
- 首次发现：2026-07-10
- 适用范围：OpenCode 1.17.16、`src/cli/commandRunner.ts`、普通消息与 Loop 任务执行

### 现象
- 加入 `opencode --auto` 或 `opencode run --auto` 后，默认 `external_directory: ask` 的跨目录读写可以自动执行，容易被误写成“完全跳过权限”或“禁用权限系统”。
- 当用户配置、agent 配置或 OpenCode 默认规则显式拒绝某项权限时，请求仍会被阻止；例如 `.env` 等文件的显式 `read: deny` 保护不会被 `--auto` 绕过。

### 触发条件
- 把 OpenCode `--auto` 直接类比为 Claude `--dangerously-skip-permissions` 或 Codex `--dangerously-bypass-approvals-and-sandbox`，但没有核对 OpenCode 的 `ask` / `allow` / `deny` 语义。
- 为了“全部目录可读写”而在 runtime overlay 中无条件写入全局 `permission: "allow"`，覆盖用户已有的显式拒绝规则。

### 根因
- OpenCode `--auto` 的官方语义是自动批准**未被显式拒绝**的权限请求；它处理的是 `ask`，不是把 `deny` 改成 `allow`。
- `external_directory` 默认通常为 `ask`，所以 `--auto` 足以覆盖默认跨目录请求；但用户级、agent 级和内置显式拒绝仍属于独立安全边界。

### 长期规避
- 文档、UI 和代码注释统一使用“自动批准未被显式拒绝的请求”，不得写成“关闭权限”“绕过所有权限”或“所有文件无条件可读写”。
- 插件只在共享参数构建器集中注入并去重 `--auto`；runtime overlay 保留用户 `permission`，不得静默覆盖显式 `deny`。
- 若未来产品确需覆盖某一权限，只允许基于明确需求做最小范围规则（例如单独处理 `external_directory`），并单独评审安全影响；禁止顺带移除 `.env` 等保护。

### 验证方式
- 默认配置下，以工作目录 A 运行 `opencode run --auto`，验证可以读取并写入外部目录 B。
- 显式设置 `external_directory: deny` 后重复测试，确认请求被阻止；对 `.env` 等显式拒绝文件确认仍不可读取。
- 回归检查普通消息、并行任务、Loop 主任务/子任务与无 prompt 终端启动都只包含一次 `--auto`。

### 关联资料
- `src/cli/commandRunner.ts`
- `.ch/docs/references/cli-runtime-reference.md`
- `.ch/docs/design-docs/vscode-cli-extension-runtime.md`

## 配置中心不再安装或卸载 OpenCode MCP

- 状态：已下线。配置中心不再安装或卸载 MCP。模型档案 `~/.opencode/config.json` 不是官方全局 MCP 文件 `${XDG_CONFIG_HOME:-~/.config}/opencode/opencode.json`。CodeGraph 只读取用户磁盘上已有的 MCP 配置，不写回。

## npx 缓存损坏会把可用 MCP 误报为健康检查超时

- 状态：已确认，需在 MCP 排障时优先排除
- 首次发现：2026-07-11
- 适用范围：Claude/Codex/OpenCode 通过 `npx -y` 启动的 stdio MCP，尤其是 Context7 等频繁更新的 npm 包

### 现象
- `claude mcp list` 的健康检查出现单个 MCP 连接失败或超时。
- 直接执行对应 `npx -y <package>` 可能报 `ENOTEMPTY: directory not empty, rename .../.<package>-*`。
- MCP 包本身在 npm 或官方 Registry 中仍然存在，且删除损坏缓存后健康检查恢复。

### 触发条件
- `~/.npm/_npx/<hash>/node_modules/<scope>/<package>` 下同时存在旧包目录和 npm 临时 rename 目录。
- 上一次 `npx` 安装或更新被中断，留下半更新状态。

### 根因
- npm 在 `_npx` 缓存目录中更新包时需要 rename 临时目录；残留目录导致 rename 失败。
- 健康检查只看到 MCP 进程未按时完成初始化，容易误判为 MCP 服务或配置已经失效。

### 长期规避
- 对 `npx -y` MCP 的单点失败先运行对应 `npx -y <package> --help` 或等价启动探针。
- 如果看到 `ENOTEMPTY` / `rename`，删除对应 `~/.npm/_npx/<hash>` 损坏缓存目录后复测。
- 只有 npm/PyPI/官方 Registry 或供应商官方文档确认包名/端点失效时，才从用户自己的全局 MCP 配置删除。

### 验证方式
- 清理损坏 `_npx` 目录后重新运行 `claude mcp list`，确认失败项变为 `Connected`。

## TypeScript 构建不会自动删除已移除源码对应的 dist 产物

- 状态：已规避
- 首次发现：2026-07-11
- 适用范围：`npm run build`、`node --test dist/test/*.test.js`、已删除或重命名的 `src/test/*.ts`

### 现象
- 仓库根目录出现多个未跟踪的 `.tmp-loop-launch-*` 空目录。
- 当前源码已没有 `loopBoundaryRecord.test.ts`，但 `dist/test/loopBoundaryRecord.test.js` 仍存在并可被全量 `node --test dist/test/*.test.js` 执行。
- 旧测试使用 `fs.mkdtempSync(path.join(process.cwd(), ".tmp-loop-launch-"))`，测试进程异常退出或被中止时会把空目录留在仓库根目录。

### 触发条件
- 测试源码被删除或重命名后，只运行 `tsc -p ./` 增量覆盖输出，不先清理 `dist`。
- 后续直接按 `dist/test/*.test.js` 跑全量测试，导致陈旧 JS 测试产物继续参与执行。
- 测试 helper 把临时目录建在 `process.cwd()` 下，而不是系统临时目录；进程未进入 `finally` 清理路径时就会污染仓库根目录。

### 根因
- `tsc` 不负责删除 `outDir` 里已经没有源文件对应的旧输出。
- 旧 `dist/test/loopBoundaryRecord.test.js` 保留了仓库根目录临时目录创建逻辑。

### 长期规避
- `npm run build` 必须先清理 `dist`，再执行 `tsc -p ./`。
- 新增测试临时目录默认使用 `os.tmpdir()`；如确需建在仓库内，目录前缀必须加入 `.gitignore`，并确保异常路径可清理。
- 发现无对应 `src/test` 的 `dist/test/*.test.js` 时，优先清理 `dist` 后重建，不要按旧产物继续解释失败。

### 验证方式
- 运行 `npm run build` 后确认 `dist/test/loopBoundaryRecord.test.js` 不再存在。
- 运行 `find . -maxdepth 1 -type d -name '.tmp-loop-launch-*'`，确认仓库根目录没有残留临时目录。

### 关联资料
- `package.json`
- `.gitignore`
- `dist/test/loopBoundaryRecord.test.js`（已清理的历史生成物）

## Loop `running` 状态不能脱离当前运行所有权永久锁定 Tab

- 状态：已规避
- 首次发现：2026-07-13
- 适用范围：Loop 主任务 conversation tab、关闭 Tab、重置当前会话、任务队列、Extension Host 异常或重载后的任务记录

### 现象

- 任务 tab 已不再有主任务或子任务 CLI 进程，但任务记录仍为 `running`，关闭和重置会被静默拒绝。
- 任务记录已经是 `needs-review`、`error` 或 `stopped`，群聊已经显示“任务已中断，需要人工复核或继续”，但尚未异步退出的旧编排所有权仍让主 Tab 显示执行中。
- 旧 Webview 在重置请求发出时先清空本地消息；扩展端随后因同一锁定条件拒绝操作，用户切回原 tab 后又看到原会话，形成“重置无效”的假成功体验。

### 触发条件与根因

- Loop 的持久化 `running` 状态原本用于保护主任务与子任务之间没有单个 CLI 进程的编排空档。
- 如果编排路径出现未捕获异常，或 Extension Host 已不再拥有该任务的执行上下文，记录没有被写入 `error` / `stopped`，仅用持久化状态判断会把残留记录永久视为运行中。
- 如果运行所有权能覆盖明确中断终态，或者所有权只用任务 ID Set 表示，终止后立即恢复会出现两类竞态：旧运行仍显示执行中；旧运行的 `finally` 删除同一 task ID 时误删新恢复运行的所有权。子任务处于重试等待期时，缺少派发前终态门禁还会在等待结束后把 stopped 任务重新写回 `running`。
- 前端乐观清空会话并不能证明“新建空白 Tab + 关闭旧 Tab”已经在扩展端成功完成；前后端锁定状态短暂不同步时会放大这个问题。

### 长期规避

- 运行态必须由持久化任务状态和当前 Extension Host 的运行所有权共同判定。`runLoopPrompt` 从任务创建/恢复到收尾期间通过 `loopOrchestrationOwnership` 引用计数维护所有权，并与主、并行和交互 CLI 运行集合合并；`status=running` 且存在所有权时仍要保护编排空档，每个运行只能释放自己的句柄。
- `needs-review`、`error`、`stopped` 是明确中断终态，必须优先于残留所有权结束视觉运行态和关闭锁；每次主轮次、子任务轮次和重试派发前重新读取 Store，发现中断终态立即返回，禁止复活任务。
- 任务记录为 `running` 但没有任何当前运行所有权时，收敛为 `stopped`，清空活跃子任务 ID，并把仍为 `pending` / `running` 的子任务写入终态；不要继续保留关闭锁。
- `runLoopPrompt` 的未捕获异常必须把仍为 `running` 的任务写成 `error`，然后再释放运行所有权。
- 重置当前会话只能由扩展端成功完成新建空白 Tab、关闭旧 Tab 后通过 PanelState 和 `setMessages` 更新 Webview；请求发送前不得清空旧 Tab 消息或强制切换交互模式。编辑器上下文的下一次提示意图可以保留，但不能替代成功确认。

### 验证方式

- 构造 `status="running"` 且运行所有权集合为空的任务，确认状态收敛为 `stopped`，主任务 Tab 解除关闭和重置锁；同一任务存在主/并行/交互运行或编排所有权时仍保持锁定。
- 构造 `status="stopped" / "error" / "needs-review"` 且仍有旧所有权的任务，确认不再显示运行中；同一 task ID 先后获取两份所有权，释放旧句柄后新句柄仍存在。
- 断言 SessionTabs 在运行态判定后再读取任务状态，避免本轮已经收敛为 `stopped` 却把旧 `running` 回传给 Webview。
- 断言 Webview 的重置请求只发送消息并保留旧视图，Extension Host 拒绝时不会出现空白会话；成功时由回推状态切换到空白 Tab。
- 运行 `npm run build && node --test dist/test/session/conversationTabLock.test.js dist/test/loop/loopGroupChat.test.js dist/test/loop/loopOrchestrationOwnership.test.js dist/test/session/sessionMessageActions.test.js`。

### 关联资料

- `src/extension.ts`
- `src/loopGroupChat.ts`
- `src/loopOrchestrationOwnership.ts`
- `src/sessionTabs.ts`
- `src/webview/viewContentScript/eventBindings.ts`
- `src/test/session/conversationTabLock.test.ts`
- `src/test/loop/loopGroupChat.test.ts`

## 经典 Loop 子任务身份锁争用与等待巡检排障

- 状态：身份锁、待启动、attempt 回执、finishing 成功结算恢复及并发补位夹具修正已有构建和定向回归证据；真实宿主联调仍待验证。历史卡滞任务的具体因果仍待现场对时。
- 适用范围：经典 Loop 普通子任务身份目录持久写、待启动成员巡检及 attempt 结束回执识别。

### 排查判据

- 单独出现 `identity-lock-present` 不能证明该任务受控或必须使用 owner 事务。先核对身份类别与写入阶段。普通身份锁争用应归类为 `OrdinaryUpdateIdentityLockBusy` 并进行有界持久写重试；受控身份仍拒绝普通写入。不要手工删锁或改任务文件。
- 排查群聊显示继续但新成员未启动时，可查 `~/.sinitek_cli/logs/sinitek-cli.YYYY-MM-DD.log` 中的 `loop-main-dispatch`。这条 `INFO` 记录仅在 logger 已初始化且调试日志开启时写入，默认开关为开启；文件超过 10 MiB 后滚动为 `.1.log`、`.2.log` 等，需同时查当日分段。`taskKey` 是任务 ID 的 SHA-256 前 24 位十六进制，`invocationKey` 同样由该次主调用的 invocation ID 计算；在本机用 Node 对任务 ID 计算 `taskKey` 后，按 `taskKey + round + invocationKey` 配对 `review` 和 `outcome`，不要把同一 `round` 的不同 `invocationKey` 合并。例如合成的 `round=7` 中，调用 A 的 `review/validated` 与同键 `outcome/deferred_late_unread` 表示校验通过但整批暂缓；调用 B 即使也是 `round=7`，也要独立按自己的键判读。日志缺失不能倒推历史分支，可能是开关关闭、初始化前、保留期清理或该版本尚未记录。
- `review/validated` 只表示候选通过当时的校验，不证明入队。`review/rejected_invocation_capacity`、`rejected_capacity`、`rejected_current_state` 分别表示调用额度、当前容量或当前状态门禁拒绝。看 `outcome` 才能判断后续：`deferred_capacity`、`deferred_late_unread`、`deferred_active_conflict` 是整批暂缓；`committed` 且 `capacityDeferredCount > 0` 表示部分提交；`commit_rejected`、`identity_lock_retry_exhausted`、`version_retry_exhausted` 或 `commit_unconfirmed` 表示提交未确认或被拒绝，须与任务快照交叉核对。`enqueuedCount` 缺失与 `enqueuedCount: 0` 不同：正常返回的 outcome 会写出数字，0 表示没有确认到新 pending 成员；异常收尾时若提交结果尚未确定，该字段会省略。review 阶段省略此字段是正常的。
- `activeCandidateCount: 0` 只表示活动 ID 与候选 ID 没有直接交集，不能排除 `deferred_active_conflict`。活动成员也可能通过续接来源、相同 `conflictGroup` 或重叠 `writeFiles` 与候选冲突；结合 `firstConflictPosition`、系统提示及任务快照判读。`committed` 仅证明对应成员已持久化为活动索引中的 `pending`，不证明 executor / runner 已启动；继续按成员 ID 核对 attempt、Tab/runner 启动记录和成员状态，才可区分排队、启动后退出与界面显示滞后。
- 启动诊断已接入共享 `src/extensionHost/loopOrchestration.ts`、`src/logger.ts` 和 `src/extension.ts` 宿主回调。当前工作区 `package.json` 版本为 `1.11.5`，这只标识工作区快照，不代表某个版本已发布或现场宿主已加载该实现；排查时仍应核对实际运行产物含有诊断写入和 logger 字段白名单。事件写为 `INFO loop-subtask-tab`，字段 `phase=classic-attempt-startup`，即使调试日志关闭也会尝试持久化，但要求 logger 已初始化。查询 `~/.sinitek_cli/logs/sinitek-cli.YYYY-MM-DD.log` 及同日滚动分段 `.1.log`、`.2.log` 等。文件按 10 MiB 分段，日志保留清理也可能移除旧文件。
- `taskKey` 和 `subtaskKey` 都是对应原始任务 ID 或成员 ID 的 SHA-256 前 24 位十六进制。用合成占位 ID 计算两键后，可按任务、成员过滤启动阶段：`hash_id() { node -e 'process.stdout.write(require("node:crypto").createHash("sha256").update(process.argv[1]).digest("hex").slice(0,24))' "$1"; }; task_key=$(hash_id '<任务 ID>'); subtask_key=$(hash_id '<成员 ID>'); rg 'loop-subtask-tab' "$HOME"/.sinitek_cli/logs/sinitek-cli.YYYY-MM-DD*.log | rg 'classic-attempt-startup' | rg "$task_key" | rg "$subtask_key"`。再按 `round`、`tabId` 和 `attemptId` 对照任务快照及成员终态。这里的占位符不是现场数据。
- `preparing` 只有 `taskKey + subtaskKey + round`；`tab-ready` 还带 `tabId`，但二者都没有 `attemptId`，因此不能可靠分配到某次启动。进入 `waiting-lease` 后会为该次尝试生成独立 `attemptId`，并和 `tabId` 一起用于后续 `lease-acquired`、`attempt-reserved`、runner 证据及终态关联。同一成员同轮再次启动会使用新 `attemptId`，即使复用了同一 Tab 也应分开；不同成员则以不同 `subtaskKey` 分开。`attempt-reserved` 仅在任务写回后读到相同成员的 `classicAttemptId` 和 `classicAttemptPhase=launching` 才记录，证明该 attempt 已持久化预留。
- `interactive-runner-registered` 证明宿主登记了交互 runner。`opencode-process-handle` 只对非托管 OpenCode 在取得有效进程句柄时记录，证明进程交接，不证明 CLI 已接受提示；日志顶层 `pid` 是 Extension Host 进程号，不是该 CLI 子进程句柄。两种事件都不能替代匹配原生 ACK。Pi 请求 UUID 和 ACK 需按其独立参考查询。`exited-before-confirmation` 若带 `attemptId`，其 `outcome=cancelled`、`exception`、`returned` 分别表示确认前取消、抛错或未见确认信号便返回；若该事件没有 `attemptId`，它只标记准备阶段退出，不能挂到某个 attempt。`exception-after-confirmation` 表示已有 runner/进程观察后又发生异常，不等同于原生请求受理。
- 合成判读时，成员 A 的同一轮 `waiting-lease(attempt-A1, tab-X)`、`attempt-reserved(attempt-A1, tab-X)`、`interactive-runner-registered(attempt-A1, tab-X)` 是一次启动链；之后成员 A 在同一 Tab 出现 `waiting-lease(attempt-A2, tab-X)` 属于另一次启动，不能把 A1 的 runner 证据拼给 A2。成员 B 即使同轮且共用相同 CLI，也以自己的 `subtaskKey` 和 attempt 独立对照。与任务存储的当前 `classicAttemptId`、状态和结束回执匹配后，才能判定哪个 attempt 落入终态。
- 若手头只有宿主验证器或导出摘要，应先确认采集时间窗、筛选规则和行数/字符截断。旧摘要中缺少一行只说明该摘要未保留该行；它和完整原始日志中没有该事件不是同一证据。即使保留的原始日志没有启动事件，也要考虑运行版本、logger 初始化和日志保留情况，不能单凭缺失认定成员未启动或归因历史现场。合成替身收到请求只证明到达本地替身；宿主 runner 登记、有效进程句柄和原生 CLI ACK 是不同证据层级。
- 本机可用合成查询如下。以 `task_key=$(node -p "require('node:crypto').createHash('sha256').update(process.argv[1]).digest('hex').slice(0,24)" '<任务 ID>')` 计算 `taskKey`，再用 `rg 'loop-main-dispatch' "$HOME"/.sinitek_cli/logs/sinitek-cli.YYYY-MM-DD*.log | rg "$task_key"` 查看当日各段。对同一 `taskKey` 按 round 和 invocationKey 分组；例如 `candidateCount: 4`、`result: committed`、`capacityDeferredCount: 2`、`enqueuedCount: 2` 是部分提交，随后仅这两个成员出现 attempt/启动记录才证明已启动。示例标识均为占位，不据日志缺失归因现场。
- 对长期“待启动”成员，分别确认派发/排队占位与真实 runner、执行批次。内存中的启动依赖或队列占位不能单独作为 runner 正在执行的证据。
- 群聊展示 `continue` 或 helper 生成回执只证明决策表达/签发，不证明成员已提交或启动。带冻结上下文的新 helper 会在签发前一次列出全部 `DispatchIdConflict`；提交方应从候选中移除这些同 ID 冲突并保留独立项。`subtasks` 是批次计数依据，兼容单项别名 `subtask` 表示首项，不额外计为第二项；纠正首项时同步或省略别名，避免旧冲突残留。即使收到旧回执或直接 JSON，宿主仍按实时活动成员、当前未读汇报和执行权复核。候选 ID 命中主调用期间新到的未读汇报时，宿主可暂缓整批、保留汇报并说明原因；对照系统提示、汇报水位和成员 ID 判断，不要改 ID 抢用原会话或手改持久状态。
- 区分宿主暂缓与提交时，比较同一任务的前后快照及主沟通记录。正常 `continue` 提交通过当前调用/版本门禁后，在任务记录中一起持久化 `estimatedRemainingRounds` 与新 `pending` 成员，再写主沟通及群聊决策；因此仅有群聊 `continue` JSON 或 helper 回执不足以证明提交。暂缓分支可保留父任务运行、写入进度或确认已读汇报水位，却不更新预计剩余数或候选成员；`estimatedRemainingRounds` 是估算值，单独不表示候选数量或是否启动。查看同一批成员是否进入任务快照、同一时点是否出现暂缓系统提示，以及汇报 ID 是否仍未读。
- 区分已提交与实际启动，按成员 ID 对齐任务快照、主沟通、子任务沟通文件、attempt/启动记录和 Tab/runner。新成员已持久化为 `pending` 表示已提交，排队占位仍不代表执行器已启动；出现匹配 attempt 和 runner/Tab 启动记录后，若很快终止，再按同一 attempt 的结束回执和成员终态判断为启动后退出。只看面板状态、`continue` 文案或剩余轮次不能区分这些阶段；缺少后续记录时保留未知，不据此重派。
- 没有 attempt、启动时间且不在活动索引中的 `pending` 也可能已经成功交付。按 task/subtask 定向查运行回执、结束回合和自动关闭 Tab 日志，避免把显示状态当成从未启动的证明。有派发后的成功回执和唯一匹配结束回合，且没有活动执行或后续同 ID 派发时，巡检可按 CAS 补回原 attempt 到 `finishing` 并复用完成结算。证据不足保留原状，不手工改真实任务文件或重跑已交付工作。
- 核对“最新代码”时同时检查宿主实际使用的安装产物与工作区构建。版本号相同也可能缺少最后一次源码改动。普通存储更新返回的经典成员仍需携带 `rememberClassicSubtaskSource` 附加的内存来源标记，供后续并发写入合并。升级不会自动修复此前已经回退且无法通过原巡检条件的历史快照。见 [经典来源快照](../../../src/classicLoopSubtaskMerge.ts)。
- 对长期“等待中”成员，按任务 ID 和 `attemptId` 对齐最新执行记录。有效的同 attempt `end` 回执可能早于成员更新时间启动；核对回执结束时间不早于成员时间戳且不早于该回执的开始时间，不能只用开始时间与成员更新时间比较来拒绝回执。
- 历史失败复现是 CLI 已为精确 task/subtask/round/attempt 写入成功 `TaskRunRecord`，随后 `finalizeLoopSubtaskRun` 抛错，成员进入 `finishing` 而巡检未结算。当前修复已让巡检对 `running/finishing` 成员按成功回执对账，仅匹配 attempt 的回执进入带 attempt 校验的终态写回。
- 匹配成功结算会清理活动成员 ID、推进持久版本且不重复运行 CLI；缺失或不匹配回执继续保留 `finishing`，用户停止优先。仍需区分该项结算恢复与中止后新会话的执行权、外部 claim 及真实宿主交接门禁。
- 并发补位若只在内存测试中偶发 `pending`，先核对 `onStarted` 是否已为该 attempt 提交 `running`，再检查夹具 `updateTask` 是否把缺少内存来源标记的成员快照重复传入 `mergeLoopTaskRecordPatch`。经典成员合并由 Store 委托 `rebaseClassicSubtaskPatch`。若 runner 已启动且生产 `onStarted` 已提交 `running`，但夹具二次合并又保留旧 `pending`，应归类为夹具与来源标记契约不匹配；按真实存储路径保留任务级合并，并让该内存夹具使用传入的完整成员快照。不要因此放宽生产存储保护。只有真实存储读写或宿主运行也观察到状态未推进，才按调度失败继续追踪，并按 task ID、成员及 attempt 对齐派发、runner、持久写入和通知时间线。见 [Store 合并入口](../../../src/loopTaskStore.ts)。
- 新会话的外部 claim 释放后仅派发一次、持续占用超时不创建，以及配置恢复期间目标 Tab 转忙不派发，已有隔离协调器回归 8/8 和隔离构建证据。该测试证明受控夹具覆盖的入口分支，不能代替 Extension Development Host、真实 CLI 或跨进程 claim 联调；真实宿主验证仍是开放项。
- 把实际任务因果建立在同任务 ID、attempt、任务记录迁移与 runner/回执时间线上。当前这些回归发现不能反推某个未提供记录的历史任务由其中任一原因导致。

### 验证与关联资料

- `src/test/loop/loopTaskStoreIdentityTransactionSafety.test.ts`：身份事务安全新增回归 2 项通过。
- `src/test/loop/loopTaskSubtaskArrayMerge.test.ts`：旧成员数组合并及 attempt 保护回归 7/7 通过。
- `src/test/extensionHost/loopOrchestrationClassicRecovery.test.ts`：经典恢复定向回归 6/6 通过，包含成功回执、无 runner 待启动和结算异常隔离。
- `src/test/loop/classicSubtaskStuckRecoveryRegression.test.ts`、`src/test/extensionHost/loopOrchestrationClassicRecovery.test.ts`、`src/test/extensionHost/loopWaitWatchdog.test.ts`：修复报告执行 `node --test dist/test/loop/classicSubtaskStuckRecoveryRegression.test.js dist/test/extensionHost/loopOrchestrationClassicRecovery.test.js dist/test/extensionHost/loopWaitWatchdog.test.js`，53/53 通过。
- `src/test/loop/loopSubtaskTerminalWritebackRecovery.test.ts`：修复报告执行 `node --test dist/test/loop/loopSubtaskTerminalWritebackRecovery.test.js`，9/9 通过。
- 相关实现：`src/loopTaskStore.ts`、`src/extensionHost/loopOrchestration.ts`。
- 修复报告中的 `npm run build` 通过，且 `staleSource` 类型错误未再出现；完整 `npm run test:unit` 和真实 CLI/扩展宿主集成尚未执行。并发补位失败仍单独调查，真实宿主联调及新会话交接边界也未被本项合成回归覆盖。
- 并发补位夹具问题由第 23 轮定位并仅修正 `subtaskCliExecution.test.ts` 内存 `updateTask` mock。目标用例连续 10 次通过，文件回归 147/147，通知处置回归 7/7，`npm run build` 通过。夹具保留任务级合并并使用完整成员快照，生产来源标记及存储保护未改动。
- 第 25 轮新会话隔离入口测试 8/8、隔离构建通过，覆盖 Loop+ 外部占用释放后只派发一次、持续占用超时不创建，以及恢复配置期间目标 Tab 转忙不派发，且旧任务保持停止、没有写入。真实 Extension Development Host/CLI 联调与跨进程 claim 仍待完成。上述第 23、25 轮结果来自各自沟通报告，本轮文档同步没有重复运行测试。

## 经典 Loop 巡检通知已送达却没有后续主调用

- 状态：已交付，真实宿主联调待完成。

- 旧版 `delivered` 表示通知已写入原会话且宿主接受唤醒。诊断时按任务、会话和通知键对齐上一次主调用结束、控制器释放与下一次实际运行回执。仅看到监听器已接收或控制器启动，无法确认通知进入了主模型提示词。
- 对当前经典 Loop，先按任务 ID、工作区、CLI、原主会话及主 Tab 绑定核对通知归属和执行权，再检查任务仍为 `running`、没有 `userStopSource`、`runtimeInterrupted`、澄清等待、控制器或活动成员，且主 Tab 与提示交接均空闲。任一身份或恢复门禁不满足时保留待确认通知，不创建替代任务或改用新会话。原主会话中已有通知消息只证明消息已写入；当前 outbox 的 `delivered` 要等包含该通知的主调用成功回执后才确认。
- 自动压缩占用原主 Tab 时，巡检可把通知消息写入原会话，但该次唤醒会因 Tab 忙返回失败，通知仍未确认。压缩释放本身不会立即重试；下一次 Loop / Loop+ 共用巡检会以同一通知键重试，周期为 10 分钟。通知键同时作为消息 ID，重试复用原消息并避免重复恢复；10 分钟是巡检周期，不是固定恢复时限。
- 以可控收尾夹具核对两条路径。旧监听器应能在退出前处理通知，或在释放执行权后把待处理通知交给唯一恢复入口。无监听器时只走同一入口。消息已存且缺少新回执时保留原通知键，在途 runner 再次写盘也应保留该消息。
- 回归入口为 `src/test/extensionHost/classicLoopOrphanWakeHandoff.test.ts`，既有 12/12 项结果覆盖自动压缩占用及下一次通知处理恢复；检查通知消息只出现一次、原通知在成功回执前未确认、原主提示包含通知，且恢复恰好一次。本次复用该结果，未重跑测试。流程见[宿主等待巡检](../design-docs/loop-crash-recovery.md#宿主仍存活时的等待巡检)。

## 经典 Loop 中止后新会话执行过早命中收尾门禁

- 状态：已规避，需宿主联调和历史现场对时复核。
- 适用范围：经典 Loop 群聊停止、“新任务继续”入口、`runLoopPrompt` 编排所有权及 Loop+ 外部 claim 检查。

### 现象与根因

- 用户停止后任务记录立即显示 `stopped`，Webview 也立即显示“新任务继续”。旧编排 Promise 仍可能在等待 CLI 中止、子任务回报或其它收尾，`runLoopPrompt` 的 `finally` 尚未释放 `loopOrchestrationOwnership`。入口随后调用 `collectRunningTaskIds()` 仍能看到原任务，于是提示“当前任务状态已变化或仍在收尾”。
- 这是防止旧调用与新任务重叠的并发门禁。`userStopSource` 只说明停止来源，不能证明旧执行权已经释放，也不能作为绕过条件。现场记录没有把 UI 点击、拒绝事件和执行权快照绑定起来时，不得把该提示归因到某个历史任务或认定 runner 长期卡住。

### 现场证据边界

- 第一例历史任务的定向快照显示父任务 `stopped`、`userStopSource=group-chat`、`activeSubtaskIds=[]`，但没有新会话点击/拒绝事件或对应时刻的执行权记录。已有成员完成与关 Tab 记录不足以证明中止时仍有执行器收尾。
- 第二例历史任务的最新快照仍为 `running`，活动成员仍在，定向日志和消息中没有停止或拒绝事件。因此两例都不能单独证明用户报告的提示来自该任务。

### 长期规避与安全验收

- 新会话入口在确认后最多等待 5 秒，每 50ms 重新读取并核验原任务身份仍相同、状态仍为用户 `stopped`、当前面板仍有效、本地没有活动执行、目标 Tab 属于原 CLI 且空闲，并在 Loop+ 任务上检查适用的外部 claim，再创建独立新任务。5 秒是实现选取的上限，不是历史现场测量值。
- 回归覆盖 stopped 但旧执行权尚未释放时不抢跑、释放后同一请求只启动一次、等待期间状态或 session 身份变化仍拒绝，以及 Loop+ 外部 claim 保持拒绝。持久旧成员残留不能替代真实执行权，真实执行权持续占用才会超时并允许用户重试。首次身份读取必须深拷贝，避免共享对象变更绕过复核。现场核对还需按 task ID 对齐停止事件、按钮点击、拒绝处理和执行权释放时间。
- `npm run build` 及入口/协调器定向回归 123/123 通过。真实 Extension Development Host、CLI 联调和两例历史现场的点击/拒绝对时仍待完成。
- 本次真实宿主观察范围为 macOS arm64、VS Code 1.149.0。若扩展激活前出现 `listen EINVAL` 且宿主 socket 创建失败，已验证原因是隔离宿主 socket 路径过长；为这类启动错误缩短隔离路径别名及 `TMPDIR` 后宿主可启动。它与整应用崩溃前 `workspaceId=null`、`layoutSaved=false` 的布局持久化问题发生在不同阶段，后者应使用短实体运行根并保留短 `TMPDIR`。按错误出现阶段选择对应处理方式；这两种隔离夹具问题都不能据此归为插件崩溃，也不能推断为历史 Pi 中断的根因。
- 使用 `--extensionTestsPath` 启动时观察到 `DialogService: refused to show dialog in tests`。去掉该参数的启动驱动可显示原生确认框，但工作台与 Webview DOM 均未包含该弹窗。因此测试模式拒绝显示、原生对话框出现、DOM 未发现弹窗分别是不同观测，不能单独证明用户已经确认或新会话已派发。
- 验证新会话流程时应分别取证扩展已激活、确认界面确实显示、确认已被接受、独立新会话实际创建并派发这四个阶段。实际派发需由新的会话/Tab 身份及启动或 runner 证据确认。进程退出码、替身控制的占用释放时间、确认尚未完成时观察到零次启动，都不能单独作为产品通过或失败的结论。尚未有证据验证的弹窗恢复方式或测试替代路径不要写成已确认的修复方案。
- 关联入口：`src/extensionHost/loopGroupChatPanelCoordinator.ts`、`src/extensionHost/promptRunRuntime.ts`、`src/extensionHost/loopTaskStateMachine.ts`、`src/extension.ts`；计划见[已归档执行计划](../exec-plans/completed/2026-12/2026-12-15-bugfix-classic-loop-stuck-subtask-recovery.md)。

## 经典 Loop 成员成功后回到待启动或运行中

- 状态：已交付，历史写入因果仍待日志对时。若同一 attempt 已成功汇报、自动关 Tab，持久成员却显示 `pending` 或 `running`，并且已脱离 `activeSubtaskIds`，检查之后同一父任务是否有兄弟成员绑定会话或提交成员状态。
- 当兄弟成员绑定会话时暂时读不到父记录，调用方可从旧批次记录构造整份 `subTasks`。存储即使随后重读了最新父记录，也可能用旧数组替换成员，同时保留最新活动名单，使已完成成员回退并丢失汇报字段。身份目录锁争用是可能的读空条件。写端重试如果继续使用原数组，仍可能把旧成员写回。
- 按父任务、成员和 attempt 对齐成功报告、关 Tab、兄弟会话绑定和状态写入。对照前后快照中的状态、`updatedAt`、汇报字段、attempt 身份和活动名单。单条 `identity-lock-present` 无法定位覆盖写入，合法同 ID 重派应有新 attempt 并重新进入活动名单。
- 修复已在存储事务内基于最新父记录应用目标成员变更及 attempt 校验。`loopTaskSubtaskArrayMerge.test.ts` 定向回归 7/7 通过，覆盖两种旧状态、合法绑定、同 ID 重派及旧 attempt 拒绝。两个历史任务的具体写入因果仍待日志对时。调用链、复现边界及交付记录见[已归档执行计划](../exec-plans/completed/2026-12/2026-12-15-bugfix-classic-loop-stuck-subtask-recovery.md#旧成员数组覆盖证据第-8-轮纳入)。

## 经典 Loop 主任务等待状态按真实主模型调用投影

若主任务等待且成员全部显示完成，按成员 ID 对照最近启动、各轮结束及当前 CLI 消息。旧版复用成员时继承过上次的完成状态，后续补派还可能遗漏仍在执行的同级成员。该成员在新会话轮次产生消息时，十分钟巡检应保留其执行。

- 状态：已规避；首次发现：2026-12-05。
- 现象与根因：父任务在等待活动子任务期间需要保持 `running` 以保存编排所有权；群聊若直接把该持久化状态当成主模型正在运行，会把空闲主任务显示为“运行中”。恢复子任务交接如果先释放恢复所有权再订阅主循环观察器，恰好在间隙完成的子任务也会丢失唤醒。
- 长期规避：群聊主任务成员按主 Tab 当前调用状态显示“运行中”或“等待中”，等待态复用 pending 徽标样式。恢复批次交给主控制器前建立完成事件观察，再释放恢复所有权。容量计算把活动 ID 中的 `blocked` 子任务计入已占名额。
- 验证方式：`npm run build` 后运行 `node --test dist/test/loop/loopGroupChatPanelState.test.js dist/test/loop/loopGroupChatPanel.test.js dist/test/extensionHost/loopMainDecisionParsing.test.js dist/test/extensionHost/subtaskCliExecution.test.js dist/test/extensionHost/loopModelSwitchResume.test.js dist/test/extensionHost/loopCrashRecovery.test.js dist/test/loop/loopGroupChatCoordinator.test.js`。

## Loop 编排角色不能复用为模型角色

- 状态：已规避
- 首次发现：2026-07-12
- 适用范围：Loop Webview、模型持久化、`sendPrompt`、主从执行、续跑与自动唤醒

### 现象
- Codex Loop 同时展示“主任务模型 / 子任务模型”，同一任务不同角色可能收到不同模型。
- Claude 明明不支持插件侧模型选择，Loop 区域仍容易被通用模型 UI 逻辑误伤。
- OpenCode 的 `small_model` 容易被误解为 Loop 子任务模型，进而错误删除或映射。

### 根因
- 把 Loop 的主任务、子任务等编排角色，错误建模成通用模型角色。
- OpenCode primary/small 是 CLI 自身能力，与 Loop 主从编排无直接对应关系。

### 长期规避
- Claude 在 Coding/Loop 均不展示插件侧模型选择。
- Codex 在 Coding/Loop 复用同一个模型下拉，消息只传 `model`；普通轮次、子任务、续跑和唤醒全部沿用该值。
- OpenCode 在 Coding/Loop 均保留 primary/small 和各自思考力度；所有 Loop 对话角色使用 effective primary，small 只用于 OpenCode 内部请求。
- 历史 `selectedLoopByConfigId` / `loopRolesByConfigId` 可以继续归一化读取，避免旧文件崩溃，但不得进入 PanelState、Webview payload 或运行时选择。

### 验证方式
- Webview 覆盖 OpenCode 双模型、Codex 单模型、Claude 无模型三种 Coding/Loop 组合。
- 用带旧 `loopMainModel` / `loopSubtaskModel` 的兼容消息回放，确认运行输入只保留统一 `model`。
- 构造包含旧主/子选择的模型存储，确认 PanelState 只暴露通用 Codex 选择。

### 关联资料
- `src/webview/viewContentScript/modelManager.ts`
- `src/sessionMessageActions.ts`
- `src/extension.ts`
- `src/extensionHost/loopOrchestration.ts`
- `src/test/webview/opencodedualmodelwebview.test.ts`
- `src/test/session/sessionMessageActions.test.ts`

## 内部思考 wrapper 不能用通用 HTML 清洗

- 状态：已规避
- 首次发现：2026-07-12
- 适用范围：OpenCode JSONL text/reasoning、Codex reasoning、历史消息清洗

### 现象
- OpenCode `text` 事件可能直接返回 `<thinking>...</thinking>`，标签会原样显示在气泡中；同一事件还可能在思考块后继续包含可见正文。
- 如果简单删除所有尖括号内容，会破坏用户问题、代码片段和普通 `<div>` 等合法内容。

### 根因
- 外部 CLI 的内部思考协议与 assistant 正文共用 text 通道，旧解析器把整段都当作可见 assistant 文本。
- 通用 HTML sanitizer 无法区分协议 wrapper 与用户内容。

### 长期规避
- 只识别 `<thinking>`、`<think>`、`<analysis>`、`<reasoning>` 四类 wrapper，大小写不敏感。
- OpenCode 混合 text 按原顺序拆成 thinking 与 assistant；最终答复只收集 assistant 段。
- reasoning、Codex thinking 和历史消息只去除 wrapper 标签，不删除普通 HTML 或代码标签。

### 验证方式
- 回放 `~/.sinitek_cli/logs/sinitek-cli.opencode.2026-07-12.log` 中的 `<thinking>Mapping Codex loop model controls and execution flow</thinking>` 样本，确认可见文本无尖括号 wrapper。
- 覆盖混合思考+正文、纯思考、历史消息修复和普通 `<div>` 保留。

### 关联资料
- `src/thinkingMarkup.ts`
- `src/cli/commandRunner.ts`
- `src/codexReasoningContent.ts`
- `src/sessionStore.ts`
- `src/test/cli/opencodeCommandRunner.test.ts`
- `src/test/core/codexReasoningContent.test.ts`

## Loop 子任务不能在用户可见回复中直接提问

- 状态：已规避
- 首次发现：2026-07-12
- 适用范围：Loop 主从执行、子任务沟通文件、独立子任务 conversation tab

### 现象
- 子任务遇到需求不明、授权不足或依赖冲突时停止推进，却直接在 assistant 气泡里向用户提问。
- 主任务虽然会读取子任务沟通文件，但文件没有固定的待确认结构，难以稳定区分普通遗留问题与必须确认的阻塞事项。

### 触发条件
- 子任务提示词只要求结束前写执行报告，没有明确规定“有疑问立即结束”和“不得向用户提问”。
- 子任务运行在独立可见标签页，assistant 输出会正常形成气泡，因此任何直接提问都会绕过主任务统一复核。

### 根因
- 主从协议缺少疑问转交契约：没有定义触发边界、沟通文件字段、任务记录收口方式和唯一允许的最终回复。
- 现有 `end -> completed -> 唤醒主任务` 已能完成交接，问题不在调度状态，而在模型职责约束不足。

### 长期规避
- 仅当问题必须由主任务或用户确认后才能安全继续时，子任务立即停止；能依据现有事实和仓库规则判断的问题仍应自行处理。
- 待确认内容只写入沟通文件的 `## 待主任务确认`，至少包含问题、已知事实、影响/阻塞步骤、选项和推荐方案。
- 子任务按 completed 正常收口并使用固定中性 assistant 文本，不提问、不复述问题、不等待回复；主任务读取后自行决策，确需人工确认时走 blocked。
- 不使用问号、疑问词等启发式隐藏或替换流式消息，避免误伤正常技术说明和已经可见的子任务 assistant 气泡。

### 验证方式
- 断言子任务 model prompt 同时包含触发条件、沟通章节、任务记录更新、禁止提问和固定收口文本。
- 断言主任务 model prompt 必须处理待确认章节，并在确需人工确认时返回 blocked。
- 新建子任务沟通文件，确认默认包含状态为“无”的结构化 `## 待主任务确认` 章节。
- 运行 `npm run build && node --test dist/test/loopSkillIntegration.test.js dist/test/loop/loopTaskStore.test.js`。

### 关联资料
- `src/extension.ts`
- `src/loopTaskStore.ts`
- `src/test/loopSkillIntegration.test.ts`
- `src/test/loop/loopTaskStore.test.ts`
- `.ch/docs/product-specs/FEATURE_INVENTORY.md`

## Loop 子任务手动恢复必须复用自动重试的完成收尾

- 状态：已规避
- 首次发现：2026-07-13
- 适用范围：Loop 主从子任务、子任务 Tab、自动重试、用户手动恢复和主任务自动唤醒

### 现象
- 子任务在运行中被用户中止后，用户在该子任务 Tab 手动继续并成功完成，主任务可以被唤醒，但子任务 Tab 没有按统一成功收尾自动关闭。
- 相同子任务因执行错误触发自动重试并成功时，状态、Tab 关闭和主任务后续编排均正常，导致两种恢复方式的体验和资源清理不一致。

### 根因
- 自动重试在 `runLoopSubtaskWithRetry` 中直接执行子任务状态收尾和 Tab 自动关闭。
- 手动恢复在 `maybeWakeLoopMainAfterSubtaskContinuation` 中单独更新状态并唤醒主任务，遗漏了同一 Tab 生命周期收尾。

### 长期规避
- 自动重试和手动恢复成功都必须调用同一个子任务完成生命周期函数；先更新子任务记录和沟通记录，再固定关闭成功结束的子任务 Tab。
- 只在 `TaskRunStatus === "end"` 且存在目标 Tab 时关闭子任务 Tab；错误、停止或未找到目标 Tab 时不得关闭。这条规则只覆盖经典 Loop 的 `finalizeLoopSubtaskRun`，不覆盖 Loop+ 主任务中止已启动 attempt 后关闭该 Tab。
- 主任务是否继续仍由既有可恢复状态和主任务连续 AI 失败上限决定；Tab 收尾不得绕过或放宽这些守卫。

### 验证方式
- 单测覆盖成功结束时的状态更新先于 Tab 关闭、成功但无目标 Tab、错误/停止不关闭三种边界。
- 断言 `runLoopSubtaskWithRetry` 与 `maybeWakeLoopMainAfterSubtaskContinuation` 都接入共享收尾函数，且既有手动子任务 coding 路由仍会调用恢复唤醒。
- 运行 `npm run build && node --test dist/test/loop/loopSubtaskLifecycle.test.js dist/test/session/sessionMessageActions.test.js`。

### 关联资料
- `src/loopSubtaskLifecycle.ts`
- `src/extension.ts`
- `src/test/loop/loopSubtaskLifecycle.test.ts`
- `src/test/session/sessionMessageActions.test.ts`
- `.ch/docs/product-specs/FEATURE_INVENTORY.md`

## OpenCode 的 spawn cwd 正确但会话仍可能落到 `/`

- 状态：已规避
- 首次发现：2026-07-12
- 适用范围：OpenCode 1.17.18、VS Code extension host、`opencode run` one-shot / 并行 / Loop 路径

### 现象
- 插件 `cli-startup` 日志中的 cwd 是目标项目，但 OpenCode export 与数据库中的 session `directory`、assistant `path.cwd/root` 都是 `/`，`projectID` 为 `global`。
- 模型从文件系统根目录搜索，可能找到多个包含相同相对目录的仓库，并要求用户重新选择当前项目。

### 触发条件
- VS Code extension host 的环境变量继承了 `PWD=/`。
- child process 只通过 spawn option 设置正确 cwd，但继续原样继承旧 `PWD`。
- 使用 OpenCode `run` 创建或续接任务；普通 `debug info` 不一定暴露该问题。

### 根因
- OpenCode `run` 先按真实进程 cwd 创建 CLI 实例，随后其内部请求还会读取 `PWD` 解析工作目录。
- 当真实 cwd 是项目、`PWD` 却是 `/` 时，同一 OpenCode 进程会先记录项目实例，再创建一个根目录实例；新会话最终绑定到 `/`。
- 这不是 child process 忽略 spawn cwd，也不是插件 workspace key 本身丢失，因此只检查插件 cwd 日志会得到误导性结论。

### 长期规避
- 所有带 cwd 的 CLI child process 环境都应把 `PWD` 最后收敛为同一路径，调用方 env override 和 runtime overlay 不得再次覆盖它。
- OpenCode 并行启动日志必须包含 cwd，排查时同时核对插件日志、OpenCode `creating instance/fromDirectory` 日志和 session export 的 `directory/path`。
- 不通过直接修改 OpenCode 数据库修复历史会话；保证后续实际进程 cwd/PWD 正确，必要时新建底层会话。

### 验证方式
- 使用 mock child 同时记录 `process.cwd()` 与 `process.env.PWD`，传入错误 `PWD=/` 后断言两者仍等于目标 workspace cwd。
- 可在隔离 HOME/XDG 目录中用 OpenCode 1.17.18 和无效模型复现：stale `PWD=/` 会出现第二个 `directory=/` 实例，同步 `PWD` 后只创建目标项目实例。
- 运行 `npm run build && node --test dist/test/cli/opencodeCommandRunner.test.js`。

### 关联资料
- `src/cli/commandRunner.ts`
- `src/extension.ts`
- `src/test/cli/opencodeCommandRunner.test.ts`
- `.ch/docs/references/cli-runtime-reference.md`（OpenCode 段“cwd 是权威执行目录、child env `PWD` 必须收敛”条目）

## OpenCode 已解析 `todowrite` 但任务浮层仍可能被消息刷新覆盖

- 状态：已规避
- 首次发现：2026-07-12
- 适用范围：OpenCode one-shot、并行 tab、Loop 子任务、Webview 重载与会话消息刷新

### 现象
- `~/.sinitek_cli/logs/sinitek-cli.opencode.*.log` 中能看到完整 `tool_use/todowrite` 和 `state.input.todos`，工具 trace 也可能已经出现，但任务列表浮层没有显示或在切换/刷新后消失。
- 只验证 OpenCode JSONL 解析器会得到“任务已识别”的假阳性，不能证明对应 tab 的 Webview 浮层真正收到并保留了列表。

### 触发条件
- 任务列表和工具 trace 使用两条独立 Webview 消息，专用任务消息丢失、Webview 重建或 tab 刷新时没有回放来源。
- `setMessagesForTab` 在运行中无条件重置 task-list runtime state，而 OpenCode 的 `todowrite` 更新通常比 Codex 稀疏，清空后可能长时间没有下一条事件补回。

### 根因
- 任务解析、tab 定向消息和浮层状态原先只有分层单测，没有覆盖“真实工具事件 -> trace/message -> Webview task-list DOM”的完整可见链路。
- external 任务列表被当作可由历史 assistant 文本重新推导的自动列表处理，但 OpenCode 明细只存在于结构化工具事件，普通消息刷新无法重建。

### 长期规避
- 保留 `taskListUpdate` 主通道，同时让同一 `traceSegment` 携带 `taskListItems`，只要对应 tool trace 能送达，活动 tab 就能原子恢复浮层。
- 扩展宿主按 tab 缓存仍在运行的最新 OpenCode 列表；panel state 重建后定向重放，运行结束时立即释放。
- Webview 的 `setMessagesForTab` 仅在 tab 空闲或列表不是 external 来源时重置任务状态；`runStatus` 完成路径继续负责关闭浮层。
- 记录 `opencode-task-list-forwarded` 调试日志，现场至少核对 `source`、`tabId`、`itemCount`、`completedCount`，不要只看原始 CLI 日志。

### 验证方式
- 使用真实 `part.state.input.todos` 形状确认 parser 同时产出 tool trace 与 `{ text, done }[]`。
- 断言专用任务消息和 trace 元数据都调用同一 Webview 更新函数，并实际检查 panel display、details open、任务数量和完成状态。
- 在 external 列表显示期间模拟运行中的 `setMessagesForTab`，确认列表保留；将 tab 切为空闲后再次刷新，确认列表按既有规则清空。
- 执行 `node --test dist/test/cli/openCodeTaskList.test.js dist/test/core/openCodeTabStream.test.js dist/test/webview/openCodeTaskListOverlay.test.js dist/test/cli/opencodeCommandRunner.test.js`。

### 关联资料
- `src/cli/openCodeTaskList.ts`
- `src/openCodeTabStream.ts`
- `src/extension.ts`
- `src/webview/viewContentScript/taskListAndUi.ts`
- `src/webview/viewContentScript/coreRuntimeState.ts`
- `src/webview/viewContentScript/traceRendering.ts`
- `src/test/webview/openCodeTaskListOverlay.test.ts`

## 产品改名不能只机械替换持久化键和本地目录

- 状态：已规避
- 首次发现：2026-07-14
- 适用范围：Loop 任务存储、通信 artifact、设置、模型选择、任务运行记录、会话消息与公开命令

### 现象
- UI 已经显示 Loop，但新旧版本分别使用 `loop-*` 与 `lobster-*` 目录，直接改常量会让历史任务从列表消失、沟通 artifact 断链。
- TypeScript 全量改名仍可顺利编译，但旧 JSON 中的 `lobsterTaskId`、模式值、设置键和模型字段不会自动变成新的 `loop*` 字段。

### 触发条件
- 只做标识符、文件名和字符串的全仓替换，没有先枚举所有 JSON/本地文件读取边界。
- 只让新路径可写，没有在任务列表、恢复和清理之前迁移旧任务存储与通信树。
- 删除旧公开命令 ID，导致用户已有快捷键或外部调用失效。

### 根因
- 本地目录、JSON key、枚举值和命令 ID 都是跨版本契约，不是纯内部实现名。
- 编译器只能验证新源码内部一致，无法证明历史磁盘数据仍能被发现和规范化。

### 长期规避
- 新写入统一使用 Loop；旧 Lobster 字面量只集中在 `src/loopLegacyMigration.ts` 和迁移事实文档，不允许散回业务模块。
- 读取 JSON 时先递归迁移旧前缀键，新键与旧键同时存在时始终以新键为准；仅对已知协议值迁移旧模式与群聊动作，不改写用户正文。
- 首次枚举任务时先迁移通信目录，再按 workspace、CLI、session 将旧任务写入新 Store；目标冲突时保留 `.pre-loop-migration` artifact，验证新记录可读后才删除旧 Store 文件。
- 新命令进入 `package.json` 和命令面板，旧命令只在运行时注册隐藏别名。

### 验证方式
- 构造旧目录、旧 Store、旧通信文件和旧 JSON 字段，执行迁移后确认新路径存在、旧路径消失、任务可恢复且新写回不再包含旧键。
- 扫描全仓旧术语，结果只允许命中集中兼容模块与说明迁移边界的事实文档。
- 执行 `npm run build` 和 `node --test dist/test/loop/loopLegacyMigration.test.js dist/test/loop/loopTaskStore.test.js dist/test/core/toolSettings.test.js dist/test/core/workspaceSettingsStore.test.js dist/test/extensionHost/opencoderolemodelruntime.test.js dist/test/core/codexReasoningContent.test.js`。

### 关联资料
- `src/loopLegacyMigration.ts`
- `src/loopTaskStore.ts`
- `src/test/loop/loopLegacyMigration.test.ts`
- `src/test/loop/loopTaskStore.test.ts`
- `.ch/docs/exec-plans/completed/2026-07/2026-07-14-feature-loop-naming-migration.md`

## 计费终态错误不能进入隐藏重试或充当恢复进度

- 状态：已规避
- 首次发现：2026-07-14
- 适用范围：Codex app-server 可见错误、通用 hidden retry、one-shot / 并行 / 交互运行

### 现象
- LLM proxy 返回 `402 Payment Required: model pool ... requires 1 points, remaining 0` 后，插件不断重试；界面长期停在 `1/5`，不会推进到 `2/5` 或耗尽上限。
- 同一故障在四个会话约十分钟内排队 110 次，日志反复出现 `failedAttempt=2`、`nextAttempt=3`、`retryCount=1`。

### 触发条件
- provider 返回 HTTP 402、Payment Required 或明确余额/积分耗尽。
- Codex Runner 先把错误文本通过普通 trace 展示，随后以失败结束回合。
- 外层交互重试把所有非 thinking trace 当作正常进度，并在异常处理前据此清零累计次数。

### 根因
- 通用错误资格判断过去只排除取消、Runner 释放和 ENOENT，未区分不可自行恢复的计费终态错误。
- 可见错误和正常工具 trace 共用 `normal` 类型；错误文本本身把 `attemptHadNormalReply` 置为 true，第二次失败时先把计数从 1 清零，再重新加到 1，形成无限循环。

### 长期规避
- Runner 的可见错误必须使用结构化 `error` trace；展示层可以继续使用普通错误气泡，但恢复计数只能消费 assistant 正文或非错误进度。
- HTTP 402、Payment Required、明确 insufficient credits/balance/points、积分需求大于零且 remaining 为零必须直接收口；不得依赖退避等待余额自行恢复。
- 429、连接中断和其他暂时性错误仍可按既有上限退避，不能用宽泛的 `remaining 0` 文本匹配误杀并发槽位等非计费错误。

### 验证方式
- 断言精确样本 `unexpected status 402 Payment Required: llm proxy error: model pool gpt-5.6-sol requires 1 points, remaining 0` 不具备 hidden retry 资格。
- 断言 Codex 可见错误 trace 的 kind 为 `error`，429、ECONNRESET 和普通网络错误仍可重试。
- 执行 `npm run build && node --test dist/test/core/hiddenRetry.test.js dist/test/core/panelDiagnostics.test.js dist/test/interactive/codexRunnerRuntime.test.js`，再运行 `npm run test:unit`。

### 关联资料
- `src/panelDiagnostics.ts`
- `src/interactive/codexRunner.ts`
- `src/interactive/codexRunnerRuntime.ts`
- `src/extension.ts`
- `src/test/core/panelDiagnostics.test.ts`
- `src/test/interactive/codexRunnerRuntime.test.ts`
- `.ch/docs/references/cli-runtime-reference.md`（Codex 段“可见错误走结构化 `error` trace、计费终态直接收口”条目）

## npm 启动的命令解析测试必须隔离 npm 前缀变量

- 状态：已规避
- 首次发现：2026-07-17
- 适用范围：`commandResolution.test.ts`、用户级 npm/pnpm bin 优先级测试

### 现象
- 直接运行 `node --test` 通过，但 `npm test` 中“优先 npm user bin”和“回退 PATH”的测试解析到开发机器真实的 npm global bin。

### 根因
- npm 会向子进程注入 `npm_config_prefix`；命令解析器按设计优先它而非 `HOME/.npm-global/bin`。测试只覆写 `HOME` 和 `PATH`，没有清空 `npm_config_prefix`、`NPM_CONFIG_PREFIX`、`PNPM_HOME`，所以夹具不再代表预期环境。

### 长期规避
- 所有模拟用户级命令路径的测试都必须快照、清空并在 `finally` 恢复 `HOME`、`PATH`、`npm_config_prefix`、`NPM_CONFIG_PREFIX`、`PNPM_HOME`。不要为了测试而降低生产解析器对显式 npm/pnpm 前缀的优先级。

### 验证方式
- 执行 `npm run build && node --test dist/test/cli/commandResolution.test.js`，再执行 `npm test`。

## 同版本 VSIX 强装后人工交互弹窗可能卡在运行时 / webview 版本边界

- 状态：需部署时检查
- 首次发现：2026-08-10
- 适用范围：Codex / Claude / OpenCode Vibe 人工交互弹窗、VS Code extension 同版本本地强装、webview runtime

### 现象
- OpenCode 已按人工交互要求输出 2-3 个问题和选项，但界面只显示普通 assistant 气泡，没有弹出表单。
- OpenCode one-shot 日志可能已出现 `assistant-chunk` 和 `runPrompt-exit`，但用户看不到 `humanInteractionOverlay`。

### 触发条件
- 修改扩展后用同一版本号执行 `code --install-extension dist/sinitek-cli-tools-<version>.vsix --force`。
- 当前 VS Code 窗口或 webview 没有重新加载，导致后端 extension host、安装目录代码、已打开 webview script 可能不在同一版本。
- 人工交互链路缺少分段日志时，无法快速区分“未解析出表单”“后端已发请求但前端未收到”“前端收到但 DOM/CSS 未显示”。

### 根因
- VS Code 同版本强装只替换安装目录，不保证已经打开的窗口和 webview 立即加载新 HTML/script。
- OpenCode 自然语言 fallback 依赖后端解析 assistant 文本并向 webview 发送 `humanInteractionRequest`，任一侧版本不一致都会表现为普通消息而非表单。
- OpenCode one-shot 在 stdout 中检测到真实 `sessionID` 后会把本地 draft 消息迁移到真实 session；如果运行态仍拿旧 draft 数组做自然语言人工交互判断，就会出现 `assistant-chunk` 已写出、但 `runPrompt-one-shot-natural-human-interaction-skip` 报 `reason:"no-assistant-message"` 的假阴性。

### 长期规避
- 本地强装同版本 VSIX 后，必须执行 `Developer: Reload Window`，再重测人工交互弹窗。
- 排查时按日志事件分段判断：`runPrompt-one-shot-session-target-synced` 表示 OpenCode 真实 session 已同步到 one-shot 运行态；`runPrompt-one-shot-natural-human-interaction-prepared` 表示后端已解析表单并准备请求；`humanInteraction-request` 表示后端已发请求；`human-interaction-request-received` 表示 webview 已收到并尝试显示；`runPrompt-one-shot-natural-human-interaction-skip` 表示 one-shot 后端未能从最终助手消息构建表单。
- OpenCode one-shot/parallel 改动后，用包含 A/B/C 选项的问题输出做回归，确保能生成 radio 字段并移除普通 assistant 提问气泡。

### 验证方式
- 执行 `npm run build`。
- 执行 `node --test dist/test/extensionHost/promptOneShotRuntime.test.js dist/test/core/humanInteraction.test.js dist/test/webview/multiAgentSettingWebview.test.js`。
- 重新打包并强装 VSIX 后，检查安装目录包含 `runPrompt-one-shot-session-target-synced`、`runPrompt-one-shot-natural-human-interaction-prepared`、`humanInteraction-request`、`human-interaction-request-received`、`runPrompt-one-shot-natural-human-interaction-skip`。
- 重载 VS Code 窗口后，用 OpenCode 发送“写一首诗，你来问我一些要求帮你更精准写出我想要的诗”，确认出现表单弹窗。

### 关联资料
- `src/extension.ts`
- `src/extensionHost/promptOneShotRuntime.ts`
- `src/webview/viewContentScript/settingsAndOverlays.ts`
- `src/test/extensionHost/promptOneShotRuntime.test.ts`
- `src/test/core/humanInteraction.test.ts`
- `src/test/webview/multiAgentSettingWebview.test.ts`

## Webview 行级 label 包多个 select 会导致后一个下拉无法打开

- 状态：已规避
- 首次发现：2026-08-10
- 适用范围：主聊天面板模型/思考力度选择器、配置视觉编辑器中的 Ant Design Select

### 现象
- OpenCode 主/子模型旁的“思考力度”下拉点击后没有展开，看起来像配置已存在但 UI 不响应。
- 配置页日志只出现 `config-view-debug` 同步事件，没有进入对应控件的点击诊断，容易误判为配置数据问题。

### 触发条件
- 使用 `<label for="modelSelect">` 包住整行，并在同一 label 内同时放模型 `<select>` 和思考力度 `<select>`。
- Ant Design tags/multi Select 也放在外层 `<label>` 容器内时，点击/焦点行为可能被 label 转发或干扰。

### 根因
- HTML label 的点击会关联到 `for` 指向的控件；当一个 label 内包含多个交互控件时，点击非目标控件也可能被转发到目标控件。
- 对 OpenCode 主模型行来说，点击思考力度 select 会被转发到模型 select，因此思考力度自己的下拉无法稳定打开。

### 长期规避
- 不要用行级 label 包多个交互控件；行容器用 `div`，只给文字标签使用 `<label class="... " for="目标控件">`。
- 新增模型/思考力度组合控件时，测试中断言不存在 `<label class="open-code-model-row"` 这类整行 label。
- 配置页非 hash app 脚本变更后要带版本参数，避免 Webview 缓存继续执行旧 `config-app-ui.js`。

### 验证方式
- 执行 `npm run build`。
- 执行 `node --test dist/test/webview/opencodedualmodelwebview.test.js dist/test/webview/codexdualmodelwebview.test.js dist/test/webview/cliPageStaticRenderCoverage.test.js dist/test/webview/openCodeThinkingWebview.test.js`。
- 配置页相关变更还需执行 `node --test dist/test/config/opencodeconfigvisualeditor.test.js dist/test/config/cliPageConfigCoverage.test.js`。

### 关联资料
- `src/webview/viewContentHtml.ts`
- `src/webview/configView.ts`
- `media/config/assets/config-app-ui.js`
- `src/test/webview/opencodedualmodelwebview.test.ts`
- `src/test/webview/codexdualmodelwebview.test.ts`
- `src/test/webview/cliPageStaticRenderCoverage.test.ts`

## OpenCode 配置正确但主面板 variants 为空时要检查 role override

- 状态：已规避
- 首次发现：2026-08-10
- 适用范围：OpenCode 主面板模型选择、动态 thinking variants、`~/.sinitek_cli/models.json`

### 现象
- `~/.opencode/config.json` 或 `~/.opencode/__config/<id>.json` 中主模型已经声明 `variants`，但主面板“思考力度”下拉点开仍没有选项。
- 日志里 `opencode run` 可能实际使用配置默认主模型，但 UI store 仍保留旧的 `openCodeRoleModelsByConfigId.<configId>.main`。

### 触发条件
- 旧 Webview label 转发或其它 UI 状态错误把 OpenCode main role override 写成了当前配置的 `small_model`。
- 后续配置文件已经恢复为 `model=<主模型>`、`small_model=<子模型>`，但 role override 仍优先覆盖配置默认主模型。

### 根因
- `resolveOpenCodeRoleModelsForConfig` 会优先读取 `openCodeRoleModelsByConfigId`，导致主面板使用 stale override 对应模型的 variants。
- 如果 stale override 指向子模型，而子模型没有主模型的 `xhigh/max/ultra` variants，thinking select 会被同步为空或只显示错误档位。

### 长期规避
- 当 OpenCode 配置文件与主面板表现不一致时，同时检查 `~/.sinitek_cli/models.json` 的 `openCodeRoleModelsByConfigId`。
- 解析 OpenCode role model 时，若某个 role override 正好镜像到当前配置的相反默认 role，自动清理该 stale override，回到配置默认模型。
- 回归测试要覆盖 `model=provider/sol`、`small_model=provider/luna`，但 store 中旧 `main=provider/luna` 的场景。

### 验证方式
- 执行 `npm run build`。
- 执行 `node --test dist/test/extensionHost/opencodethinkingintegration.test.js dist/test/webview/opencodedualmodelwebview.test.js dist/test/webview/openCodeThinkingWebview.test.js`。
- 复测 OpenCode 主面板时，切换到 OpenCode 或重载窗口后确认主模型 thinking 下拉出现配置中的 variants。

### 关联资料
- `src/extensionHost/modelSettings.ts`
- `src/test/extensionHost/opencodethinkingintegration.test.ts`
- `src/cli/openCodeModelCapabilities.ts`
- `~/.sinitek_cli/models.json`

## OpenCode thinking capability 异步回调要先同步 host 状态再刷新面板

- 状态：已规避
- 首次发现：2026-08-10
- 适用范围：OpenCode 主面板动态 thinking variants、`createModelSettingsHost`、异步 capability 解析

### 现象
- 本机 `~/.opencode/__config/<id>.json` 已配置模型 `variants`，直接解析 capability 能得到 `xhigh/max/ultra`，但主面板“思考力度”下拉仍为空。
- 日志里 OpenCode 运行路径已经使用正确主模型，排除配置文件和 role override 后仍复现。

### 触发条件
- `refreshOpenCodeThinkingState` 启动异步 `resolveOpenCodeThinkingCapability(...).then(...)`。
- 异步回调只更新 `createModelSettingsHost` 闭包里的 `openCodeThinkingState`，随后直接调用 `postPanelState()`。
- `postPanelState()` 内部重新进入 wrapped host 方法时会先 `syncFromDeps()`，从 extension 全局状态读回旧的 loading/空状态，覆盖刚解析出的 variants。

### 根因
- `createModelSettingsHost` 的 wrapper 只会在同步函数返回或 awaited promise finally 时自动 `syncToDeps()`；异步 fire-and-forget 回调不在 wrapper 生命周期内。
- capability 回调中如果没有显式 `syncToDeps()`，解析结果不会进入真实 panel state，刷新面板时仍看到旧状态。

### 长期规避
- 在 host 内部 fire-and-forget 异步回调里修改闭包状态后，若马上触发 `postPanelState()` 或其它依赖 deps getter 的流程，必须先显式 `syncToDeps()`。
- 回归测试要覆盖完整 `refreshOpenCodeThinkingState` 异步路径，而不是只测 capability parser 或纯 webview select 同步。
- 本机复现可用真实 OpenCode config 跑 host refresh，确认 `openCodeThinkingState.disabled=false` 且 `options` 非空。

### 验证方式
- 执行 `npm run build`。
- 执行 `node --test dist/test/extensionHost/opencodethinkingrefreshstate.test.js dist/test/extensionHost/opencodethinkingintegration.test.js dist/test/webview/opencodedualmodelwebview.test.js dist/test/webview/openCodeThinkingWebview.test.js`。
- 用真实 `~/.opencode` 配置调用 `resolveOpenCodeThinkingCapability` 与 `refreshOpenCodeThinkingState`，确认主模型 variants 均为非空。

### 关联资料
- `src/extensionHost/modelSettings.ts`
- `src/test/extensionHost/opencodethinkingrefreshstate.test.ts`
- `src/cli/openCodeModelCapabilities.ts`

## Webview 的 display 规则会盖住 hidden，模型选择会在“补充需求”里露出来

- 状态：已规避
- 首次发现：2026-09-25
- 适用范围：Loop / Loop+ 群聊面板、使用 `hidden` 切换可见性的 Webview

### 现象
- Loop 与 Loop+ 群聊点击“补充需求”时，确认框仍然显示“继续使用的运行配置 / 主子模型”选择。
- 该选择本应只在点击“继续”时出现。“我要提问”已经改成独立对话弹窗，不再进入这个确认框。

### 触发条件
- 同一个弹窗用 `element.hidden` 隐藏 `#continueModelChoice`。
- 样式里有 `.model-choice { display: flex; }`，且没有让 `[hidden]` 使用 `display: none !important`。

### 根因
- 当前 Chrome / VS Code Webview 里，作者样式的 `display: flex` 会覆盖 `[hidden]` 的默认 `display: none`。
- `hidden=true` 时计算样式仍是 `display: flex`，所以模型选择继续可见。

### 长期规避
- 使用 `hidden` 控制显隐的 Webview 必须声明 `[hidden], .model-choice[hidden] { display: none !important; }`。
- 不要给会被 `hidden` 隐藏的元素写 `display: ... !important`，除非选择器同时包含 `[hidden]` 且优先级更高。
- “补充需求”只调用 `setContinueModelChoiceVisible(false)`；只有“继续”调用 `setContinueModelChoiceVisible(true)`。“我要提问”不再复用这个弹窗。

### 验证方式
- `npm run build`
- `node --test dist/test/loop/loopGroupChatPanel.test.js`
- 用 Chrome 计算样式确认 `hidden` 的 `.model-choice` 为 `display: none`。

### 关联资料
- `src/webview/loopGroupChatPanelStyles.ts`
- `src/webview/loopGroupChatPanel.ts`

## 主任务刷新会在补充需求弹窗恢复前把它写成已关闭

- 状态：已规避
- 首次发现：2026-09-30
- 适用范围：Loop / Loop+ 群聊“补充需求”“继续执行”弹窗

### 现象
- 群聊里打开“补充需求”后，弹窗有时自己关掉，已输入内容也丢了。
- “继续执行”仍和“补充需求”共用这套弹窗状态。“我要提问”已改成独立对话弹窗，并用自己的 `askDialog` 状态恢复草稿，不再受这段状态影响。

### 触发条件
- 弹窗还开着时，主任务或子任务状态落盘，宿主调用 `refreshOpenLoopGroupChatPanelForTask`。
- 这次刷新会整页重写 Webview HTML。页面可见性变化或卸载也可能赶在下一帧之前发生。

### 根因
- 新页面先把 `continueDialogOpen` 设为 `false`，真正的 `restoreDialogState()` 放在 `requestAnimationFrame` 里。
- `visibilitychange` 和 `beforeunload` 会先调用 `saveDialogState()`，把尚未恢复的关闭状态写回 `vscode.getState()`。
- 主任务连续刷新时，下一次页面就读到 `open: false`，弹窗不再出现。

### 长期规避
- 在注册 `visibilitychange`、`beforeunload` 和自动刷新之前，同步调用 `restoreDialogState()`。
- `dialogStateRestored` 变成 `true` 之前，`saveDialogState()` 必须直接返回，不能覆盖已保存的打开状态。
- 不要再把弹窗恢复留到下一帧；滚动位置恢复可以继续留在 `requestAnimationFrame`。
- 2026-10-13 补充：继续弹窗打开时必须主动请求刷新；不能因 `continueDialogMode === "continue"` 跳过运行配置区域的局部补丁，否则修改主子模型后弹窗一直显示旧值。替换区域时保留原/新配置选择、单选焦点和 `hidden`，避免定时刷新把选择重置，或让模型区域在补充需求弹窗重新露出。

### 验证方式
- `npm run build`
- `node --test dist/test/loop/loopGroupChatPanel.test.js`
- 主任务运行中打开“补充需求”，等待群聊因主任务事件刷新后，弹窗和已输入内容仍在。
- 在继续弹窗打开期间更改当前主子模型，确认配置摘要更新且说明、选择和焦点保留；原配置不可用时回退新配置。

### 关联资料
- `src/webview/loopGroupChatPanel.ts`
- `src/test/loop/loopGroupChatPanel.test.ts`
- `src/extension.ts` 中的 `refreshOpenLoopGroupChatPanelForTask`

## 建议模板


```md
## <坑点标题>

- 状态：有效 / 需部署时检查 / 已规避 / 需观察
- 首次发现：YYYY-MM-DD
- 适用范围：模块 / 环境 / 脚本 / 版本

### 现象
- 看到什么报错、错误行为或异常结果？

### 触发条件
- 在什么前提下会出现？

### 根因
- 已确认的根因是什么？如果只是推断，要明确写“推断”。

### 长期规避
- 以后应该怎么做，才能避免再次踩坑？

### 验证方式
- 修改后如何确认这个坑已被规避？

### 关联资料
- 相关代码路径、runbook、issue、设计文档、外部链接
```

## 历史归档入口

- [PITFALLS_HISTORY.md](./PITFALLS_HISTORY.md)：已修复、已废弃、仅历史版本有效条目，保留完整追溯信息。

## Loop+ 群聊不能把调度 attempt 显示成验收状态

- 状态：已规避
- 首次发现：2026-09-25
- 适用范围：Loop+ 群聊侧栏的已确认验收

### 现象
- 已确认的子任务整列显示“已验收尝试”，每一行还带内部 attempt id。用户无法判断这项验收是成功还是失败。

### 触发条件
- `seenAttempts` 里 `disposition` 为 `reviewed` 的记录被直接渲染成尝试列表。
- 执行结果 `outcome` 在确认验收后没有留给展示层。

### 根因
- attempt 是调度身份，不是验收结论。确认验收只表示主任务已经处理这条完成事件。

### 长期规避
- 群聊已确认项只显示验收成功或验收失败。执行结果为 `failed` 或 `stopped` 是失败。`accept.reviews` 把该条标成 `passed`，且执行结果不是 `failed` 或 `stopped` 时才是成功。
- 同一次 accept 可以既确认成功项，又给失败项发起子任务。`subtaskIds` 只标出那一条发起的子任务，不能把同批其它成功项的 `acceptance` 记为 `failed`。
- `completed` 确认记为 `passed`；若 outcome 已是 `failed` 或 `stopped`，仍显示验收失败。模型把这种执行标成 `passed` 时，宿主仍记为失败。
- 旧快照没有 `outcome` 或 `acceptance` 时，不要发明第三种“尝试”状态；只有子任务记录为 `blocked` 才显示失败，否则显示成功。
- 还在队列里、尚未确认的项继续显示待验收，不要提前写成验收失败。
- 验收成功用主题绿色，验收失败用主题橙色，不要写死颜色。
- 内部 attempt id 可以留在数据属性里，不写进用户可见文案。

### 验证方式
- `node --test dist/test/loop/loopPlusGroupChatPanel.test.js dist/test/loop/loopPlusPanelState.test.js dist/test/loop/loopPlusScheduler.test.js`

## 热 thread 上不要重复 thread/resume

- 状态：已规避
- 首次发现：2026-09-26
- 适用范围：Codex app-server 长连接

### 现象
- 同一会话的后续回合、hidden retry 或 Loop 子任务重试启动很慢。
- 日志里每个回合都有新的 `codex app-server` 进程，以及 `initialize` 和 `thread/resume`。

### 触发条件
- 回合结束关闭了 app-server，下一次又从冷进程恢复 thread。
- 或者连接还活着、thread 已被当前连接订阅，却再次 `thread/resume` 并指望它应用新的 provider/cwd override。

### 根因
- `thread/start` / `thread/resume` 会重载 config、创建 session、固定 MCP profile 并 websocket prewarm。
- app-server 对已加载且仍有订阅者的 thread 会忽略 resume override，并保留旧 session。

### 长期规避
- 每条连接只 `initialize` 一次。当前进程里已加载的 thread 只发 `turn/start`。
- 模型、effort、cwd、sandbox、approval 走 `turn/start`。`modelProvider` 放进连接键；要改 provider 就换连接，再冷 `thread/resume`。
- 已加载回合停止用 `turn/interrupt`。只有冷启动、dispose 或进程退出才杀进程。
- Loop 子任务重试复用原来的 tab 和 thread，不要每轮新建会话。

### 验证方式
- `node --test dist/test/interactive/codexRunnerReuse.test.js dist/test/interactive/codexRunnerLifecycle.test.js`

## 最终回复已经出现，但 Codex 任务仍停在运行中

- 状态：已规避，需随 Codex app-server `turn/start` 与 `turn/completed` 时序复核
- 首次发现：2026-09-27
- 适用范围：Codex app-server 长连接、Grok 等代理模型、hidden retry 与界面运行状态

### 现象
- 2026-09-27 会话 `01a0dcad-17b3-7010-9b55-7735d3fbd7e3` 使用 `grok-4.7`。界面已经写出带 `[final_answer]` 的 assistant 回复，rollout 在 `2026-09-26T16:16:45.237Z` 记录 `task_complete`，app-server 也发出 `turn/completed targeted_connections=1`。插件消息停在这条最终回复，没有“任务已完成”，界面仍是运行中，不是压缩上下文。

### 触发条件与根因
- 长连接下回合结束不退出进程，运行状态只随当前 operation 结束。`runStreamedOnce` 先等待 `turn/start` 响应，再等待 `turn/completed`。
- 本次 hidden retry 的 `turn/start`（提示为“继续”）发生时，同一 thread 的真实 turn 已经在跑。服务端把这次输入并进正在运行的 turn，`turn/start` 响应没有在 turn 完成后返回。
- 真实 `turn/completed` 的 turn id 与 `turn/start` 响应里的 id 也可能不一致。旧逻辑只在 id 完全一致时收口，于是 operation 一直不结束，最终回复已经显示，任务状态仍是运行中。

### 长期规避
- 主线程 `turn/completed` 到达时，如果 `turn/start` 还没返回，立即结束这次运行，不能继续空等 RPC。已经被暂停打断并记为过期的 turn 除外，见下一节。
- 如果响应里的 turn id 从未出现在本回合流式事件里，而完成通知对应的 turn 已经流过 assistant 输出，仍按该完成通知收口。
- 已经在本回合流式事件里出现过的当前 turn，不能被另一个也出现过的旧 turn 完成通知提前结束。子线程完成通知仍然不得结束父任务。
- `turn.completed` 仍然只表示回合结束。最终气泡继续只认 `final_answer` phase、`[final_answer]` 正文，或符合条件的 phase-null 提升。

### 验证方式
- `turn/start` 不返回、但主线程先收到 assistant delta 和匹配的 `turn/completed` 时，`runStreamed` 必须返回。
- `turn/start` 返回的 id 与随后流式事件 / `turn/completed` 的 id 不同，且旧 turn 的完成通知先到时，只在真实 turn 完成后返回一次。
- 子线程 turn id 即使被记入观察集合，也不能收口父任务。

### 关联资料
- `src/interactive/codexRunner.ts`
- `src/interactive/codexAppServerEvents.ts`
- `src/test/interactive/codexRunnerLifecycle.test.ts`
- `src/test/interactive/codexAppServerEvents.test.ts`

## 暂停并发送后出现“没有最终结论”自动重试

- 状态：已规避，需随 Codex app-server `turn/interrupt` 与下一条 `turn/start` 的时序复核
- 首次发现：2026-09-28
- 适用范围：Codex 长连接、任务执行中的“暂停并发送”

### 现象
- 当前任务还在执行时选择“暂停并发送”，对话里先出现错误气泡“任务已退出，但没有产生最终结论气泡，自动继续。”
- 随后自动重试又能正常完成，看起来像偶发错误，但暂停动作本身不应报这条失败。

### 触发条件与根因
- 暂停会 `turn/interrupt` 当前 turn，并立刻对同一 thread 发送下一条 `turn/start`。
- 被打断 turn 的 `turn/completed` 可能在下一条 `turn/start` 返回前到达。新 operation 这时还没有自己的 turn id。
- 旧逻辑把“当前 turn id 仍为空”当成可以收口。新回合因此被立即结束，运行时认为没有最终结论并自动重试。

### 长期规避
- `stopAndRebuild` 记录被打断 turn 的 id。这些 id 的后续 delta、item 和 `turn/completed` 不得进入下一条回合，也不得把它收口。
- 当前 turn 自己的完成通知仍按原规则收口：`turn/start` 还没返回时，这条 turn 的 `turn/completed` 可以结束本次运行。只有已标记过期的 turn 不能借用这条规则结束下一条提示词。
- 当前 turn 的 `interrupted` 完成通知仍然结束这一次运行，但不产生最终结论气泡。

### 验证方式
- 已加载 turn 被暂停后，下一条 `turn/start` 收到旧 turn 的正文和 `turn/completed` 时，新回合保持 pending，直到自己的 assistant 输出和完成通知到达。
- `node --test dist/test/interactive/codexRunnerReuse.test.js dist/test/interactive/codexAppServerEvents.test.js dist/test/interactive/codexRunnerLifecycle.test.js`

### 关联资料
- `src/interactive/codexRunner.ts`
- `src/interactive/codexAppServerEvents.ts`
- `src/test/interactive/codexRunnerReuse.test.ts`


## 短问候被严格最终答复判定拒绝

- 合并了早期 OpenCode 条目“OpenCode 最终回复不能只靠 `[final_answer]` 文本标记识别”：两者都是原生结构化终态遗漏导致已有回复被严格协议拒绝；本条保留 OpenCode/Claude 区别、`step_finish` 与 `time.end` 判据、导出回退及过程工具拒绝条件。早期 OpenCode 现场是同一 `messageID` 的非 thinking 正文与 `step_finish reason=stop`，one-shot 与并行 tab 必须共用收口信号。

- 状态：已规避
- 首次发现：2026-09-27
- 适用范围：OpenCode `run --format json --print-logs`、Claude 交互式分组、普通非 Loop 任务

### 现象
- `hi` 这类短回复已经出现在助手气泡里，任务仍报“正文未包含 `[final_answer]`”或“没有产生最终结论气泡”。复杂任务因为模型自己写了 `[final_answer]` 所以能过。
- OpenCode 1.18.25 用当前 `default/claude-sonnet-5` 实跑短提示时，stdout 是同一 `messageID` 的 `text`（带 `time.end`）和 `step_finish reason=stop`；`--print-logs` 的 stderr 是 `timestamp=... level=`，不是 provider 失败。
- 插件解析的是 `~/.npm-global/bin/opencode` 1.18.25。短 `hi` 在上游先返回 `AI_APICallError: Upstream access forbidden` 后仍可能成功落库，但父进程 stdout 为空；`opencode export` 里已有 `Hello! I'm OpenCode...` 和 `step-finish reason=stop`。这时界面报“已成功退出，但没有返回助手回答”。

### 根因
- 严格收口只把显式 `[final_answer]` 或同一消息的 `step_finish reason=stop` 当成终态。短回复经常不写标记；如果最后一块 `step_finish` 没进 stdout，完成正文也被拒绝。
- `--print-logs` 整段 stderr 被 `cleanOpenCodeStatusOutput` 留成 `errorText`，会盖住真实助手答复。
- Claude Code 2.1.283 的短回合可以只有 assistant `stop_reason=end_turn` 和 `system subtype=turn_duration`，不再输出 `result`。成功 `result` 也没有 Codex 那种 phase 提升。

### 长期规避
- OpenCode：同一消息的非 thinking 正文加 `stop` 继续通过；没有后续 tool / `tool-calls`、也没有其他 message 的 `stop` 时，`time.end` 完成正文也算结构化终态。
- `tool-calls`、跨 message、无正文 `stop`、纯 thinking 仍然拒绝。用户 prompt 里的 `[final_answer]` 不是助手终态。
- `--print-logs` 的 INFO/WARN/DEBUG 只算 progress，不进 trace，也不进 provider error。没有助手正文时，`level=ERROR` 的 `error.error` 要进入 `errorText`，不能再被内部日志过滤吞掉。
- 原生完成信号优先，`[final_answer]` 只是替补：OpenCode 认同一消息的非 thinking 正文加 `stop`（或无后续 tool 的 `time.end`）；Claude 认成功 `result`（subtype 为空或 success，且 is_error 不为真），或 assistant `stop_reason=end_turn`；两者都还要求本轮已有非 thinking 正文，且该正文之后没有工具。查询正常返回或进程退出本身不算完成。Codex 认 `phase="final_answer"`，或主 turn `turn.completed` 后把最后一条无工具的 `phase:null` 正文提升为终态。都没有这些信号时，才用助手正文里的 `[final_answer]`。
- 进程 `code=0` 但 stdout 没有上述 OpenCode 原生终态时，即使已经有 `tool-calls` 过程正文，也只调用一次官方 `opencode export <sessionID>`。会话 ID 来自 stdout `sessionID` 或 stderr `session.id`。已知 message 本身是 `finish=stop` 就用它；否则只用它之后的下一条 `finish=stop` 助手正文，不把更早的历史回复当成这次答案。没有 messageID 且有多条 assistant 时不猜测。`tool-calls` 导出不能收口。不读私有数据库，也不轮询。
- Claude 错误 `result`、只停在工具上的回合仍然不收口。Loop 仍不靠进程退出收口。

### 验证方式
- 回放带 `step_finish reason=stop` 的短回复 JSON，确认 `hasStructuredFinalAnswer=true`，且不要求正文包含 `[final_answer]`。
- stdout 只有 `tool-calls` 时必须再 export 一次，并采用已知 message 之后的 `finish=stop` 正文；导出仍是 `tool-calls` 时保持未收口。空 stdout 且没有 messageID、导出里有多条 assistant 时不猜测。已有原生 `stop` 时不得再 export。
- `node --test dist/test/cli/opencodeCommandRunner.test.js dist/test/extensionHost/promptInteractiveRuntime.test.js`

### 关联资料
- `src/cli/commandRunner.ts`
- `src/extensionHost/promptInteractiveRuntime.ts`
- `src/interactive/claudeRunner.ts`


## Grok 原生提问方法未桥接且错误详情被隐藏

- 状态：已规避
- 首次发现：2026-10-21
- 适用范围：Grok ACP Vibe 人工交互、工具错误摘要

### 现象与根因

- `ask_user_question` 显示 `failed / tool_execution_failed`，实际 `rawOutput.message` 为 `Method not found: _x.ai/ask_user_question`。
- 原生提问是 ACP 客户端扩展请求，不能当成 `session/request_permission` 自动审批。仅接终端、文件和权限方法不足以完成提问。
- 错误摘要不能因 `error` 是通用字符串就丢弃同时存在的 `message`。无 error/message 时仍需回退 stderr/output，保持长日志首尾。

### 长期规避与验证

- Grok 原生回答采用 `{ outcome: "accepted", answers: { [question]: string[] } }` 或 `{ outcome: "cancelled" }`，不是 Codex questionId 结构，也不是按问题顺序排列的二维数组。契约与官方 `xai-grok-test-support/src/acp_ask_user_question.rs` 核对，并用本机 CLI 验证。
- 复用已有开关、超时和表单；拒绝必须传播为宿主停止，不让 CLI 的通用工具错误吞掉拒绝并继续执行。
- 逐回合绑定处理器；旧表单的迟到结果不能复用下一回合处理器。
- `npm run build`；`node --test dist/test/interactive/grokUserQuestion.test.js dist/test/interactive/grokAcpClient.test.js dist/test/interactive/grokRunner.test.js dist/test/interactive/grokToolCallStream.test.js`。

## 主任务澄清表单被当成通过或写两次

- 状态：已规避
- 首次发现：2026-09-30
- 适用范围：经典 Loop、Loop+

### 现象
- 子任务返回 `clarify` 时弹出了主任务表单。
- 群聊提交一次澄清后，补充要求里出现两份相同答案，或正在运行的主任务和冷恢复同时继续。

### 根因
- Loop+ 的 `applyClarifyDecision` 只是策略表占位并返回 `stop`。真正等待发生在 consumer 解析到 `clarify` 时。
- 进程内 waiter 还在时，面板提交只能 resolve waiter；只有 waiter 已经不在时，才把答案写入补充要求并冷恢复。

### 长期规避
- 同一任务最多主动澄清 8 次。拒绝进入 `needs-review`，停止必须清表单并 abort waiter。
- 热恢复不要再写一次答案，冷恢复不要只 resolve 一个已经不存在的 waiter。

### 验证方式
- `npm run build`
- `node --test dist/test/core/orchestratorClarification.test.js dist/test/extensionHost/loopPlusOrchestration.test.js`

### 关联资料
- `src/orchestratorClarification.ts`
- `src/panelDiagnostics.ts`

## Grok 分类器不能按 trim 丢弃纯空白分块

- 状态：已规避
- 首次发现：2026-10-24
- 适用范围：Grok ACP `agent_message_chunk` / `agent_thought_chunk`

### 现象
- 同一句话按不同分块边界输出不同正文。`Hello`、一个空格、`world` 变成 `Helloworld`；换行、连续空行、制表符和代码缩进同样消失。单个完整分块却保留原文。正文和思考都会中招。

### 触发条件与根因
- 分类器用 `text.trim()` 判断片段是否有内容。纯空白增量被当成无内容忽略。
- 宿主旧断言把 `Hello `、`world` 和三个空格期望成 `Hello world`。这个期望不能证明协议应该丢空白。

### 长期规避
- 只有空字符串才可忽略；非空字符串（包括纯空格、换行、制表符）原样进入 assistant 或 thinking。非文本和无效内容仍忽略。数组文本按原顺序拼接。
- 不在分类器里缓冲、补空格、统一 trim、去重或清理尾部。
- 避免纯空白气泡留在展示层：展示层另行隐藏纯空白气泡，协议层不得提前丢增量。落盘 `sanitizeMessages` 仍可去掉整段没有可见字符的消息，但不能提前删掉流式增量。

### 验证方式
- `npm run build`
- `node --test dist/test/interactive/grokAppServerProtocol.test.js dist/test/extensionHost/grokCliHostWire.test.js dist/test/interactive/grokRunner.test.js dist/test/interactive/grokReplayStream.test.js`

### 关联资料
- `src/interactive/grokAppServerProtocol.ts`
- `src/interactive/grokRunner.ts`
- `src/test/interactive/grokAppServerProtocol.test.ts`（“preserves Grok assistant and thinking text across chunk boundaries”覆盖空白 chunk 原样保留、空字符串忽略）
- `src/test/extensionHost/grokCliHostWire.test.ts`
- `.ch/docs/references/cli-runtime-reference.md`（Grok Build 段 `agent_message_chunk` / `agent_thought_chunk` 归类与空 chunk 约定）
- `.ch/docs/product-specs/FEATURE_INVENTORY.md`

## 任务列表高度不变也会在刷新时跳回顶部

- 状态：已规避
- 首次发现：2026-11-06
- 适用范围：AI 对话任务列表浮层
- 根因：`renderTaskList` 每次清空 body 并创建新的 `.tasklist-items`，滚动位置属于已销毁的元素，内容高度不变也不能保留。external 列表随消息刷新仍会触发该路径。
- 修复：同一任务列表复用滚动容器和已有行，仅更新复选框与实际变化的文本，并增删尾部行；以任务列表状态对象隔离不同 Tab，清空时销毁容器。不要用每次替换后强设滚动值掩盖无必要的 DOM 重建。
- 验证：`node --test dist/test/webview/openCodeTaskListOverlay.test.js`；真实 Chromium 在 1280px、420px 宽度下对照旧版与修复版，重复刷新 30 次、更新进度和等高文本，内容高度同为 525px，旧版 `scrollTop` 从 120 变 0，修复后维持 120；缩短至单行时自然归零。
- 事实来源：`src/webview/viewContentScript/taskListAndUi.ts`、`src/test/webview/openCodeTaskListOverlay.test.ts`。

## Loop+ 验收方案快照在 Webview 发送链路中被归一化白名单丢弃

- 状态：已规避
- 首次发现：2026-10-29
- 适用范围：Webview 发送链路新增 payload 字段时的宿主消息转发

### 现象
- 验收方案弹窗确认后弹窗关闭、输入框清空，看起来已经发送成功，但扩展宿主侧收到的 `sendPrompt` 没有 `loopPlusAcceptancePlan`，任务记录也没有快照，主模型提示里没有附加审查要求。
- 只有浏览器端 `input` 事件和单元测试覆盖的路由存在，真实点击路径丢字段。

### 触发条件
- 新增字段只加到了 `PromptPayload` 类型、`normalizePromptPayload` 白名单和 `sendPrompt` 调用处，没有同步 `dispatchPrompt` 里手工拼装的 `sendPromptMessage`。
- `dispatchPrompt` 不整体透传 payload，而是逐字段显式拷贝，漏掉的字段会被静默丢弃。

### 根因
- 发送链路是“归一化白名单 + 逐字段显式拼装”两段式，任何一段没跟上都会静默丢字段，类型检查也无法发现（可选字段）。

### 长期规避
- 新增 prompt payload 字段时同时改三处：`PanelMessage`/`PromptRunInput` 类型、`normalizePromptPayload` 白名单、`dispatchPrompt` 的 `sendPromptMessage` 赋值。
- 尽量在 `dispatchPrompt` 用显式列表集中透传可选字段，避免散落在多个 `if` 里。
- 浏览器冒烟必须断言最终 `postMessage` 内容，不能只看弹窗关闭或输入框清空。

### 验证方式
- `npm run build`
- `node --test dist/test/webview/loopPlusAcceptancePlanDialog.test.js dist/test/session/sessionMessageActions.test.js`
- Chromium 冒烟断言 `sendPrompt` 的 `loopPlusAcceptancePlan` 快照字段（`.tmp/playwright-smoke/loop-plus-acceptance-plan-confirm/`）

### 关联资料
- `src/webview/viewContentScript/taskListAndUi.ts`
- `src/webview/viewContentScript/coreRuntimeState.ts`
- `src/webview/viewContentScript/runStreamAndQueue.ts`
- `.ch/docs/product-specs/FEATURE_INVENTORY.md`


## 用户停止与内部抢占不能共用父任务停止语义

- 2026-11-15：修复主标签停止只命中本标签运行器、未连带停止子任务后，内部抢占若继续调用同一个用户停止入口，会意外终止整个经典 Loop。
- 用户中止携带点击时的 `tabId`，主标签先停止同一父任务全部活动执行；`preemptActivePromptRun` 优先局部取消当前运行器。Loop+ 先关闭内存调度门并取消请求，再保存停止快照。
- 标签切换和关闭回退先发送目标消息，再等待配置恢复；长历史和连续指令组都须分批，不能为维持折叠组把整个指令长串塞入一批。
- 回归入口：`src/test/extensionHost/loopPlusRuntimeWiring.test.ts`、`src/test/extensionHost/loopPlusOrchestration.test.ts`、`src/test/session/sessionTabCliSwitch.test.ts`、`src/test/webview/clipagescriptruntimecoverage.test.ts`。页面验收复用 `chromium-playwright-smoke` skill：`.agents/skills/chromium-playwright-smoke/SKILL.md`。

## 普通 Loop+ 验收后暂停且无法继续

按任务和同一时间窗核对 `loop-plus-consumer-failed`、普通存储拒绝原因及目标任务的 `seenAttempts`。若已出现 `reviewed / failed / repairRequired`，验收结论已落盘，待办是同一逻辑子任务的返工。单独的 `identity-lock-present` 日志无法识别持锁方或哪一步写入受阻。

`loop-plus-consumer-failed` 新诊断包含 `decisionKind`、`stage`、固定原因类别和调度快照计数，不包含异常正文。若随后出现 `loop-plus-pause-commit-retry` 且 `reason=identity-lock-present`，暂停状态仍在等待身份锁释放；宿主按递增退避持续重试，最长间隔 30 秒，只有持久化确认后才发送暂停通知。不要手工清锁或改写任务文件。若 `result=superseded`，表示父任务身份或调度快照已经变化，先核对最新任务记录及其它执行宿主，不要把旧暂停意图覆盖到新状态。若出现 `loop-plus-consumer-commit-retry`，则是消费者在确认快照后续接已提交队列，按同任务 ID 关联阶段与重试结果，不要重复派发。

`loop-plus-acceptance-commit-busy` 表示当前消费者仍在等待身份锁。短时退避结束后由分钟巡检唤醒。父任务真正暂停时，群聊和主 Tab 可续跑，运行中的子任务继续独立收尾。针对验收、返工、停止以及快照变化的隔离回归见 `src/test/extensionHost/loopPlusHandoffContracts.test.ts`。

## 硬杀后的共享文件锁需要可验证的归属

运行记录、工作区设置和全局工具设置写入因 `.lock` 争用超时时，后一写入可自动回收原进程已退出且归属可验证的锁。恢复者争同一代次的独占认领，直到旧锁删除才清理已退出的祖先认领。清除祖先认领过早会让迟到的恢复者进入旧代次的删除窗口。

遗留空锁、部分写入、未知归属和超长认领链须保留现场，确认相关持有者与恢复者全部退出后再按手册处置。群聊或 Loop+ 的 `identity-lock-present` 诊断指向任务身份目录事务锁。 [共享文件锁恢复](local-development.md#共享文件锁恢复)

## Loop+ reviewer 隐藏目录与按需读取

- reviewer 原生会话位于隔离目录，交付文件经宿主 `readEvidence` 读取。排查“不可读取”时核对宿主的路径校验、授权范围、读取结果与错误码。读取权限覆盖宿主进程可读的所有本地文本文件，包括 `.agents` 等隐藏目录、工作区外路径和链接目标。
- 准入材料传递事件记录和路径，文件正文按每次请求实时读取，返回完整 UTF-8 文本。缓存首次正文或缺失状态、首尾节选及报告路径白名单会导致引用目标不可核验或重复请求观察过期。
- 读取失败且 reviewer 无法判断时提交 `acceptance inconclusive`，交主审核对实际文件。验收回归覆盖隐藏技能与三个大 reference、重复读取、缺失后创建恢复，以及 Codex/Grok 原生会话中的字段补正。

## 2026-12-10：并行验收需要同时核对宿主与网络时限

- 现象：provider 尚未返回响应头时，全局 `fetch` 可在约五分钟以 `UND_ERR_HEADERS_TIMEOUT` 退出；调大 runner 时限仍会提前回退。
- 处理：Codex/Grok reviewer 先通过真实 provider 回复“已就绪”，启动最多五分钟，确认后每槽重新计时六十分钟。provider HTTP 读取由阶段取消信号约束，Codex 本地 relay 的 `stream_idle_timeout_ms` 必须覆盖完整验收窗口；本地种子确认不能代替联通确认。
- 验证：虚拟时钟覆盖五分钟启动与六十分钟验收边界，原生 CLI 加本地 provider 替身覆盖握手与后续独立验收，单槽超时不得撤销兄弟槽有效回执。事实来源：`src/extensionHost/loopplusclonereviewrunner.ts`、`src/extensionHost/loopPlusReviewProvider.ts`、`src/test/loop/loopplusclonereviewrunner.test.ts`。
