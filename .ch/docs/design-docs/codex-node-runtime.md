# 交互式 Codex 的 Node 运行边界

- Extension Host 沿用 `src/interactive/` 下的 `codexRunner.ts`、`codexAppServerPool.ts`、`codexRunnerProcess.ts` 和 `codexAppServerCapabilities.ts` 入口。由 `codexRuntimeHost.ts` 取得宿主 shell 设置及日志函数，再委托给相应 `*Core.ts`；核心不加载 `vscode` 或宿主配置。
- 可信的普通 Node 调用方从 [`codexRunnerCore.ts`](../../../src/interactive/codexRunnerCore.ts) 构造 `CodexInteractiveRunner(options, runtime)`，显式提供 [`CodexRuntimePorts`](../../../src/interactive/codexRuntimePorts.ts) 所需的 `macTaskShell`（`bash` 或 `zsh`）、`logInfo` 与 `logError`。核心校验并冻结端口副本；同一 runner 的启动与能力探测使用同一个 shell 快照。这是进程内接口，不是接收任意命令、路径或提示的公开 IPC。
- facade 与普通 Node 核心入口在同一模块实例内共用连接池、thread lease 和能力缓存，不因调用入口不同而建立第二套共享状态。单次执行的清理不能关闭其他共享 listener；共享 reader 仍活动时，不能确认该执行的流已排空。`interrupt`、`dispose`、业务 Promise 结算和进程退出不能补齐缺失的原生终态或排空证据。通用进程证据边界见 [CLI 停止与清理](../runbooks/cli-process-stop-lifecycle.md#真实证据合同)。

[`codexNodeRuntime.test.ts`](../../../src/test/interactive/codexNodeRuntime.test.ts) 在全新普通 Node 进程中检查实际加载的模块图，无 `vscode` mock 或 loader 替换；受控 NDJSON fixture 覆盖端口快照、终态与迟到响应的对账及共享 peer 保活。该夹具不证明真实 CLI 或各平台实机的排空行为。
