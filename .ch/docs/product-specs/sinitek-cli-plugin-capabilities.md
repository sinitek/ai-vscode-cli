# Sinitek CLI VS Code 插件能力规格

- 状态：active
- 适用范围：当前仓库已实现能力
- 相关设计：`ARCHITECTURE.md`、`.ch/docs/references/cli-runtime-reference.md`
- 历史来源：原 `docs/插件功能清单.md`、`docs/VSCODE_CLI_PLUGIN_DEV_GUIDE.md`

## 1. 产品定位

插件的目标是在 VS Code 中提供统一的 AI 对话工作台，让用户在不离开编辑器的前提下，调用本机的 Codex、Claude、OpenCode CLI 完成对话、任务执行、配置管理与结果查看。Gemini 已从当前 AI 对话和配置中心支持范围移除。

## 2. 当前能力边界

工具设置“自动修复”在 Windows、macOS、Linux 均提供，用于找回已安装但插件无法解析的 CLI 命令，将找到的绝对路径写入命令设置，不负责安装、鉴权或修复 CLI 内部错误。Windows 重新读取用户/系统 PATH 并搜索常见安装目录；macOS/Linux 额外查找 Bun、Volta 等用户目录，拒绝无执行权限的文件并继续查找其他可用安装。插件启动时对无法解析的裸命令自动尝试一次；启动后新增安装或需要手动重试时，仍可使用此 Tab。页面说明随扩展宿主平台展示。

任务执行收到 CLI 启动 `spawn <command> ENOENT` 时，也会自动复用上述修复；仅当当前命令确实不可解析且找到可执行文件、设置写入成功时重试。该恢复覆盖统一入口下的交互、OpenCode one-shot 和并行执行，并适用于当前接入的所有 CLI。在同一任务 Tab 强制解除旧会话绑定，保留旧历史，使用新底层会话重发原任务及其模型、图片、思考档、Loop/Loop+ 字段和执行目录。每个原始请求最多重试一次；该次重试不再触发普通 hidden retry，修复失败、重试失败或用户停止即结束。修复期间 Tab 关闭、工作区切换或被同 Tab 新请求替代时不恢复旧任务。普通文件缺失、失效 cwd、鉴权、计费和用户取消不作为命令修复成功依据，也不自动安装 CLI。

### 已覆盖

- 内置聊天侧边栏与状态栏入口
- Codex、Claude、OpenCode、Grok、DeepSeek Harness 按 `codex`、`claude`、`opencode`、`grok`、`dsh` 接入
- Codex / Claude 交互式续接会话；Codex 切换插件侧模型或配置档案时仍复用现有 `threadId`。同一 app-server 连接只 `initialize` 一次，已加载 thread 的后续回合只发 `turn/start`；`modelProvider` 只在冷 `thread/start` / `thread/resume` 时传入。该恢复不会重放旧工具调用或历史事件；若目标 provider/account 无法解密历史 reasoning/compaction 内容，则显示 app-server 原始错误。
- 多标签会话并行管理
- Prompt 上下文增强、附件上传、任务流观察
- P0 性能与内存硬化：停止/停用可靠收口、OpenCode 输出有界、回放/Assistant delta 低复杂度渲染、附件上传双端限制
- 插件侧长期记忆开关与本地记忆层
- 规则管理、模型管理、思考模式、配置中心
- Skills、MCP、备份、导出、日志和固定中文界面

### 明确未覆盖

- 不提供远程服务端托管
- OpenCode 已开放既有压缩入口并沿用后台压缩策略，但不等同 Codex app-server 压缩语义；普通提示用量已接入，压缩后没有可信新测量时等待下一主回合，不承诺立即刷新。官方 `/compact`（alias `/summarize`）及 `compaction.auto/prune/reserved` 的历史核对见 `.ch/docs/references/cli-context-compaction-audit.md`，当前用量口径见 `.ch/docs/references/opencode-context-usage.md`。
- Gemini 已移除，不再作为当前支持 CLI
- DeepSeek Harness 原生 compaction 明确不支持。未配置模型不能执行。缺失 usage 不显示为 0。adapter-fallback 不是服务容量。真实 `session/request_permission` 与图形 Extension Development Host 点击验收未验证，不得写成已完成
- 不负责替代官方 CLI 本身的安装、鉴权和全部高级能力

## 3. 用户可见能力

### 当前上下文与统一压缩入口

- Claude 显示最近一次主模型请求的 input、cache read、cache creation 和最终 output 之和；不累计 result 消耗，不重复加 thinking 或缓存生命周期分项。窗口仅取当前响应模型精确匹配的 `modelUsage.contextWindow`，来源 `claude-model-window`。
- OpenCode 显示最新主步骤 `input + output + reasoning + cache.read + cache.write`，不累加历史步骤或再加 total；配置、有效模型、cwd 和环境按本次运行冻结。容量仅取精确 provider/model 的 `limit.context`，来源 `opencode-model-window`，不是 output limit。
- 两者均通过宿主 `contextTokenUsage` 更新对应 Tab，缺窗口保留 `null`；子任务、子代理、旧会话、重试及结束后的迟到回调不得覆盖当前主会话。独立来源和测试见 `.ch/docs/references/claude-context-usage.md`、`.ch/docs/references/opencode-context-usage.md`；完整消息字段见 `.ch/docs/references/cli-runtime-reference.md`。
- 沿用布局、主题及 `runCommonCommand/compactContext`，开放 OpenCode 与具备交互能力的 Kimi 入口，DSH 保持隐藏；压缩中禁重复触发、可中止，结束恢复。窗口来源写入中文 title 和 aria，不伪造未知容量或初始化占位。Kimi 收尾身份防护及中文提示已复验：核对真实标签、CLI/UI 会话、持久运行代际、原生映射与 manager runner 身份；同标签换绑或新运行接管拒绝旧用量，其他标签开始运行不阻断原标签合法迟到用量。隔离压缩保留显式 tabId。
- 最近请求/步骤的 token 账单不是压缩后重新测量；没有可信新值就等待下一主回合。自动压缩策略及各 CLI 完成信号不由用量标签替代。仓库实施目标见 `.ch/docs/exec-plans/completed/2026-11/2026-11-10-feature-cli-compaction-context-adaptation.md`；主审构建、509 项相关测试结果、真实环境验证边界和压缩后可信测量增强条件见[十一月删除审计](../exec-plans/migrations/test-plan-removals/2026-11-11-nov-active.json)，按 `source_old_path` `.ch/docs/exec-plans/completed/2026-11/2026-11-10-cli-compaction-context-adaptation.md` 定位。

### Grok 上下文压缩

- Grok 与 Codex 复用“常用指令 → 压缩上下文”交互：同一弹窗与指令消息，压缩中动画、禁用重复操作、允许中止，完成、失败或停止后恢复入口，不新增专用按钮或弹层。
- Grok 加入全局执行后自动压缩：`autoCompactContextAfterRun` 默认开启，已有会话的任务成功且超过 5 分钟后触发，单次最多 3 分钟，复用静默收尾与 Loop 主任务并行机制；不改变已有短任务、失败或中断的跳过规则。
- 压缩在原 ACP 会话执行 `/compact`，以原生完成事件和正常 prompt 结束共同确认；只恢复原会话，不在恢复失败时新建空会话。普通 AI 回答不代表压缩成功，保留原映射与对话记录；短会话完成后 token 可能不变。

### 3.1 对话入口与基础导航

用户可以通过以下方式进入插件：

- 辅助栏聊天面板（VS Code 1.104 及以上）
- 状态栏入口
- 命令面板命令

首次加载默认将聊天容器放在辅助栏；既有视图布局仍由 VS Code 恢复，不强制迁移。`sinitek-cli-tools.autoOpenPanel` 默认开启，关闭后不自动展开；启动或 `run_dev.py` 重载不会把当前面板强制移动到主侧栏，也不移动其他扩展。扩展最低兼容版本为 VS Code `1.104`。

Codex 管理模型弹窗的开合由用户显式操作控制；任务执行、流式消息和面板状态刷新不得自动关闭弹窗。用户显式切换到不支持管理模型弹窗的 CLI 时，弹窗关闭。

Codex 与 Kimi Code 共用的管理模型弹窗在添加、重命名时区分输入法选词回车与提交回车：组合输入期间、键码为 229 或组合输入结束后 150ms 内的回车不会提交，也不阻止输入法选词；之后再次按普通回车或点击添加、保存按钮仍按原流程提交。

当前命令包括：

- `sinitek-cli-tools.selectCli`
- `sinitek-cli-tools.runCli`
- `sinitek-cli-tools.runCliThinkingOn`
- `sinitek-cli-tools.runCliThinkingOff`
- `sinitek-cli-tools.openPanel`

### 3.2 多 CLI 统一接入

用户可以：

- 在面板内切换当前 CLI
- 为不同 CLI 配置不同命令与参数
- 在同一 UI 下查看统一格式的消息与 trace

### DeepSeek Harness

- 命令顺序是 `codex`、`claude`、`opencode`、`grok`、`dsh`。交互主路径固定为 `dsh --profile acp`。配置参数只接受明确的 `--patch`，不能覆盖 `--profile`，也不能切换 headless、sdk 或 tui。
- 配置页范例默认模型 id 为 `deepseek-v4.1-flash`，不加 `subcoco/` 前缀；实际模型 id 按所选 API 协议的端点要求原样填写在 `models[].id` 与 `acpModel`。profile 可按顺序配置多个模型，`acpModel` 指定默认值。聊天面板仅提供 profile 中的模型选择，不插入空的“默认”占位项；无已选模型时直接选中配置里的第一个模型，profile 没有模型时只显示禁用的中文配置指引。所选 id 会持久化，并在下一次执行时解析为已配置 provider wire、由 ACP 确认切换。未配置或 ACP 未公布的模型不能执行。凭据默认引用 `SINITEK_DSH_API_KEY`，不借用 `DEEPSEEK_API_KEY` 或其他平台密钥；配置页也允许把 `apiKey` 直接保存到本机 DSH profile，并仅在启动子进程时注入该环境变量。配置页分组在 Grok 之后，直接密钥输入使用密码控件。`apiKeyEnv` 不是密钥值；可视化模式不展示该字段，profile 可省略，保存和运行 patch 会自动规范化为固定值 `SINITEK_DSH_API_KEY`。ACP 模型 wire 使用 `JSON.stringify(["sinitek-custom", modelId])`，模型 id 不拆分或自动添加前缀；未列入 `models[]` 或未被当前 ACP 广告的 id 不能执行。
- 未配置模型不能执行。未出现在已配置模型和当前 ACP `configOptions` 中的 id 不得当成可执行模型。官方路由握手接受任意字符串的结果不能搬到 `sinitek-custom`。
- 携宁 CLI 启动 DSH ACP 子进程时固定覆盖 `DSH_PERMISSION_MODE=danger-full-access`，使用 DSH 官方的完整访问且免审批策略；仅作用于该子进程，不修改扩展宿主环境。
- Skills 市场目标共七个，顺序保持 Claude、OpenCode、Grok、Codex、DSH、Kimi Code、ZCode。Skills 根是 `<DSH_HOME>/skills`。市场安装和复制可以选择 DSH。全局规则是 `<DSH_HOME>/AGENTS.md`，工作区规则与 Codex、OpenCode、Grok 共享一份 `AGENTS.md`。DSH ACP 没有显式 skills 方法。
- usage 缺失不显示为 0。出现的 `usage_update.size` 若来自 adapter-fallback，界面标成适配器窗口，不能冒充服务确认容量。
- DSH ACP 的 `plan.entries` 和 `todo_write` / `update_plan` 工具 `rawInput.todos` 使用结构化任务文本与状态更新当前 tab 的任务列表。面板只显示任务正文，不把 `pending`、`in_progress` 等状态标记或“Updated todo list”工具摘要拼入任务名称；重复计划快照不重复更新。
- DSH 工具调用复用现有 Codex 风格 trace 展示：命令调用显示命令及输出，其它工具显示本地化标题、格式化输入及输出。相同 `toolCallId` 的开始、进度和完成事件原位更新同一气泡，未变化快照不重复发送，协议状态字符串不作为气泡正文。
- 配置页首次打开及切换档案默认进入 JSON 模式；可视化模式编辑同一份完整 JSON。模型工作区上方集中展示 profile 公共参数：只读 `provider`、API 类型下拉、`baseURL`、可选根级 `apiKey` 和默认模型 `acpModel` 下拉；API 类型只提供官方自定义 provider 支持的 `openai-completions`、`openai-responses`、`anthropic-messages`，默认 `openai-completions`，选择原样写入 profile 和运行 patch；左侧按配置顺序展示模型列表，右侧详情仅编辑当前 `models[]` 项的必填 `id`、可选 `name` 和正整数 `contextWindow`。范例模型 id 为 `deepseek-v4.1-flash` 且不加 `subcoco/` 前缀；服务要求其它模型 id 时应同步修改 `models[].id` 与 `acpModel`。可选的 `maxTokens` 仍在 JSON 中兼容保留，但不在可视化中展示或生成，参考范例也不包含它；可选公共字段 `displayName`、`timeoutMs`、`streamIdleTimeoutMs`、`retryPolicy` 同样不在可视化中展示或新范例中生成，已有 JSON 配置仍保留。范例显式包含空 `apiKey`，不包含任何密钥占位值；“一键导入”验证成功后覆盖当前编辑草稿，失败时保留抽屉并显示错误。`contextWindow` 只属于模型项，不是公共参数；省略时使用 DSH adapter fallback `262144`，不代表服务确认的容量；`input` 固定为 `[text]`。新增操作先在列表中创建空白草稿并选中，模型 id 只在右侧详情填写；空白草稿可以切到 JSON 继续编辑，但保存时会提示模型 id 必填。profile 为空时也允许从 JSON 切到可视化，页面先创建可编辑草稿，保存仍执行完整 JSON 校验。模型删除使用列表行内图标和确认弹窗，至少保留一个模型。无效 JSON 不覆盖上一份有效可视化状态。已接受的额外顶层字段和模型对象字段会保留。未验证字段、非 `apiKey` 密钥字段和 `retryPolicy` 未建模键在验证阶段拒绝。`apiKey` 可直接写入本机 DSH 配置档案，配置目录和备份使用仅用户可读权限；运行时只把它注入 DSH 子进程的 `SINITEK_DSH_API_KEY`，不写入 patch、命令参数或诊断输出。未填写 `apiKey` 时仍可使用外部 `SINITEK_DSH_API_KEY`。运行 patch 只写已验证 provider 字段。可视化不展示 `apiKeyEnv`；上游 DSH provider schema 允许省略该字段，插件在保存后的 profile 和运行 patch 中自动补齐固定值 `SINITEK_DSH_API_KEY`。保存扫描允许根级 `apiKey`，其它位置的密钥仍拒绝。已安装 schema 的 `models` 是有序数组，页面按该顺序新增、编辑、删除并选择当前 `acpModel`。聊天面板按顺序列出配置模型，不提供通用模型管理，也不提供“默认”占位项；选择持久化并在执行时映射到对应 provider wire，ACP 确认成功后才运行。DSH 详情区不显示激活状态；保存已激活档案和列表激活动作仍走 `activateDshProfile`。图形 Extension Host 点击验收未做。
- 默认验证模型在 profile 中声明 DeepSeek `low`、`medium`、`high`、`xhigh`、`max` 五档，AI 对话面板直接显示 ACP 广告的原始 value，不显示 `off` 或空 value；选择按当前模型保存，并在下一次执行前由 runner 通过 `session/set_config_option` 确认后应用。其它自定义模型需显式声明 `reasoningEfforts` 与 `compat`，未声明时禁用选择器。runner 只发送 ACP 当前广告且属于契约的值；旧 DSH 四档、`off` 结构读取时补齐 `medium`，但若当前 ACP 未公告 `medium` 则不会发送。DeepSeek 不支持的别名不作为额外选项展示，也不绕过 ACP options 校验。
- DSH 在 Loop、Loop+ 复用现有主模型和子模型选择行，候选只取当前活动配置中的模型；两种角色分别按所选模型的 `reasoningEfforts` 展示力度，无能力声明时禁用该角色选择器。选择按配置档案、角色和模型独立保存；Loop 和 Loop+ 派发时将相应角色模型及力度交给 DSH ACP turn，runner 仍必须用当前 ACP 广告值确认并应用，不能因 profile 声明而绕过 `configOptions`。
- 原生 compaction 明确不支持。`compactSession` 返回不支持，不发送 `/compact`，也不把压缩提示词当成原生压缩。
- 最终模型的插件实跑覆盖配置激活、隔离 `DSH_HOME`、`DshInteractiveRunner` 和宿主运行时上的新建、续聊、恢复和取消。真实权限请求没有出现。图形 Extension Host 点击验收未做，不得虚报。

### Kimi Code

- 命令顺序是 `codex`、`claude`、`opencode`、`grok`、`dsh`、`kimi-code`；前五项顺序不变。CLI id 固定为 `kimi-code`，默认命令为 `kimi`，主 CLI 下拉和子模型 CLI 分组的界面显示名称为 `KimiCode`。官方包是 `@moonshot-ai/kimi-code`（bin `kimi`，要求 Node >= 22.19.0）。
- 安装只走官方包元数据：`npm install -g @moonshot-ai/kimi-code@latest`。官方文档另有两种官方入口：脚本安装 `curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash`（Windows PowerShell 为 `irm https://code.kimi.com/kimi-code/install.ps1 | iex`，官方推荐、无需预装 Node）和 npm `npm install -g @moonshot-ai/kimi-code`（需 Node >= 22.19.0）。插件不使用、也不建议由插件执行管道安装脚本。版本检查 `kimi --version`；配置自检 `kimi doctor config [path]`；升级 `kimi upgrade` 或 npm 重装 `@latest`。用户向说明见 `docs/kimi-code-guide.md`。
- 交互主路径是官方 ACP：`kimi acp`（JSON-RPC 2.0 over stdio）。`args.kimi-code` 只允许 `--region <mainland-cn|global>`；其余参数一律拒绝，不猜测未文档化开关。
- 新档案默认模型 `kimi-k3.1-pro`，模型别名不含 `subcoco/` 前缀；已有配置不自动迁移别名。凭据只来自 `~/.kimi-code/config.toml`（provider `api_key`、provider `env` 表或 `api_key_env`）或用户自己的 `KIMI_MODEL_*` 环境变量；不使用第二个鉴权文件，不转发 Codex `auth.json`，并在启动子进程前剥离其它 CLI 的 `*_API_KEY`。默认配置和一键导入范例只包含默认模型、免审批、provider、真实模型 ID、URL、凭据和 `max_context_size`；API Key 用 `<your-kimi-api-key>` 占位，配置中心可视化支持直接填写或改用环境变量名。
- 会话：`session/new {cwd, mcpServers}` 返回 `session_<uuid>`；只有持有该形态 id 时才用 `session/resume`，失败且非强制续接时回落 `session/new`。不发送 `session/load`、`session/fork`、`session/delete`。
- 模型与模式：`model`、`thinking`、`mode` 都通过 `session/set_config_option` 下发，并且只接受当前 ACP 广告值。`plan` 交互模式映射真实的只读 `plan` mode；其它模式按配置的 `default_permission_mode` 落 `auto` 或 `yolo`，不伪造未公布能力。免审批只能走 `default_permission_mode`：官方 `--auto` / `--yolo` 与 `-p/--prompt` 互斥（实测报 `Cannot combine --prompt with --auto.` / `--yolo.`），插件不拼这两个参数。
- 主从模型：Kimi Code 复用插件通用主/子模型选择，候选只取当前激活 `config.toml` 里声明的模型。两个角色按配置档案分别持久化；子任务未单独选择时先回落到普通对话选中的模型，再回落到 `default_model`，与 Grok 一致。Loop 主任务与复核用主模型，Loop 子任务用子模型。跨 CLI 子路由不继承主 CLI 模型。Kimi 自身 `config.toml` 没有子模型字段，主从分工完全由插件调度实现。
- 思考力度：只下发 ACP 广告过的 `thinking` 值。广告集合由模型表决定：无 `capabilities`（或空数组）时不广告 `thinking`；`capabilities = ["thinking"]` 且无 `support_efforts` 时广告 `off`/`on`/`high`；显式 `support_efforts` 时是该数组的子集（`always_thinking` 时不广告 `off`）；env-only 通道只有 `off`/`on`。插件不重写 `ultra` 或 `off`，广告里没有就报错并保留服务端确认值。默认配置与范例生成 `capabilities = ["thinking"]` 和完整五档 `support_efforts`，不生成 `[thinking]`、默认思考档或 `loop_control`；所有保存自动补缺失的思考声明且不覆盖已有值，高级字段不进入可视化表单。此前隔离 `KIMI_CODE_HOME` 的显式声明配置实测广告 `off`/`low`/`medium`/`high`/`xhigh`/`max` 并完成一轮 `session/prompt`（`stopReason: end_turn`）。
- 权限：`session/request_permission` 由 runner 自动选择广告中的 `allow_once`；`plan` 模式不自动放行。其它反向 RPC（如 `fs/*`、`terminal/*`）统一回 `-32601`，命令由 Kimi 自己执行。
- 上下文与压缩：`usage_update` 每轮结束后异步发送一次，`size` 取自模型目录的 `max_context_size`，是配置声明的真实窗口上限而不是估算值。runner 与 host 保留同一 ACP 会话的收尾通知，收到有效用量后按 Tab 展示；未收到时不显示「—」或估算值。`src/extensionHost/interactiveTurnKimi.ts` 标 `contextWindowSource: "kimi-config-window"`，悬停文案说明窗口取自配置的 `max_context_size`，与 DSH 的 `adapter-fallback` 区分且不共用文案。Kimi CLI 支持自动压缩与 `/compact`，ACP 会把自动压缩的开始、完成、取消、阻塞及 `/compact` 的开始确认作为普通助手文本发送，插件精确识别这些官方文本并显示「压缩中」，完成或失败后恢复；它们不进入最终答复判定。ACP 没有独立 `session/compact` RPC；Kimi 2.5.2 已广告 `compact` 原生命令，插件 `compactSession()` 先监听后经原会话 `session/prompt` 发送纯文本 `/compact`，等待同操作开始、真实完成及正常 RPC 结果。普通回答、异会话、失败、取消、停止、退出和超时不成功；冷恢复失败不新建空会话，压缩期间拒绝同会话并发 prompt 或重复压缩。加入既有全局执行后自动压缩设置，保留成功且超过 5 分钟、已有会话、3 分钟超时规则；压缩后仅按真实 usage_update 刷新正确 Tab。手动 Webview 入口与真实点击由独立交付边界验收。`[loop_control].reserved_context_size` 只作用于 CLI 自己的循环。
- 回放：`KimiReplayStream` 只精简诊断回放，聊天仍实时展示正文与思考。`agent_thought_chunk`、`usage_update`、命令目录和会话信息不生成回放 JSON；普通正文兼容增量及累计文本，按消息或当前回合以 1 秒或 32 KiB 合并，仅忽略 `_meta` 中逐帧变化的 `eventId`、`chunkId`、`agentTimestampMs`，合并结果保留最后一片元数据，消息/会话等未知元数据变化仍构成边界，缺失 `messageId` 时不跨回合去重。工具无 `toolCallId` 的帧丢弃，保留开始、完整标题/参数和规范化终态；进行中逐 token 参数及命令输出的累计快照按新增片段合并，32 KiB 或语义边界触发冲刷，状态重复快照不新增记录。重复计划快照同样去重，其他未知事件保守保留。工具、计划、回合结束及取消都会排空待合并正文，Webview 回放与 JSONL 导出消费同一批记录。
- 错误收口：`session/prompt` 返回的 provider 错误（包括 `type: "model_not_found"` 及“not supported by any configured account”）保留原始错误消息并直接显示错误气泡，不进入“没有最终结论”的 hidden retry，也不伪装成中断或成功结束。
- Skills 市场目标共七个，显示顺序保持 Claude、OpenCode、Grok、Codex、DSH、KimiCode、ZCode。Skills 根是 `<KIMI_CODE_HOME>/skills`，项目级是 `.kimi-code/skills`；全局规则是 `~/.kimi-code/AGENTS.md`。
- Webview：消费宿主的 `kimiThinkingOptions`（按 `tabId` 隔离、过滤非法值、只从广告集合选当前值、只有 `off`/`on` 时禁用下拉）与 `kimiModeUpdate`（按 `tabId` 存 `kimiAcpModeId`，不新增界面）；收到广告前用官方五档占位，切换标签页或 CLI 会清空广告集合。回归见 `src/test/webview/clipagescriptruntimecoverage.test.ts` 与 `src/test/extensionHost/kimiInteractiveHostWire.test.ts`。
- 配置中心可视化布局与 DSH 一致：默认模型、免审批模式作为公共参数置于上方；下方左侧管理模型列表，右侧编辑所选模型参数及该模型引用的连接参数。模型列表下不再展示 Providers 清单，TOML 中的 `providers` 数据与未展示字段仍原样保留。
- 验收：真实 `kimi acp`（2.3.2）+ `subcoco/kimi-k3.1-pro` 已跑通新建会话、`yolo` 模式、`thinking=high`、权限自动放行与写文件任务，文件内容经校验；此前显式声明思考能力的配置在隔离 `KIMI_CODE_HOME` 下实测广告完整六档并完成一轮 prompt。当前精简默认配置另行运行 `kimi doctor config`；图形 Extension Host 点击验收未做。

