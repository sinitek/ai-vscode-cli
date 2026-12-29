# Pi RPC stdout ended 修复

- 日期：2026-12-29
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-29
- claim_ttl：本轮任务
- handoff_to：无

## 背景

用户在插件 Vibe 运行 Pi 时收到 `Pi RPC stdout ended.`，任务立即失败。该路径此前可用，需要核对当前 Pi CLI、插件 RPC runner 与进程生命周期的事实，修复根因并避免影响其它 CLI。

## 目标

恢复 Pi Vibe 的稳定执行，正确区分正常回合收口、RPC 流结束、子进程异常退出和真实协议错误，并补充回归覆盖。

## 范围

- Pi RPC JSONL 客户端、Pi runner、Pi interactive turn strategy 的进程与回合收口。
- Pi 相关单元测试、构建与必要的本机 CLI 证据。
- 如用户可见行为或运行契约发生变化，同步产品/设计/ontology 事实来源。

## 非目标

- 不改变 Pi 配置格式、模型认证、其它 CLI 协议或发布流程。
- 不执行 `scripts/publish_vscode_extension.py`。
- 不记录密钥、原始提示词、生产地址或用户私有运行数据。

## 验收标准

- [x] Pi Vibe 不再因启动参数错误、官方 prompt 回执形状或正常回合收口误报失败。
- [x] 真实进程退出、stdout 错误、JSONL 帧错误仍能明确失败。
- [x] 回归测试覆盖无 `data.disposition` 的 prompt 成功回执、旧版 disposition 和只发 `agent_end` 的运行时。
- [x] `npm run build` 和相关测试完成，失败已分类记录。

## 影响面

- 代码目录：`src/interactive/piRpcClient.ts`、`src/interactive/piRunner.ts`、`src/extensionHost/interactiveTurnPi.ts` 及其测试。
- 文档目录：本计划，必要时 `.ch/docs/product-specs/`、`.ch/docs/design-docs/`、`.ch/docs/ontology/`。
- 配置与脚本：无预期变更。

## 风险与缓解

- 风险：放宽 stdout 结束判定会掩盖真实崩溃。
- 缓解：保留 exit/close/error、pending RPC、协议帧错误和进程状态证据，先补测试再改行为。

## 验证计划

- 最小相关验证：Pi RPC client/runner/turn tests。
- 单元自测命令：`npm run build`，再运行相关 `npx jest` 或项目已有测试命令。
- 扩展验证：若本机 Pi CLI 可执行，使用隔离临时工作区做最小 JSONL/Vibe 运行验证，临时产物放 `~/work/tmp/20261229`。

## 测试与清单同步

- 单元测试新增/更新：`src/test/interactive/piRunner.test.ts` 新增官方无 data 回执和 agent_end 收口回归，保留旧版 handled/started 断言；同步移除已废弃 thinking-level RPC 测试。
- 单元自测结果：`npm run build` 通过；`node --test dist/test/interactive/piRunner.test.js dist/test/extensionHost/interactiveTurnPi.test.js dist/test/extensionHost/piSessionOptions.test.js` 43/43 通过；`npm run test:unit` 7029 项中 7006 通过、21 跳过、2 项已有非 Pi 历史失败；当前配置真实 Pi runner smoke 通过，返回 2 个模型、`high` 思考档位、`prompt` 结果 `started`。
- 失败处理记录：`codexRuntimeConfig.test.js` 的注释项目表头断言未触发，`workspaceScaffoldSkillPaths.test.js` 多出 `harness-docs`，均与本次 Pi 改动无关，未修改。
- 功能清单：仅修复 Pi 内部 RPC 兼容和回合收口，不改变用户可见功能范围，无需更新 `FEATURE_INVENTORY.md`。
- 相关文档同步：已更新 `.ch/docs/references/cli-runtime-reference.md`，记录官方无 data prompt 回执及 agent_end 兼容收口。

## 任务列表

- [x] 读取 Pi 运行事实、日志和当前调用链
- [x] 复现或构造最小失败证据并确认根因
- [x] 实施根因修复并补回归测试
- [x] 运行构建、单测和必要本机验证
- [x] 更新计划、必要文档并归档

## 决策记录

- 2026-12-29：先以 Pi RPC 生命周期为主线调查，避免仅对错误文案打补丁。
- 2026-12-29：本机 `pi 0.73.1` 的官方帮助仅支持 `--session <path|id>`，传入 `--session-id` 会在启动前报 `Unknown option` 并关闭 stdout。修复为首次 RPC 启动不传预留 ID，改用 `get_state` 返回的原生 `sessionId/sessionFile` 建立映射；已有会话仍使用 `--session <path>`，工作目录变化仍使用 `--fork <path>`。
- 2026-12-29：官方 RPC `prompt` 成功回执只有 `type`、`command` 和 `success`，没有 `data.disposition`。无 data 成功按 `started` 准入处理，旧版显式 `started`/`handled` 继续兼容；`/mcp` 改由 notify 事件判断状态。
- 2026-12-29：本机 Pi 0.73.1 正常回合只发 `agent_end`，没有 `agent_settled`。runner 在清除 retry/compaction 竞争后，通过 `get_state` 确认空闲再收口，同时保留带 `agent_settled` 版本的优先路径。

## 当前结论

已完成根因修复和验证。`PiRpcClient.finishStdout()` 仍对真实 stdout EOF 报错，启动参数、prompt 回执与回合收口已按本机官方 Pi 事实兼容。当前配置 smoke 使用 `PI_CODING_AGENT_DIR` 的现有档案、`sinitek-custom/gpt-6.3-astra-jw` 和 `high`，真实 runner 返回 `started` 并保持 `ready`。
