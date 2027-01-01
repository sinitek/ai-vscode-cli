# Loop 运行中子任务进度按需查询 API

- 日期：2027-01-01
- 类型：feature
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-31-feature-loop-main-progress-context.md`（用户补充要求改为按需查询，替代自动注入主提示词）
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2027-01-01
- claim_ttl：本轮任务完成
- handoff_to：无

## 背景

Loop 与 Loop+ 已有静默业务进度持久化能力。上一轮把匹配当前 attempt 的进度自动加入主任务提示词。用户明确要求不强制增加主任务上下文，而是提供主任务可自行调用的 API，且只查询仍运行中的子任务及其业务进度。

## 目标

Classic Loop 与 Loop+ 主任务均可按需调用只读 API，获取当前运行中的子任务及匹配当前 attempt 的业务进度。静默进度不自动加入主提示词，不影响调度、报告、验收或父任务进度。

## 范围

- 在已有 `loopMainDecisionHelper.js` 增加只读 `running-subtasks` 查询命令，供两类主任务在需要时执行。
- 只返回当前父任务仍运行的子任务 ID、标题、attempt ID 及同 attempt 的业务进度。
- 移除 Classic Loop 和 Loop+ 主任务提示词构造时读取、渲染业务进度的路径，保留 API 调用说明。
- 更新 API、提示词选择、attempt 过滤的单测和相关事实来源文档。

## 非目标

- 不主动唤醒主任务，不把查询结果自动注入提示词。
- 不返回已结束、待启动或历史子任务的业务进度。
- 不改变进度写入、群聊展示、报告、验收、调度和父任务进度。
- 不新增 UI 控件或新建独立 MCP 服务。

## 验收标准

- [x] 主任务仅在显式调用 helper API 时收到运行中子任务列表与进度。
- [x] API 排除已结束及待启动子任务，并按当前 attempt 精确匹配进度。
- [x] 两种主提示词说明 API 的调用方式，但不含任何已存业务进度文本。
- [x] API 只读且不改变既有唤醒、报告、验收和父任务进度门禁。
- [x] 相关单测、构建、Ontology 校验与空白检查通过。

## 影响面

- 代码目录：`src/loopMainDecisionHelper.ts`、`src/loopPeerProgressPrompt.ts`、`src/extensionHost/loopOrchestration.ts`、`src/extensionHost/loopPlusOrchestration.ts`、`src/extensionHost/loopPlusPromptBuilders.ts`、相关测试。
- 文档目录：`.ch/docs/design-docs/loop-peer-communication.md`、`.ch/docs/product-specs/FEATURE_INVENTORY.md`、`.ch/docs/ontology/domains/cli-plugin-runtime.json`。
- 配置与脚本：无。

## 风险与缓解

- 风险：逻辑成员的旧 attempt 进度被 API 返回，误导主任务。
- 缓解：只选当前仍运行的 attempt，并用 attempt ID 做精确匹配。
- 风险：主任务查询错误的父任务或读取损坏数据。
- 缓解：helper 按明确 task ID 读取当前任务，检查父任务状态和工作区身份，存储异常返回受控错误。
- 风险：进度文本含有指令性内容。
- 缓解：API 标记进度为不可信状态数据，并说明不是正式汇报或验收证据。

## 验证计划

- 最小相关验证：helper 命令、Classic Loop、Loop+ 提示词与运行中 attempt 选择单测。
- 单元自测命令：`node --test dist/test/loop/loopRunningSubtaskProgress.test.js dist/test/loop/loopMainDecisionHelper.test.js dist/test/loop/loopPeerProgressPrompt.test.js dist/test/extensionHost/loopMainDecisionParsing.test.js dist/test/extensionHost/loopPlusPromptBuilders.test.js dist/test/extensionHost/loopPlusOrchestration.test.js dist/test/extensionHost/loopPeerCommunicationRuntime.test.js dist/test/extensionHost/loopPeerCommunicationIntegration.test.js dist/test/loop/loopGroupChatPanel.test.js`。
- 扩展验证：`npm run build`、`python3 .agents/skills/ontology/scripts/search_ontology.py --validate`、`python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'`、`npm run validate:whitespace`。

## 测试与清单同步

- 单元测试新增/更新：增加 running-subtasks helper 和 Classic/Loop+ attempt 过滤覆盖；主提示词只公开按需调用命令且不携带业务进度；保留已完成成员隐藏进度的面板回归。
- 单元自测结果：相关 9 个编译后测试文件通过，共 606 项测试，0 失败、0 跳过。`npm run build` 通过。Ontology 校验通过（2 domains、20 concepts、21 relations、214 rules、4 workflows、3 documents），Ontology Python 单测 9/9 通过，空白检查通过。
- 失败处理记录：暂无。
- 功能清单：已更新 `Loop 群聊成员状态`，记录完结成员隐藏业务进度及主任务按需查询语义。
- 相关文档同步：已更新成员通信设计及 Ontology 的当前事实和来源引用。

## Tasklist: Loop 运行中子任务进度按需查询 API

- [completed] 实现并核对运行中子任务进度查询 API
- [completed] 删除主提示词自动注入并补齐调用说明
- [completed] 更新测试、产品事实来源和 Ontology
- [completed] 完成相关验证并归档计划

## 决策记录

- 2027-01-01：采用已被各 Loop 主任务用于决策校验的 Node helper 增加按需只读命令，避免主提示词强制携带动态状态，并避免限制到少数支持 MCP 的 CLI。
- 2027-01-01：API 只列出当前执行中的子任务。每项进度必须与当前 attempt 匹配，无进度时保留子任务并返回空进度。

## 当前结论

已完成 helper 只读查询、两种主提示词 API 使用说明、移除自动读取依赖、面板已结束成员进度隐藏回归和事实来源同步。查询仅返回运行中的当前 attempt，按需读取同一工作区与父任务分区的进度，没有匹配进度时保留成员并返回 `progress: null`。相关构建、606 项定向单测、Ontology 校验及 9 项 Python 单测和空白检查均通过。未执行真实运行中 Loop 任务的数据调用或真实 CLI 端到端验证。