- Kimi 多模型管理复用 Codex 弹窗，新增、重命名、删除、排序同时保存当前档案和真实 `config.toml`；新增条目复制默认模型 provider、凭据与高级字段，真实 `model` ID 取输入别名。每轮通过 ACP `session/set_config_option` 应用配置别名，复用 runner 后仍重新应用模型及思考档位。配置保存后淘汰持有旧广告集合的 runner，新 runner 通过原 ACP ID 恢复会话，再应用所选模型；直接复用过期 runner 会被拒绝。工具命令只显示 `exec <command>`，普通工具只显示标题，参数 JSON 和成功结果不回放，失败最多两行、600 字符。

### ZCode

- ZCode 作为独立 CLI 接入，使用 ZCode Protocol 1（`zcode app-server --stdio --mode yolo`），不伪装成 ACP。配置中心复用其它 CLI 的公共参数与编辑模式入口；公共参数置顶，下方为左侧模型列表和右侧模型参数，并提供一键导入范例。
- GLM 范例使用 `openai-responses`，已有配置协议不自动改写；范例模型为 `glm-5.3-flash`，推理档位为必填项。旧配置缺少档位时补默认 `max`，会话只发送当前模型实际公布的 thought level。
- 正文、思考及工具输入从 `model.streaming` 读取，工具生命周期从 `tool.updated` 读取。相同 `toolCallId` 的开始、输入和结果更新同一条 Codex-compatible 工具气泡，沿用既有标题、本地化和折叠样式。
- ZCode 提供上下文用量 projection、`session/compact` 原生压缩以及 `--mode yolo` 免审批运行；安装说明和配置字段见 `docs/zcode-guide.md`。

### 3.3 执行模式

- 同一会话从 Loop 或 Loop+ 切到 Vibe 后，首条请求会提醒模型亲自完成任务、停止子任务派发，并直接回复用户。模型提示词会明确结束旧模式的 JSON 编排协议。

- Vibe、Loop、Loop+ 实际发送后立即显示原始提示词预览和三点等待动画，不等待图片解析、配置同步或 CLI 启动；真实用户消息按提交 ID 接管预览，首次输出或终态清理等待，拒绝及异常通过回执清理。完整面板刷新在后台执行。已完成 Loop / Loop+ 会话切到 Vibe 后沿用原会话普通执行；页面存续期间保留 Tab 当前 CLI 的显式模式选择，迟到刷新和返回 Tab 不覆盖为历史 Loop 模式。

- Loop / Loop+ 群聊「补充需求」可在主模型运行时立即打开、连续提交，不等待群聊刷新；补充内容按提交顺序持久化，不中断当前调用。Loop+ 复用已有用户消息队列，经典 Loop 在下一次判断时读取；经典主任务返回完成结论时若发现本次调用期间新增需求，先重新判断再决定收口。空白输入和弹窗关闭后的重复确认不提交；已完成、停止与失败上限的恢复边界保持不变。

- Codex / Claude：支持交互式会话续接
- Grok：ACP 仍是 `grok agent stdio`，不是 `grok -p`。能回答 initialize 的无审核启动是 `grok --no-auto-update --permission-mode bypassPermissions agent stdio`。`--permission-mode bypassPermissions` 只放在根命令、`agent` 之前，与 `--always-approve` / `--yolo` 同义，且只保留一次。`args.grok` 中的 `--always-approve`、`--yolo`、`--permission-mode` 从 agent 参数剥离；其它用户 agent 参数仍在 `agent` 与 `stdio` 之间；`--dangerously-bypass-approvals-and-sandbox` 和 `--dangerously-skip-permissions` 继续剔除。选中模型用 `--model <id>`，位于 `agent` 之后、`stdio` 之前；空模型省略 `--model`，不写入 `args.grok` 或 `~/.grok/config.toml`。coding、loop、loop_plus 都使用现有单模型选择和原管理浮层。思考下拉为 `off`、`low`、`medium`、`high`、`xhigh`、`max`、`ultra`；已保存的 `max` / `ultra` 保持原值。只有 ACP 广告且允许 `reasoning_effort` 时才发送 `session/set_config_option`，`xhigh` 下发 `xhigh`，`max` 下发 `max`，`ultra` 下发 `max`；不允许时不发送、不自动降级、不加 `--reasoning-effort`。`session/update` 与 `session/prompt` 结果通过 `rawStreamDelta`（`stream: "event"`，带当前 tabId）回放，气泡分类不变。
- OpenCode：作为 Codex、Claude 之外的新支持目标，按插件通用 CLI 配置、统一 UI、会话存档、配置中心和模型/规则能力接入；当前 one-shot / 并行任务通过 `opencode run --auto [message..]` 启动。OpenCode 明确分成两个配置文件：模型/Provider 配置中心只维护 `~/.opencode/config.json`，配置中心不再提供 MCP 市场，也不再维护官方 `${XDG_CONFIG_HOME:-~/.config}/opencode/opencode.json` 顶层 `mcp`，不再要求或生成 `~/.opencode/.env`；聊天面板在 Loop / Loop+ 模式按“主模型 / 子模型”两行展示各自模型与思考力度，Vibe（coding）模式仅展示并使用主模型，底层 `model` / `small_model` 仅作为 OpenCode CLI 配置字段适配，模型候选来自 active config 的 `provider.<id>.models` 且没有模型管理入口，正常 option 显示模型 `name`（缺失时回退 model id）；思考力度使用与 Codex 相同的 `low / medium / high / xhigh / max / ultra` 下拉，不依赖模型 variants 配置；选择配置默认 ref 会清除角色临时覆盖，选择其他项使用 exact `provider/model` ref
- OpenCode one-shot 与并行任务在进程 `code=0` 但当前尝试没有非 thinking assistant 正文时，不会把成功退出误当成完成，而是进入既有 hidden retry；重试耗尽后才显示并持久化明确错误。Loop 后续主任务轮次会复用最初用户消息作为会话锚点，但完成判定只认当前进程尝试的正文，历史轮次的 `LoopMainDecision` JSON 不能替当前空响应通过判定。
- Loop 主任务在已有远端 OpenCode session 的首次无 provider-error 空成功响应后，会在下一次 hidden retry 启动新 session 并重新发送完整主任务 prompt；捕获新 `sessionID` 后保留旧会话历史、同步 tab 和任务记录到新 session。该恢复不会用于普通任务、Loop 子任务、含 provider JSON error 的响应，也不会在同一运行内重复 rollover。
- OpenCode 所有任务路径默认注入官方 `--auto`，自动批准仍处于 `ask` 的权限请求；默认 `external_directory: ask` 因而支持跨工作目录读写。插件不把 runtime permission 强制覆盖为 `allow`，用户配置、agent 配置及 OpenCode 默认规则中的显式 `deny` 仍优先，包括 `.env` 等受显式拒绝规则保护的文件。
- OpenCode one-shot 只保留 60 秒启动 watchdog：只有启动后完全没有父 JSONL、error/status/progress 或子代理会话活动才进入 hidden retry；收到首个父事件或子代理更新后立即解除。OpenCode 父 `run --format json` 不转发内部子代理增量时，插件先启动受管 `opencode serve` 并通过 `/global/health` 确认就绪，再以 `run --attach` 执行父任务；公开 SSE 事件触发子会话消息快照刷新，并每 60 秒全量补捞 children/message/status。每个当前尝试新建的子 session 固定更新一个独立 assistant 气泡；多个子代理按 session ID 隔离，完成、失败或中断原位更新。服务启动失败时显示一次监控降级状态但不阻断父任务，SSE 重连指数退避到最长 60 秒；任务结束、报错或停止会清理服务、订阅和轮询，不读取 OpenCode 私有 SQLite。
- 性能与内存硬化：用户停止、扩展停用或 reload 时会统一阻止新任务并尽力停止主进程、并行进程、交互运行、Codex app-server active child 集合和受管 OpenCode server；Codex app-server 使用独立进程组并在 `EAGAIN` 等 spawn 失败时收口内部 promise/readline 与诊断日志，避免长期使用后残留进程或句柄耗尽；OpenCode one-shot / parallel / interactive raw stdout/stderr 只保留有界 tail，JSONL 未完成行限制为 64 KiB，activity 检测使用增量 tracker 避免按 chunk 重扫完整历史。回放 每个 tab 不限制记录条数和总字节，仍保留单条字节预算，overlay 关闭时不构建完整记录 DOM，导出会包含截断 metadata。Assistant delta 流式阶段使用轻量文本更新，普通气泡在短暂 idle 后做完整 Markdown 渲染；最终结论气泡要连续 3 秒没有新的流式文字，才从纯文本切换为完整 Markdown，避免流式过程中反复跳动。附件上传在 Webview 预检和 Extension Host 保存前复验，最多 10 个文件、单文件 20 MiB、不限制总大小；超限时显示英文或中文拒绝提示。

- OpenCode 对话面板同样提供 coding / Loop / Loop+ 模式入口。Loop 复用既有主任务、子任务、多轮复核、群聊和 active config effective main/subtask 运行链路，每次主任务或子任务请求仍通过非交互式 one-shot `opencode run --auto` 执行。并行/Loop 子任务会把 stdout JSONL 的 `text`、`reasoning` / `step_start`、`tool_use` 分别实时写入对应 conversation tab 的 assistant、thinking、trace 气泡，同时保留回放诊断；退出时只补齐未展示的最终文本，不重复整段答复。模型行只展示对应 CLI 的模型与思考控件。
- OpenCode 支持 Loop 编排不等于支持插件交互式 runner：`isInteractiveSupported(opencode)` 继续为 `false`，只表示不存在 Codex/Claude interactive runner 与 common command，不得再用该标记隐藏 OpenCode 的 Loop 模式入口，也不得为开放入口把它改成 `true`。
- Loop 主任务 Tab 的运行态跟随持久化任务生命周期：任务记录为 `running` 时，即使当前没有主任务或子任务 AI/CLI 进程，主 Tab 仍显示运行态并保持不可关闭；任务进入 `completed`、`needs-review`、`error` 或 `stopped` 后解除，其中三种中断终态优先于尚在异步释放的旧编排所有权，不再同时显示“任务已中断”和执行中。轮次与子任务重试在派发前重新检查终态，主动停止后不得把任务复活为 `running`。普通对话 Tab 与 Loop 子任务 Tab 仍按各自实际执行进程显示运行态。
- 经典 Loop 和 Loop+ 任务完成后，主任务对话都会追加独立的 assistant 最终完成总结气泡：Loop/Loop+ 使用主任务的回答结论与整体任务总结；这些消息带专用元数据，不会与普通 assistant 流合并，群聊 原有完成状态展示保持不变。
- 支持停止当前任务、查看运行中 prompt、查看回放
- Codex 任务执行时，底部运行条在“消息”按钮右侧以与“提示词”同高度的徽章显示“上下文：”前缀和当前已用上下文。数值来自 app-server `thread/tokenUsage/updated`（以及 `turn/completed` 快照）的 `last`，按官方 `tokens_in_context_window() = totalTokens - reasoningOutputTokens` 计算，单位为 `k`；开跑后先显示占位，有读数后保留到下次开跑前。子线程用量不计入。Claude / OpenCode 不展示该读数。
- Grok 分组复用同一上下文标签及 Tab 隔离。初始化声明 `x.ai/statusLine`，从原生 `session_status.context_window.context_tokens` 读取当前上下文、从 `context_window_size` 读取上限；也接受标准 ACP `usage_update.used/size`。运行中每次模型 `response_completed` 按最近一次响应的 `input_tokens + cache_read_input_tokens + cache_creation_input_tokens + output_tokens` 直接替换当前读数，缓存与输出口径已与 Grok 1.0.62 最终快照核对；收到原生快照时校准，不累加 `turn_completed` / `turn_usage` 或会话消耗。相同读数合并，单次生成或工具执行中保留最近有效值。悬停可查看精确 token；无读数时显示占位，不按字符数估算。原生快照允许下降和合法零值，结束后仍接收同一保留 runner / Tab / 会话的末尾快照；停止、失效 runner、会话切换或新执行接管后忽略旧回调。CLI 未提供有效读数时不伪造。
- 工具设置中的全局项（debug、自动文件标签、执行后自动压缩上下文、人工交互、Loop/Loop+ 单次派发上限、语言、macOS task shell、`cliEnabledByName`）保存在 `~/.sinitek_cli/settings.json`，没有工作区覆盖。`cliEnabledByName` 以 CliName 为键，未保存、缺失或非布尔值都视为开启。关闭某一 CLI 后，AI 对话面板的 CLI 分组、子模型 CLI 分组和规则里的该 CLI 入口立即消失，配置中心左侧对应分组也隐藏；不删除配置、模型、会话或历史，也不隐藏 Skills 管理与市场。当前选择被关闭时，后续新选择改到仍启用的 CLI，已有会话数据保留。全部关闭时选择器没有选项，配置侧栏保留工具栏并显示空状态，设置里仍可重新勾选。保存失败沿用原有错误并恢复未保存的选择。最终答复协议和子任务 tab 自动关闭不是可配置项。旧文件中的 `finalAnswerPolicy`、`codexFinalAnswerPolicy` 和历史兼容值会被忽略，不能改变运行时行为；项目级工具设置保存在 `~/.sinitek_cli/workspace-settings/<workspaceKey>.json`
- 工具设置提供工作区级“Harness 骨架”开关，控制当前工作区基于 harness scaffold 的插件侧本地记忆层，默认关闭。若当前工作区已存在 `.ch` 目录，则视为骨架已安装，开关展示为已勾选且禁用，不再允许从设置页关闭。用户开启时，扩展先弹窗确认；确认后才补齐工作区 `.ch/`、`.agents/`、`ARCHITECTURE.md`、根级 `AGENTS.md` 的模板追加、只引用 `AGENTS.md` 的 `CLAUDE.md`，并创建或补充根级 `.gitignore` 以忽略 `.codegraph/`；骨架初始化不会自动安装 CodeGraph、注册 MCP 或初始化索引。工具设置“工作区”页还提供独立 CodeGraph 开关，交互与 harness 骨架相同：默认关闭，点击后先检查本机状态再弹窗确认。没有 `codegraph` CLI 时在终端执行完整安装和 Codex MCP 注册，并在当前打开且未索引的工作区追加 `codegraph init`；CLI 已安装但 MCP 未注册时跳过 npm，只注册 MCP 并在需要时初始化；CLI 与 MCP 都已就绪时只执行 `codegraph init`。未打开工作区时不执行初始化。只要当前工作区存在 `.codegraph/` 索引目录，设置页就直接显示已勾选且禁用；没有索引时点击才开始补齐。尚未安装时，对话或 Loop 主任务运行态不会禁用这两个复选框。安装完成监测仍要求 CLI、MCP 交互和工作区索引全部 ready。Windows 终端使用 `cmd.exe` 执行同一 `&&` 顺序命令，macOS 使用默认 shell。骨架安装成功后会再弹窗询问是否由 AI 初始化 `ARCHITECTURE.md`；用户确认后，扩展把当前 AI 对话切到 coding 模式，并复用当前选择的 CLI 分组、配置和模型发起项目架构分析任务。关闭后不得创建、更新、召回或注入插件侧长期记忆，只允许查看、导出和删除已有记忆；该开关不控制 Codex / Claude / OpenCode 外部 CLI 自带记忆、历史、配置、压缩结果或账号侧能力。
- 工具设置“AI任务配置”Tab 提供“执行后自动压缩上下文”开关，字段为 `autoCompactContextAfterRun`，保存在 `~/.sinitek_cli/settings.json`，默认开启。旧工作区 `autoCompactContextAfterRun` 和 `autoCompactContextBeforeRun` 仅作为迁移输入：全局字段缺失时按 after-run 优先、before-run 回退迁移当前工作区有效值；全局字段已有值时始终优先。成功迁移或用户更新全局设置后会移除当前工作区旧字段。开启后，若当前任务目标为已有 Codex/Claude/OpenCode/Grok 会话，会在任务成功结束且执行超过 5 分钟后自动执行一次上下文压缩；Loop/Loop+ 主任务触发这次自动压缩时，压缩与子任务派发并行，不再等压缩结束后才派发，下一次使用同一主任务会话的运行会先等待该次压缩结束；Loop/Loop+ 子任务则先上报完成结果并提交主任务验收事件，再后台压缩自己的会话，不阻塞主模型；压缩使用独立运行状态，原 Tab 或新 Tab 续接同一会话时等待压缩，压缩失败或超时不撤销已上报的完成结果。任务中断、报错或执行不超过 5 分钟不触发自动压缩；自动压缩以静默后台任务执行，单次最多等待 3 分钟，超时停止当前压缩并按未压缩处理，不追加普通任务完成耗时气泡、不覆盖刚完成任务的真实执行时间；手动压缩执行期间，聊天面板运行条只显示带动画的“压缩中”状态，上下文大小标签整颗隐藏，压缩结束后再显示。OpenCode 支持依据来自官方 TUI slash commands：`/compact` 会 compact current session，alias 为 `/summarize`，默认快捷键 `ctrl+x c`；官方配置还支持 `compaction.auto` 默认自动压缩、`compaction.prune`、`compaction.reserved` 与 `OPENCODE_DISABLE_AUTOCOMPACT`。插件侧 OpenCode 手动压缩应发送官方压缩命令或复用可用会话链路，自动 after-run 压缩沿用成功且超过 5 分钟的触发条件；若当前 OpenCode 非交互运行模式无法可靠附着既有会话，应明确作为 runtime fallback/受限路径处理并由 runtime/UI 子任务验证
- Codex / Claude / OpenCode 的普通任务 prompt 与 hidden retry prompt 都会追加统一最终回复约定：任务真正完成后，最终回复必须以 `[final_answer]` 开头，过程更新和非最终回复不得使用该标记；该内部约定不会改变 AI 对话中展示的原始用户问题。Loop 主任务/子任务等已有独立机器协议与结构化完成气泡的内部运行不会注入或要求该文本标记，避免破坏纯 JSON 决策解析。普通任务的最终答复协议固定为结构化/协议收口：Codex 显式 `phase:"final_answer"` / `codexFinalAnswer=true`、OpenCode 同一 `messageID` 的非 thinking assistant `text` 与 `step_finish.reason="stop"`、Claude 成功 `result` 或 assistant `stop_reason=end_turn`（且本轮非 thinking 正文之后没有工具；查询返回本身不算完成）、当前用户消息之后包含 `[final_answer]` 的非 thinking assistant 文本。最终回复气泡只认消息类型 `final_answer` 或非 thinking 正文包含 `[final_answer]`；Codex 主 turn 的 `turn.completed status:"completed"` 仅表示回合结束，不能单独当作最终结论；若最后一条主线程 `agent_message` 为 `phase:null` / 缺省 phase 且其后没有工具活动，则把该条非 thinking assistant 正文提升为 `codexFinalAnswer=true`。reasoning/thinking-only 或 `phase:"commentary"` 后的 completed turn 必须进入 hidden retry。OpenCode 的 `tool-calls` 阶段、跨 message ID 的正文与 `stop`、无正文 `stop` 和纯 thinking 文本都不能通过。stdout 没有原生 `stop` 时，只调用一次 `opencode export`，采用本次已知 message 本身或其后的 `finish=stop`；`[final_answer]` 只作为没有原生终态时的替补。thinking、trace、system、user、旧回合消息和失败/中断状态也不能收口。对非主动中断/异常，或 CLI 成功退出但本轮仍没有最终结论信号的情况，会沿既有规则隐式发送“继续/continue”自动重试最多 5 次，间隔依次为 5 秒、15 秒、30 秒、2 分钟、5 分钟；不会展示隐式用户消息；每次失败进入下一次自动重试前会追加错误 trace 气泡和排队提示，真正开始重试时再追加开始提示并恢复标签运行态；达到上限后展示最近一次真实错误
- 工具设置不再提供“隐式子代理”开关。旧全局和工作区 `multiAgentEnabled` / `codexMultiAgentEnabled` 被忽略，不再迁移。目标 CLI 分组是否启用该能力完全由其自身配置决定；插件不注入 Codex `--disable multi_agent` / `features.multi_agent`，也不覆写 OpenCode `permission.task` 或 `OPENCODE_CONFIG_CONTENT`。子代理进度气泡和 Loop / Loop+ 编排不受影响。
- 工具设置“AI任务配置”Tab 提供“人工交互”开关，字段为 `humanInteractionEnabled`，保存在 `~/.sinitek_cli/settings.json`，默认开启。开启后，Codex Vibe/coding 交互任务启动 app-server 时会注入 `--enable default_mode_request_user_input`，并在 initialize capabilities 中设置 `experimentalApi=true`，使 Codex Default mode 的 `request_user_input` 能进入插件 app-server 请求链；运行时会拦截 Codex app-server `item/tool/requestUserInput` 与 MCP `mcpServer/elicitation/request` 结构化请求；`item/tool/requestUserInput` 的响应严格按 Codex app-server 契约返回 `answers: { <questionId>: { answers: string[] } }`，每个问题独立保留标量或多选值，空值只返回空数组；MCP 请求继续返回 `action` / `content` / `_meta`。若 Codex、Claude 或 OpenCode 把整段明确请求用户决策的 1–3 题写成普通回复或最终答复，即使原始输入未要求先提问，运行时也可移除问题 assistant 气泡并兜底打开同一人工交互表单；单个问题可识别无编号、项目符号、数字和字母选项，每个选项行保留完整文案，普通结果、引用、代码和文档示例不触发该新路径，原有显式询问需求的解析保持兼容；兜底解析会把问题文案中的“可选 / 选项 / 例如 / 如”候选项，以及紧随问题的 `A.` / `B.` / `C.` 字母选项列表转为 radio/checkbox 字段，避免可选问题退回 textarea。聊天 Webview 复用当前主题 overlay/modal 组件展示表单，支持 text、password、textarea、radio、checkbox、select、multiselect 字段。用户提交后，扩展把补充信息写入当前会话；结构化请求会把规范化 answers/content 回传给 Codex，自然语言兜底会把补充信息作为下一轮输入继续同一 Codex thread、Claude session 或 OpenCode one-shot/parallel 会话。用户拒绝、关闭或停止任务时，扩展关闭弹窗、终止当前任务且不进入 hidden retry。同一 AI 任务配置提供 `humanInteractionTimeoutMinutes`，默认 15 分钟、范围 1–1440（最长 24 小时）；到时未提交只关闭弹窗，不终止任务，并要求模型自行选择最佳方案继续且不要再问同一问题。Loop/Loop+ 编排不使用该弹窗，仍按各自任务协议处理人工复核或中断。
- Grok Vibe/coding 普通任务的原生 `ask_user_question` 接入同一人工交互表单与全局开关，支持单选、多选、选项说明/预览和其它回答。超时沿用全局配置并要求模型自主继续；拒绝或停止会取消提问并停止任务，不进行 hidden retry。关闭交互或 Loop/Loop+ 请求不弹窗。答案按 Grok 原生的问题原文映射返回，跨会话/非法参数在客户端拒绝，迟到回答不影响新回合。Grok 工具失败气泡同时展示通用错误码与具体错误消息。
- Vibe 人工交互与 Loop/Loop+ 主任务澄清的所有选择题（单选、多选、下拉、多选下拉）均由界面保证提供“其它”，无需模型声明；已有同义选项复用。选中后显示输入框，空白时阻止提交并保留填写内容；取消选中后不提交残留内容。单选回传自定义文本，多选回传预设选择与自定义文本，不发送内部标记；主任务宿主接受非预设的文本答案，仍拒绝非文本选择值。文本字段、布尔确认和超时默认策略不变；Grok 不再另外生成重复的其它回答文本字段，但兼容旧版回传格式。
- Webview 在渲染 assistant 气泡时只隐藏开头的 `[final_answer]` 协议前缀，行内提到的标记保持可见；不会改写内存或会话存档中的原始消息，确保严格判定和续接仍能读取协议标记；user、system 和 trace 消息不应用该展示过滤。
- 对话面板底部历史记录入口右侧提供“人机交互历史”SVG 入口。列表展示首题前 50 字和触发时间，左侧以人物 / 机器人 SVG 区分人工操作与 AI 超时自动选择，悬停提示“用户选择 / AI 自动选择 / 已拒绝”，读屏标签同步包含状态；摘要最多双行显示且列表项内容垂直居中，只读详情覆盖 Vibe 人工交互及 Loop/Loop+ 主任务澄清，展示完整问题、当时选项、选择结果、来源、时间及“用户选择 / AI 自动选择 / 已拒绝”状态，并在实际选择的选项前显示勾选；点击入口时按需读取当前项目最新记录，项目范围与历史会话一致。超时优先使用有效默认值，否则使用首个可选项并保存实际选择。记录按工作区键写入 `~/.sinitek_cli/human-interaction-history/<workspaceKey>.json`，每项目最多 500 条并沿用历史保留期清理；旧全局文件缺少项目归属，不自动导入或展示，但继续按保留期维护。密码答案和密码默认值不落盘。历史不能重新提交或恢复旧弹窗。

