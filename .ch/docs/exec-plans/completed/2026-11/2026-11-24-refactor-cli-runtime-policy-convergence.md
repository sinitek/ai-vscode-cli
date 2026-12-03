# CLI 跨平台运行时策略收敛

- 日期：2026-11-24
- 类型：refactor
- 状态：completed
- 归档日期：2026-12-03

## 交付范围

- 在已有配置、argv、Runner 生命周期、turn 策略和 OpenCode 共用模板之上，集中七个 CLI 的模式能力、准备与主入口路由。round-7 建立能力策略，round-9 修复面板注入，round-10 接通交互准备和主路由。
- round-8 将一次性执行和 Codex、Claude、Grok、DSH、Kimi Code、ZCode 六个交互入口接入共享进程策略。各适配器保有原生协议、会话归属、取消和收尾语义。
- 审查压缩准入与用量归属，修复 ZCode 的过期 runner 发布和释放等待。OpenCode 保留压缩候选资格，宿主仍拒绝执行。DSH 保持无压缩入口和候选资格。
- 交付 [隔离扩展宿主烟测技能](../../../../../.agents/skills/vscode-extension-host-smoke/SKILL.md)。功能清单和 Ontology 的产品能力及语义沿用既有约定。

## 实现验收和回归

- 能力矩阵及用量、压缩、Webview 定向检查分别通过 205、74、247 项。进程策略与六交互 runner 通过 288 项，Claude stderr drain 修正后复测 22 项。面板注入通过 10 项。入口集成构建及定向回归通过 192 项。
- 压缩宿主隔离构建及 `node --test dist/test/core/contextCompactionRunner.test.js` 通过 71 项。ZCode turn 和宿主筛选分别通过 12、2 项，后续释放顺序和回放夹具通过 23 项。
- round-23 回归出现 21 项失败。后续定向处理覆盖命令探测、会话健康夹具、ZCode 所有权和 Loop+ 租约清理。lp29 的 Claude stdin 夹具挂起后修正，lp32 的 `npm run test:unit` 退出 0，6,149 项通过、3 项跳过。
- lp78 对照 `round-79-macos-post-repair-full-regression.md` 复核匹配快照。`npm run test:unit` 内置构建和 Node runner 均退出 0，6,161 项通过、3 项 DSH live 条件跳过。
- lp33 使用 lp32 同次构建在隔离 macOS Extension Development Host 激活扩展、执行 `sinitek-cli-tools.openPanel`，并确认 Webview 输入框可见。该场景禁用 CLI。round-23 的两项 Playwright 夹具按已核对的依赖边界复用。

### 原生 CLI 生命周期诊断

- **Codex（lp36，`round-38-daily-codex-native-drain.md`）** 在 macOS 15.6.1 arm64、Node v24.22.2、Codex CLI 0.167.2 上，曾在与共享 `dist/` 对应的独立构建副本上运行产研部专属的 Codex 探针。该探针已退役，历史取证版本见 `git show 9f26143793dd`。隔离 HOME/CODEX_HOME 限制到本地 Responses fixture，两个预期提示请求均到达回环服务。诊断退出 `0`，`passed: true`、`forcedCleanup: false`。两次均观测到 `turn/completed`、业务 promise 结算、NDJSON EOF 与队列排空、请求 consumer 收尾和 runner listener 解除。两个 app-server 子进程先 `exit` 再 `close`，均为 `0`、无信号，stdin `finish/close`、stdout/stderr `end/close` 均已观测。第二个 app-server 用 `thread/resume` 恢复同一原生线程，线程文件归属于隔离 CODEX_HOME。验证器清理临时根后，诊断另行清理外层 TMPDIR 内残留的空启动锁并确认目录为空。证据限于该版本、快照与回环 fixture 的自然退出，真实用户会话、远程模型、取消、超时及异常 stdio 仍未覆盖。
- **ZCode（lp37，`round-38-daily-zcode-native-lifecycle.md`）** 在 macOS 15.6.1 arm64、Node v24.22.2、`zcode-app-cli` 3.16.3-41 / `zcode-runtime` 0.17.0 上，用隔离 HOME、设置及会话数据执行 `scripts/verify_zcode_runner_lifecycle.js --live`。A/B 创建与订阅成功，B 在 A 关闭期间发出读取，A 完成 dispose 后收到 B 自己的快照。A 的 `session/close` ACK、stdout/stderr EOF、child `exit` 和 `close` 均在 `dispose_complete` 前观测到，两次 `dispose()` 返回同一 Promise。新进程以原 A ID 调用 `session/resume` 得到 RPC `-32004`，无成功快照，脚本退出 `1` 且 `passed=false`，原因未确定。失败后 B 有 `session/close` ACK，恢复进程只观测到 stdin 结束及后续资源事件。五个受跟踪子进程均为 `0`、无信号退出并触发 `close`，两个可读流均到达 EOF，隔离根目录已删除。B 和恢复进程缺少单独的 dispose Promise 完成观测。提示生成、真实用量发布、用户会话及跨进程持久化状态均未验证。
- **OpenCode（lp44，`round-44-daily-opencode-native-drain-current-source.md`）** 在 macOS 15.6.1 arm64、OpenCode 1.19.5 与本地 provider 下，两轮共用同一原生会话，两次任务进程自然退出，stdio 和 consumer 排空，生产 receipt/stopped 收尾得到确认，`forcedCleanup=0`。复用以报告所核对的 94 文件生产依赖闭包为界，不覆盖真实 VS Code 宿主或用量发布。

