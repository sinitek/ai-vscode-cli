# Loop 与 Loop+ 执行成员通信和静默进度

- 日期：2026-12-31
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex / 协作

## 背景与目标

Loop+ 并行执行成员需要在工作进行中直接交换接口信息。普通业务进度应及时显示在群聊，并减少主模型对中间状态的处理。经典 Loop 共用同一业务边界及群聊入口。

## 范围

- P0：在同一工作区和父任务内，将提问、回复和变更通知交给当前有效的目标执行。每次执行的身份与会话、子任务及父任务绑定。
- P1：成员主动提交业务进度，群聊显示并刷新。
- 宿主负责编排与运行时生命周期，通信服务及执行者读写入口、群聊视图并行实施，最终在组合根接线。

## 非目标

成员间派工、授权、改需求、验收和任务控制仍属于原主任务流程。Vibe 委派权限完全沿用现有语义。

## 验收标准

- [x] 提问、回复和变更通知在实际支持的执行通道可取可答，同一消息不会重复唤醒或误投替代执行。
- [x] 停止、重派、会话复用和恢复不继承已撤销的执行权限，旧记录继续兼容。
- [x] 普通进度只刷新对应群聊，不调用主模型、不发系统通知、不变更验收、完成状态或额外进度计数。
- [x] 经典 Loop 与 Loop+ 共用成员通信边界，异议和范围外决策沿既有主任务路径。

## 影响面

- 经典 Loop 子任务的执行租约及实际 runner、Loop+ attempt 预留及运行适配器、手动续跑入口、子任务提示词构造和群聊刷新。
- 通信服务与读写入口、视图投影及组合根由协作分工集成。

## 风险与缓解

- 同一会话可复用，宿主须按具体执行代次验证，禁止用会话、Tab 或逻辑子任务 ID 单独寻址。
- CLI 支持的运行中输入机制不同，能力说明和投递只能基于实际运行路径，保留正常任务结束及原有续跑语义。
- 普通进度与主模型调度、完成注意力及业务计数隔离，刷新直接沿现有群聊路径。

## 验证计划

- 构建后运行宿主通信与最小关联的 Loop、Loop+ 定向回归；并行修改期间避免竞争共享构建产物。
- 组合根接通后验证真实宿主的成员输入、提问往返和群聊刷新，再同步功能清单、设计说明与业务本体。

## 测试与清单同步

- 宿主新增当前代次绑定、真实本机助手问答与通知、停止和替代租约、静默局部更新、Codex 原生提醒与迟到拒绝测试。
- 隔离源码副本 `npm run build` 通过。运行 `node --test dist/test/extensionHost/loopPeerCommunicationRuntime.test.js dist/test/extensionHost/promptInteractiveRuntime.test.js dist/test/loop/loopGroupChatCoordinator.test.js dist/test/extensionHost/loopPlusRuntimeIntegration.test.js`，399 项通过，无跳过。收敛群聊读取端口后重新构建并复跑 `loopPeerCommunicationRuntime.test.js`，4 项通过。
- 原失败由 macOS Codex 0.178.0 的沙箱回环访问复现。`codex sandbox -- <通信助手 argv>` 与 `codex sandbox -c 'sandbox_mode="workspace-write"' -- <通信助手 argv>` 都能执行助手，`list` 均返回 `channel-unavailable`，退出码 1。
- 本轮用隔离 HOME、真实 Codex app-server、插件 runner、实际 MCP 通信服务和本地模拟 Responses 提供方验证。经典 Loop 使用默认沙箱续跑原有未安装成员工具的旧线程，Loop+ 使用显式 workspace-write 新建线程。两种均完成成员发现、提问及去重、回复、定向通知、收件与确认、静默进度，并确认原生查收追加。原生 shell 无法访问同一回环服务，也无通道环境变量。
- Pi 定向覆盖实际会话、工具启用、宿主确切执行登记、管道更换、混合问答、去重、静默进度、取消及失去能力后的成员过滤。macOS 实际 Pi 0.73.1 和 Codex 0.178.0 通过本地模拟模型在两种调度模式的宿主运行时完成跨 CLI 收发。Pi 续用旧会话，受限工具档案继续执行普通任务。两边均在真实模型请求中收到原生查收提醒，静默进度没有产生查收提醒。
- 隔离源码副本的 `npm run build` 通过。`node --test dist/test/extensionHost/interactiveTurnPi.test.js dist/test/extensionHost/loopPeerCommunicationRuntime.test.js dist/test/interactive/piRunner.test.js` 53 项通过。`node --test --test-name-pattern='^Pi ' dist/test/extensionHost/promptInteractiveRuntime.test.js` 8 项通过。本体校验与 9 项本体脚本单测通过。临时实机脚本、两种模式的精确结果和失败分流记于本轮沟通文件。
- 组合根联调在隔离源码副本执行 `npm run build` 和 `node --test dist/test/extensionHost/loopPeerCommunicationIntegration.test.js`，两种模式共 2 项通过。回归覆盖工具就绪、禁用过滤、问答、确认、替换后旧出站失败和新执行收件箱隔离。复用此前的 354 项 Codex 回归和 61 项 Pi 定向覆盖。
- macOS 15.6.1 上的 VS Code 1.151.0 及真实 Pi 0.73.1、Codex 0.178.0 通过本地模拟模型完成 4 次宿主验证。启用场景中，群聊显示 Pi 静默进度及三条通信记录，主模型仅发起初始拆解请求，静默更新前后父任务完整记录一致，实际模型输入收到 Pi 两次、Codex 一次查收提醒。禁用场景通过 Pi 原生 `--tools read` 保留普通读取工具，Codex 发现列表排除 Pi，定向通知返回 `peer-unavailable`。
- Loop+ 使用产品原生前后端混合路由。经典 Loop 按父任务设置选择子任务 CLI，验证在隔离编译副本中给一个成员指定 Pi，复用扩展真实派发、会话、服务及群聊。模型输出由本地夹具控制。停止后各场景的旧 Codex 认证请求返回 403，逐轮扫描 112 个隔离文件未发现 bearer 值，宿主正常退出且进程组退出完毕。
- 同步功能清单、设计说明和本体的入口及能力条件。详细命令、失败分流和环境边界记于轮次 8 组合根沟通文件。