OpenCode 配置卡片默认进入可视化模式，以 Provider 列表和当前 Provider 的模型列表为核心，并保留 JSON 高级模式。可视化表单支持 Provider `id`、`name`、`npm`、`options.baseURL`、`options.apiKey`，以及模型 `id`、`name`、`reasoning` 与顶层主模型；API Key 使用密码输入。`model` 使用与其他字段一致的可搜索单选下拉，候选来自当前配置的 Provider/模型列表；`small_model` 不再渲染可视化编辑入口，但继续作为 OpenCode CLI 兼容字段与插件子模型角色保留并随配置保存。Provider `npm` 仍是可编辑、可搜索组合框，允许任意 npm 包。顶层 `share`、`autoupdate`、`logLevel`、`snapshot` 采用继承语义的单选/三态控件；模型思考力度采用可输入 tags 多值控件，保留用户输入顺序并只提供无损 `ultra` 建议，不把 provider-specific/custom effort 归一为全局固定枚举。编辑后的首项写入 `options.reasoningEffort`，全部值生成编辑器管理的简单 `variants`；未编辑时保留原有 `options.reasoningEffort` 和 complex variants，清空时只移除编辑器管理的简单 reasoning 字段。未知顶层字段、MCP、permission、Provider/模型扩展字段、其他 options 和复杂 variants 原样保留。Provider/模型重命名会同步顶层 `model` / `small_model` exact ref；无效 JSON 不覆盖最后一次有效可视化状态；范例一键导入后立即加载到可视化编辑器。保存配置记录后，只有该档案当前处于激活状态时才应用到运行配置。
- Codex 交互式运行会优先直接启动已解析的 CLI，可显式固定 `CODEX_HOME` / 工作区 trust，并在回合完成时优先采用渐进式关闭，降低长任务被异常打断的概率
- Loop 模式会沿用当前 tab 的会话上下文，并按会话隔离写入任务记录：`~/.sinitek_cli/loop-tasks/<workspaceKey>/<cli>/<sessionId>/loop-tasks.json`（首次主任务尚未拿到真实会话 ID 时会暂存到 pending 路径，拿到真实会话 ID 后自动迁移到该会话文件）；主任务、子任务、轮次概要、预计剩余轮次和用户后续补充需求都写入该会话记录文件，同时在 `~/.sinitek_cli/loop-communications/<taskId>/` 维护主子任务沟通文件；不设父任务级累计子任务派发或重派上限；历史全局设置 `loopPlusSubtaskMaxRounds` 与任务记录中的同名字段均忽略；单次派发数量和并发容量仍由“Loop/Loop+ 单次派发上限”控制；同一扩展宿主的 Loop+ 父任务共享启动队列。每批立即启动至多三个已准入的就绪子任务，不足三个也可立即启动。批内每项均收到首个非空 assistant 气泡（含 thinking）后才启动下一批；首泡前失败、停止、取消或结束会释放该项等待。运行总并发由现有调度容量限制，同一 Loop+ 主任务内启动子任务无需额外等待一秒。启动超时由巡检回收并放行队列，交互准备按最近一次阶段推进计时，登记前同一阶段停滞满五分钟会将启动失败及阶段交回原主任务；经典 Loop 保持原有启动节奏；子任务成功完成后固定自动关闭对应 AI 对话标签页，不再提供关闭开关；Loop 主任务标签页会显示 `Loop` 前缀，且主任务或任一子任务仍在运行时禁止关闭主任务标签页；若在该主任务标签继续执行普通（非 Loop）任务，前缀会恢复为普通标签；点击不同类型会话标签会自动切换为 Loop/Vibe 模式，新建标签默认 Vibe 模式；主任务返回 JSON 决策并在每次进度判断中预判 `estimatedRemainingRounds` 剩余轮次，扩展兼容旧 `subtask` 字段，并优先解析 `subtasks` 批次；主任务按“并发优先、文件冲突兜底串行”判断子任务是否冲突，优先把能确认 `writeFiles` / `conflictGroup` 互不重叠的子任务放入同一批次，同一轮最多派发配置的“Loop/Loop+ 单次派发上限”个（默认 6，范围 1–20）；扩展会按声明的写入文件/冲突组自动规划组内并发、组间串行；扩展为批次内每个子任务创建独立新会话，单子任务仍自动切换到子任务标签展示气泡和流式消息，多子任务批次会创建多个子任务标签并并发运行；主任务用内置 `dist/loopMainDecisionHelper.js` 的 template/build 生成决策并与宿主共用校验；字段错误会触发同轮最多 3 次修正，非完成决策必须提供 `progressEstimate` 和 `batchDelivery`。每次主任务返回的有效决策都保留原始 JSON 气泡，并由现有 JSON 树渲染展示；协议纠错时只移除无效回复。派发摘要同步追加到 `main-task.md`；每个子任务完成后唤醒主任务，根据新增汇报和剩余并发名额更新进度并决定补派或继续等待，在途工作结束后再判断整体完成；群聊提交经典 Loop 补充需求后也唤醒等待中的主循环；主模型空闲而子任务仍活动时，群聊主任务成员显示“等待中”，任务记录保持 running 生命周期状态；主任务 AI 调用若连续失败 5 次，会把任务记录更新为 `needs-review`，停止自动派发和自动恢复，避免在失败状态下重复复用旧主任务决策或继续加派子任务；轮次按主任务调度轮计数，同一轮可包含一个或多个并发子任务；第 1 轮按实际需求拆分并派发互不冲突的子任务，不强制总体阶段规划或固定实施流程；Loop 模型选择按 CLI 能力解耦：Claude 分组不展示插件侧模型选择或模型管理入口，沿用 CLI 默认模型或用户手动配置的命令参数；Codex 普通 Coding 使用单模型，Codex Loop 显示主模型/子模型；OpenCode Vibe（coding）仅使用主模型，OpenCode Loop/Loop+ 编排使用主模型/子模型，底层 `model` / `small_model` 仅作为 OpenCode CLI 配置字段适配；主任务、进度判断和续跑使用主模型，Loop 子任务使用子模型，缺少子模型时回退到主模型或单模型；经典 Loop 主任务信任子任务汇报判断完成，不检查实现细节、不亲自验收或测试；只有用户或项目规则要求验证时才安排独立子任务，均无要求时默认不做。完成决策只要求非空 `finalSummary`，提示同时请求 `answerConclusion`（直接回答用户原始问题）；`acceptance`、各轮子任务摘要和需求覆盖清单仅兼容历史输入，不再作为完成门槛，扩展会写入 `main-task.md` 和任务记录，并保留最终主任务 JSON 气泡，在 AI 对话主消息流中先追加 `loopAnswerConclusion=true` 的 assistant Markdown 问题回答结论气泡，再追加 `loopFinalSummary=true` 的 assistant Markdown 最终总结气泡；轻量最终总结展示问题回答结论、基于子任务汇报的完成依据和整体任务总结，不虚构验收通过；旧决策附带的子任务摘要、验收和需求覆盖字段仍可兼容展示；只有主任务显式返回 `status=completed` 且主任务对话已同时存在 `loopAnswerConclusion=true` 问题回答结论气泡和包含“问题回答结论”“整体任务总结”小节的 `loopFinalSummary=true` 最终总结气泡才视为真正结束，如果任务记录已完成但这些气泡缺失或最终总结仍为旧格式，扩展会自动按“继续”恢复同一任务并再次唤醒主任务；主任务中断后可在同一标签输入“继续/continue/resume”等短提示词恢复同一任务并从当前轮次继续，也可在 Loop 群聊面板点击“继续执行”后先确认或编辑默认“继续”消息，再复用同一任务 ID 唤醒主任务判断下一步；若主任务已经触发上述连续失败上限，则群聊“继续执行”和子任务手动补跑后的主任务恢复都不会再自动恢复主任务，只能保留人工复核信号；若用户在群聊面板点击“补充需求”，扩展会先把消息写入任务记录、主任务沟通文件和群聊 transcript，供下一轮主任务在恢复时读取并调整安排；若用户点击“我要提问”，Loop 与 Loop+ 都打开当前任务专属的主模型对话弹窗，只保留气泡、输入框、发送和中止；回答过程只显示等待动画，结束后显示最终答复，不展示思考气泡。关闭后再打开会恢复这个任务的历史气泡，若仍在执行则继续显示等待动画。问题仍发到当前主模型所在会话，不写入补充需求，也不唤醒 Loop+ 调度；主模型正在执行时不抢占该回合；子任务结束前必须写清沟通文件，供主任务唤醒后读取；子任务出错会间隔 1 分钟自动重试最多 5 次；子任务中断后在子任务标签手动继续时会强制按内部 coding（即 Vibe）任务执行，不允许再次启动 Loop 任务；消息气泡顶部不再显示主任务或子任务身份标签
- Loop 可解析任务决策的自动睡眠与定时唤醒已下线：主任务不得返回 `status=sleep`、`wakeAfterSeconds` 或 `sleepReason`。需要等待外部结果、授权或人工判断且当前没有可执行子任务时，必须返回 `status=blocked` 并在 `finalSummary` 说明等待对象或人工判断点。旧任务 Store 中的 `sleeping` 状态在读取时降级为 `needs-review`，并丢弃 `autoSleepStartedAt`、`autoWakeAt`、`autoSleepReason`；扩展不再创建 Loop 自动唤醒定时器，也不再在 AI 对话或 Loop 群聊展示自动睡眠气泡、倒计时或计划唤醒时间。
- Loop 子任务批次仍按写入文件/冲突组规划组内并发、组间串行，但同一批次的多个子任务不再同时创建：每个子任务按 1 秒间隔逐个启动；子任务标签创建时立即显示运行中，覆盖会话与配置准备阶段；已经启动且互不冲突的子任务可继续并行运行，任务中断时尚未启动的子任务会标记为 `skipped`。
- VS Code / 扩展宿主意外退出后，运行核对保留活动子任务关联及 Loop+ 快照，失去进程的子任务显示为待续跑；重新打开不会自动执行。手动继续原子任务成功后，经典 Loop 在恢复子任务逐项完成时唤醒主任务，按最新汇报和剩余并发名额补派或等待；恢复批次交给主控制器前先订阅完成事件，活动 ID 对应的 `blocked` 子任务仍计入名额。Loop+ 重建原 attempt 完成事件并继续主模型验收。用户主动停止、已完成任务及损坏快照不会因子任务结果而自行复活；旧版已停止但没有中断原因记录的任务需显式继续父任务。细节及验证边界见 [崩溃恢复设计](../design-docs/loop-crash-recovery.md)。
- Loop 子任务出现需求不明、授权不足、依赖/写入冲突或其他必须确认后才能安全继续的问题时，不得猜测实施，也不得在用户可见 assistant 回复中提问或复述问题。子任务必须立即停止，把待确认问题、已知事实、影响/阻塞步骤、可选方案和推荐方案写入自身沟通文件的 `## 待主任务确认` 章节，合并更新自身记录为 `status=completed`、summary 标明待主任务确认、communicationFile 指向该文件，然后只以固定中性文本结束。现有 `end -> completed -> 唤醒主任务` 调度保持不变；主任务读取该章节后能自行确定时把结论带入后续子任务，确需用户或人工确认时返回 `status=blocked`，不得把待确认子任务误判为验收通过。
- AI 对话面板中的 Loop 主任务 tab 在主任务或同一 Loop 任务任一子任务仍在运行时强制跟随最新消息；如果用户手动滚离底部，仍会在消息区显示置底按钮，点击后回到最新消息。普通 Vibe 任务和 Loop 子任务 tab 保持原有按用户滚动位置决定是否自动置底的策略。
- Loop 的独立子任务不是 OpenCode/Codex 内部 child session。每个子任务启动时，主任务 tab 会立即新增一个带子任务标题的 `Loop 子代理 · 执行中` assistant 气泡；运行时每秒从对应子任务 tab 的消息存储同步非 thinking、非内部子代理的可见 assistant 快照，完成、失败或中断时原位更新状态。子任务 tab 仍保留自身完整 assistant/thinking/trace 流；主任务进度气泡带稳定 `subagentId`，不参与父任务最终答复判定。
- 旧 Lobster 命名只作为升级兼容输入：首次枚举任务时，旧 `lobster-tasks` / `lobster-tasks.json` 和 `lobster-communications` 会自动迁移到 `loop-tasks` 与 `loop-communications`；旧设置、工作区、模型、任务运行记录及会话消息中的前缀键会归一化为 `loop*`。新公开命令为 `sinitek-cli-tools.openLoopGroupChat`，旧命令 ID 仅保留隐藏别名。
- Loop 任务启动和恢复气泡会显示“打开 Loop 群聊”入口，命令 `sinitek-cli-tools.openLoopGroupChat` 打开通用 Loop 群聊内容区面板；不同 `taskId` 的 Loop 群聊页面可同时打开并保留，同一 `taskId` 重复打开时复用并刷新该任务已有页面。Loop 会在 `~/.sinitek_cli/loop-communications/<taskId>/group-chat.md` 维护主从群聊 transcript，群成员列表统一显示“成员”，包含“主任务”和动态加入的“子任务 1~N”；主任务决策、子任务加入、子任务完成和批次完成都会追加到 transcript，其中子任务成功完成的发言气泡展示该子任务最终回复，运行状态和验证依据仍写入任务记录与子任务沟通文件。群聊以单条时间线展示主从任务进展，不提供轮次切换或按轮次分区。该面板支持当前发言者/执行者“思考中”等待气泡、状态落盘后主动刷新、5 秒兜底自动刷新、50px 距底阈值自动跟随与置底按钮、手动刷新；同一 Loop 任务只要仍存在运行进程就始终显示“补充需求”和“我要提问”按钮并允许补充需求或向主模型提问，即使持久化状态短暂落成 completed 或已触发主任务 AI 连续失败上限；无运行进程时，未完成且未触发主任务 AI 连续失败上限的任务也会显示“补充需求”按钮，把消息持久化到当前任务供下一轮读取，并在提交刷新后以右侧“我”对话气泡展示；旁边的“我要提问”向当前主模型会话提问并用弹窗展示回答；“补充需求”和“我要提问”确认框不展示主/子模型选择；当任务当前无运行进程且仍可继续时，面板额外显示“继续执行”按钮，先弹出仅填写继续说明的确认框，不再选择模型来源，确认后把消息作为“本次继续指令”传给主任务；“继续执行”可用时隐藏“中止”，继续不可用且存在活动执行时显示“中止”按钮，点击后停止该 `loopTaskId` 关联的主任务和子任务运行并把任务标记为 stopped；“切模型”独立位于按钮栏；“补充需求”“我要提问”“继续执行”和“中止”按运行态约束显示，不再在面板顶部提供“打开 transcript”或“打开任务记录”按钮。
- Loop 群聊会从任务记录读取创建任务时的原始 `rootPrompt`，将其作为时间线最顶部、标记为“任务发起”的右侧“我”气泡展示；该气泡只是派生展示，不写入或重复写入 `group-chat.md`，后续“补充需求”气泡仍按实际提交顺序紧随其后。
- Loop / Loop+ 的每条“我要提问”在提交时与同一主会话的实际主模型调用一起排队，先入队先执行。当前调用不打断；后续发起的验收、补充需求处理或收口调用不会插到已经排队的问题前面。此顺序不改变 Loop+ 内部验收批次和完成条件。
- 群聊确认“继续执行”后，入口按钮立即进入加载并禁止重复提交，直到续跑启动或请求结束。提问弹窗发送后立即显示问题气泡和等待动画，随后按宿主回传更新为排队、回答或最终结果。

