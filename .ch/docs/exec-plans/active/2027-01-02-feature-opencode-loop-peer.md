# OpenCode Loop 子任务成员通信

- 日期：2027-01-02
- 类型：feature
- 关联计划：无
- 状态：in-progress
- 负责人：Codex
- owner：opencode-peer
- claimed_at：2027-01-02
- claim_ttl：本轮子任务结束
- handoff_to：主任务

## 背景

Loop / Loop+ 已通过受租约约束的本机 Streamable HTTP MCP 服务向 Codex 与 Pi 子任务暴露成员通信。OpenCode 最新上游 CLI 包线与插件安装包名不同，需要确认实际可运行版本、隔离配置方式和在途提醒语义后再接入。

## 目标

在不写入用户配置、共享后台服务或日志的前提下，为插件实际可启动且归属可验证的 OpenCode 子任务执行接入现有 peer exchange；仅当目标 CLI 能可靠提醒当前活动执行时接入提醒。

## 范围

- 隔离安装和运行 `opencode-ai@latest` 与 `@opencode/cli@latest`，核对发布版本和 MCP/运行时能力。
- 复用 Loop peer 当前租约、认证和收件确认协议。
- 只在插件独占 managed server 能证明执行隔离时挂载 per-attempt MCP。
- 覆盖 one-shot、并行运行及 OpenCode 子任务的必要测试。

## 非目标

- 不全局安装 OpenCode。
- 不改共享 peer host、通用 CLI 协议、用户配置或项目依赖。
- 不把新回合排队、HTTP 接收或 API 204 当作活动回合提醒已送达。

## 验收标准

- [ ] 隔离 CLI 实测可发现并调用当前执行的 Loop peer 工具，验证同父有效成员发现、消息收发、inbox/ack 和旧执行失效拒绝。
- [ ] 如未发现活动执行原生提醒能力，记录精确版本/协议限制并不接入不可靠提醒。
- [ ] 仅受管且归属验证的 OpenCode server 可看到本执行 peer MCP。token 不写入用户配置和日志，并按 attempt 收尾清理。
- [ ] 经典 Loop / Loop+ 的当前入口能传入工具适配，不影响续跑、取消、换绑和非子任务运行。
- [ ] `npm run build` 及相关 OpenCode/peer 测试通过。

## 影响面

- 代码目录：`src/cli/`、`src/extensionHost/`、`src/test/`
- 文档目录：本计划记录已验证证据；共享 CLI 事实由跨 CLI 记录成员统一维护。
- 配置与脚本：仅临时 HOME/XDG 与 `~/work/tmp/20270102/` 隔离安装。

## 风险与缓解

- 风险：OpenCode CLI 可以连接共享 server，可能导致 MCP config/token 被其它会话看见。
- 缓解：仅在插件启动并验证 ownership 的专属 managed server 中注入临时 runtime overlay；configured attach 不挂载 peer MCP。
- 风险：原生 prompt API 接收请求不等于当前活动回合确认。
- 缓解：只在有同一执行关联的原生 receipt/hook 证据时实现 wake，otherwise 保留不支持结论。

## 验证计划

- 最小相关验证：隔离真实 CLI + loopback 合成 MCP 服务和本地合成模型服务。
- 单元自测命令：`npm run build`；构建后指定 `dist/test/cli/openCodeManagedPrompt.test.js`、`dist/test/extensionHost/openCodeLoopPeer.test.js` 及受影响测试文件。
- 扩展验证：真实 CLI managed server、MCP tools/list 和 tools/call、API/生命周期清理；不使用用户 HOME 或外部模型。

## 测试与清单同步

- 单元测试新增/更新：随接线补充 overlay 与消息回执/权限生命周期回归。
- 单元自测结果：待验证。
- 失败处理记录：待验证。
- 功能清单：用户可见协作能力发生变化时再评估，并由主任务协调共享文档。
- 相关文档同步：peer-feature-record 成员负责跨 CLI 事实汇总，本计划保持 OpenCode 本轮证据。

## 任务列表

- [x] 隔离安装并确认官方 npm 包版本、入口和协议。
- [x] 验证真实 OpenCode MCP 可用性、Loop exchange 与提醒回执。
- [x] 按证据实现 OpenCode 专属接线与测试，或明确可复核的限制。
- [pending] 全仓 build 等共享工作区其他 CLI 测试改动修复后复跑；OpenCode 定向编译与测试已通过。

## 决策记录

- 2027-01-02：`opencode-ai@latest` 为 1.19.6；`@opencode/cli@latest` 为 2.7.0，与上游仓库 release v2.7.0 对应。须分别核实，不能将一个包的版本当作另一个包的版本。
- 2027-01-02：插件当前 managed runner 使用 v1 `run --attach` 和 v1 `/global/health`。隔离实测的 v2.7.0 `run --help` 暴露 `--server` 且 `serve` 返回 v2 API，`/global/health` 是 UI HTML。当前插件不可启动该 v2 协议，故接线限定于已实测可用的 v1.19.6。
- 2027-01-02：v1 managed server 的 remote MCP 配置能让 `/mcp` 报告 `sinitek_loop_peer` connected，并触发 peer tools/list discovery。只在 managed server private overlay 写入 MCP；configured attach 不挂 token。没有同一活动执行的消息提醒收取回执，不接入 wake。

## 当前结论

OpenCode v1.19.6 已在 managed-server private config overlay 接入 Loop peer exchange，按 ownership 与工具 discovery 检查后启用并向当前执行提供工具提示，release/退出/启动失败时关闭 availability。v2.7.0 因 runner 参数与健康 API 不兼容当前插件而不在此实现范围。活动回合提醒仍不支持，当前 CLI 未提供已验证的同执行收取回执。

定向 OpenCode 测试以临时编译目录运行 41 项全部通过。`npm run build` 被同共享工作区其他 CLI 测试并发变更中的 TypeScript 错误阻断，错误集中于 `interactiveTurnGrok.test.ts`、`claudeLoopPeer.test.ts`、`grokAppServerProtocol.test.ts` 和 `grokLoopPeer.test.ts`，OpenCode 文件无编译错误。全仓 build 需待这些共享变更修复后复跑。
