# Pi CLI 接入

- 日期：2026-12-12
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景

用户要求在本机安装官方 Pi CLI，并在 VS Code 插件中支持 Pi、上下文压缩、用量显示、运行中追加、多个配置档案及模型和思考力度切换。验证须经过插件正常入口和真实 Pi 可执行文件。

## 目标与范围

- 使用 Pi 原生 JSONL RPC，使对话流式输出、可停止、可恢复，并复用现有会话和上下文状态。
- 用 Pi 的原生 RPC 压缩上下文、读取用量，以及在原回合中追加输入。核对与 Codex 类似的功能及 Pi 可用的原生能力。
- 配置档案沿用现有保存、选择和应用流程。新增 v2 支持原生配置文件双模式编辑，按固定根目录绑定工作区和任务会话，接入 Agent 级 Skills 与 MCP。Pi 继续管理其登录和工作区信任。

## 非目标

- 更改其他 CLI 的档案、模型选择、运行时协议或默认设置。
- 发布扩展或迁移其他工具的凭据。

## 验收标准

- [x] 本机安装 canonical 包 `@earendil-works/pi-coding-agent`。`pi --version` 返回 `1.10.0`，安装使用 `--ignore-scripts`。
- [x] 扩展宿主可定位并启动 Pi，从对话面板执行流式请求、停止和恢复。
- [x] 在同一 Pi 会话、进程和运行中追加消息，并观察追加被原生回合消费。失败时输入可重试。
- [x] 面板显示当前原生上下文用量。手动压缩在原会话完成，缺少有效用量时显示未知，获取新用量后更新。
- [x] 两个不同名字的 Pi 档案可保存、应用和切换。选择的模型和模型支持的思考档位实际影响 Pi 状态。
- [x] 配置弹窗沿用现有布局和交互，覆盖键盘操作、窄宽度及加载、空、禁用和失败状态。
- [x] 完成专项审查、扩展宿主联调、已授权模型端点真实推理和整体回归。

## 影响面

Pi 协议和进程生命周期、CLI 注册、交互会话、追加和上下文动作、配置档案与模型选择、配置弹窗、功能清单、运行时说明及领域本体。

## 风险与缓解

- Pi `agent_end` 后可能还在处理压缩、重试或排队消息。使用 `agent_settled` 区分完成，关联命令 ID 与实际会话。
- 多窗口或多个档案可能共享 Pi 登录目录。档案应用只更新插件选择，启动参数独立解析，使用会话原生身份防止串会话。
- `get_session_stats.contextUsage` 可能缺席或暂为未知。按回合和压缩边界刷新，用量只投影可用数据。
- 本机安装后的初次检查没有已认证模型。实现和进程级测试可以继续，真实推理待 Pi 模型就绪并在同一扩展宿主环境确认。

## 验证计划

- 回归包括 JSONL 分块读取、RPC 拒绝、断开和取消、追加时序、持久会话、压缩及未知用量、档案和模型参数的优先级、配置界面。
- 按 `.ch/docs/TESTING.md` 运行受影响单测、`npm run build` 和 `npm run test:page`。
- 在隔离的 VS Code Extension Development Host 和 headless Chromium 中检查正常入口。真实 Pi 进程的可控模型端点证据与真实推理证据分别记录。
- 构建和整体回归由实现验收后安排的独立任务执行。中间产物放在 `~/work/tmp/20261212/`。

## 测试与清单同步

- 加入 Pi 协议、档案、交互及配置页面的相关回归测试。完成时记录具体命令和结果。
- 同步 `.ch/docs/product-specs/FEATURE_INVENTORY.md`、CLI 运行时参考和领域本体，运行 ontology 校验。

## 需求归属

PI-01、PI-05、PI-09 由 `pi-latest-target` 负责。PI-02、PI-03、PI-04、PI-06 由 `pi-latest-runtime` 负责。PI-07 由 `pi-latest-config-ui` 负责。PI-08 由 `pi-final-regression` 负责拆分修复完成后的整体扩展宿主验证。PI-10 由 `pi-model-setup` 负责隔离原生模型配置与真实调用。本文档与本体同步 owner 为当前子任务 `pi-docs-current`，不接管或改派 PI-01 至 PI-10 的需求归属。

PI-11、PI-12、PI-13 由 `pi-config-completeness` 负责，拆分修复项 `repair-part-142`、`repair-part-143`、`repair-part-144` 均已通过验收。PI-14 配置页 Grok 样式和真实宿主交互由 `repair-part-143` 续接；PI-15 测试夹具清理由 `pi-compaction-fixture-cleanup` 负责。

