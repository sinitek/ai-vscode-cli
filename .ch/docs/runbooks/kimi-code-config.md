# Kimi Code 配置与排障 Runbook

面向接手的人和代理：从零安装、写出可用配置、验证接入，再按失败现象定位。官方依据见 `.ch/docs/references/kimi-code-official-reference.md`，用户向说明见 `docs/kimi-code-guide.md`。

本文不记录密钥、token、真实网关凭据或运行时私有数据。所有验证都在隔离的临时 `KIMI_CODE_HOME` 下进行，不改用户的 `~/.kimi-code`。

## 1. 五分钟接入

```bash
node --version                 # 需要 >= 22.19.0
kimi --version                 # 期望 2.3.2 或更新
kimi doctor config             # 期望 All checked config files are valid.
```

没有配置时，先在配置中心激活一次 kimi 档案（插件会生成默认 `config.toml`），或手工创建 `~/.kimi-code/config.toml`。kimi 的模型、URL 和 API Key 都在这个文件中，不需要 Codex 风格的第二个 `auth.json`。

配置中心默认打开 TOML 源码。也可用「查看范例」→「一键导入」把范例填入当前草稿；导入不会直接保存，确认网关和凭据后点击「保存」。

```toml
default_model = "kimi-k3.1-pro"
default_permission_mode = "auto"

[providers.default]
type = "openai"
base_url = "http://127.0.0.1:33391/v1"
api_key = "<your-kimi-api-key>"

[models."kimi-k3.1-pro"]
provider = "default"
model = "kimi-k3.1-pro"
max_context_size = 262144
capabilities = ["thinking"]
support_efforts = ["low", "medium", "high", "xhigh", "max"]
```

把 `<your-kimi-api-key>` 替换为真实 API Key，或改成 `api_key_env = "KIMI_CODE_API_KEY"` 并提供同名环境变量。`base_url` 与 `model` 按实际网关填写；默认别名不含 `subcoco/` 前缀，`model` 是真实模型 ID。默认配置与范例包含思考能力声明与五档支持列表，不生成 `[thinking]`、默认思考档或 `loop_control`。

## 2. 隔离验证（不碰用户配置）

```bash
export KIMI_CODE_HOME="/tmp/kimi-check-$$"
mkdir -p "$KIMI_CODE_HOME"
cp ~/.kimi-code/config.toml "$KIMI_CODE_HOME/config.toml"
kimi doctor config            # 校验隔离副本
```

如果只想验证 ACP 是否可达、不想消耗真实额度，可设置一个占位密钥并只做 `initialize` + `session/new`，不发 `session/prompt`：

```bash
KIMI_CODE_API_KEY=placeholder kimi acp
```

正常情况下 `initialize` 返回 `agentInfo.name = "Kimi Code CLI"`，`session/new` 返回 `session_<uuid>` 与 `configOptions[]`（含 `model`、`mode`；思考档取决于 `support_efforts`）。这两个请求不产生模型调用。

## 3. 逐项检查表

| 检查项 | 命令/位置 | 通过标准 |
| --- | --- | --- |
| 可执行文件 | `which kimi`、`kimi --version` | 解析到真实路径，版本可打印 |
| 配置语法 | `kimi doctor config` | `All checked config files are valid.` |
| 默认模型存在 | `kimi provider list` 或读 `config.toml` | `default_model` 指向已定义的 `[models."<别名>"]` |
| 凭据来源 | `config.toml` 的 `[providers.*]` | `api_key` 与 `api_key_env` 至少有一个，且环境变量在当前进程真的非空 |
| ACP 启动 | 插件启动 `kimi acp` | stdout 干净，只有 JSON-RPC；日志在 stderr 与 `~/.kimi-code/logs/` |
| 模型广告 | `session/new` 的 `configOptions` | 含 `model`，值与 `config.toml` 一致 |
| 模型管理 | AI 对话 → kimi → 模型下拉 → 管理模型 | 新增、重命名、删除、排序后，当前档案和真实 `config.toml` 一致；配置保存会淘汰旧 runner，新进程恢复原 ACP 会话并应用所选别名 |
| 工具回放 | 执行含命令及文件工具的任务 | 命令是 `exec <command>`，普通工具只有标题；无参数 JSON 和成功结果重复回放 |
| 流式回放 | 执行需要联网查询并输出多段正文的任务 | 思考、用量与命令目录不生成回放 JSON；正文按消息聚合；工具逐 token 参数及输出快照合并为新增片段，保留完整参数与终态 |
| 权限模式 | `session/new` 的 `modes` | `default` / `plan` / `auto` / `yolo` |
| 思考档位 | `session/new` 的 `configOptions` | 含 `thinking`，值 ⊆ `support_efforts`；不含则见 4.3 |
| 上下文窗口 | 一轮结束后 `usage_update` | `size` 等于配置的 `max_context_size` |
| 压缩 | 对话面板常用指令 | Kimi 不出现「压缩上下文」入口 |

## 4. 失败现象与处置

### 4.0 第二轮起反复提示「没有产生最终结论气泡」