- Loop 固定使用主从多智能体，主任务负责规划、派发和复核，子任务执行具体工作。模型选择：Claude 不显示插件侧模型选择；Codex Coding 使用单模型，Loop 显示主模型/子模型；OpenCode Vibe（coding）仅显示主模型，Loop/Loop+ 显示主模型/子模型与各自思考力度。
- Loop 编排角色与模型角色按 CLI 能力映射。Codex Loop 主任务、复核和续跑使用 `loopMainModel` 和 `loopMainThinkingMode`，Loop 子任务使用 `loopSubtaskModel` 和 `loopSubtaskThinkingMode`；缺少子模型时兼容回退到主模型或单模型。OpenCode Vibe（coding）只传递主模型，不要求子模型；OpenCode Loop/Loop+ 使用主模型和子模型，缺少子模型时沿用主模型回退。旧 `lobsterMainModel` / `lobsterSubtaskModel`、`selectedLoopByConfigId` / `loopRolesByConfigId` 与 OpenCode 旧 `primary` / `small` 字段仅用于兼容读取和迁移。OpenCode 的 `small_model` 仅是底层 CLI 兼容字段，对应插件子模型角色。
- “工具设置 - AI任务配置”提供“Loop/Loop+ 单次派发上限”，兼容保留 `loopPlusDecisionSubtaskMax` 存储键，默认 6、范围 1–20，保存在 `~/.sinitek_cli/settings.json`。“工作区”Tab 可保存当前工作区同名覆盖至 `~/.sinitek_cli/workspace-settings/<workspaceKey>.json`；工作区优先于全局，留空/清空继承全局，非法工作区存储值回退全局，最终默认 6。全局输入框始终显示全局值，工作区输入框单独显示覆盖值并提示当前全局值。经典 Loop 每批派发的提示与校验、Loop+ 一次 `dispatch` 或 `accept` 附带的子任务数共用当前值；Loop+ 新建或继续任务时也据此设置运行并发容量，不再固定为 6。继续任务刷新旧快照及内存实例的容量，不丢失队列、验收或运行状态；运行中修改配置在下一次主模型请求、决策提交或子任务结束调度时生效，无需停止/继续且不打断当前模型调用。降低上限不取消已有运行预留，持久化容量允许覆盖已有普通运行项，同 ID 返修可超出此值；新普通任务使用降低后的配置，运行数低于新上限后才回填 pending。实际派发由可执行交付边界决定，不强制派满；写入冲突仍留在 pending，显式宿主并发策略仍可限制实际并行数。
- 经典 Loop 与 Loop+ 不设父任务级累计子任务派发或重派上限；历史全局配置 `loopPlusSubtaskMaxRounds`、任务记录中的同名字段及旧累计计数均被忽略，不会阻止后续派发。单次派发数量和并发容量仍由 Loop/Loop+ 单次派发上限控制。
- 冷启动恢复 Loop+ 时，已打开主标签且符合自动恢复条件的任务会在插件激活时检查。主任务优先处理已保存的“待验收 x4”及以上交付，按成员列表的实际返修轮次逐项拆分，再处理普通或并行验收。排队时显示“等待拆分”，主任务实际开始规划时显示“拆分中”，方案入队后显示“已拆分”。本次拆分不增加正式失败次数；需求已撤销时可附理由取消。
- 同一逻辑子任务第五次及以后正式验收失败时，主任务必须在该事件的 `repairParts` 中给出至少两项修复，每项有独立的标题、执行范围和复验方法。并行验收将该失败项交回主任务，其余可确认项照常提交。宿主将方案与失败结论一同保存，为每项派发新 ID 并分别验收。拆分提交后，原任务 ID 退役并保留失败历史，在群聊保持“已拆分”，不计入待启动，也不再派发或验收。每个新 ID 的拆分项分别验收；引用原 ID 的后继直接等待其下全部拆分项通过。单个执行名额也能依次完成。
- Loop+ 优先处理拆分，其次同 ID 自动返修、就绪验收和新任务。返修可超过普通并发上限并计入占用，写冲突和依赖解除后自动继续。主任务可用 `controls.close` 关闭已有排队或运行返修并注明原因，需求撤销时可在冻结验收内提交 `cancelled`。
- Loop+ 主任务用和派发子任务相同的 JSON 中断子任务，不提供单独按钮。`steer`，以及 `dispatch` 或 `accept` 上的 `controls`，可以对正在运行或排队的子任务执行 `close` 或 `reprompt`。`close` 中止进程并关闭该次 attempt 的子任务对话 tab，不进入验收队列。`reprompt` 同样先关闭被中止 attempt 的 tab，再用非空的新提示词和标题为同一子任务开启新 attempt 和新 tab。用户手动停止、停止整个父任务、子任务失败，以及尚未创建 tab 的排队子任务，都不因此关闭 tab。验收批次开着时不能单独 `steer`。`wait`、`blocked`、`completed` 带 `controls` 会整份拒绝。关闭和 `reprompt` 不受累计子任务派发上限影响；`reprompt` 仍须满足原有协议和生命周期校验。群聊把最新 attempt 已关闭的子任务显示为已停止。
- Loop+ 子任务手动中断时保留开放 attempt 及其并发槽和写入范围占用，子任务记录为 `blocked`，等待该子任务对话成功续跑后的通知；中断不生成验收事件，也不写入本次 attempt 结束报告或结束发言。再次中断及未请求恢复子任务的宿主重建保留等待；普通 Loop+ 群聊“继续执行”和切模型续跑均将失去执行所有者的开放 attempt 转交主任务验收。保留原报告和交付摘要，证据不足时由主任务决定返工，活动同级继续执行。成功通知只为该开放 attempt 生成一次完成事件，其他完成子任务仍可独立验收；开放项阻止父任务提前收口及冲突任务启动。群聊显示“已中断，等待续跑”，该项不计运行中数量且不显示思考动画。真实失败、丢失进程和整个父任务停止保留原有终止处理，主模型仍可用 `close` 或 `reprompt` 处置开放项。
- 新建 Loop+ 根任务在发送前弹出「主模型验收方案」弹窗，只对 `loop_plus` 的新根任务生效；续跑、恢复、补充需求和排队补发都不重复弹出，经典 Loop、Loop+ 与 Vibe 发送路径不变。弹窗复用现有 overlay/modal 外壳，宽度 `min(520px, 90vw)`、最大高度 85vh、正文可滚动，只使用 VS Code 主题变量。顶部为方案下拉、主按钮「保存」和次按钮「删除」，三者始终同一行，窄屏也不换行；宽屏下拉宽 250px，更窄时下拉收缩给按钮留位。「删除」只在已保存方案上显示，点击后弹出确认，取消不删除；内置方案不能删除。第一项是「新增方案」（名称预填「新建方案」，未保存时不写入最近选中项），其后是内置「默认方案」（不可覆盖、不可删除）和已保存方案。复选项单列：第一项“实现完整性＋测试验证＋产物可运行性”始终勾选且 `disabled`，提示“系统必选，不可取消”；随后依次为「代码可维护性审查」「性能审查」「用户体验审查」「安全审查」「其它」，在内置默认和新增方案下均不勾选。勾选“其它”才在该项后显示缩进的文本域（至少 3 行、整行宽，无标签，占位文字为“审查内容”），取消勾选即隐藏，隐藏内容不计入审查要求；勾选但留空时报中文内联错误并同时阻止保存与确认，输入保留。下拉行下方是不带标签的方案名称输入框，占位文字为“方案名称”：内置默认显示只读的“默认方案”且不能保存，新增方案预填“新建方案”，已保存方案显示原名；自定义方案修改后随「保存」一起保存。页脚右对齐为「取消」与主按钮「确认并开始」；保存成功留在弹窗内且不启动任务，保存中按钮进入禁用/进行中态，保存失败展示中文错误并保留草稿。取消不创建任务、不发送请求、也不清空输入、附件或上下文。
- 「保存」仅适用于新建或已保存的自定义方案，直接使用弹窗里的方案名称，不再另开命名框。内置「默认方案」名称只读、保存按钮禁用，宿主也拒绝保存内置 ID。名称去首尾空白，空名就地报中文错误且不写入；「系统默认」和「默认方案」均为保留名称。自定义方案与已保存方案同名时自动覆盖那一条，不新增第二条。旧版已保存的「默认方案」在读入时自动转为「新建方案」，重名时加「（2）」等数字后缀，保留稳定 ID、检查项、其它文本、时间戳与选中关系，不改已有任务快照。已选中已保存方案且名称未与其他方案冲突时按稳定 ID 更新；若名称已属于另一条方案，则覆盖那一条，当前未改名的条目保留。创建成功后自动选中该方案。删除需确认，不提供导入、导出。Esc 关闭弹窗，关闭后焦点回到输入框，弹窗内提供焦点陷阱与标签关联。
- 每次打开默认选中当前项目最近一次有效选择，包括明确选回内置默认；项目间互不影响，无效或已删除选择回退内置默认。验收方案与当前选中项经宿主写入工作区设置（`WORKSPACE_SETTINGS_DIR/<workspaceKey>.json` 的 `loopPlusAcceptancePlans` 与 `loopPlusAcceptancePlanSelection`），不只存在 Webview 内存或 `vscode.setState` 中；读入时集中归一化，容忍缺失、旧版布尔对象、非法项、超量或损坏数据且不影响其它设置字段，任何异常都回退「系统默认」。固定基线由宿主归一化强制包含，前端布尔值、旧数据或可选配置都无法关闭它。
- 确认后的复选项与合法“其它”文本随任务记录 `loopPlusAcceptancePlan` 快照持久化（空基线快照不落盘，没有附加快照的旧任务回退固定清单），`initial` / `review` / `closeout` / `continue` / `user` 五类主模型提示都注入同一快照：只追加已勾选项与有效“其它”内容，明确要求逐项给出证据支持的结论或显式“不适用”，并保留默认验收清单、调度协议和主模型不得自行实现或修复被派发工作的约束。勾选「用户体验审查」时，默认依据实际证据核对视觉与术语一致性、信息层级、操作是否符合预期及其反馈、空白/加载/禁用/失败等边界状态与恢复、键盘操作与焦点、窄屏可读性以及专业且可执行的文案。仅在用户原始或补充请求中有明确要求、适用于当前交付且与默认体验约定冲突时，才在冲突维度以该要求为准，并说明例外及原因；不得从无关说明、子任务报告或模糊偏好推定授权。例如明确要求页面风格独特时，不因视觉差异本身判失败，而是按实际证据判断是否实现指定风格；键盘操作、反馈、错误恢复、窄屏可读性等其余适用维度仍须审查。选中时仍须给出有证据的审查结论或说明不适用的原因，并说明未覆盖项及原因；不把例外或缺少证据当成已验证。工作区方案、旧任务快照和 `acceptancePlanResults[].key` 继续使用 `ui_aesthetics`；旧快照无需迁移，新反馈显示「用户体验审查」，既有历史反馈不改写。安全审查只做防御性代码审查，不复现漏洞、不制作 PoC、不开展侵入式扫描。自定义内容只是附加项，不覆盖固定基线；新增能力不引入任何自动强制扫描、基准测试或主模型测试执行要求。后续修改方案模板不影响已启动任务的快照，续跑与恢复使用各自任务快照。普通 Loop+ 群聊顶部的「验收方案」提供两种保存操作。「保存到当前任务」更新任务快照。「保存模板并应用」保存工作区模板并将其应用到当前任务。再次打开时按任务快照回显勾选和「其它」文本，之后的验收立即使用新快照。若当前正在复核或收尾，只按新方案重新发起该轮验收，父任务和运行中的子任务继续执行。主任务状态为 completed 后不再显示该按钮。`accept` 或直接确认新事件的 `completed` 落地验收后，Loop+ 群聊追加一条「验收结果」气泡；先在表格外上方显示真实子任务名与整体验收结果，批量验收列出全部相关子任务及各自事件结论，默认结论表显示三项结果，已选附加项在下方逐项展示。无新确认事件的 `completed` 收尾只展示总结，不生成验收表格，恢复后收尾和没有子任务的直接完成同样适用；直接确认新事件或修复后的新 attempt 仍正常显示子任务验收。普通收尾提交结论与总结，写明实际交付、所选专项和整体回归结果。每次验收按文字规则核对剩余需求，只在派发新任务时填写实际关联。固定及附加检查均显示通过/未通过和完整证据型原因，不限制字数；已选附加验收按 `key` 匹配，不要求结果按选择顺序排列，未选项忽略。语言按任务、证据和上下文选择，不强制中文；没有附加方案快照也显示默认验收，缺失必填原因或结果不完整时走协议失败自动续跑而不写兜底评价；“其它”不重复长篇审查要求。正在进行的复核或收尾会被中止并按新快照重新提问。取消不改任务。
- Loop+ 子任务启动后，主任务聊天页会看到与经典 Loop 相同的“沟通文件”消息，群聊 transcript 追加“子任务加入”。子任务结束时，群聊追加“子任务发言”：有最终回复时展示回复，并额外附带沟通文件路径；没有回复时沿用经典 Loop 的运行结果和沟通文件说明。主任务聊天页同时追加一条带沟通文件路径的结束消息。失败或父任务停止的子任务同样留下这条消息；手动中断待续跑的开放项等结果通知后再追加。群聊时间线在仍有运行中子任务时，为每个运行中子任务显示与经典 Loop 相同的“思考中”气泡和打字动画；主任务处于验收中时同样显示主任务“思考中”气泡。Loop+ 刚启动且主任务正在分析拆解、还没有子任务或验收项时，主任务成员状态显示“分解子任务”，并显示主任务“思考中”气泡，不能显示“空闲”。等待执行、排队尚未开始、自动验收暂停和已停止都不会把主任务显示成正在生成。
- Loop/Loop+ 子任务直接使用用户提交的角色思考力度，不再提供全局“子任务最大思考力度”配置，也不再将 `max` 或 `ultra` 降到 `xhigh`。保留各 CLI 原有能力校验、角色独立选择与未指定力度时的默认逻辑。旧 `settings.json` 中的 `loopSubtaskMaxThinkingMode` 字段及旧更新消息均忽略；主任务、普通任务和模型级持久化选择不变。
- Loop 群聊“继续执行”不再固定复用任务创建时的 CLI/model 快照：扩展先定位承载该 `taskId` 的主任务 Tab，即使该 Tab 已切换 CLI 分组也通过原 CLI 的消息/session 绑定识别；继续确认框让用户选择恢复任务 `originProfile` 记录的原 CLI 分组、配置档案、主/子模型和思考力度，或使用该 Tab 当前 CLI 的当前 Loop 主/子模型配置并写回 `modelRouting`；能解析到当前 configId 时同时更新 `originProfile`。没有 `originProfile.configId` 或原模型记录的旧任务不能选择恢复原配置。选择恢复原配置时切回任务 `cli` 与 `sessionId`，并用 `applyConfigById` 应用原配置档案；档案缺失、应用被覆盖或模型不再属于该档案时明确失败，不迁移任务归属、不新建任务。主任务 Tab 直接发送继续仍读取当前激活配置和当前模型。选择当前配置的跨 CLI 显式恢复仍复用同一任务 ID，并把 `LoopTaskRecord.cli`、`sessionId` 与 `taskStoreFile` 原子迁移到当前 CLI/session 归属，后续主任务和子任务统一使用新的运行配置。主任务 Tab 下同一任务处于 `needs-review`、`error`、`stopped` 或可恢复 `running` 状态时，用户继续发送任意 Loop 输入也按“继续执行”处理，复用原 `taskId` 并把该输入作为继续说明；找不到可恢复任务时才新建 Loop 任务。Loop 子任务 Tab 手动继续仍固定转为 coding 续跑。

- Loop / Loop+ 续跑启动准备按当时当前档案读取配置，不因任务历史档案或其它窗口操作而获取互斥锁、执行租约或拒绝启动。续跑拒绝、恢复失败和启动异常都发送明确的 `continueTaskSettled` 回执，按实际任务状态恢复继续按钮；相同内容补丁不替换 DOM 也能重新打开弹窗。提交端校验弹窗模式并防重复确认，宿主按任务去重正在处理的续跑请求。

- Loop 子任务手动中断后在子任务标签继续时，后续成功结束与自动重试成功共用同一收尾流程：先更新子任务记录和沟通记录，再固定自动关闭该子任务标签，最后仅在主任务可恢复且未达到连续 AI 失败上限时唤醒主任务。手动恢复再次出错或再次中断时不关闭子任务标签。

- Loop / Loop+ 群聊按钮栏提供独立“切模型”。按每个角色绑定的 CLI 和该 CLI 当前激活配置复用已有模型下拉选项，不更换 CLI、子任务模式或全局模型偏好。经典 Loop 分别选择主/子模型及思考力度；Loop+ 全栈模式分别选择主/子-全栈，分离模式分别选择主/子-后端/子-前端的模型及力度。力度选项随模型更新，DSH 仅展示配置声明的能力，无支持时禁用。提交先整体校验，再原子持久化 modelRouting、当前配置身份与 originProfile 中各角色力度；非法力度不落盘。当前调用不打断，下次主任务、子任务、重试或复核启动时读取新路由及力度，排队中的旧提示参数不能覆盖；独立群聊提问保持自身设置。已停止的未完成主任务及中断子任务自动续跑，等待活跃同级子任务和原控制器安全收尾后再唤醒主任务，不重复派发。群聊“继续执行”复用相同的子任务恢复协调器，原配置恢复成功后自动续跑中断子任务，沿用已保存的模型、配置和思考力度；经典 Loop 完成后继续主任务，Loop+ 保留原开放 attempt，并将继续说明送入现有用户消息队列。弹窗刷新保留仍在同一配置候选中的模型、有效力度和焦点；配置或选项变化时重新选择，失败保留表单。取消不写入，重复提交去重。继续执行、补充需求和我要提问均不再展示模型来源选择。

宿主预先加载具有激活配置的 Grok/DSH 模型，首次选择跨 CLI 子路由时无需先切换主 CLI 分组；目标 CLI 没有激活配置时仍不读取其模型配置。

Vibe（coding）不执行子任务路由；即使请求残留 Loop 子任务 CLI 字段，Webview 也不显示子任务配置告警，宿主会在普通发送时移除这些路由字段。Loop、Loop+ 或 Loop 子任务续跑使用跨 CLI 路由时，若消息未携带目标配置 ID，宿主先读取目标 CLI 当前激活配置；暂时缺失时每隔 3 秒等待配置应用、刷新面板状态并重查，最多重试 3 次。重试期间发送不会被 Webview 的临时状态拦截；读到配置后才派发子任务并附上配置 ID，重试耗尽仍失败且不回退主 CLI。

- Loop+ 群聊结合调度快照与主任务 Tab 实际运行态显示主任务活动。主模型实际调用或提问回答开始后，即使调度队列处于空闲、等待或待验收，主任务成员和活动说明也显示“运行中”，并显示主任务思考气泡；运行中的子任务继续单独显示思考气泡。排队中的提问不算主模型运行。分解、验收、暂停、停止、完成和无效快照维持各自优先状态，经典 Loop 行为不变。

### 人工交互系统提醒

- Vibe 人工交互及 Loop/Loop+ 主任务澄清进入待处理后，无论窗口在前台还是后台，都尽力发送原生系统通知；窗口图标提醒仅在后台触发，前台交互尚未结束时切后台仍可触发图标提醒。同一交互只通知一次，焦点变化不重发通知。通知标题统一为“携宁 CLI 提醒”，正文为“【目录名 项目】 有一项人机交互等待处理，请返回编辑器中的 AI 对话面板。”；发送时复用 `resolveWorkspaceCwd`，只展示目录名，无法解析时显示“【未命名 项目】”。不包含问题、答案、密码或完整项目路径，不强制激活窗口、不新增提示音或通知点击跳转。
- Windows 使用已安装编辑器的 AppUserModelID 发送系统通知，并按 VS Code 主进程 PID 请求任务栏闪烁；同主进程多个窗口可能一起被提醒。macOS 在扩展 globalStorage 下用系统自带 `osacompile -l JavaScript` 生成并签名固定身份 `com.sinitek.cli-tools.notifications` 的“携宁 CLI 提醒”后台应用，注册到 Launch Services 后通过 `open -g -W -n` 启动，调用 `UNUserNotificationCenter`；不依赖裸 `osascript` 或旧版 `display notification`，不承诺使用 VS Code 图标或弹跳其 Dock 图标。首次请求通知授权；已拒绝时记录日志，用户须在“系统设置 → 通知 → 携宁 CLI 提醒”手动开启允许通知并选择横幅或提醒，不自动修改权限。助手通过独立临时结果文件回报授权/投递状态，调用结束后清理；系统接受投递不等于用户实际看到。Linux 需要已有 `notify-send`；X11 下可用的 `wmctrl` 按主进程 PID 请求图标提醒，Wayland、无显示或无法获得有效主进程 PID 时不尝试 X11 图标操作。
- 返回窗口、所有待处理交互结束且没有未查看的完成提醒、或扩展释放会清理图标提醒。单个请求结束不提前清除其他并发请求；窗口调用串行化并在迟到调用完成后补清理。系统通知在独立异步通道发送，最长 60 秒等待授权/投递、启动命令 65 秒超时，不阻塞任务或窗口清理；其他原生命令默认 8 秒超时。已投递通知可留在系统通知中心。原生工具不存在、权限或勿扰限制不改变既有交互、取消和超时语义。
- 人工交互通知与窗口提醒全局开关默认开启、彼此独立，保存在 `~/.sinitek_cli/settings.json` 并立即影响当前待处理提醒。旧版 VS Code 应用级显式值仅在全局文件字段缺失时迁移一次。不安装系统工具、不增加 npm 依赖。远程 workspace 扩展宿主跳过原生提醒，避免通知发到远程机器；本地 UI 扩展宿主可以提醒。

### 通知授权与工具设置