| ID | 本轮交付 |
| --- | --- |
| PI-11 | 原生 JSON 和可视化共用草稿，多供应商/模型及默认项，保留隐藏字段和旧档案兼容。 |
| PI-12 | `~/.pi/session` 固定根目录，动态 cwd，依据档案、工作区、会话或任务/attempt 隔离和恢复。 |
| PI-13 | Agent Skills 管理和 MCP 原生配置及连接状态，资源取舍见 CLI 运行时参考。 |

## 任务列表

- [x] 安装 Pi 并确认 RPC 启动。
- [x] `pi-latest-runtime` 完成 Pi 1.10.0 原生协议与 runner 适配。
- [x] `pi-latest-target` 完成 schemaVersion 1 档案与启动参数。
- [x] `pi-latest-config-ui` 对齐档位并验证配置编辑器。
- [x] `pi-latest-runtime` 接入扩展宿主与对话面板实现。
- [x] `pi-docs-current` 同步清单、运行时与本体。
- [x] `pi-final-regression` 执行拆分修复后的 Extension Development Host 联调及整体回归。

- [x] `pi-model-setup` 完成 PI-10 隔离配置及两个原生进程真实调用。

## 决策记录

- 2026-12-12：交互生命周期参考 ZCode，运行中追加复用现有对话接口并走 Pi `steer`，档案以 `schemaVersion: 1` 保存 `agentDir`、`sessionDir`、`model` 和 `thinking`，复用通用档案服务。
- 2026-12-12：档案以 `ConfigItem.configContent` 保存单个 JSON 文档，并兼容现有 `content` 传输字段。模型标识沿用 Pi 原生模型 ID，思考力度按当前模型实际支持值处理。
- 2026-12-13：PI-08 最终真实宿主回归使用 Pi 1.10.0 和唯一可用的 `codex-proxy/gpt-6.1-sol` 模型。模型和 thinking 以已公告集合为准；原生用量缺失时先显示未知。跨模型切换及 Windows/Linux 原生宿主不作为已验证结果。

## 当前结论

Pi 1.10.0 已接入原生 runner 和配置中心。PI-11 至 PI-14 的配置与交互交付使用 v2 档案并兼容 v1，支持 Pi 原生源码/可视化编辑、多模型、Skills/MCP、固定 `~/.pi/session` 根目录和从任务上下文动态解析的 cwd。配置页复用 Grok 编辑结构并经过真实宿主键盘、反馈恢复和 320/390/1280px 检查。PI-15 已将压缩测试夹具隔离到系统临时目录并验证成功与失败清理。

PI-08 最终回归报告见 `/Users/fangjiawei/.sinitek_cli/loop-communications/msg_1797038170599_bcdf8cfc64fc/subtasks/round-147-pi-final-regression.md`，宿主矩阵及串行验证日志见 `/Users/fangjiawei/work/tmp/20261213/pi-final-regression/`。Pi 1.10.0 macOS VS Code 1.149.0 正常 `openPanel` 入口已完成真实流式问答、A/B 隔离和会话恢复、运行中 steer 被模型消费、同会话 compact、用量未知/fresh 刷新、应用唯一公告模型与 thinking，以及压缩后追问。`npm run build`、全量单测 6516 通过/21 跳过、页面测试 579 通过、`git diff --check`、ontology 校验和 9 项 ontology 单测均通过。宿主和 Pi 进程已排空，仓库根无 `pi-compaction-fixture`。

专项结论：可维护性通过，Pi 协议、档案与 UI 沿已有 runner/config/Webview 边界组织；性能通过，集成运行时未新增热路径且最终进程已排空；用户体验通过，真实宿主和 Chromium/配置回归覆盖 Grok 参考交互、键盘、窄屏、错误保留和恢复、上下文未知状态及模型操作反馈。

验证边界：本机仅公告一个模型，因此已验证应用该模型与 thinking，未声称跨模型切换成功。Windows/Linux 原生宿主以及 Loop+ 任务分区的真实模型调用未覆盖。最终回归还观察到 7 次直接调用 Pi 的旁路进程携带非 Pi `--auto --format ...` 参数并退出 1；这不是经正常 `openPanel` 使用的 RPC 会话，无法从脱敏账本确认其发起功能。仓库策略将 Pi 作为 interactive CLI，本计划不把旁路或 one-shot/parallel 调用作为已验证交付，也不据此宣称它们通过。
