# Pi 成功任务后的插件自动压缩

- 日期：2026-12-14
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex / 人类 / 协作
- owner：
- claimed_at：
- claim_ttl：
- handoff_to：

## 背景

Pi 1.10.0 已提供可用于当前原生会话的 RPC `compact`，插件也已有统一的成功后自动压缩调度、严格的长任务时长门槛、Loop 子任务隔离和 Pi runner/session 身份校验。但 Pi 被明确排除在插件自动压缩候选之外，故手动压缩与 Pi 原生临近上下文上限自动压缩可用，统一的任务成功后路径不可用。

## 目标

让已具备安全交互宿主及原生 compaction 的 Pi 会话复用既有成功后调度，在原会话执行插件 `compact`；保留当前全局设置、会话身份、队列、失败和运行中保护，不增加新的 token 比例触发条件。

## 范围

- 为 Pi 开启既有自动压缩候选资格，并验证交互宿主仍是必要条件。
- Pi 压缩开始前核对刚完成调用的 runner、session、Tab、运行版本、档案、映射和实际执行 cwd。原生停止结算前保留会话占用。
- Loop 与 Loop+ 主压缩按 Tab 排队，群聊按任务 ID 取消自己的压缩或排队续跑。Pi 子任务先提交完成回报，再在原 Tab 等压缩结算后关页。Loop+ 临时执行目录保留到关页结算。
- 同步 CLI 能力表、产品功能清单、Pi 运行时参考、宿主设计及 Ontology。

## 非目标

- 不改变 `autoCompactContextAfterRun` 全局设置、严格大于 5 分钟的任务时长门槛、3 分钟压缩超时、原生 Pi auto-compaction 或手动压缩。
- 不基于 contextUsage 百分比增加调度门槛；Pi 用量缺失仍为未知。
- 不改变 Loop/Loop+ 派发、验收、共享会话排队、独立 reviewer 或 runner 身份防护。
- 不把 Pi Extension UI 请求接入模型原生提问/权限协议或普通面板表单；RPC 没有可验证的模型提问工具和 permission 分类契约。
- 不覆盖 `docs/cli-feature-support.md` 已有的未归属 Loop+ 并行验收差异。

## 验收标准

- [x] Pi 仅在自动压缩候选且存在交互宿主时通过既有候选检查。验证 DSH、未知 CLI 和 OpenCode 无交互 runner 的拒绝路径。
- [x] 成功任务在原 Pi 会话调用 RPC `compact`。失败、停止、Tab 关闭或身份、cwd 不匹配时拒绝误压其他会话。
- [x] Pi 长任务严格大于 5 分钟才自动压缩。覆盖五分钟整、短任务、未知时长和未知上下文用量。
- [x] Vibe、Loop 主任务和延期子任务遵守同会话队列与停止约束。覆盖 Loop+ 回报提交、取消压缩、关页和执行根清理顺序。
- [x] 产品、运行时、能力及 Ontology 文档区分 Pi 原生临近上限压缩、插件执行后自动压缩与手动压缩，并注明 Pi 普通模型提问和权限表单的支持边界。
- [x] 构建、定向测试、Pi 原生验证和文档校验完成。全量测试失败及基线证据已记录。

## 影响面

- 代码目录：`src/cli/cliExecutionPolicy.ts`、`src/contextCompactionRunner.ts`、`src/extension.ts`、`src/extensionHost/`、`src/interactive/`、`src/loopMainAutoCompact.ts`、`src/loopMainQuestionQueue.ts`、`src/loopSubtaskAutoCompact.ts`、群聊面板和相关测试。
- 文档目录：`docs/cli-feature-support.md`、`.ch/docs/product-specs/FEATURE_INVENTORY.md`、`.ch/docs/references/cli-runtime-reference.md`、`.ch/docs/design-docs/vscode-cli-extension-runtime.md`、`.ch/docs/ontology/domains/cli-plugin-runtime.json`、`.ch/docs/ontology/workflows/cross-domain-workflows.json`。
- 配置与脚本：不新增设置、依赖或脚本。

## 风险与缓解

- 风险：只开放候选资格会继承共享调度，对任一任务类型都可能试图压缩；Pi 的执行 cwd 可能与当前 workspace 不同。
- 缓解：依赖已有成功/时长/队列调度；Pi 执行侧保留 Tab、CLI、session、runRevision、活动回合、runner 实例和真实 session cwd 校验。不匹配即安全拒绝；测试闭合可复现的路径，不能安全支持的路径如实记录。
- 风险：Pi 原生临近上限 auto-compaction 与插件成功后 RPC compact 可以先后发生。
- 缓解：保持两个独立开关/触发条件的既有语义，RPC 压缩仍须原生完成事件及会话复核；不将估计 token 用量伪装成触发阈值。

## 验证计划

先构建，再串行运行编译后的定向测试，最后运行全量单测。使用隔离的 Pi 1.10.0 进程和本机模型协议夹具核对 JSONL RPC、原生会话文件、压缩落盘、停止和恢复。完整 VS Code Extension Development Host 验证矩阵见 PI-08。

## 测试与清单同步

使用 Node v24.22.2。日志位于 `~/work/tmp/20261214/pi-auto-compaction/`，单测使用该目录下的 `test-tmp`。