- 使用说明只显示模式说明；“工具设置 → 通知设置”复用既有页签、开关和 VS Code 语义主题，以简短文案介绍通知及后台图标提醒、全局即时生效和勿扰限制，仅显示当前平台的授权提示。页签支持鼠标、方向键、Home/End 和窄面板横向滚动。
- “任务完成通知”“任务完成图标闪烁”“人机交互通知”“人机交互图标闪烁”分别控制两类系统通知与窗口提醒，四项默认开启；界面读写 `~/.sinitek_cli/settings.json` 中对应键，不覆盖用户已有关闭设置，不另存工具或工作区配置。保存失败反馈错误并回传真实状态。通知与闪烁互不影响，不更改系统授权；Windows 任务栏闪烁只在后台触发，Linux 沿用 X11/wmctrl 提醒，macOS 不新增 Dock 弹跳。
- 本机 macOS 在扩展启动或通知设置变更时，只要任一类系统通知开启，便异步检查并对未决定状态请求系统授权；已允许/已拒绝不再弹窗，不自动打开设置。远程 workspace 宿主不申请本机权限，两类通知关闭时不主动申请。
- Mac 页签包含授权状态、授权与刷新按钮及手动设置路径。首次主动授权直接请求系统弹窗；已拒绝、关闭横幅或已授权时打开系统通知设置，用户选择“携宁 CLI 提醒”处理，不能绕过系统拒绝或强制重新弹窗。首次手动拒绝不立即跳设置。状态刷新不触发授权或通知；错误、等待超时提供重试，过期回复不覆盖当前操作。
- Windows 在同一页签查询编辑器实际通知身份的 `ToastNotifier.Setting`，区分已允许、应用关闭、用户全局关闭、系统策略禁用和安装/查询异常。Windows 的处理按钮始终为“打开系统通知设置”，查询失败也可使用；用户在系统中检查当前编辑器的通知、横幅、勿扰/专注设置。Windows 无 macOS 式单独授权框，首次启用任一通知设置时异步打开 `ms-settings:notifications`，成功后用扩展全局状态记录，同一宿主的并发配置更新共用一次请求；后续重启不重复打开，打开失败不记为已引导。两类通知都关闭或远程 workspace 宿主不触发。刷新仅查询，不投递、不打开设置；不自动修改系统开关。实际发送前检查原生通知状态，禁用时记录失败；`Enabled` 和投递成功仍不保证用户看到了横幅。
- 固定 bundle ID 不变，JXA 助手缓存升级为 `macos-v5`，添加独立 `--authorize` 模式，与 `--diagnose` 一样不发送通知。授权/查询/投递共用串行队列，失败可重试，实际权限每次读取而不缓存。各类状态独立于窗口提醒和任务执行。

### Loop+ 显式任务依赖

