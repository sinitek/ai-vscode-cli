# Pi 长任务重复提交

- 日期：2026-12-13
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景与目标

本机日志显示同一轮运行 120 秒时宿主触发超时，5 秒后自动重发，Pi 返回 Agent is already processing。目标是让已受理任务持续占用当前回合，直至 Pi 确认结束。

## 范围、非目标和影响面

聚焦 Pi JSONL RPC、runner 的回合边界、测试及运行文档。用户主动追加仍走 steer 和 follow_up，其他 CLI 的执行策略在范围外。

## 验收标准与任务列表

- [x] 对照同一运行的开始、阶段事件、超时和自动重试。
- [x] 已受理的长任务、压缩和重试期间只提交一次原始请求，结束后可继续发送。
- [x] 核对 RPC 超时、停止、进程退出和 handled 指令，完成构建与本机 Pi 验证。

## 风险与验证计划

提前释放会重复执行，延迟释放会阻塞下一轮。用 `npm run build`、`node --test dist/test/interactive/piRunner.test.js` 和本机 Pi 的隔离会话检查双方时序，核对会话与追加内容。

## 决策记录与当前结论

Pi 1.10.0 本机 docs/rpc.md 和 docs/json.md 指定 agent_settled 为自动工作结束点。PiRpcClient 对 RPC 回执保留超时，PiInteractiveRunner 接到 started 后按原生事件结算，handled 直接完成。compaction_end 归压缩操作，避免后续执行与下一轮重叠。已同步功能清单、运行时设计、CLI 参考和业务本体。

## 验证结果

- 旧实现的两条新增用例均失败，分别复现固定 120 秒超时和自动压缩后提前释放。模拟时钟采用项目类型和本机 Node 都支持的无参调用。
- `npm run build` 成功。`node --test dist/test/interactive/piRunner.test.js dist/test/extensionHost/interactiveTurnPi.test.js dist/test/core/piContextCompaction.test.js dist/test/extensionHost/piContextCompactionCommand.test.js` 通过 24 项。追加 piConfig、piConfigPage、piSessionOptions 和 promptRetry 测试后共 49 项通过。
- macOS 上从编译后的 runner 启动本机 Pi 1.10.0，使用隔离的本地模拟模型延迟响应。第 121.104 秒确认仍在流式执行并收到 steer 的 queued 回执，后续模型请求包含追加内容。第 125.314 秒首次 agent_settled，下一轮也正常结束。RPC 顺序为 get_state、prompt、get_state、steer、prompt，第二个 prompt 是新一轮。进程退出后清理了临时目录。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate`、本体 9 项单测和 `git diff --check` 通过。本轮验证覆盖 runner 与本机 Pi 协议，模型端使用本地模拟服务。