官方 ACP 的流式 `agent_message_chunk` 不保证携带 `messageId`。缺失时必须按当前轮次与正文类型生成去重键，不能跨轮固定使用 `assistant`，否则第二轮起的最终回答会被过滤，并触发宿主自动重试。原始事件流中的多条 JSON 是流式协议记录，不等同于多次模型任务；排障时应同时核对是否出现隐藏重试 prompt。

### 4.1 `session/new` 返回 `-32000 Authentication required`

stderr 通常同时给出真实原因，例如：

```
Provider "subcoco" declares api_key_env = "KIMI_CODE_API_KEY"
... but the environment variable is not set or is empty.
```

处置：把密钥放进 `api_key_env` 指向的环境变量，或改用 `api_key`，或写 `[providers.<名称>.env]` 子表。注意 CLI 不会回退读 shell 里随意的 `KIMI_API_KEY` / `OPENAI_API_KEY`。

如果配置里明明写了 `api_key` 仍报 `-32000 Authentication required`（对 `@moonshot-ai/kimi-code` 2.8.1 实测确认）：ACP 服务端 `ensureAuthed()` 先调用 `auth.ensureReady()`，失败后再查 OAuth 登录态，未登录就统一抛 `-32000 Authentication required`。模型 `resolveModelForReady` 在模型缺少 `max_context_size` 或其值 ≤ 0 时返回不可解析（stderr 日志 `acp: auth readiness probe failed` 伴随 `model <别名> does not resolve to a configured provider`），同样会被包装成 `Authentication required`。现在保存/提交配置时已自动为空 `max_context_size` 补默认 `262144`；排查时优先看子进程 stderr 中 `acp: auth readiness probe failed` 的 `error` 字段，不要只看 `Authentication required` 去重复 `login`。

验证时不要用真实密钥：临时设 `KIMI_CODE_API_KEY=placeholder` 只做 `initialize` / `session/new` 即可。

### 4.2 `provider <名称> has no credential configured`

当前模型引用的 provider 没有可用 `api_key` 和 `api_key_env`。补一个，再 `kimi doctor config`。若 stderr 是 `provider default has no credential configured` 而你有凭证的供应商是别的名字（例如 `subcoco`），说明模型表里 `provider = "default"` 指错了供应商（常见于新增模型时误用空 `default` provider），把 `models.<别名>.provider` 改成已配好 `base_url` 和凭据的 provider 名称，并用 `kimi provider list` 核对模型归属。

### 4.3 启动报 `thinking "medium" is not advertised; available: (none)`

原因：模型表没有 `capabilities` 声明，或当前模型明确没有 thinking 能力；ACP 不广告 `thinking`，插件又只下发广告值。注意：显式 `capabilities = []` 或不含 `thinking` 的列表会按原样保留。

处置：缺少 `capabilities` 或 `support_efforts` 键时，在配置中心重新保存会仅补齐对应默认字段；显式声明（包括空数组）不会被覆盖。若显式能力列表不含 `thinking` 或显式档位列表限制了当前选择，请按服务契约在 TOML 源码中明确修改。

当前 `src/config/kimiCodeConfig.ts` 的默认配置和 `media/config/assets/config-app-ui.js` 的范例都带这些声明；`commitKimiCodeText()` 为缺少字段的模型补默认声明，并在 `max_context_size` 为空（缺失、`null` 或空白字符串）时补默认窗口 `262144`。可视化编辑器不展示高级字段；显式 `capabilities` / `support_efforts`（包括空数组）和显式 `max_context_size` 均保留。

### 4.4 思考下拉没有档位 / 显示了但选不动

数据链分两段：会话前来自档案 `support_efforts`（`parseKimiCodeConfigModels` → `buildModelState()` 的 `modelState.kimiThinkingOptionsByModel` / `kimiDefaultThinkingByModel` → Webview `syncGenericThinkingOptions()`）；会话内来自 ACP `config_option_update` / `configOptions` → `src/extensionHost/interactiveTurnKimi.ts` 的 `kimiThinkingOptions` / `kimiModeUpdate` → `src/webview/viewContentScript/windowMessageDispatch.ts`（按 `tabId` 隔离）→ `syncThinkingOptions()`。排查顺序：

1. `kimi doctor config` 确认配置合法；确认所选模型表写了非空 `support_efforts`。
2. 用第 3 节的隔离探针确认 `session/new` 的 `configOptions` 里真的有 `thinking`。
3. 若会话广告里只有 `off` / `on`（env-only 通道或显式 `support_efforts = []`），面板会显示「跟随模型配置」占位并禁用下拉框而不是留空白框或下发改写值；要可选思考力度需在模型表配置非空 `support_efforts` 与 `capabilities = ["thinking"]`。
4. 收到当前会话广告前面板显示所选模型配置的 `support_efforts`（可选且选中有效档位）；切换标签页、模型、档案或 `sessionId` 变化会清空旧广告集合并回落到新模型的配置档位，属正常隔离。若下拉正常但某档运行未生效，检查宿主设置 `thinkingMode` 是否已保存（普通对话跳过未广告档位，不会强改会话当前值）。

### 4.5 下拉选了 `low`（或其它档），上游实际按 `high` 执行

