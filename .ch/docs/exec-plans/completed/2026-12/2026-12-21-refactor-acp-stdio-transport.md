# 收拢 DSH 与 Kimi 的 ACP stdio 进程适配层

- 日期：2026-12-21
- 类型：refactor
- 关联计划：无；`src/interactive/piRunner.ts` 与经典 Loop 崩溃恢复计划在途范围明确排除
- 状态：completed
- 负责人：Codex

## 背景

DSH 与 Kimi runner 已共享 ACP 请求关联、入站分发和子进程生命周期 helper，但仍分别维护近乎同构的 spawn、NDJSON reader、stdin 写入、诊断缓冲和关闭序列。跨平台进程与错误路径修复需要同步修改两份实现。

## 目标

以组合式 Adapter 和少量 provider Strategy 钩子统一 DSH/Kimi 的 ACP stdio 机械传输流程，同时保持两个 runner 的公开 API、会话/配置业务状态和全部可观察行为不变。

## 范围

- 新增共享 `acpStdioTransport`，复用现有 `acpRunnerLifecycle`、`AcpRequestBroker` 与 NDJSON reader。
- DSH/Kimi runner 改为组合共享 transport；保留 provider 错误工厂、forbidden-wire、环境构造、诊断脱敏/截断及会话关闭参数。
- 新增聚焦共享传输的单元测试，并运行两个 runner 的现有回归。

## 非目标

- 不抽象覆盖所有 CLI 的 runner 基类，不接入 Grok、ZCode、Codex、Claude 或 Pi。
- 不合并会话新建/恢复、模型/思考配置、Kimi config revision 或 compaction 状态。
- 不改变公开 API、provider 错误类型/code/message、自然 EOF、迟到回复、cancel→close 顺序和 POSIX/Windows 终止语义。
- 不修改 `src/interactive/piRunner.ts` 或经典 Loop 崩溃恢复计划在途文件。

## 验收标准

- [x] DSH/Kimi 的进程装配、reader、请求写入、诊断缓冲和 cancel→close 序列由共享 transport 承接。
- [x] provider 特有策略仍留在各 runner/protocol，现有公开 API 与错误行为不变。
- [x] 新增共享测试覆盖请求相关/写失败清理、forbidden-wire、诊断边界、关闭顺序和进程失败回收。
- [x] `npm run build` 通过，两个 runner 测试和新增共享测试通过。
- [x] 功能清单、ontology 与相关文档同步必要性有明确结论。

## 影响面

- 代码目录：`src/interactive/acpStdioTransport.ts`、`src/interactive/dshRunner.ts`、`src/interactive/kimiRunner.ts`；现有 `acpRunnerLifecycle.ts` 作为组合底层保留。
- 测试目录：`src/test/interactive/acpStdioTransport.test.ts`，复用 `dshRunner.test.ts` 与 `kimiRunner.test.ts`。
- 配置与脚本：无变化。

## 风险与缓解

- 风险：spawn/缺 stdout/自然关闭等同步事件在 transport 装配期间发生，可能造成状态或 childClose 行为变化。
- 缓解：runner 在 launch 前持有 transport；沿用 `createAcpRunnerLifecycle` 的事件注册和 close promise；以现有 spawn/EOF/dispose 回归验证。
- 风险：DSH 与 Kimi 的诊断和 forbidden-wire 规则被错误统一。
- 缓解：仅共享机械调用，provider 策略以钩子注入；共享测试验证钩子顺序，runner 测试验证原错误。
- 回滚：改动限于共享 transport 和两个 runner，可整体回退而不影响会话持久格式或配置。

## 验证计划

- 最小相关验证：`npm run build`。
- 单元自测命令：`node --test dist/test/interactive/acpStdioTransport.test.js dist/test/interactive/dshRunner.test.js dist/test/interactive/kimiRunner.test.js`。
- 扩展验证：如最小范围暴露共享 ACP dispatcher/broker 问题，再追加其现有测试；不重复全仓或其它子任务构建。