### macOS 原生 CLI 与定向取证

- 主审接受 lp54（`round-59-macos-zcode-persisted-session.md`）对已交互、已持久化的 ZCode 会话恢复：合成回环回合后，新 PID 以原 ID 和同 workspace 恢复快照并订阅，两进程正常退出、双流 EOF，所属 Tab 收到 `24/32000`。空会话的历史 `-32004` 失败结论仍适用，恢复阶段用量为 `null`。
- 主审接受 Codex lp58 的单轮所属 Tab `12/258400` 发布，以及 OpenCode lp59 对 lp44 原生事件的回放、实际模型元数据查询和所属 Tab `0/32768` 发布。主审也接受 Claude lp73（`round-74-macos-claude-sdk-usage.md`）的 29/29 定向测试及合成双文本块用量 `90/200000`，以及 Kimi lp77（`round-78-macos-kimi-acp-usage.md`）在原生 ACP `end_turn` 前向所属 Tab 发布唯一一条 `23/8192`。Kimi 报告保留外层 shell 退出 1 与探针断言通过的区别。这些发布证据止于探针宿主接口；OpenCode 的零值有效，非零用量与压缩后刷新未覆盖。
- `round-59-macos-grok-acp-usage.md` 报告真实 Grok ACP 本机合成回合向所属 Tab/session 发布用量，进程清理升级至 `SIGKILL` 且双流关闭。`round-59-macos-dsh-isolated-live-regression.md` 报告分别按名称启用并通过三个 DSH 用例（cwd/原会话恢复、Loop+ 验收失败后恢复、合成回环模型与 `adapter-fallback` 用量）；这些是独立的具名集成结果，全量套件的三项跳过仍按实际运行计数。两份报告均限于本机合成服务及对应探针，未覆盖 VS Code Webview、安装态或外部模型。
- 主审接受 lp60 的 macOS 自有进程组 TERM 后升级清理（合成子进程）及 lp61 的真实 Codex 热回合中断、原线程保留和随后排空（分别见 `round-61-macos-owned-process-group-escalation.md`、`round-61-macos-codex-hot-turn-interrupt.md`）。这些断言按各自的进程和 CLI 场景复用。

## 归档结论

交付范围为进程策略、能力路由、交互准备、配套回归和已有宿主证据。三平台策略由注入夹具验证，原生结果按 macOS 各次实际场景记录。历史标题 UI/store 的合成宿主证据来自 lp45，lp46、lp47 的严格隔离宿主启动未通过，lp269 未启动宿主。严格外联隔离下的联合 UI/store 验证、其余原生生命周期和真实 Webview 用量展示均从归档验收范围移除。