## 任务列表

- [x] 核对规则、业务本体和既有启动、会话、群聊路径，建立计划。
- [x] 实施宿主生命周期、能力提示、原生提醒及静默刷新端口。
- [x] 完成定向构建验证并交接组合根接线。
- [x] 修复受限 Codex 的成员通信传输，验证真实 CLI 的新线程与旧线程续跑。
- [x] 通过 Pi 原生扩展接入混合成员通信，验证实际工具可用性及禁用档案的降级。
- [x] 在组合根增加交互式 Pi 通道选项，并完成实际混合派发及扩展宿主联调。
- [x] 完成全链路验证、事实文档同步与归档。

## 决策记录

- 两种 Loop 的派发、重试和续跑最终共用 `runPromptNow` 的实际执行分支。宿主能力从该边界统一注入，避免在初始提示构造时授予尚未认领的成员，或遗漏返工短提示、续跑、配置重放和非交互路径。
- 交互式 Codex 成员通过线程内 MCP 工具取信。安装版 0.178.0 的官方生成类型允许 `thread/resume` 覆盖配置，`dynamicTools` 注册字段只见于 `thread/start`。使用 MCP 保留旧线程身份。认证头经私有 app-server 标准输入传递。
- Pi 0.73.1 的公开扩展 API 提供 `registerTool`、`getActiveTools` 和回合生命周期事件。Pi RPC 的 `get_commands` 只列命令和资源，不能证明工具可用。显式加载本次执行工具，通过原生 Pi 进程的专属继承管道接到同一个执行租约，沿用 Pi 当前工具选择及会话，不修改持久档案。
- Pi 0.73.1 的原生 `steer` 和 `follow_up` 成功回执没有 `data`。runner 接受该回执及旧版 disposition，分别核对原生受理与后续模型实际取信。
- 原生回合可追加时，宿主按精确租约提醒查收。工具加载成功且实际执行就绪后，成员才参与同伴发现和收发。收件箱继续保留尚未确认的消息。
- 通用群聊刷新可能重新核对和恢复任务。通信事件使用 `refreshPeerCommunication(scope)`，仅对当前绑定的群聊状态补丁更新。

## 交付结论

- `runPromptNow` 按实际 CLI 设置 `codexMcp` 或 `piExtension`，并传递 `loopPeerMcp`、`loopPeerPi`。交互执行在确切 Tab 代次登记后调用 `markReady()`，并在退出路径释放。runner 确认原生工具后才向私有回合说明通信能力。群聊复用 `readPeerCommunication` 与 `refreshPeerCommunication`。
- 实机覆盖 macOS、上述 CLI 版本、本地模拟模型及工作区写入沙箱。跨平台行为和外部模型表现未做本机验证。成员通信沿用现有子任务路由与权限，经典 Loop 的逐成员 CLI 分流仅用于隔离验证。