## 本机真实进程补充验证

- 既有 `acpStdioTransport.test.ts` 的 child 使用 `EventEmitter` 与 `PassThrough`，没有启动操作系统子进程。DSH/Kimi runner 测试也通过注入的合成 child 验证传输，不覆盖真实进程管道和退出事件。
- 复用已构建的 `dist/interactive/acpStdioTransport.js`，未重新构建或重跑 88 项测试。用隔离 HOME 和 USERPROFILE 在 `~/work/tmp/20261221/` 下启动本机 Node 合成 ACP stdio 子进程，命令形式为 `HOME=<隔离 home> USERPROFILE=<隔离 home> node <<'NODE'`，验证逻辑内联于 shell heredoc，结束后移除临时 home 和目录。
- 合成协议经真实 stdin/stdout NDJSON 管道执行请求/响应，收到 `session/cancel` 后收到 `session/close`，调用 transport shutdown 后 child close 与 reader 收尾通过。第二个子进程返回请求结果后自行以 0 退出，reader 自然结束，transport 报告既有 `exited` 诊断并完成 child close。
- 实际平台为 macOS Darwin 24.6.0 arm64，Node v24.22.2，npm 11.19.1。只覆盖本机 Node 子进程和合成 ACP 消息，不代表真实 DSH/Kimi CLI 端到端或 Windows 原生行为已验证。
- 首次自然退出探针把 transport 的 `onFailure` 配置为抛异常，导致既有 `exited` 诊断从事件回调冒出。改为记录并断言该错误码后通过；这是探针断言方式调整，没有传输实现失败或源码改动。

## 测试与清单同步

- 单元测试新增/更新：新增 `acpStdioTransport.test.ts` 4 项；两个 runner 测试未改，保留其私有 `requestBroker` 观察口。
- 单元自测结果：最终 `npm run build && node --test dist/test/interactive/acpStdioTransport.test.js dist/test/interactive/dshRunner.test.js dist/test/interactive/kimiRunner.test.js` 通过；88 项通过，0 失败、0 取消、0 跳过。
- 失败处理记录：首次 `npm run build` 失败为本次实现/测试类型问题，分别是泛型 child 到 `ChildProcess` 需经 `unknown` 断言（TS2352）和 ES2020 不支持 `replaceAll`（TS2550）；已修正，随后构建通过。最终命名收尾后再次构建及 88 项测试全部通过。无范围外失败。
- 功能清单：无需更新；实际改动不改变用户可见功能、行为、权限、流程或验收。
- 相关文档同步：无需更新 FEATURE_INVENTORY、ontology、ARCHITECTURE 或运行时参考；实际改动仅在 `src/interactive` 内部组合机械传输，无业务概念、关系、状态机、输入输出或事实来源变化。无需写记忆热区。

## 任务列表

- [x] 核对当前传输实现、provider 差异和现有回归契约。
- [x] 实现共享 transport 并接入 DSH/Kimi。
- [x] 新增共享回归测试并修正实现问题。
- [x] 执行构建和最小相关测试，记录结果。
- [x] 收尾计划与子任务报告。

## 决策记录

- 2026-12-21：采用组合式 `AcpStdioTransport`，不引入 runner 继承体系；保留 runner 的会话/配置状态与私有 `requestBroker` 观察口，避免无关测试和调用改动。
- 2026-12-21：transport 只保存物理 stdio 状态；runner 的 `closed` 仍表示业务生命周期，并以显式 `runnerClosed` 传入写入方法，避免关闭期间重入改变原有行为。

## 当前结论

实现、共享测试和最小回归均已完成。既有最终构建通过，88 项测试通过；本轮以已构建 transport 补充真实本机子进程的 NDJSON、cancel→close、自然退出及清理验证。无未解决事项。真实 DSH/Kimi CLI 和 Windows 原生行为未覆盖。按执行计划规则归档至 `../completed/2026-12/2026-12-21-refactor-acp-stdio-transport.md`。