根因通常是 `providers.<名称>.type` 设成了 `kimi`：Kimi CLI 2.8.1 的 `kimiOpenAIProtocol` 在这种类型下只发送 `thinking: { type: "enabled", effort: ... }` 对象，不发送 `reasoning_effort`；而 `kimi-k3.2-flash` 等 K3 模型按官方文档只识别顶层 `reasoning_effort`（OpenAI 兼容网关常忽略 `thinking` 并回落默认 `high`）。模型表里写 `type = "openai"` 不会改变这个适配器，该键会被 CLI 静默忽略且插件保存时会拒绝。

处置与核对：
1. 打开所选模型引用的 `providers.<名称>`，若 `base_url` 是 OpenAI 兼容地址（如第三方 `/v1` 网关或 `api.moonshot.ai/v1`），把 `type` 改为 `openai`；只有 Kimi Coding 专用协议端点（如 `https://api.kimi.com/coding/v1` 或明确兼容它的本地代理）才用 `type = "kimi"`。
2. 删除模型表里的 `type` 键，保存档案（可视化与 `commitKimiCodeText` 会同步校验）。
3. 用插件 `KimiInteractiveRunner` 或 `kimi acp` 跑两轮（如 `low` → `high` → `low`），查看 `$KIMI_CODE_HOME/sessions/wd_*/<sessionId>/logs/kimi-code.log` 中的 `llm config ... thinkingEffort=` 行：每轮请求的 `thinkingEffort` 应与面板选择一致；ACP 的 `thinking` 广告含 `low` 时 `runner.setThinkingMode` 会确认 `currentValue`。

### 4.6 `-p` 任务没有被免审批

`--auto` / `--yolo` 与 `-p/--prompt` 互斥，官方直接报 `Cannot combine --prompt with --auto.`。免审批只能写 `default_permission_mode = "auto"`。插件启动命令只发 `kimi acp`，不会拼 `--auto`。

### 4.7 点「压缩上下文」报不支持

先确认插件版本及 CLI 命令广告。Kimi 2.5.2 没有独立 `session/compact` RPC，但 `available_commands_update` 已广告 `compact`；后台 `compactSession()` 先监听再经原会话 `session/prompt` 发送纯文本 `/compact`，等待同操作开始、真实 `Compaction completed.` 与正常 RPC 返回。只有没有广告时才报 `compaction-unsupported`。普通回答、开始确认、异会话、取消、停止、退出和超时不算成功，恢复失败不创建空会话。全局执行后自动压缩设置沿用成功且超过 5 分钟、已有会话、3 分钟超时规则；手动 Webview 入口由独立边界验收。不要用可能附加 harness 提示的普通输入框替代专用调用路径。`[loop_control].reserved_context_size` 仍只控制 CLI 自身循环。

### 4.8 上下文窗口显示不准 / 文案说适配器兜底

`usage_update.size` 来自模型目录的 `max_context_size`，是配置声明的真值。该事件可能在 `session/prompt` 返回 `stopReason` 之后才到达，runner 与 host 必须保留同会话收尾通知。`src/extensionHost/interactiveTurnKimi.ts` 把 `contextWindowSource` 标为 `"kimi-config-window"`，悬停文案是「当前上下文已用 {used} / {window} tokens；窗口取自 Kimi Code 配置的 max_context_size」。未收到有效用量时整颗标签隐藏，不显示「—」。若看到「适配器 fallback」字样，说明当前不是 Kimi 会话（那是 DSH 的来源枚举）。切换标签页会按各标签页自己的来源重算文案。

### 4.9 模型下拉为空

当前激活档案的 `config.toml` 没有可解析的 `[models."<别名>"]`，或不是合法 TOML。先 `kimi doctor config`，再在配置中心保存。插件不会回落到别的 CLI 的模型。

### 4.10 找不到 `kimi` 命令

装 CLI，或把 `sinitek-cli-tools.commands.kimi-code` 设为绝对路径。插件提示文案给的安装命令是 `npm install -g @moonshot-ai/kimi-code`。

## 5. 不能做的事

- 不要用 `--auto` / `--yolo` 搭配 `-p`，官方禁止。
- 不要期待 `session/compact`、`session/load`、`session/fork`、`session/delete` 被插件调用。
- 不要把 `ultra` 当成 Kimi 的档位，插件不改写。
- 不要在仓库、报告或日志里写真实密钥；验证一律用占位值 + 隔离 `KIMI_CODE_HOME`。
- 不要用文档任务去改运行时代码；发现缺口按第 4 节记录文件与现象，交给对应任务。

## 6. 复现本轮结论的最小命令集

```bash
kimi --version
kimi acp --help
kimi doctor config
KIMI_CODE_HOME=/tmp/kimi-check kimi doctor config
node --test dist/test/config/kimiCodeConfig.test.js \
           dist/test/config/kimiCodeConfigPage.test.js \
           dist/test/interactive/kimiAppServerProtocol.test.js \
           dist/test/interactive/kimiRunner.test.js \
           dist/test/extensionHost/kimiInteractiveLaunch.test.js \
           dist/test/extensionHost/kimiCodeModelSelection.test.js
```
