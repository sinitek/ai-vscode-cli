# CLI 功能支持程度对照表

本表覆盖携宁 CLI 助手在 VS Code 中已接入的 8 个 CLI。判定依据为 2026-12-13 的工作区源码和现有回归记录，具体 CLI 版本和实测范围见 [CLI 接入参考](../.ch/docs/references/cli-runtime-reference.md)。

- **支持**表示插件提供该功能的正常入口和执行路径。模型、档案、CLI 版本或授权等前置条件仍需满足。
- **部分支持**表示仅覆盖部分模式或输入，依赖兼容回退，或界面入口与实际执行存在差异。各表下方列明限制。
- **不支持**表示当前插件未开放对应功能，或宿主会拒绝执行。CLI 自有终端的能力按其原生文档为准。

## 上下文与运行控制

| 功能 | Codex | Claude Code | OpenCode | Grok Build | DeepSeek Harness | Kimi Code | ZCode | Pi Agent |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 当前上下文用量显示 | 支持 | 部分支持 | 部分支持 | 支持 | 部分支持 | 支持 | 支持 | 支持 |
| 手动压缩上下文 | 支持 | 支持 | 部分支持 | 支持 | 不支持 | 支持 | 支持 | 支持 |
| 插件执行后自动压缩 | 支持 | 支持 | 不支持 | 支持 | 不支持 | 支持 | 支持 | 支持 |
| Vibe 运行中追加到当前回合 | 支持 | 不支持 | 不支持 | 不支持 | 不支持 | 不支持 | 不支持 | 部分支持 |
| Vibe 运行中排队发送下一条 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 |
| 停止当前运行 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 |
| 打开原 CLI 会话继续对话 | 支持 | 支持 | 支持 | 部分支持 | 支持 | 支持 | 支持 | 支持 |
| CLI 原生提问接入面板表单 | 支持 | 不支持 | 不支持 | 支持 | 不支持 | 不支持 | 不支持 | 不支持 |
| 通过原生图片输入传递附件 | 支持 | 不支持 | 不支持 | 不支持 | 不支持 | 不支持 | 不支持 | 不支持 |