- 状态：2026-11-17 实现及约定 macOS 源码范围已通过主审；验证证据和覆盖边界见[唯一执行计划](../exec-plans/completed/2026-11/2026-11-17-feature-loop-plus-explicit-dependencies.md)。本次最终文档仍待独立主审，不代表发布、安装扩展或跨平台全部通过。
- 子任务可用 `dependsOn?: string[]` 引用同一父任务内稳定 `subtaskId`。普通派发省略或 `[]` 无依赖；不引用 attempt/session，也不从 `continueFromSubtaskId` 推断。有效同批任务可前向引用，未知引用、自依赖、规范化后的重复 ID 和环均拒绝；坏依赖图的候选集合不入队、不启动，局部非图错误保留原部分接受规则。
- 只看每个逻辑 ID 最新 attempt：完整验收前置需 completed 且 reviewed/passed；免完整验收前置需 completed、`requiresAcceptance=false` 且 reported。执行结束、失败/停止/关闭、验收失败或未确认报告均不放行。受阻后继保持 pending，不占运行槽或写锁，独立工作继续回填；原 ID 的新 attempt 可修复前置，不同新 ID 不自动替代。已启动后继不因前置以后重派而自动取消。
- `controls.reprompt` 省略依赖继承，`[]` 清空，列表替换；省略 `requiresAcceptance` 仍重置 true。控制图在停止旧执行前校验，控制不能引用同决策尚未 dispatch 的新 ID。整份决策的确认、controls 和新派发应用后才提升 pending，预留先持久化再启动，避免先确认旧成功就启动后继。
- 主模型可见逐项 `dependencyBlocks` 及执行中、待验收、待报告确认、失败或关闭原因。全部 pending 受依赖阻塞且无运行或待确认事件时唤醒主模型处理；不可进展的 wait 进入既有有界纠错，不永久等待、不自动取消后继。恢复和巡检保留此边界。
- 新依赖贯穿任务记录、提示、投影及 version=1 快照的 execution/seenAttempt；旧记录缺字段无依赖，损坏或未知引用/环图拒绝恢复。保留无全批屏障、已有批次冻结、宿主启动所有权与最终门禁；范围不含工作区隔离、预算、新证据系统或 UI 布局。详细接口、来源与回归入口见[调度设计](../design-docs/loop-plus-scheduling.md#显式任务依赖)。

### Loop+ 依赖优先验收与四项批次

- 状态：2026-11-17 补充需求的内核选序、协议提示、宿主接线及约定 macOS 源码验证已通过主审；证据沿用唯一归档计划。使用共享 `LOOP_PLUS_ACCEPTANCE_BATCH_MAX = 4`，独立于并发和单次派发容量；累计子任务派发不设总额度，不新增设置、不等待凑满四项。原有“始终 FIFO 前三项”由本契约替代；已冻结批次不变。
- 全新批次先处理依赖前置，独立就绪项稳定按到达顺序。前置仍 open 或报告未确认只暂缓相关后继，独立工作继续验收、派发和回填。待审前置可先于后继进入同一批，各项独立给真实结论；四项截断不能让后继越过未入批前置，链/菱形的传递阻塞不能绕过。
- 前置最新 attempt 已 reviewed（包括失败）、reported 或 closed，表示先行处理完成，允许独立审查既有后继交付；不代表执行依赖成功。新的 pending 仍只由最新 completed + reviewed/passed，或免验收 completed + reported 放行；失败修复优先沿原逻辑 ID。
- 宿主只在领取全新批次时显式调用 `scheduler.prepareReviewBatch(maxItems)`，返回 items、dependencyBlocks、view；选中事件形成实际 currentReview + reviewQueue 提交前缀，未选事件稳定保留，不增加持久队列或快照版本。保存选序快照成功后才请求主模型，失败回滚且不启动/确认交付。模型按宿主提供的顺序审查，不自行从最新记录重排。
- 普通回合中，宿主将合法的 wait 或 dispatch 原样应用一次，再自动处理调用期间晚到的交付；冻结回执保持原顺序，报告和用户消息仅确认本次已见前缀。
- 并行 reviewer 收到所属事件的派发要求、沟通报告路径、正文和文件预览，在同一验收会话中按需补读，按冻结顺序提交各项结论。已读取的工作区证据以读取时的内容为准，后续改写或删除不使回执失效。
- 已冻结 eventIds、顺序及已见消息/报告前缀在重试、刷新和同宿主续跑中保持，晚到前置不改写当前批次。冻结身份不冻结依赖原因，刷新/重试仅复用 scheduler 身份与 seq 仍匹配的解释，失效解释留后续调度重算，不能为刷新重排冻结队列。报告 FIFO 不变，先显式确认报告，再于后续决策领取相关后继。全队列不可领取时不发空 review、不无限调用模型；先处理可见报告/消息，活跃前置可等待，无活跃工作而依赖死等则回主模型有界处理。
- 最终完成仍受全部未确认验收事件、报告、消息、running 与 pending 门禁约束。群聊仅只读显示宿主冻结前缀，不改变布局、主题或交互。接口细节见[冻结验收批次与最终完成](../design-docs/loop-plus-scheduling.md#冻结验收批次与最终完成)，交付与证据状态见[唯一计划](../exec-plans/completed/2026-11/2026-11-17-feature-loop-plus-explicit-dependencies.md)。

### Loop+ 阻塞复核与完成提示

- JSON 格式拒绝（`format`）与解析成功后的字段、验收关联或调度协议校验失败（`validation`）分别诊断；格式问题可提供解析器错误代码及候选对象内行列。诊断不回显被拒绝原文，也不改变 JSON 兼容规则或协议语义。
- JSON、字段、验收关联或调度状态被拒绝时，宿主在原主任务会话按协议纠正预算自动续跑，提供当前快照和具体拒绝原因，复用有效证据。用尽预算后保留最新协议原因与未确认的验收结果。
- Loop+ 主模型按子任务回报、验收证据和可行的下一步判断业务熔断。宿主没有子任务失败次数或累计主决策次数门槛。多轮修复仍有可核实进展时继续推进，缺少可推进路径时才提交 `blocked`。
- 业务熔断显示具体原因、未完成要求、证据、实际尝试以及必须由谁采取什么动作。Loop+ 摘要先说明实际卡点，最终 `blocker.constraintSource` 引用仍制约交付的要求、项目规则、权限拒绝或技术事实。可恢复时说明恢复条件，按当前要求无法完成时说明替代交付或依据。主聊天、群聊和暂停文件共用宿主生成的中文说明。经典 Loop 缺诊断时同轮补充一次，Loop+ 使用有界复核和既有协议纠正预算。
- Loop+ 首次提出全局 `blocked` 后逐项复核未完成目标。主任务自行选择授权内可逆的方法执行或派发验证，模型给出的恢复方案直接回到主任务。确需用户范围选择或额外权限时才澄清，普通超时按已有授权继续。暂停前先处理新消息、报告和验收事件，提升可运行工作并等待在途结果，保持冻结验收批次。只有复核后仍无可行路径且诊断完整才业务暂停。
- Loop+ 主任务单次调用结束只表示本轮调度结束，子任务调用结束表示等待主任务验收；两者都不提示父任务整体完成。只有父任务完成状态持久化成功后，才显示整体完成提示并触发完成提醒。

### 主任务与 Vibe 完成系统提醒

- 任一 Tab 存在待发送提示词时，Vibe 完成不触发系统通知或图标提醒；队列清空后只对后续成功结束的任务正常提醒，不补发中间任务通知。队列删除、出队、Tab 重置/关闭和 Webview 释放同步清理门禁。提示词队列仅支持普通 Vibe，Loop / Loop+ 模式及其主任务、子任务不支持加入；拒绝保留输入，运行中的主任务可通过群聊补充需求或新会话发送。群聊提问、补充需求与调度器内部队列独立。
- Vibe 成功运行记录写入后，以及经典 Loop / Loop+ 主任务最终完成并持久化后，无论编辑器窗口在前台还是后台，都复用上述本机通道发送系统通知，窗口图标提醒仅在后台触发。子任务、中间主模型轮次、上下文压缩、失败、停止、暂停和待澄清不触发完成提醒；前台完成立即通知，之后切后台不重发通知或闪烁。Loop+ 最终持久化失败时不提前通知，重试成功后再通知；已完成任务的历史加载不补发。
- 通知身份和标题仍为“携宁 CLI 提醒”，正文为“【目录名 项目】 任务已完成，请返回编辑器中的 AI 对话面板查看结果。”，项目名来源及回退与人工交互通知一致。两类通知共享 macOS 助手 bundle ID、缓存和既有通知授权，无须重新授权；Windows 使用不同 Toast Tag 区分人工交互和完成通知。平台权限与展示限制仍然有效，接受投递不保证用户已看到。
- 全局文件 `~/.sinitek_cli/settings.json` 中四项设置均默认开启，人工交互与完成通知及窗口提醒可各自关闭；旧版 VS Code 应用级显式值仅在全局文件字段缺失时迁移一次。完成提醒聚合为一个待查看窗口状态，最近 512 个完成事件去重，先派发通知再在前台清除完成窗口状态，避免焦点恢复与排队事件竞争漏发通知；之后失焦不会再次闪烁。并发人工交互和完成提醒共享窗口管理，单一交互结束或关闭另一类窗口设置不停止剩余提醒；扩展释放和迟到调用仍清理。
- Windows 通过实际编辑器 AppUserModelID 发送静默 Toast，通知来源是编辑器身份，标题为“携宁 CLI 提醒”，按编辑器主进程 PID 请求任务栏闪烁；可能涉及同主进程多个窗口。macOS 的通知来源是独立“携宁 CLI 提醒”助手，发送系统通知但不弹跳 VS Code Dock 图标；拒绝后须在系统设置手动开启允许通知及横幅或提醒。双方都不抢焦点、不新增声音、不承诺点击定位具体任务；操作系统勿扰、通知设置和桌面环境仍可能抑制展示。
- 这不是 macOS 系统完全缺少 Dock 提醒能力：原生应用有 `NSApplication.requestUserAttention`，但作用于该应用，不等于扩展能直接控制宿主 VS Code 的 Dock 图标。本方案助手是无 Dock 图标的 `LSUIElement` 后台应用，不把请求助手自身注意力当成 VS Code Dock 弹跳来宣称。

### Loop+ 成员验收定位

Loop+ 群聊左侧已有验收反馈的子任务成员可点击定位最近一次验收气泡，成功与失败均支持；批量验收允许多个成员定位同一反馈。按钮支持键盘激活，定位后聚焦气泡并显示主题焦点框，窄屏收起成员抽屉；减少动态效果偏好下不使用平滑滚动。新反馈以隐藏的完成事件身份精确关联成员和 attempt，同名成员、重试验收不会串位；旧反馈只在标题唯一且完全匹配时兼容，没有可确定反馈时不提供入口。可定位的最新验收气泡与补充需求一起受群聊显示清理保护，仍计入限额并允许必要的保护项超限；不修改验收结论、任务状态、存档或经典 Loop 行为。

### Loop+ 主任务按需续跑计划

主模型可在有效继续型 JSON 决策中自愿附带 `nextStepPlan`，用非空的 `objective` 和可选的验收标准，提示下一次主任务决策处理尚未完成的后续工作。主模型自行决定是否拆分；不要求分步，也不限制单次决策按现有规则安排多个子任务。首次领取新验收批次时，主任务先判断有没有不依赖待验收结果、无交付冲突且可立即启动的独立任务；有则用 `dispatch + nextStepPlan` 先派发，再由下一次主任务调用验收同一冻结批次；没有则直接验收。修复和依赖后继仍须等待验收结论。计划保存在父任务记录中，后续主模型调用会收到计划并继续依据最新任务与调度状态决策；已生效的下一份继续决策可消费或替换它。无效响应、协议续跑、澄清、非终态暂停及宿主重建保留计划；`blocked`、父任务成功完成和用户停止会清除计划。计划不能确认验收、创建任务或绕过现有验收、依赖、停止和完成门禁。详见[Loop+ 调度设计](../design-docs/loop-plus-scheduling.md#主任务按需续跑计划)。

### Loop+ 验收结果复用与审查

- 主模型采信子任务汇报的测试、构建、启动等具体执行结果；结果仍覆盖当前改动时直接复用，不自行重跑或另派任务复现，不为相信清楚的汇报而额外索要原始日志。
- 验收逐事件只检查实现完整性、测试验证和产物可运行性，并继续执行已选附加审查。自测通过或“已完成”不替代逐项验收。全部子任务、验收及报告处理完成后，主任务须在结束前对整体交付做回归，记录实际操作、覆盖范围和结果；该要求是提示文字，不增加结构化字段或完成门禁。
- 默认只按当前子任务的要求与实际影响判定。不相关的启动检查等基线项可注明“不适用”及依据后通过，不当作实测成功；用户或项目要求的验证、受影响的契约与启动行为仍须有证据。
- 仅补未覆盖、失败、后续改动导致失效的部分或明确要求的独立验证；说明已有结果、具体缺口和最小范围。有效的独立验证结果也复用，单测不替代未测的集成验证。汇报不清优先补说明，不直接重测。
- 子任务报告写清验证范围、命令或操作、结果、未执行/未覆盖项及验证后相关改动；收尾/续跑复用未变化的已验收结果，聚焦新增需求、变化交付及未解决的集成问题，不重复全面验收。
- 子任务实现者自检不等于主任务独立验收；主任务仍按既有验收方案独立检查交付和需求覆盖。只补验证缺口、失败项、被后续改动影响的结果或明确要求独立验证的部分。

### 3.3.1 Loop 子任务项目规则隔离

经典 Loop 与 Loop+ 的后续任务支持 `continueFromSubtaskId`：主模型判断是否延续此前子任务；独立任务新会话，连续任务复用同一父任务中 CLI 与配置兼容的真实会话。Loop+ 失败验收关联的修补项默认继承失败来源，`reprompt` 同样续接原子任务。新 Tab/新 attempt 不代表新 CLI 会话；原 Tab 关闭后绑定仍保留。共享来源或会话不并行执行，旧记录无绑定或配置不兼容时记录原因并新建会话。细节及边界见 `.ch/docs/design-docs/loop-subtask-session-reuse.md`，不改变经典汇报驱动或 Loop+ 验收门槛。

- Loop 与 Loop+ 每轮（含补充需求、继续、验收及收尾）先按复杂度、风险和验证需求判断简单事项：目标明确、局部低风险、操作结果可直接确认，且无独立调查/设计/协作或用户与项目要求的测试、构建、验收时，由主任务直接完成，不限操作类型，不额外委派验收。其它子任务的所有权、完成及验收门禁不变；Loop+ 无开放工作、待验收事件和附加审查时可用 `directCompletion=true` 精简收口，已有历史子任务不禁止。细节见 `.ch/docs/design-docs/loop-plus-scheduling.md`。
- 经典 Loop 主子任务都在真实工作区运行，按 CLI 正常机制读取项目规则（如 `AGENTS.md`、`CLAUDE.md` 与项目 skills），首次派发和手动续跑一致。子任务遵循用户要求和项目既有规则自主实施，经典 Loop 不额外强制设计、实施步骤或测试流程。
- 除简单任务直办外，经典主任务读取任务概要、沟通文件和子任务汇报，负责拆分、派发、协调并根据汇报判断完成；不检查子任务代码或产物、不亲自验收、不运行测试、构建或启动验证。用户或项目规则要求测试、构建不等于要求独立验证：实现子任务可一并完成并汇报覆盖范围、命令或操作、结果和未完成项；已通过且仍覆盖当前改动的验证直接复用，不另派重复任务。仅补缺失、失败或后续改动影响的验证，未覆盖的实现后集成验证也只补该缺口；汇报不清时优先续接来源子任务补充说明，不因缺少报告细节直接重测。明确要求独立验收或交叉复核时仍须另派相应任务，不能用实现自测替代；补充验证派发需说明要求来源、已有结果、缺口和范围。两者均未要求验证时默认不做，用户未提不能忽略项目规则。
- 经典派发说明保持自包含，提供背景、目标、范围与已有要求即可。`writeFiles` 只作为建议写入范围和并发冲突提示；沟通文件路径和禁改调度文件由宿主附加，子任务不维护父任务记录或调度状态。沟通报告写清完成情况、结果和遗留问题，不默认强制测试证据。
- Loop+ 保持既有自包含派发和设计约束：子会话看不到父规划推理，不能只给粗粒度目标；高难度或非显而易见的设计关键点写进 Loop+ 子任务 `prompt`，没有时不编造。UI 美化、布局或交互变更仍需先说明可执行设计，并沿用现有主题语义。
- Loop+ 子任务继续获得临时执行根，只链接真实工作区可工作内容，隐藏根 `AGENTS.md`、`CLAUDE.md`、`.agents`、`.claude`、`.codex`，写入经链接回到真实工作区。Windows 目录使用 junction，顶层文件优先 NTFS hardlink；跨盘时将临时根放到工作区 `.sinitek-loop-tmp`。
- 执行结束或创建失败时，只撤销本次登记、类型和身份仍匹配的链接，然后非递归删除空临时根。Windows junction 用非递归 `rmdirSync`，其他符号链接和硬链接用 `unlinkSync`；硬链接还要匹配当前源文件身份。根或链接被替换、存在未知内容、源文件身份不符或路径占用时保留现场并记录 `loop-subtask-execution-root-cleanup-skipped`，允许后续安全重试，不对执行根递归强删，也不把已经成功的子任务打成失败。这是清理安全约束，不是对子 CLI 工具权限的沙箱限制。
- 隔离调用继续使用 Codex `--ignore-rules`、Claude SDK 仅加载 `user` settings、OpenCode `--pure`；Claude 保留用户级 MCP / 搜索工具。经典 Loop 不使用此隔离策略；Loop+ 的主模型验收、子任务实施和最小必要检查规则不变。
- 已移除 `media/loop-workflow-skills/`、其加载器和同步/校验脚本；不再向主任务或子任务注入任何内置 Workflow Skill，也没有对应 UI 或用户配置开关。旧任务兼容字段不触发加载。

### 3.4 会话与并发

- **Loop/Loop+ Tab 提示（2026-11-11）**：普通主任务归纳并展示 AI 任务摘要。主任务新提交捕获用户需求，内部调度复用同次快照，缺少快照时回退任务根需求。普通子任务复用群聊 UI 的完整成员标题“子任务 N：标题”，编号取同一任务记录中的顺序。按 Tab 消息中的任务和子任务身份定位，缺失时仅使用匹配 CLI 和 session 的持久化执行绑定。
- **Tab 任务摘要（active，2026-11-07 已实现并经主审）**：每次新的用户可见任务提交在 Loop 改写前捕获需求，在共同 `runPrompt` 读取当前配置后异步调用 AI 更新摘要，不等待任务结束、不阻塞原任务；同 Tab 已有摘要或绑定历史会话也能继续更新。可选 `ConversationTabSummary.taskSummary?: string` 为中文纯文本，最多 30 个 Unicode 码点。提示要求简体中文，实际进行汉字/纯文本校验，无确定性繁简转换。同一任务的内部调度/重试、空白新 Tab、hover、面板刷新和仅恢复旧历史均不重复生成；协调器并发 2、总容量 32、活动调用超时 20 秒，失败/超时/溢出保留上次有效摘要（从未成功则缺失），同次提交不重试，不将现有提示词截取标签伪装成 AI 摘要。
- 摘要按任务/会话保存，更新同步写入 Tab、草稿及当前绑定 session；旧记录缺字段保持可读，原生 session 接管、扩展重载和历史重开不丢失、不串 Tab。新任务取消同 Tab 旧在途请求；新任务替换、关闭、重置和工作区切换后丢弃迟到结果，旧结果不得覆盖新摘要。沿用已有 CLI/provider 配置，通过独立受限 session 执行，不写入原对话或 Loop 协议；DSH/Kimi/ZCode 不使用现有代码禁止的 one-shot prompt 参数。
- 有摘要时，鼠标连续停留或键盘聚焦 Tab 1000 毫秒才显示一段正文的轻量主题浮层；离开、失焦、选择/切换、关闭、分页或 Escape 隐藏并取消待显示计时。无摘要、生成中和失败均不显示占位浮层。使用既有主题语义、`textContent` 安全纯文本渲染及 `role="tooltip"`/`aria-describedby`，窄视口换行且不越界；不改变原 Tab 尺寸、分页、运行/错误状态、角色标签和关闭行为，无新增配置、语言包或用户开关。实现目标见 `.ch/docs/exec-plans/completed/2026-11/2026-11-07-feature-conversation-tab-summary.md`；已删除测试计划的历史验证与验收边界见[十一月删除审计](../exec-plans/migrations/test-plan-removals/2026-11-11-nov-active.json)，按 `source_old_path` `.ch/docs/exec-plans/completed/2026-11/2026-11-07-conversation-tab-summary.md` 定位：合并构建及相关回归 299/299、真实隔离 Codex 和宽窄屏×深浅主题浏览器四组合通过；其余六种 CLI 仅有适配/协议测试证据，未做真实 provider 调用或完整 VS Code 扩展宿主端到端，无关全量测试未运行。
- 切换对话 Tab、关闭活动标签回退或打开已有会话时，不应用或激活历史配置档案；仅在历史路由与当前激活档案一致时恢复该路由的模型和思考。Loop / Loop+ 主 Tab 从任务路由读取历史模型，子 Tab 优先读取实际执行快照；配置不一致时保留当前选择。`executionProfile` 保存档案 ID、原始模型 ID、思考档位和 OpenCode variant，不用展示名重建模型。缺失档案、模型或可靠记录时不重建；异步恢复检查 Tab、请求序号与工作区身份。
- 对话 Tab 首次预载有效用户任务时写入 `executionLocked` 和首个主模型快照；同一 Tab 的 CLI 下拉仍允许切换，当前 Tab 已执行过任务且当前 CLI 已有 session ID 时先提示“切换其它 CLI 会丢失上下文，确定？”，取消保持原 CLI，确认后切换并沿用目标 CLI 会话映射；无 session ID 时无需确认。主模型与子模型选择器保持可用，Webview 与 Panel 设置消息接受切换，后续执行及消息执行快照使用新选择。已有会话初始化会检查 Tab 映射的全部 CLI 会话，只要存在有效用户消息就迁移为锁定；新建 Tab 和其他 Tab 不受影响。配置恢复和其它 `setCurrentCli` 旁路仍保留默认执行锁拦截。

- 会话持久化 `health: normal / abnormal`：只要出现过正常操作、思考或助手回复气泡即为正常，之后报错或删减消息不会降级；仅用户、系统通知、错误/警告、重连日志或空气泡不算正常。历史记录未带状态时按已保存消息回填。异常会话不能再次复用执行任务；下次执行在原 Tab 自动启动全新底层会话、不传旧会话 ID、不复用旧 runner，并保留旧会话存档。原任务用户气泡、错误及重试记录复制到新草稿，继续留在当前 Tab 并随新会话接管持久化；连续启动失败同样保留消息顺序且不重复追加，后续修改不污染旧存档。规则覆盖全部 CLI、尚未取得原生 ID 的 local 会话及后台目标 Tab，不影响其它 Tab 或 CLI 映射；显式命令自动修复的清空重放规则保持不变。
- 会话列表与当前会话切换
- “历史记录 → 历史会话”提供默认勾选的“过滤子任务”复选框，按已有 `taskRole=subtask` 标识隐藏子任务；取消勾选立即恢复。过滤可与关键词搜索叠加，不影响主任务、普通会话、未标记的旧会话或历史提示词，不修改底层历史数据；当前 Webview 内切换页签、重新打开弹窗保持选择，重新初始化默认勾选。
- 历史会话列表会显示该会话是否为 Loop / Loop+ 会话、是否已在 AI 对话 tabs 中打开，并移除“复制 ID”按钮。标题从用户提示词展示，不展示 Loop+ 内部验收协议；旧记录可通过任务 `rootPrompt` 或子任务提示词恢复，否则从同会话消息恢复首条非协议、非“我要提问”且非空的用户提示，并持久化补齐首提示和空/未命名/协议标签。均不可恢复时隐藏协议并回退到“未命名会话”，保留已有自定义标题且不修改原始消息。普通 Loop / Loop+ 主会话使用 `🌛`，子任务使用 `⭐️`。普通会话按已有消息与任务绑定判断角色。
- 历史记录弹窗支持查看单个历史会话的已保存消息，并可将该会话消息导出为 TXT；历史记录中的操作按钮允许换行展示，避免挤压列表宽度
- 历史记录弹窗不再提供独立“Loop 群聊”恢复 tab，Loop 会话统一从“历史会话”加载。恢复主会话后，按主任务标签的导航规则进入群聊，或使用输入区已有的“打开群聊”按钮
- 从历史加载未打开的会话时会新建 tab 承载该会话；若该会话已在 tabs 中打开，则直接切换到已有 tab
- OpenCode 首次执行会从 JSONL `sessionID` 接管真实 `ses_*`，同一 tab 后续执行使用该真实 ID续接；插件内部 `local_*` 占位 ID不会作为 `--session` 传入 CLI。修复前留下的 `local_*` tab 会在下一次执行创建新底层会话，并在捕获真实 ID后迁移已有插件消息历史。
- 多个 conversation tab（超过 5 个时启用左右翻页按钮，每页最多显示 5 个；第一页隐藏“上一页”，最后一页隐藏“下一页”，中间页显示两个方向，不展示不可用方向的禁用按钮）；普通 Loop / Loop+ 主任务 tab 在 CLI 名称前显示 `🌛`，子任务显示 `⭐️`。新派发子任务 tab 首次完整状态即携带角色、父任务和子任务身份，立即显示子任务图标及运行态，不等待 CLI 首条消息或会话历史读取；启动事件在 tab 状态发布后发送，执行先启动时由宿主活动态投影恢复。对话 Tab 的 CLI 标签显示为 `Codex`、`Claude`、`OpCode`、`Grok`、`DSH`、`Kimi`；OpenCode 同一 CLI 的后续 Tab 为 `OpCode2` 起，内部 `cli` 标识仍为 `opencode`。`kimi-code` 在 Tab 中特判显示为 `Kimi`，在主 CLI 下拉和子模型 CLI 分组显示为 `KimiCode`
- 点击普通 Loop / Loop+ 主任务 tab 会打开对应群聊。标签已选中时，再次点击或按 Enter / Space 同样打开。子任务 tab、普通会话 tab 和关闭按钮不打开群聊。
- 即使只有 1 个 conversation tab 也展示顶部标签；运行中 tab 使用主题 focus 色蓝色虚线流水边框，异常终止、进入自动重试等待期或收到错误 trace 气泡的所属 tab 显示错误红框。错误气泡追加、更新时均同步到对应前台或后台 tab；折叠、展开和切换 tab 不改变错误标记。警告气泡不标错；后续恢复输出、成功结束或手动停止会清除错误样式
- 单个 tab 切换 CLI 分组或切换历史会话时，不应中断其他 tab 中正在执行的任务
- 历史会话删除、清空、重置当前 Tab；其中“重置当前 Tab”会关闭当前 tab 并新建一个空白 tab，不会复用原 tab 清空后继续写入，因此旧会话历史仍可从会话列表恢复
- Loop 主任务 Tab 只有在当前扩展实例仍拥有主任务编排或关联 CLI 运行时才禁止关闭和重置；只要任务记录仍为 `running`，即使主任务直接 CLI 进程已结束（例如所有子任务均已中断），主任务 Tab 顶部仍显示“停止”，点击后会停止关联运行并把父子任务统一落盘为 `stopped`；任务记录遗留 `running` 但已无任何运行所有权且未被用户主动停止时，会收敛为 `stopped` 并解除锁定，同时清理仍标记为活跃的子任务状态；持久化记录缺失或包含未知 `status` 时，读盘归一化不得按 `running` 恢复，而应按 `stopped` 收敛。重置请求不再先清空 Webview 的旧消息，只有扩展端实际完成“新建空白 Tab + 关闭旧 Tab”后才切换视图，避免被拒绝后切回旧 Tab 又看到原会话
- 对话运行状态区的“提示词”按钮会展示当前会话内全部用户输入，并按输入时间倒序排列，最新提示词置顶；每条提示词正文开头以 `[模型名] 正文…` 显示本次执行模型名。用户消息字段 `ChatMessage.executionModel?: string | null` 保存执行信息：字符串为执行时的模型显示名快照（Grok 使用配置的 model label），`null` 表示无法确认名称的 CLI 默认模型，旧记录缺失字段时显示“模型未记录”。预载用户消息在模型解析完成后补齐该字段，随会话消息持久化并在恢复时保留；同一会话切换模型时，每条提示词保留自己的执行快照，不用当前模型覆盖或推断历史名称。
- Prompt 历史记录保存在插件本地历史存储；历史记录弹窗“历史提示词”页签只通过“查看/收起”按钮展开或收起全文，点击标题行、预览或全文区域不会切换展开状态；同时支持复用和星标收藏，收藏状态持久化到记录字段 `favorite`，旧记录缺失字段时按未收藏读取。页签顶部提供共用关键词搜索框和“仅收藏”过滤，关键词实时过滤提示词正文、CLI、记录 ID，以及历史会话的首条提示词、标签、CLI、会话 ID，匹配大小写不敏感；搜索状态仅保存在当前 Webview UI 状态，不修改历史数据或收藏状态。页签同时显示收藏计数，过滤后无结果展示中文空态文案；“清空未收藏”只删除未收藏提示词，收藏提示词不被手动清空、`historyRetentionDays` 或数量上限裁剪删除；通过“加入列表”进入队列的提示词会在入队时立即写入历史提示词列表，队列后续自动或手动执行时不会重复写入
- 历史提示词写入时，按去除首尾空白后的完整正文去重，不区分 CLI；大小写和正文内部空白不同的提示词仍分别保留。重复提交不新增记录，而是更新原记录的 `createdAt` 和最近使用的 CLI 并置顶，保留记录 ID 和收藏状态；若已有多条同正文记录，复用时合并为一条，沿用最新记录的 ID，任一副本已收藏则保留收藏。置顶结果持久化，重新加载后顺序不变
- Loop 与 Loop+ 群聊「补充需求」提交后，非空补充正文同时进入当前工作区历史提示词并立即刷新列表，CLI 记录任务所属 CLI；复用相同正文时沿用上述去重、置顶和收藏规则。空白输入或任务不存在时不写入历史。
- 历史记录弹窗的“历史提示词”列表每页最多显示 50 条，底部提供上一页、下一页以及当前页、总页数和过滤后的总条数；首尾页和空列表对应按钮禁用。关键词搜索与“仅收藏”先过滤完整列表再分页，条件变化回到第一页；翻页回到列表顶部并收起已展开正文，普通状态同步保持当前页，删除、清空或取消收藏导致页数减少时自动收敛到有效页。分页只影响展示，不改变去重、收藏、复用、保留期和数量上限，也不改变历史会话或当前会话提示词弹层
- 未收藏历史提示词、历史会话与任务运行痕迹按全局 `historyRetentionDays` 保留（默认 30 天，范围 1–3650 天）；未收藏历史提示词另受最多 200 条的数量上限，收藏历史提示词不受保留期和数量上限裁剪
- 发送区发送按钮左侧提供土黄色时钟入口，用于创建一次性 AI 对话定时任务；弹窗默认下一天 00:00，可填写提示词、选择 Vibe / Loop / Loop+ 并添加附件。任务保存到 `~/.sinitek_cli/scheduled-tasks.json`，附件复制到 `~/.sinitek_cli/scheduled-attachments/<taskId>/`，扩展启动和工作区切换时恢复当前工作区任务，到点执行时按任务选中的模式及该模式已保存配置复用对应 Prompt 执行链；选择 Loop 时固定使用主从协作并复用已保存配置，旧任务缺少模式字段时回退到目标 CLI 当前模式，并记录 `completed` 或 `failed`；`running` 任务在重启后恢复为 `pending`，终态记录按全局 `historyRetentionDays` 清理
- 定时任务弹窗中的提交按钮文案为“添加”；添加成功后弹窗保持打开并清空表单、重置下一天 00:00，任务管理列表即时刷新；弹窗右上角关闭按钮作为关闭入口，不重复增加其它关闭控件
- 长期记忆不套用普通历史自动清理；关闭长期记忆也不自动删除已有记忆，用户需要通过查看/导出/删除入口显式处理
- 任务队列与并发标签页状态区分
- 队列中的提示词仅在上一个任务成功结束后才会继续执行；如果任务失败或被停止，剩余提示词继续保留在队列中；入队时已写入历史提示词的队列项在执行时携带 `skipPromptHistory`，避免重复记录
- 队列弹窗支持手动“继续执行队列”，用于在失败/停止后恢复后续提示词执行
- Loop 主任务记录为 `running` 且当前扩展实例仍拥有其编排或关联运行时时，该主任务 tab 中提交的新提示词直接进入当前 tab 队列并立即写入历史提示词列表，不允许绕过生命周期运行态启动新任务；阶段性 AI/CLI 进程结束不会提前出队，只有 Loop 任务变为 `completed` 才自动继续队列，`needs-review`、`error` 或 `stopped` 时继续保留。没有运行所有权的残留 `running` 记录会先收敛为 `stopped`，不再永久阻塞关闭、重置或手动恢复
- 单个 Loop 子任务被用户中断或自动重试耗尽失败时，只更新该子任务为待人工续跑状态；父任务仍等待子任务恢复，不将局部中断误作父任务完成。经典 Loop 正常执行或手动续跑的每个子任务成功交回汇报后，宿主唤醒当前主循环。同次唤醒时已提交的多份未核对汇报在同一个主调用中汇总审阅；主调用期间到达的报告留给下一次调用。主任务可按“Loop/Loop+ 单次派发上限”减去已派出尚未结束的成员数，补派独立工作，或返回 `waiting` 继续等。两种决策均按已收到的新增有效交付更新总体进度。在途工作全部结束后才允许收尾。恢复已中断的父任务仍需清空活动成员并通过连续 AI 失败门禁。串行执行批次遇到中断时，尚未派发的后续子任务标为 `skipped` 并从活动集合移除，留待主任务下一轮重新评估；当前宿主使用共用的五分钟巡检：经典 Loop 保留原批次等待与 `blocked` 子任务，父任务标记 `stopped` + `runtimeInterrupted` 以开放群聊续跑；Loop+ 将可关联的失联 attempt 交回原主任务，核对现有报告和产物，不推断成功。准备/收尾、启动交接宽限和真实活动子任务受保护，主动停止/暂停/澄清/失败上限不自动复活。用户通过 Loop 群聊中止整个任务仍会统一停止父任务和活动子任务。
- 普通 Loop+ 主任务通过同一个五分钟巡检检查可领取的待验收事件；仅 AI 助手面板中仍打开且首次中断不超过一小时的主任务 Tab 符合自动巡检/恢复条件，关闭或缺失 Tab 不会被巡检重建；同一次中断的后续自动续跑不刷新首次中断时间；超时和旧记录缺少可靠中断时间时等待用户显式继续。不等待无关子任务结束，不抢占主调用，不绕过前置 attempt 的依赖顺序。暂停、中止、澄清或阻塞复核时不自动唤醒。带 `admin_required` 的 Loop+ 任务不由巡检重发主调用；管理员核实恢复条件后可从群聊继续、提交补充需求，或在绑定的原主会话多行输入框执行，只有恢复提交成功才清除标记。主任务自动恢复或重试时，群聊展示重试序号和原因。

- 历史提示词每条提供“全局”复选框，仅收藏项可启用，未收藏时禁用并提示先收藏。全局收藏保存到 `~/.sinitek_cli/prompt-history-global.json`，各项目的历史提示词列表及“仅收藏”中均可查看、搜索和复用；普通历史与项目收藏继续按工作区隔离。项目项与全局项正文相同时只展示全局项，复用保留共享 ID、收藏与全局状态，更新共享记录的时间和 CLI。共享时保留项目副本；取消“全局”仅撤销共享，当前项目继续保留收藏，其它项目已经收藏或复用的本地副本不删除。取消收藏同时撤销全局共享并取消当前项目副本的收藏，不修改其它项目本地收藏。重新打开历史弹窗会读取最新共享状态；清空未收藏、保留期与数量上限不删除全局收藏。不提供跨设备同步。

### 3.5 Prompt 输入增强

- 拖拽 AI 对话多行输入框上沿调整高度，最小为默认三行，重开面板恢复全局已保存的高度。
- 工具设置可指定新建与重置任务默认采用 Vibe、Loop 或 Loop+；缺省/非法回退 Vibe，改默认不改变当前任务或其它已有标签。
- `@` 路径插入
- 资源管理器文件和目录可右键“加入到携宁 CLI 引用”，该命令标题直接写在 package.json，不随 VS Code 显示语言切换；支持多选，将工作区相对路径插入当前 AI 对话多行输入框的选区位置；含空格路径加引号，面板未打开时先打开再插入，不自动发送提示词。
- 读取当前文件 / 当前选区作为上下文标签（可在工具设置开启，默认关闭）
- 附件上传
- 工作区路径选择器
- 常用命令，例如压缩上下文
- 长期记忆启用时，插件可在发送 prompt 前按相关性召回当前工作区 `.ch/docs/memory/` 与 `.ch/docs/runbooks/PITFALLS.md` 中的插件侧本地记忆，并作为明确边界的参考块注入；关闭时不召回、不注入，也不更新 generated recall 产物或记忆摘要。

### 3.5.1 插件侧长期记忆

- 记忆数据属于插件本地状态，热区位于当前工作区 harness scaffold 的 `.ch/docs/memory/`，generated recall 位于运行态目录 `~/.sinitek_cli/memory-generated/<workspace>/memory-index/`，踩坑记录位于 `.ch/docs/runbooks/PITFALLS.md`；与 `historyRetentionDays` 控制的会话历史、prompt history、Loop 任务记录和外部 CLI 配置解耦。
- 插件侧长期记忆热区文件包括 `ROLLING_SUMMARY.md`、`EVENT_MEMORY.md`、`PROJECT_CONTEXT.md`、`USER_PREFERENCES.md`、`PENDING_ITEMS.md`、`ACTIVE_RISKS.md`、`LESSONS_LEARNED.md`；`PITFALLS.md` 单独归入 runbook 体系，用于记录仍有复发风险或长期规避价值的真实踩坑，条目结构覆盖现象、触发条件、根因、长期规避、验证方式和关联资料。
- 开关默认关闭，只在工具设置的“工作区”页签配置并写入 workspace settings；解析配置时采用“显式 false 防误开优先”，兼容旧 `memoryEnabled`、`globalMemoryEnabled`、`workspaceMemoryEnabled` 字段。只有显式开启并确认初始化后，才会安装 scaffold；不会自动触发 CodeGraph 安装、MCP 注册或索引初始化。Harness 安装状态的 UI 判定保持简单：当前工作区存在 `.ch` 目录即视为已安装，开关展示为已勾选且禁用。CodeGraph 开关同样用复选框：当前工作区存在 `.codegraph/` 索引目录时，设置页直接显示已勾选且禁用；没有索引时点击才按当前状态补齐，未安装 CLI 时执行完整安装、MCP 注册和初始化，CLI 与 MCP 已就绪时只执行 `codegraph init`。尚未安装时，对话或 Loop 主任务运行态不会禁用这两个复选框。安装完成监测仍要求 CLI、MCP 交互和工作区索引全部 ready。
- 关闭状态下只允许查看、导出和删除已有记忆；不得新建、编辑、自动提取、召回、注入或更新 memory 目录元数据。
- 自动提取受二级开关控制：`memoryAutoExtractAfterCompact` 仅控制 compact 后提取，`memoryAutoExtractAfterLoopTask` 仅控制 Loop 任务总结后提取；二者默认关闭，且必须在总开关和对应作用域开启时才允许写入或更新。
- 任务总结或失败回复中出现明确 `pitfall / gotcha / 踩坑 / 报错 / 失败 / 阻塞 / 回滚` 等信号，并伴随根因、规避或验证线索时，插件可自动写入 `.ch/docs/runbooks/PITFALLS.md` 并刷新 generated recall。插件不自动写入 `ROLLING_SUMMARY.md`。只有回复里出现失败原因、成功方案、迁移、回滚、事故或关键决策时，才把对应事件句自动写入 `EVENT_MEMORY.md`，避免把所有错误都固化成长期坑点。
- 该能力只控制插件侧长期记忆，不控制 Codex / Claude / OpenCode 外部 CLI 自带记忆、历史、配置或压缩能力。

### 3.6 输出渲染与任务观测

- Markdown 文件链接通过 `openChatLink` 消息交给扩展宿主，普通对话、历史回显与 Loop / Loop+ 共用同一解析和打开逻辑，不在 Webview 内跳转。本地图片/SVG 复用禁用脚本的内容区预览，Markdown 使用内置预览，其他文件使用 VS Code 默认/扩展编辑器；PDF/PPTX 等可视化预览优先调用已安装且声明相应文件类型的自定义编辑器，本次不内置新解码器。未安装预览器时不打开二进制文本编辑器，而是提示显式选择打开方式、系统应用或查找预览扩展；其他打开失败同样提供恢复入口。目录在资源管理器定位，HTTP(S) 用系统浏览器打开。
- 文件链接支持工作区相对路径、绝对路径、file URI、sandbox 本地路径、中文空格、Windows 驱动器与 UNC；相对路径以首个工作区根目录解析，缺失文件显示中文错误，不将不存在的 `/mnt/data` 等 sandbox 地址猜测映射到其他文件。代码链接支持 `#L12C3` / `:12:3`，其他片段传给编辑器。前后端拒绝命令/脚本/data 等协议、控制字符和带凭据 URL，文件打开前检查存在性，不改变现有图片下载、安全边界或群聊沟通文件受限入口。

- 连续指令分组以 AI 对话面板实际可见顺序为准：先过滤不可见消息，再将连续 2 个及以上指令气泡默认折叠。空思考占位、空回复、空最终标记及其他隐藏消息不打断分组、不计入数量；可见的用户、系统通知、思考、最终答复和有效操作入口仍保持独立并分隔指令组。历史恢复、重绘、实时追加一致，隐藏思考补入真实内容后按可见顺序重新分组，不修改原始消息顺序或内容。
- 指令分组展开后，在最后一条指令下方居中显示向上箭头收起按钮，图标、尺寸、悬停和键盘焦点样式与思考气泡一致。点击后收起整个分组、恢复最新指令摘要并将焦点交回顶部摘要，重绘保持收起状态；收起状态隐藏底部按钮，单条指令不显示分组按钮。
- 点击 Loop+ 主任务 Tab 或重启后恢复群聊时，先显示任务提示词、进度、成员和可用操作，再异步读取群聊记录。最近 24 个气泡先显示，更早的保留气泡分批向前补齐。已有群聊立即显示，关闭后丢弃迟到结果，历史加载失败可在原页重试。AI 主面板按需在打开历史记录弹窗时读取跨会话历史列表。
- Loop / Loop+ 群聊与普通 AI 对话复用同一 Markdown 渲染运行时、Marked / JSONFormatter 资源及主题样式，覆盖时间线正文、总结、“我要提问”回复和增量内容补丁，统一展示标题、列表、表格、引用、代码块、JSON 树、图片和 SVG。沟通文件仍走原有受限预览入口，代码块中的路径不转换为预览按钮；思考动画和调度保持不变。定时刷新或宿主补丁不重建未变化的内容；发生内容更新时保留气泡内部横向、纵向滚动位置，避免阅读代码、宽表和 JSON 时回弹到起点，外层列表仍按更新前是否接近底部决定是否跟随。图片解析、预览、下载统一交给共享扩展宿主处理器，沿用地址与字节校验、异步过期保护及禁用预览脚本的边界，不执行原始 HTML。AI 对话、历史消息和 Loop / Loop+ 群聊正文支持选中文本后使用系统复制快捷键写入剪贴板；输入控件保持原生复制行为。
- Vibe、Loop、Loop+ 的任务结束总结统一建议按需以 SVG 补充结构化表达，例如流程、架构、依赖、方案对比和交付结果。先给出清晰文字结论，图示不能替代文字结论或验证证据；简单任务、没有图示价值或用户要求纯文字时可以省略。经典 Loop和 Loop+ 仅在最终总结的 `finalSummary` 字符串内加入可选 `svg` 代码围栏。换行、双引号及反斜杠按 JSON 规则转义，不在协议对象外追加图示、不新增字段、不向子任务额外注入建议。
- 最终回复提示允许按需使用 `![图片说明](图片地址)` 输出真实图片，接受本地文件路径（优先绝对路径或 file URI，相对路径以首个工作区根目录解析）、HTTP(S) 与图片 data URL。含空格路径使用 `![图片说明](<图片路径>)`，不要求每次配图、不伪造地址、不使用原始 HTML。本地文件由扩展宿主读取为 data URL 后在气泡和内容区展示，兼容 Linux/macOS、Windows 驱动器和 UNC 路径，无需 HTTP 服务，也不复用某个 Webview 私有资源 URI；带图片扩展名仍需校验实际文件字节，拒绝目录、非图片与超过 20 MiB 文件，异步加载失败显示中文状态。
- 需要自行绘制图示时，AI 可输出 `svg` 代码围栏，内部为含 xmlns、viewBox、显式颜色及可读文字的完整自包含 SVG，不含脚本、事件处理和外部资源。围栏转换为图片，普通代码及原始 HTML 保持原行为；缺少 xmlns 时补齐，只有有效 viewBox 而未指定宽高时按其尺寸补齐宽高，已有尺寸保持原值；源码超过 256 KiB、含 DTD/实体声明或明显非 SVG 时保留为代码。结构校验通过后即作为图片展示。模型常把 SVG 空元素写成 `<animate .../>` 后再补一个 `</animate>`，浏览器会因此无法显示图片；渲染前只去掉这种没有对应开始标签的多余结束标签，标签真正错位或未闭合时仍保留为代码。支持编码与 base64 SVG data URL，统一作为 img 加载，不直接注入 SVG DOM。气泡限制图片不超出宽度，图片按钮支持鼠标、Enter 和 Space 在 VS Code 内容区复用“图片预览”页，不打开外部浏览器。预览禁用脚本及本地资源，图片不发送 Referer；不接受 javascript、非图片路径或带账号密码的 URL。
- 每张图片下方有“下载图片”或“下载 SVG”链接，使用系统另存为对话框选择目标，取消不写文件。扩展宿主解析本地/data/HTTP(S) 图片并保存校验后的实际字节，SVG 保留矢量源码；HTTP 下载设置 30 秒超时并逐块限制 20 MiB，失败显示中文错误。提示同样适用于隐藏重试，内部机器协议 opt-out 不注入该规则。
- 兼容未包围栏的完整 SVG 气泡：整段正文去除首尾空白后以 `<svg` 根标签开头、以 `</svg>` 结尾时，共享 Markdown 渲染入口自动补 `svg` 围栏，复用同一图片展示、预览、下载及安全校验；兼容单行、多行和历史回显，不改持久化原文。已有围栏、带说明的混排正文、未闭合 SVG 和普通 HTML 保持原行为。
- 折叠指令组的摘要行与上下相邻气泡保持相同的 20px 外部间距；展开时摘要与组内正文间隔 12px，组内气泡仍间隔 20px。原生 `details` 使用块布局，避免折叠后隐藏的内容槽仍触发 flex gap，导致摘要下方额外多出 12px 留白。
- 连续指令气泡收起后，摘要使用组内最新气泡的主标题；该气泡已有命令、路径、搜索词、查询或结果说明时，接成“主标题： 摘要”，例如“执行命令： rg -n title …”。Codex 的 `zsh -lc` / `bash -lc` 展开成内部命令，过长绝对路径只保留末段。Grok 取 `command` / `pattern` / `target_file` 等字段，Claude 取输入 JSON 的对应字段，OpenCode 取状态行后的标题行。只有状态、行号或 limit 时仍只显示主标题。展开后摘要仍是“收起 (数量)”。
- Loop、Loop+ 等任务的聊天气泡顶部不显示“Loop”“子任务”或轮次身份标签；该规则覆盖首次渲染、历史恢复、Tab 切换、流式增量和最终渲染。任务身份与轮次元数据、用户时间戳、状态和气泡内操作保持不变。
- 思考气泡（包括 thinking trace 和兼容识别的 reasoning）默认只显示五行高度，超过后出现内部滚动条；新思考内容进入时，收起状态自动滚到内部底部，不强制改变聊天区滚动位置。溢出时右上角显示 SVG 展开按钮，点击显示完整思考，再次点击恢复五行并定位最新内容。展开后底部居中再显示向上箭头，点击后同样收起并定位最新内容。展开状态在流式追加、Markdown 格式化和消息重绘中保留；面板宽度变化重新判断是否溢出。最终结论、普通回复、工具结果和用户消息不受此限制。
- Markdown 消息展示；普通助手气泡追加内容时不再用整段临时纯文本替换 Markdown，而是按既有 180ms 窗口节流更新原气泡。连续增量不重置已排定的更新窗口，避免只在输出停下后才显示新内容
- 助手气泡渲染 Markdown 时，若整段正文是完整 JSON object 或 array，或整段只是一层 Markdown 代码围栏且围栏内容是完整 JSON object 或 array，则用 `json-formatter-js` 渲染为 JSON 树。树默认全部展开，点击节点可折叠或再次展开。JSON 字符串、数字、布尔、`null`、残缺 JSON，以及混有说明文字的 Markdown 仍按 Markdown 渲染。思考与最终回复在 runStatus 运行期间保持纯文本；普通回复随节流后的 Markdown 更新判断完整 JSON
- 思考与最终回复在 runStatus 运行期间持续复用单一流式文本节点，超过 3 秒的输出停顿也不会切回 Markdown，避免下一次 append 又切回纯文本导致高度反复变化。结束、错误或停止事件统一格式化剩余气泡；未处于运行态时仍支持连续 3 秒无新文字后格式化。该调度只改变渲染方式，不删除思考或回复正文
- 标题栏右侧工具组在新建会话图标左侧提供当前激活会话的关键词搜索。点击搜索图标或按 Ctrl/Cmd+F 打开浮动关键词条，在当前 tab 已渲染文本中做大小写不敏感的字面量查找、高亮，并用上一条/下一条自动定位；计数显示为当前/总数。搜索不进入其他会话 tab、按钮控件或未渲染消息。消息重绘后保留关键词并重新高亮；存在关键词时不把视图强行拉回底部
- 最终成功回复使用强调卡片样式，Markdown 外层带主题强调边框
- trace 分段展示；执行日志气泡没有已识别标题时，以正文合并空白后的前 20 个 Unicode 字符作为标题，不追加省略号；短内容全部显示，空白内容不生成标题，已有语义标题、完整正文和折叠规则不变
- thinking 与 tool-use 事件区分渲染
- Loop 主任务和子任务 conversation tab 的流水动画以实际运行进程为准；Webview 每 60 秒请求一次运行态校准，宿主同时返回需要启动和停止流水动画的 Tab，补偿遗漏的实时 `runStatus:start`，且不为普通 CLI 或已结束任务误加动画
- Codex app-server 的 reasoning/thinking 会消费 `item/reasoning/summaryTextDelta`、`item/reasoning/textDelta` 与 `item/reasoning/summaryPartAdded` 实时写入 thinking 气泡；同一 reasoning item 在工具气泡插入后仍续写原思考气泡。思考气泡与最终结论气泡一样，在实际 runStatus 运行期间保持纯文本，结束、错误或停止时完整渲染 Markdown；未处于运行态时才使用连续 3 秒无新文字后的格式化，避免不断 append 时反复切换排版。所有模型的 `thread/start` 与 `thread/resume` 都请求 `model_reasoning_summary=detailed`，不再按模型名包含 `grok` 特殊处理。插件不按 200 字裁切思考正文；GPT 摘要在日志里是完整短标题，Grok/kedaya 仍可能由上游在约 200 字处结束并带上 `...`，`detailed` 不能补回未下发的文本。`item.completed` 只补尚未展示的续写，不得用更短摘要覆盖已流式思考。摘要会精准移除独占一行的空 HTML 注释 `<!-- -->` 及其水平空白变体，并截掉思考正文中泄漏的 `[final_answer]` 草稿；不会改写普通 assistant/user 消息、行内空注释或非空 HTML 注释。历史 Codex thinking 消息在加载时使用同一规则清洗并回写会话存档。展示层过滤 `**Thinking**` / `*Thinking process completed.*` 空占位片段，纯占位消息不生成可见气泡，含真实正文时仅隐藏占位片段；原始消息和流式增量不因该展示规则改写。
- 任务列表提取与展示；Claude 交互式运行除兼容 `TodoWrite` 外，也会根据 `TaskCreate` / `TaskUpdate` / `TaskList` / `TaskGet` / `TaskStop` 工具事件实时刷新任务列表；普通 Codex prompt 要求 Tasklist 描述默认用中文表达，状态码仍保持 `[pending]` / `[in_progress]` / `[completed]` 英文解析协议，代码符号、命令、路径、包名和用户原文术语可保留原文；Codex app-server assistant 消息会从实际日志中的 `Tasklist:` / `Tasklist update:` / `Tasklist 更新：` 段落解析 `[completed]`、`[in_progress]`、`[pending]`、`[x]`、`[ ]` 与中文状态词，兼容多行列表和同行分号分隔。已解析的纯任务列表 assistant 气泡从对话中隐藏；普通说明混合 Tasklist 时，仅在展示文本中剥离任务列表片段并保留说明正文。每次新 AI run 启动会先按目标 conversation tab 清空旧任务列表并重置解析起点。OpenCode 会从 JSONL `tool_use` 的 `todowrite` 事件读取 `state.input.todos`，并兼容 metadata/output 结果，把 `content/status` 归一化为 `{ text, done }` 后实时刷新当前或并行对话 tab 的任务列表，显式空列表会清空本轮任务。任务列表标题提供收起/展开箭头；收起后仅保留标题、进度数量和箭头，进度显示为已完成/总数（例如 `2/4`），展开状态按 conversation tab 的运行时状态保留。展开后的任务项按单行高度最多显示 4 行，不足 4 行时随内容收缩，更多时在列表内部滚动；标题字号为 13px，任务项字号为 12px，任务项上下间距为 3px，任务项 padding 不变；浮层卡片与下方输入表单的外部空隙由 20px 减至 10px（面板底部 2px + 输入区域顶部 8px），输入区域内部布局保持不变。OpenCode 同时通过专用 `taskListUpdate` 和对应 tool trace 元数据驱动浮层，运行中的会话消息刷新会保留 external 列表，Webview 状态重建后会重放仍在执行的列表。Loop 与 Loop+ 主任务 Tab 例外：不展示任务列表浮层，消息刷新也不保留旧 external 列表；子任务 Tab 仍按当前 run 展示
- OpenCode one-shot 与并行运行共用 visible-event 语义：`text` 实时形成普通 assistant 气泡，`reasoning` / `step_start` 形成 thinking 气泡，`tool_use` 形成独立 trace 气泡；回放面板只用于诊断，不能替代对话消息。并行/Loop 子任务消息按 `tabId` 定向并带上任务元数据，进程退出时对完整 final text 去重；Loop 运行时还会把子任务可见 assistant 快照同步到主任务的独立进度气泡。
- OpenCode 父 `run --format json` 不会转发内部子代理的增量消息；插件显式启动受管 `opencode serve`、等待健康后让父任务 `run --attach`，再通过 `/event` 和 session API 获取子会话可见文本。SSE 触发低延迟快照刷新并每 60 秒全量补捞；每个子 session 形成独立 assistant 气泡，状态和正文原位更新。服务启动失败时只显示一次降级状态并继续父任务，SSE 重连按指数退避避免日志刷屏。Codex 使用 App Server 原生 `threadId` 做同样的独立气泡分流。两条链路均支持交错更新，且子代理气泡不作为父任务最终答复。
- tool-use 气泡保留原始工具详情，常见稳定工具名固定显示为简体中文标题；`read`、`glob`、`grep`、`bash`、`apply_patch`、`todowrite`、`webfetch` 等分别显示为中文语义标题，未知工具名原样回退
- 回放记录导出为 JSONL 文件；文件首行为导出元数据，后续每行一个回放记录对象。运行中的普通任务和 Loop 子任务可根据回放记录空闲时间显示“慢”/“极慢”提示，Loop 主任务不显示这两类提示；历史会话消息仍可按 TXT 日志导出
- Grok 按会话、当前回合和 toolCallId 聚合工具：回放通常只保留开始与规范化结束，聊天用同一气泡更新动作、参数和状态，不追加空进度、描述性结果、重复快照或成功工具原始 JSON。已知工具字节输出无损转换成可读文本，等价别名、可验证的行号包装和重复 ACP 文本只保留一份；错误、差异、截断及多模态内容保留。缺少调用 ID 和未知结构保守处理，不按命令文本误合并重复执行。原生/todo 计划直接更新任务列表，过滤通知仍刷新该 Tab 活动时间。正文/思考保持实时，回放按固定 1 秒或 32 KiB 合并且保留空白和重复词；取消/异常排空未完成工具并拒绝停止后的迟到记录。历史存档不改写，JSONL 导出采用同一批语义记录。细则见 Grok runbook 的“语义回放与工具气泡”。
- 错误详情查看 / 复制

### 3.7 模型、思考模式与规则

- 模型列表与当前选择按当前配置档案 id 维护，插件侧持久化到 `~/.sinitek_cli/models.json`
- Codex 和 Kimi Code 在 Vibe、Loop、Loop+ 的模型下拉共享「管理」入口；Loop、Loop+ 的主模型和子任务各角色按自己的 CLI 及配置打开同一弹窗。点击「管理」不改变模型选择或主 CLI，其他 CLI 不新增管理入口。
- Codex 当前 `config.toml` 的根级 `model` 存在且为非空字符串时，AI 对话面板把它作为配置默认模型显示并选中，不再显示空值“默认”项；它与用户管理模型按大小写不敏感规则合并去重，但不写入用户管理列表。用户显式选择的模型优先，普通对话、Loop、Loop+ 主/子模型保持同一候选和回退语义；配置缺失、非法或读取失败时恢复原有“默认”行为。
- 管理模型时，重命名会同步当前档案内选择该模型的普通对话与 Loop、Loop+ 各角色，并迁移角色为该模型保存的思考力度和标记。删除会清除对应引用和按模型保存的角色思考力度，角色恢复原有的未配置回退。匹配忽略模型名大小写，其他档案的选择及已显式选择的 CLI 默认模型各自保留。
- 配置切换及后台刷新时，只有快照的 active config 与界面选中配置一致，才更新模型候选、选中模型、主/子模型及思考选项；切换期间或提交完成后晚到的其他配置快照不能串入当前模型下拉。同一配置的合法空列表、配置删除和切换失败回滚仍正常生效。
- Claude 分组不展示插件侧模型选择或模型管理入口，执行时不会注入 webview 侧选择值；如需固定模型，需由用户自行在 Claude 命令参数中配置
- 打开“管理模型”时，如果前端看到空列表但磁盘或运行态仍有模型数据，扩展会弹出可复制的诊断详情，包含配置 id、存储路径、模型计数和最近读取/配置加载错误
- thinking mode 按 CLI 记忆；AI 对话面板与配置中心中的思考力度一律展示 raw value，不显示“低 / 高 / 最高”等中文别名。Codex/Claude 面板的固定列表为 `low`、`medium`、`high`、`xhigh`、`max`、`ultra`，其中 `ultra` 紧跟 `max` 且为末位；`ultra` 是用户要求的产品级扩展，实际 Codex/Claude 接受程度取决于已安装 CLI/模型。配置中心的 Codex 固定候选为 `minimal`、`low`、`medium`、`high`、`xhigh`、`max`、`ultra`，其中 `max` 紧跟 `xhigh`；Claude 的新建候选不包含 `max`，加载存量 `max` 时会把兼容选项插在 `ultra` 前并保留未知值。OpenCode 对话区使用与 Codex/Claude 相同的固定档位 `low`、`medium`、`high`、`xhigh`、`max`、`ultra`，不按模型 variants 收窄或重排；模型配置里的自定义 variants 只会被 OpenCode 合并进内置档位，不是插件下拉的白名单。
- Global / Project 规则读写
- 规则目标覆盖 Codex、Claude、OpenCode、Grok、DSH。全局规则各自独立；项目范围里已启用的 Codex、OpenCode、Grok、DSH 共用工作区 `AGENTS.md`
- 经典 Loop 主子任务沿用项目规则；Loop+ 子任务继续使用运行时隔离，不受规则读写设置影响

### 3.8 配置中心

配置中心支持：

新增配置与范例一键导入的共享弹窗还提供“API 协议类型”，沿用可视化候选并默认选中范例实际值：Codex 写入 Provider `wire_api`，OpenCode 写入 Provider `npm`（支持搜索和自定义包），Grok 写入模型 `api_backend`，DSH 写入根级 `api`，Kimi Code 写入 Provider `type`，ZCode 写入供应商 `api.type`；Claude 不显示、不额外写入协议。Codex 仅提供当前支持的 `responses`。显式空值或非法协议阻止生成，保存中禁用选择，保存失败保留当前选择；关闭重开重新读取范例默认值。导入草稿与新增保存/不激活的边界不变。

新增配置弹窗支持在创建按钮右侧选择“跳过”，直接进入未保存的空白源码草稿。草稿不会自动激活或导出；切换配置或关闭页面前须填写并保存，保存失败可重试。范例抽屉导入不提供跳过。

源码编辑区使用本地 CodeMirror 提供 JSON/TOML 语法着色，Codex `auth.json` 也使用 JSON 着色；OpenCode 源码支持 JSONC 注释和尾逗号并原样保存，可视化编辑仍限严格 JSON，其模型读取、运行 overlay、Skills 合并和档案复制同步支持 JSONC。保存前由 Webview 和扩展宿主统一校验格式，错误通过“配置保存失败”弹窗告知具体文件、格式及解析位置，并保持原有档案和运行配置不变。

- 配置档案列表、排序、激活、删除、初始化。左侧配置目录宽 306px（较 360px 收窄 15%）；每个 CLI 分组在条目最左侧用单选按钮激活，同一分组同时只激活一项；添加按钮文案为“添加”。「复制配置」只复制当前 CLI 的该档案，确认框输入可修改的新名称，默认是原名称加「_副本」并避开重名；空名称和同 CLI 重名不创建副本
- 新增 Claude、Codex、OpenCode、Grok、DSH、Kimi Code、ZCode 配置档案时，点击“添加”直接打开该 CLI 的一键导入弹窗，填写可编辑的配置名称、`base_url`、`api_key` 和模型名称，校验后按对应范例生成、保存并选中新档案，不自动激活；Claude 的 MCP 配置仍初始化为空对象，Skills 列表初始化不变。取消或校验失败不创建档案，保存失败保留输入并显示错误，保存中防止重复提交。导入弹窗层级高于窄屏配置目录，避免目录遮挡输入和确认按钮。从“查看范例”抽屉导入仍只更新当前草稿，需要手动保存。
- 从 AI 对话面板点击“配置”优先通过 VS Code 内部原生模态编辑器打开独立于聊天面板的宽浮层，初始尺寸 1600×900、非最大化，实际大小由宿主按可用空间约束。原生模式隐藏配置页自身的标题栏及右侧关闭按钮，内容填满浮层；窄屏仍保留配置目录入口。原生能力不可用、用户禁用模态编辑器或打开失败时，自动回退到独立 VS Code 窗口；窗口命令也失败时保留可用编辑器页。重复打开复用实例并保留档案导航；打开和关闭均不切换侧栏、Zen Mode、全屏或编辑器组最大化，不修改用户全局设置，不启动独立浏览器或本地 HTTP 页面。
- 配置中心布局和控件继续复用携宁 CLI 配置页的交互，但颜色、字体、边框、焦点、状态、弹层和背景全部使用 VS Code `--vscode-*` 语义变量，自动适配浅色、深色和高对比度主题
- 从对话面板的配置按钮打开配置中心时，若已选择 CLI 和配置档案，首次加载或复用页面都会自动打开对应档案，等同于点击配置目录条目；只进入编辑，不激活配置或切换 CLI。以点击时的选择为准，按 CLI 与档案 ID 精确匹配，失效档案或禁用 CLI 不回退到其他档案。首次初始化完成前连续打开仅消费最新请求，后续手动选择不会被自动导航覆盖。
- 当前视口小于等于 `920px` 时，无有效导航目标的配置中心首次默认展开左侧目录；有效目标自动打开后收起目录显示编辑器。用户仍可主动展开目录，并通过关闭按钮、遮罩或 `Esc` 收起。
- 当前配置查看与应用
- 配置内容按卡片独立保存，不提供顶部统一保存；Claude 的 `settings.json`、OpenCode 的 `config.json`、Codex 的 `config.toml` / `auth.json` 都在对应卡片右上角保存，只更新该卡片对应字段；若保存的是当前激活配置，会同步把必要的完整 payload 应用到外部 CLI 配置文件。Gemini 配置卡片已移出当前支持范围。
- 点击或新建选择 Claude / OpenCode / Codex 配置档案时，配置卡片默认进入源码模式：Claude / OpenCode 为 JSON，Codex 为 TOML；用户仍可手动切换到可视化模式。
- Codex 配置卡片管理用户级 `~/.codex/config.toml` 与既有 `~/.codex/auth.json` 入口。`config.toml` 是 Codex 主配置文件，必须按 TOML 解析与保存，不得按 JSON 处理；卡片保留可视化编辑和 TOML 源码编辑。视觉模式默认展示 `model`、`model_provider`、`approval_policy`、`sandbox_mode`、`model_reasoning_effort`、顶层 `web_search`，Provider 可视化只保留 id、name、`base_url`、`wire_api` 和 `requires_openai_auth`；低频的 `model_verbosity`、`model_reasoning_summary`、`developer_instructions` 及高级布尔字段继续在 TOML 源码模式中完整保留，不因可视化保存被丢弃。截至 2026-10-31 核实的官方 `@openai/codex` 0.166.0 发布版及主分支 schema 中，`WireApi` 只有 `responses`；旧 `chat` 和未知值仅作为兼容值显示及保留，不代表当前 CLI 支持，也不是新配置候选。配置中心不展示、读取、写入、备份或导入导出 `~/.codex/.env`，也不删除用户已有文件；历史档案中的 `envContent` 会被忽略。七类 CLI 的可视化公共参数统一使用桌面双栏、窄屏单栏和统一字段标签/控件/间距；Codex Provider 与 Grok/ZCode 一样采用左侧列表、右侧详情，列表行提供新增、选择和图标删除。
- Claude 配置卡片默认提供可视化编辑器，并可切换高级 JSON 模式；页面视觉样式、卡片背景和表单密度与 OpenCode 配置卡片对齐。可视化模式覆盖用户级 `~/.claude/settings.json` 的常用模型、自由文本/列表、权限与网关字段，并新增/升级 `permissions.defaultMode` 单选、`autoCompactEnabled`、`autoMemoryEnabled`、`fileCheckpointingEnabled`、`verbose` 三态布尔，以及 `editorMode`、`viewMode`、`tui` 单选。`effortLevel` 的新建 raw-value 候选为 `low / medium / high / xhigh / ultra`；存量 `max` 仅作为兼容值插在 `ultra` 前，未知值也保留。`includeCoAuthoredBy` 不再作为新表单字段；`attribution`、hooks、复杂 permissions、MCP、企业策略、额外环境变量和未展示字段通过原始 JSON 定向合并保留，无效 JSON 不覆盖最后一次有效可视化状态。Claude 范例使用 `claude-sonnet-5` 作为默认、Haiku/Sonnet/Opus 与子代理模型，采用 `high` 推理强度和 `zh-CN` 语言；令牌仅用填写提示，不内嵌真实值。可视化模式可编辑并保留 `CLAUDE_CODE_SUBAGENT_MODEL`，与 `ANTHROPIC_DEFAULT_HAIKU_MODEL`、`ANTHROPIC_DEFAULT_SONNET_MODEL`、`ANTHROPIC_DEFAULT_OPUS_MODEL` 一起配置模型映射。
- Claude、OpenCode、Codex 三组配置卡片的可视化参数 label 右侧都应提供问号提示；鼠标 hover 展示该参数用途、写入位置和注意事项，枚举型参数必须在提示中列出可选值。三组“查看范例”入口统一放在配置文件名右侧，视觉位置和交互风格对齐 OpenCode，避免 Claude / Codex 与 OpenCode 出现不同布局；三组的单值下拉统一使用与主模型 `model` 一致的可搜索、可清除 Ant Design `Select`。配置档案复制不再使用目标 CLI 下拉。
- OpenCode 配置页为模型/Provider 单文件保存，只维护 `~/.opencode/config.json`；配置中心不再通过 MCP 市场维护官方 `${XDG_CONFIG_HOME:-~/.config}/opencode/opencode.json` 顶层 `mcp`。配置中心不展示或生成 `~/.opencode/.env`，避免把环境变量档案误解为 OpenCode 第二配置文件。配置卡片示例是可解析的 `myAPI` 主/子模型严格 JSON，包含 `$schema`、顶层 `model` / `small_model` 和 `provider.myAPI.models` 定义，不再示例化思考力度 `options` / `variants`，其中 `small_model` 作为 OpenCode CLI 兼容字段对应插件子模型；可视化编辑器不提供该字段的配置入口，但会保留并随配置保存；不再内嵌 MCP 示例；`baseURL` 与 `apiKey` 使用官方 `{env:VARIABLE_NAME}` 语法。顶层 `share`、`autoupdate`、`logLevel`、`snapshot` 使用继承语义的受控单选/三态；`model` 使用与其他字段一致的可搜索单选下拉，按共享双栏栅格排布，不再独占整行，候选仅来自当前配置的 Provider/模型列表；Provider `npm` 使用同一 Select 的可搜索单值模式，打开即可看到 OpenCode 官方 `BUNDLED_PROVIDERS` 的 24 个 npm loader 建议（含 `@ai-sdk/*`、`@openrouter/ai-sdk-provider`、`gitlab-ai-provider`、`@ai-sdk/github-copilot`、`venice-ai-sdk-provider`），同时允许输入和保存任意自定义 npm 包名。可视化编辑器不再提供思考力度入口，示例也不再生成 `options.reasoningEffort` 或 `variants`。已有 `options`、`variants` 和其他未知字段在可视化保存时原样保留，不把它们解释成可用思考力度白名单。页面仍说明 `npm` 的建议按 API 协议选择；建议列表只是官方 bundled loader 提示，不构成封闭校验，也不能根据模型名称或推理档位自动换包。兼容网关缺少 `options.baseURL` 会在保存/运行前阻断。完整官方 URL、访问日期和 JSONC/runtime discovery 等延期边界见 [CLI 配置可视化记录](../exec-plans/completed/2026-07/2026-07-12-docs-cli-config-visualization.md)。
- 对话面板里的配置档案下拉按 CLI 维度维护 `activeConfigIdByCli`：用户先看到待切换配置，但在宿主完成 `applyConfig` 并回写工作区 active config 之前，提示词发送与队列出队都会等待该配置应用完成；应用失败时会回滚到当前 active config，并展示错误提示，不会出现“下拉已切过去但实际运行仍使用旧配置”的状态。
- 七个 CLI 按目标原生配置路径共享已提交的档案 ID、随机版本与内容摘要；首次迁移可识别已经匹配原生文件的档案，但不创建原生文件或自动激活首项。其他新版窗口每五秒跟随共享选择，只刷新界面，不回写旧档案。手动发送及排队任务不携带面板档案快照，普通、交互、并行和 Loop 启动准备按届时当前选择读取；后台定时任务同样按当前共享选择执行。
- 显式应用仍执行目标配置语义比较、必要写入和读回验证；失败或部分应用由调用方报告，不自动回滚。任务启动不获取跨进程锁或执行租约，不因发送时的旧档案快照拒绝；按启动准备时读取到的当前配置运行。跨窗口同时写入时最后完成者生效，原子替换只保证单文件完整性。常驻 runner 与 Codex 池仍按配置/认证指纹重建或隔离；明确“恢复原分组和配置”仍属主动操作。
- 配置中心不再自动或手动把 Claude / Codex 配置转换为 OpenCode 配置；OpenCode 配置列表只展示原生 OpenCode 档案。历史自动迁移档案不会被删除，但会从新的 OpenCode 配置列表中隐藏，避免继续刷新或复用旧转换项
- 备份与导出
- 技能管理可以打开、删除和复制 Claude、OpenCode、Grok、Codex、DSH、Kimi Code、ZCode 七个全局 skills 目录。配置页导入按钮右侧提供 LobeHub Skills 市场：搜索公开 discover 接口，下载时多选这七个 CLI，扩展宿主用 `yauzl` 解压并安装到对应全局目录；同名目录会先删除再安装。“Skills 市场”按钮右侧独立提供“导入 skills”，直接选择本地 ZIP 并多选 CLI 安装，市场弹层不再提供本地导入入口：若 ZIP 唯一顶层项是含 `SKILL.md` 的技能目录，则以该目录名为技能名，只安装其内部内容；若 ZIP 根目录直接包含 `SKILL.md`，则以 ZIP 文件名（不含 `.zip`）为技能名，并安装根目录内容。两种布局均安装到目标 CLI 的全局技能目录，不保留外层包装目录。拒绝路径穿越、符号链接、加密条目、缺少 `SKILL.md` 的布局及超限压缩包。全部在线安装成功后市场弹层保持打开并清空当前技能与目标 CLI 选择，方便继续选择安装；只有用户手动关闭弹层才会退出。部分失败时弹层同样保持打开并展示失败目标。不再安装、更新或卸载内置官方 Skills，也不再提供官方 catalog、内置 ZIP 或同步脚本
- OpenCode 的全局技能目录为 `${XDG_CONFIG_HOME:-~/.config}/opencode/skills`，不是 `~/.opencode/skills`；项目级 `.opencode/skills` 不并入配置中心。Grok 的用户全局技能目录为 `${GROK_HOME:-~/.grok}/skills`，不包含 `bundled/skills`。DSH 的全局技能目录为 `${DSH_HOME:-~/.dsh}/skills`，Kimi Code 为 `${KIMI_CODE_HOME:-~/.kimi-code}/skills`，ZCode 默认为 `~/.zcode/skills`。路径依据为 [OpenCode Agent Skills](https://opencode.ai/docs/skills/)、[OpenCode 配置目录](https://opencode.ai/docs/config/)、[Grok Skills、插件与市场](https://docs.x.ai/build/features/skills-plugins-marketplaces)、[DSH filesystem skills](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/skill/skill-filesystem/README.zh.md)、[Kimi Code Agent Skills](https://www.kimi.com/code/docs/en/kimi-code-cli/customization/skills.html) 和 [ZCode Skill](https://zcode.z.ai/cn/docs/skill)。
- Skills 表格的操作按钮保持同行；“复制到”按钮打开弹窗，可多选当前 CLI 以外的目标。目标已有同名技能时直接替换整个目录，无需额外确认。复制期间禁用重复提交，部分失败保留失败目标重试，成功目标不会重复复制。
- 配置中心不再提供 MCP 市场、安装、卸载或健康检查

### 3.9 稳定性与可运维性

- 固定简体中文界面，不提供语言选项、locale 配置或 package.nls 语言包；命令、设置说明和视图标题也直接使用中文。用户提示词、CLI 配置内容和模型输出保持原始内容
- 工具设置中的“调试日志”默认开启；错误日志始终记录，关闭调试后不记录普通诊断、性能或 CLI 原始输入输出。Loop+ 的调度、验收、恢复成功阶段在调试开启时保留结构化事件；失败与未确认结果作为错误日志记录。原始 CLI 详细日志可能包含提示词和模型输出。
- 会话与模型等本地状态持久化
- 模型状态读取失败时保留当前内存状态，避免一次临时读失败把面板模型列表刷新为空
- 日志保留与临时文件清理
- 调试开启时，核心链路性能日志写入 `~/.sinitek_cli/logs/sinitek-cli.performance.YYYY-MM-DD.log`。记录仅含 Trace ID、Vibe / Loop / Loop+ 模式、CLI 与角色、阶段、结果和耗时，不记录提示词、模型输出、会话/任务标识、配置或路径；复用现有分段轮转和保留清理
- 插件管理的历史痕迹（logs / 未收藏 prompt history / session history / task runs / loop task records / loop communications）按工具设置“常规配置”Tab 中的全局 `historyRetentionDays` 保留，默认 30 天、范围 1–3650 天；收藏 prompt history 保留到用户取消收藏后再按普通历史规则清理。临时目录仍按独立的 1 小时策略清理
- Webview 渲染失败时的回退页
- 配置中心空白页排查优先看本插件 Webview 前端渲染异常、配置 JSON/TOML 解析异常和配置卡片初始化数据；用户控制台中的 `AugmentExtensionSidecar` 对 `https://d17.api.augmentcode.com/*` 返回 403 是 Augment 扩展侧请求失败，通常不应直接归因于本插件配置页空白，除非同时发现本插件自身日志或 Webview 错误链路指向它。

## 4. 本地数据与配置范围

### 插件自身数据

保存在：

```text
~/.sinitek_cli/
```

### 外部 CLI 配置

配置中心会读写：

- `~/.claude/*`
- `~/.codex/config.toml`：Codex 主配置，格式为 TOML，支持可视化编辑与 TOML 源码编辑
- 配置中心不读写 `~/.codex/.env`；用户已有文件保持不变
- `~/.codex/auth.json`：Codex 鉴权文件，仅按既有受控入口处理，不作为主配置格式
- `~/.opencode/config.json`：OpenCode 模型/Provider 配置中心
- `${XDG_CONFIG_HOME:-~/.config}/opencode/opencode.json`：OpenCode 官方全局 MCP 配置。配置中心不再维护顶层 `mcp`，也不会从配置页改写该文件
- OpenCode 配置中心不再读写 `~/.opencode/.env`；历史多文件配置只作为迁移参考
- 旧 `~/.gemini/*` 仅作历史迁移参考；当前配置中心不再作为 Gemini 配置管理入口

这些内容属于本机 CLI 生态的一部分，不属于仓库内代码产物。

## 4.6 OpenCode 思考力度

- OpenCode 主模型与子模型分别维护思考力度：主模型使用 `openCodeThinking`，子模型兼容沿用 `openCodeSmallThinking` 存储键。两者都使用与 Codex 相同的固定档位 `low / medium / high / xhigh / max / ultra`，不因模型未声明 variants 而禁用；Vibe（coding）仅展示并使用主模型思考力度，Loop/Loop+ 才展示并使用子模型思考力度。
- 官方自定义 variants 会与内置档位合并，只有 `disabled: true` 才移除单个内置档位，所以已配置的思考力度不是可用档位白名单。插件不按配置或 `opencode models --verbose` 收窄下拉。
- 主模型由 `--model provider/model` 选择；选中的思考力度通过 `run --variant` 传递，未选择时传 `medium`。CLI 没有 `--small-model` / `--small-variant`；仅在需要主从角色的 Loop/Loop+ runtime config overlay 中覆盖顶层 `small_model` 兼容字段，并把主/子模型各自选中的力度写入对应 `provider.<id>.models.<model>.options.reasoningEffort`，避免改写用户原始配置。Vibe overlay 只应用主模型及主模型力度，不读取或覆盖 `small_model`。
- OpenCode `text` JSONL 若混入 `<thinking>`、`<think>`、`<analysis>` 或 `<reasoning>` wrapper，实时解析会按顺序拆分 thinking 与 assistant 片段，最终正文排除思考块；reasoning、Codex thinking 与已落盘历史消息只去除上述 wrapper 标签。普通 HTML/代码标签不做通用清洗。
- main/subtask 覆盖按 active config id 隔离，空值跟随顶层配置；配置切换或候选变化会清理失效覆盖，旧 `primary` / `small` 覆盖仅作为兼容别名读取和迁移。
- runtime overlay 固定 effective `model`；只有 Loop/Loop+ 需要主从角色时才同时固定 effective `small_model`，通过随机 `OPENCODE_CONFIG` 文件注入，目录/文件权限为 `0700`/`0600`，exit/error/timeout/cancel 后清理且不改写用户配置。Vibe 不覆盖用户已有的 `small_model`。
- 每次准备 OpenCode 运行时会写入 `opencode-runtime-profile` 日志，只记录 config ID、main/subtask model 与各自 variant；Vibe 的 subtask model/variant 不传递并记录为空，Loop/Loop+ 记录实际主/子模型值，便于区分“未传递”和“OpenCode 尚未触发内部 `small: true` 请求”，不记录 API Key、baseURL 或配置正文。
- 运行前总是校验 effective main 和 overlay 后配置；Loop/Loop+ 还按需要准备 effective subtask。主模型缺失、角色模型不在 active config 候选或 provider/model 被过滤时阻止启动；Vibe 不因缺少子模型阻断。
- active config id、配置内容 hash、OpenCode 命令和 provider/model 仍区分思考力度刷新身份；下拉不依赖模型 metadata，解析失败也不会禁用或收窄档位。
- variant 选择按 active config id + 精确 `provider/model` + role 保存，main 兼容旧的 primary/config/model 存储；只保留上述六档，其他旧值在刷新时清理。运行时始终传当前选择或默认 `medium`，并尊重用户显式 `--variant` 参数。
- `--variant` 负责推理力度，`--thinking` 只负责 thinking blocks 展示。固定 OpenCode ThinkingMode 和 `thinkingArgs.opencode.*` 已退出运行链路，Codex / Claude 行为不变。

## 4.7 OpenCode 全局 MCP

- 配置中心不再提供 MCP 市场、安装、卸载或健康检测，也不会改写用户磁盘上已有的 MCP 配置。
- 内置 `media/mcp_marketplace.json` 和 `npm run validate:mcp-marketplace` 已删除。
- 插件不再安装或卸载 `${XDG_CONFIG_HOME:-~/.config}/opencode/opencode.json` 顶层 `mcp`。CodeGraph 状态检测仍只读取该文件以及 Claude / Codex 已有 MCP 配置，判断 `codegraph` 是否已注册。

## 4.8 Grok 配置驱动多模型

- 配置事实来源为 `${GROK_HOME:-~/.grok}/config.toml`，Windows 尊重已有用户目录解析；不读 `settings.json`。
- 可视化采用左右布局：左侧模型列表，点击后在右侧编辑该模型参数，不再提供“当前模型”切换下拉。列表标题旁“新增”打开单名称输入弹窗，默认 `model` 与表键使用该输入；`name` 非必需，不提供可视化输入或范例，新增不生成，旧模型原值兼容保留；支持回车确认（组词时不提交）、取消、重名及无效名称提示。每行名称右侧提供带可访问名称的删除 SVG 和确认弹窗，可直接删除未选中项而不改变当前选择。支持编辑连接与 API 模型 ID、删除和选择全局默认模型；保留其他模型及未知 TOML 字段。新增时深拷贝当前选中模型的全部参数（含协议、连接、凭据和未知嵌套字段），将 `model` 替换为新名称且省略新项可选的 `name`；没有当前项时回退有效默认/首项，没有模型时使用空模板。删除默认项时更新默认引用；新增重复或空名称、非法字段不得保存。
- Grok 普通、Loop、Loop+ 模型下拉显示每项配置的 `model` 字段（缺失、空白或非字符串时回退配置表键），不使用 `name`，不包含“默认”“管理”；选择值仍是配置表键，相同 `model` 的配置不合并。有效选择按配置档案记忆，失效时回退有效配置默认或首项。未匹配档案时按当前配置文件路径隔离选择。
- 下拉不提供刷新图标；保存激活配置并成功应用到磁盘后，立即重新读取文件并推送模型与显示名，成功应答等待状态同步完成，不依赖心跳或手动操作。保存未激活档案不改运行配置，应用失败不发送成功变更通知。启动前再次解析当前文件，没有有效模型或配置非法时不启动 CLI。
- `--model` 使用配置表键，该表 `model` 保持真实 API 模型名；鉴权检查使用实际所选模型的 `api_key` / `env_key`，不错误借用默认模型的凭据判断。
- 正文出现不代表请求已成功：以 ACP `session/prompt` 结果确认结束。若当前 Grok 不能解析 Responses 的 `response.*` 流事件，读取 RPC 错误数据及失败通知并显示具体事件与 `chat_completions` 修复指引，停止无效自动重试并丢弃故障长驻 runner；不吞掉错误、不伪造完成，也不根据模型名称自动改写协议。
- Codex 手工模型管理和 OpenCode 配置驱动选择保持原样。新增可视化交互提供中英文文案，并复用现有主题、字段和确认弹窗。

## 5. 验收视角

当前版本至少应满足：

- 用户能在 VS Code 内完成多 CLI 切换与对话
- 会话、历史、模型和规则在重开面板后仍可恢复
- 配置中心能管理本地配置；Skills 可打开、删除、复制 Claude、OpenCode、Grok、Codex、DSH、Kimi Code、ZCode 七个全局目录，并可从 LobeHub Skills 市场搜索下载后安装到所选 CLI，也可通过“Skills 市场”按钮右侧的“导入 skills”选择本地 ZIP 安装：唯一顶层技能目录采用目录名，ZIP 根直接包含 `SKILL.md` 时采用 ZIP 文件名；配置中心不再提供 MCP 管理
- 出现异常时，用户可以看到足够的错误提示和排障入口

OpenCode 模型可视化编辑器支持官方 `provider.<id>.models.<id>.limit.context` 上下文 token 上限字段；该字段依据 OpenCode Models 文档（<https://opencode.ai/docs/models/>，访问日期：`2026-08-31`）的模型配置约定，留空时保留 Provider/模型默认值，填写的非负有限数值按 OpenCode 配置 schema 写回 `limit.context`，其他 `limit` 字段继续无损保留。

## 6. 后续维护规则

只要用户可感知能力发生变化，就应同时更新：

- 本文档
- `.ch/docs/product-specs/FEATURE_INVENTORY.md`
- 必要的运行手册或设计文档


### Loop+ 需求变更处理

- 用户可在群聊「补充需求」说明取消或调整事项。主任务对本次已交付但不再需要的待验收事件提交 `cancelled` 和简短原因，移出队列并持久保存；群聊独立显示「验收已撤销」，不计为通过/失败，不撤回已有验收结论。
- 同一冻结批次可混合三种结论，保留原顺序及未撤销项的检查；全部撤销免填检查。撤销不满足执行依赖，仍由主任务显式调整剩余工作，最终完成门禁不变。
- 开放子任务（运行、排队、人工中断）可直接 `close`，宿主实际中断、关页并忽略迟到结果，可记录关闭原因，界面显示「已关闭」。不额外新增按钮；已交付项走撤销验收。协议及恢复细节见 [设计说明](../design-docs/loop-plus-scheduling.md#需求变更撤销验收与关闭子任务)。