```bash
pi_task_dir="$HOME/work/tmp/20261214/pi-auto-compaction"
npm run build
TMPDIR="$pi_task_dir/test-tmp" node --test --test-concurrency=1 \
  dist/test/cli/cliExecutionPolicy.test.js \
  dist/test/core/{contextCompactionRunner,piContextCompaction}.test.js \
  dist/test/extensionHost/{extensionHostExtractionContracts,interactiveTurnPi,loopPlusMainReviewBinding,loopPlusOrchestration,loopPlusRuntimeIntegration,loopPlusRuntimeWiring,piContextCompactionCommand,promptInteractiveRuntime}.test.js \
  dist/test/interactive/{piRunner,runnerRetention}.test.js \
  dist/test/loop/{loopMainAutoCompact,loopMainQuestionQueue,loopSubtaskAutoCompact,loopGroupChatCoordinator,loopGroupChatPanel,loopPlusGroupChatPanel}.test.js
node "$pi_task_dir/native-smoke.cjs"
TMPDIR="$pi_task_dir/test-tmp" npm run test:unit
python3 .agents/skills/ontology/scripts/search_ontology.py --validate
git diff --check
```

- `build-final-settlement.log` 记录构建成功。`tests-final-settlement.log` 记录 19 个定向文件、1,024 项全通过。Loop+ Pi 生命周期回归覆盖成功、压缩失败、回报失败、runtime release、无压缩及清理失败。群聊回归覆盖一次续跑、会话换绑失效、按任务取消和共用 Tab 上另一任务继续压缩。
- `native-final-settlement.log` 记录 macOS 上 Pi 1.10.0 在同一原生会话文件持久化 1 次压缩，收到 1 次原生 abort 后恢复同一会话，共处理 9 次本机夹具请求。提前结束及压缩失败的生命周期分支由定向夹具验证。
- 通过 `node "$pi_task_dir/vscode-smoke.cjs"` 补验 Vibe 成功后自动压缩。独立源码候选的 `npm run build` 退出 0。macOS VS Code 1.149.0 经正常 `openPanel` 打开 Webview，使用 Pi 1.10.0 和本机 OpenAI 兼容模型夹具。HOME、扩展目录、用户数据、工作区和原生会话均隔离，插件全局开关开启，Pi 原生近上限压缩关闭。
- 短任务分别耗时 1,602 ms、669 ms，均未触发压缩。长任务由宿主记录为 301,688 ms，成功后在同一原生会话文件写入 1 条 `compaction`。夹具暂缓摘要时，Webview 维持压缩运行态，同一 Tab 的排队请求尚未发送。摘要落盘后 Webview 收到一次 `runStatus:end`，随后排队请求发往同一会话并完成。宿主退出码为 0，进程组排空。证据见 `vscode-smoke-final.log`、`vscode-smoke-final.exit` 和 `vscode-j8be8u/report.json`。
- 长任务夹具立即返回 SSE 响应头并定时发送心跳，待真实时长超过 5 分钟后发送终止事件。等待响应头约 5 分钟会触发 Pi 模型客户端重试。隔离宿主关闭桌面通知和窗口提醒，避免通知进程干扰退出检查。
- 本轮图形宿主实测覆盖 Vibe 成功后的同会话压缩和队列交接。经典 Loop、Loop+ 的自动压缩、取消和清理边界由本计划的定向测试与原生进程验证覆盖。原手动压缩和会话恢复的宿主矩阵见 [PI-08](2026-12-12-feature-pi-cli-integration.md#当前结论)。
- `tests-unit-final-settlement.log` 记录 6,655 项，其中 6,623 通过、11 失败、21 跳过。7 项在 `HEAD` `23b8f156` 复现，日志为 `tests-baseline.log`（5 项）与 `tests-baseline-mode.log`（2 项）。另外 4 项涉及并行修改的主会话恢复与任务归属校验，覆盖 terminal Tab、新建主成员导航、显式复用及缺失会话恢复。它们在 `HEAD` 为 4/4 通过，见 `tests-baseline-recovery.log`。上一轮的 OpenCode 启动超时在单项复跑和最终全量运行中均通过。
- 功能清单、CLI 能力表、运行时参考、宿主设计和 Ontology 已同步。能力表已有的 Pi Loop+ 并行验收单元格差异已保留。

## 任务列表

- [x] 核实 Pi 原生 RPC compact、插件门槛/队列与会话生命周期。
- [x] 核实 Pi Extension UI 回包与模型提问/权限分类边界；本次不接普通表单。
- [x] 扩展 Pi 自动压缩候选，补成功、时长、同会话和 Loop 生命周期回归。
- [x] 同步产品、运行时、能力及 Ontology 文档并核对原有差异。
- [x] 构建后串行执行定向测试，完成原生验证，记录全量结果和失败证据。

## 决策记录

- 2026-12-14：复用已存在的全局成功后自动压缩门槛，Pi 任务必须严格超过 5 分钟；不增加 contextUsage 百分比触发。Pi 的原生近上限自动压缩与插件成功后压缩继续分别描述。
- 2026-12-14：不将 Extension UI 当模型原生提问接口。Pi RPC 对话 API 没有证据支持模型提问工具及 permission 分类，也不携带 `blockedKind`，故不接入共享普通表单。
- 2026-12-14：Pi 原生压缩需要原会话、存活 Tab 和执行 cwd。Loop+ 完成回报与清理解耦。提交完成回报后放行压缩，压缩和关页结算后释放执行根。回报失败或 attempt 被淘汰时解除等待。

## 当前结论

Pi 1.10.0 已接入成功后原生压缩。macOS 开发宿主验证了 Vibe 的真实时长门槛、同会话压缩和队列交接。定向宿主、runner、Loop 调度及群聊回归通过，真实 Pi 进程已验证停止后续接。整仓有 11 项失败，证据见上文。并行的群聊任务 ID 恢复工作由其独立执行计划跟踪。