- **上下文显示**中，Claude 取最新主请求的 token，OpenCode 取最新主步骤的 token，两者只有拿到与模型精确匹配的窗口信息时才显示容量。DSH 显示 ACP 计量，窗口带适配器回退标记。Kimi 的窗口来自模型配置，Pi 的窗口采用原生会话统计中的模型元数据。各 CLI 缺失用量时保留未知状态。[上下文与压缩入口](../.ch/docs/product-specs/FEATURE_INVENTORY.md#cli-当前上下文与压缩入口) · [上下文来源契约](../.ch/docs/references/cli-runtime-reference.md#当前上下文消息与来源契约)
- **压缩**：Claude 优先在原会话发送 `/compact`，旧环境明确不支持时可生成摘要并开启新会话。OpenCode 有手动按钮和 `/compact` 执行策略，也在自动候选列表中，但当前宿主要求交互 Runner，实际会拦截两条插件路径。Pi 手动压缩和插件执行后自动压缩均在已核验的原会话调用 RPC `compact`。全局开关开启时，插件只在已有会话的任务成功且耗时严格超过 5 分钟后触发，宿主超时为 3 分钟。Pi 自身临近上下文上限的自动压缩由 `set_auto_compaction` 独立控制。DSH 的原生压力压缩由 DSH 管理。[压缩执行策略](../src/contextCompactionRunner.ts) · [宿主执行条件](../src/cli/cliExecutionPolicy.ts) · [OpenCode 宿主拦截回归](../src/test/core/contextCompactionRunner.test.ts) · [DSH 压缩契约](../.ch/docs/references/dsh-custom-provider-contract.md#10-取消权限压缩)
- **运行中追加**：Codex 只对满足条件的活动 Vibe 回合启用，使用带 `expectedTurnId` 的 `turn/steer`。Pi 支持文本 `steer`，原生接受或排队回执只表示已接收请求，实际消费由 Pi 管理。其余 CLI 在运行冲突时可把输入排到下一轮或通过暂停并发送开始新一轮。[活动回合追加](../.ch/docs/references/cli-runtime-reference.md#codex-活动回合不中断追加) · [Pi 追加入口](../src/extensionHost/interactiveTurnPi.ts)
- **会话续接**：Grok 在当前版本和连接声明 `loadSession` 时恢复原 ACP 会话，缺少能力时新建会话并保留插件历史。OpenCode 通过 `run` 续接会话，其他 CLI 按各自原生线程、会话 ID 或会话文件恢复。[执行与续接矩阵](../.ch/docs/references/cli-runtime-reference.md#1-当前支持矩阵)
- **原生提问**由 Codex 和 Grok 的运行协议直接调起插件表单。Pi 的普通模型提问和权限请求未接入插件表单。插件另有文本提问识别与 Loop 澄清表单。[Codex 提问入口](../src/extensionHost/interactiveTurnCodex.ts) · [Grok 提问入口](../src/extensionHost/interactiveTurnGrok.ts)
- 图片可作为普通附件引用。Codex 在 CLI 版本满足要求时还会走**原生图片输入**。[图片与附件](../.ch/docs/references/cli-runtime-reference.md#5-图片与附件)

## 模型与配置

| 功能 | Codex | Claude Code | OpenCode | Grok Build | DeepSeek Harness | Kimi Code | ZCode | Pi Agent |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Vibe 面板直接选模型 | 支持 | 不支持 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 |
| 模型下拉内「管理」 | 支持 | 不支持 | 不支持 | 不支持 | 不支持 | 支持 | 不支持 | 不支持 |
| 面板选择思考力度 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 |
| 配置档案新增、保存、切换 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 |
| 缺失 CLI 时提示安装 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 |
| 配置中心管理全局 Skills | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 |

- **模型下拉**：Codex 和 Kimi Code 可从下拉内的「管理」打开弹窗并增删改模型。Claude 主模型由配置档案决定。OpenCode、Grok、DSH、ZCode 和 Pi 可从面板选择模型，模型清单由配置中心或 CLI 原生配置提供。Pi 的 Vibe 下拉读取原生可用模型，保留 `provider/model` 标识。[模型下拉与管理入口](../src/webview/viewContentScript/modelManager.ts) · [Pi 模型与档案](../.ch/docs/product-specs/FEATURE_INVENTORY.md#pi-cli-profile-与原生-rpc-runner)
- **思考力度**：各 CLI 可使用的档位以所选模型、当前配置和运行时公告为准。OpenCode 按所选模型应用 variant 或相应配置，DSH 和 Kimi 自定义模型需声明能力，ZCode 与 Pi 依据原生会话返回的可用档位。[思考力度映射](../.ch/docs/references/cli-runtime-reference.md#thinking-mode) · [DSH 思考档](../.ch/docs/references/dsh-custom-provider-contract.md#8-思考档)
- **档案和 Skills**：所有 CLI 都能使用配置档案和全局 Skills 入口。Pi 的 Skills 路径随选定的 Agent 目录变化。[配置档案行为](../.ch/docs/product-specs/FEATURE_INVENTORY.md#所有-cli-配置与子模型同步) · [Skills 目录映射](../src/config/cliGlobalSkills.ts)

## Loop、Loop+ 与验收

| 功能 | Codex | Claude Code | OpenCode | Grok Build | DeepSeek Harness | Kimi Code | ZCode | Pi Agent |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 普通 Vibe 对话 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 |
| 经典 Loop | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 |
| Loop+ 与主任务普通验收 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 |
| Loop / Loop+ 面板独立选主、子模型 | 支持 | 部分支持 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 |
| Loop+ 并行验收 | 支持 | 不支持 | 不支持 | 支持 | 不支持 | 不支持 | 不支持 | 不支持 |

- Claude 作为主 CLI 时，主模型由档案指定，面板仍可配置子任务路由。OpenCode 从当前档案读取主、子模型，并在运行时应用子模型配置。Pi 支持按角色或跨 CLI 选择档案、模型及思考力度。经典 Loop 已验证派发、执行和收尾，Loop+ 已验证全栈和前后端分离两种配置下的交付与 Pi 主任务普通验收。[主、子模型入口](../src/webview/viewContentScript/modelManager.ts) · [Pi 派发与普通验收验证](../.ch/docs/exec-plans/completed/2026-12/2026-12-13-bugfix-pi-loop-dispatch-routing.md)
- **并行验收**：按 Loop+ 当前**主任务 CLI** 判定。Codex 和 Grok 在开关开启、当前验收批次取得授权且运行连接就绪时使用独立 reviewer。普通子任务可以并行执行。使用其他 CLI 的 Loop+ 主任务由主任务普通验收，Codex 或 Grok 的并行验收路径失败时也可回退普通验收。[并行验收判定](../src/loopplusclonereview.ts) · [并行验收行为](../.ch/docs/product-specs/FEATURE_INVENTORY.md#工具设置按模式显示相关配置2026-11-24)

聊天历史、提示词历史与收藏、Markdown 渲染、任务通知等插件共用功能见 [插件功能清单](插件功能清单.md)。
