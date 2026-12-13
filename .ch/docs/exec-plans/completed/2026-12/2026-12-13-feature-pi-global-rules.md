# Pi 全局规则保存与生效

- 日期：2026-12-13
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：
- claimed_at：
- claim_ttl：
- handoff_to：

## 背景

全局规则编辑界面没有 Pi 目标，且 Pi 的全局规则目录应随所选档案的 Agent 目录变化。Pi v2 原生配置档案会投影到不可变 Agent 修订目录；仅保存源文件或维持符号链接不能保证已运行/复用会话获得新规则。

## 目标

规则面板可保存 Pi 全局 AGENTS.md；保存目标跟随当前生效档案的 Agent 目录，Pi 新运行时读到最新规则并在内容变化后重建旧 runner。

## 范围

- 增加 Pi 全局规则选项、准确路径显示和宿主读写路径。
- Pi 原生 Agent 修订物化全局规则快照，内容变更创建新修订并使 runner 复用失效。
- 补回归测试及产品、运行时、ontology 文档。

## 非目标

- 不改 Pi 项目级规则路径、Pi 上游实现或其它 CLI 的规则语义。

## 验收标准

- [x] Pi 全局规则保存至所选档案实际 Agent 目录的 AGENTS.md。
- [x] 原生 profile 覆盖档案的运行修订包含最新规则；改规则后不会继续复用旧 runner。
- [x] 面板可加载/保存 Pi 规则且路径准确，非 Pi 目标流程不回归。

## 影响面

- 代码目录：`src/config/`、`src/extension.ts`、`src/extensionHost/`、`src/interactive/`、`src/webview/`
- 文档目录：产品清单、Pi 运行时参考/设计、Ontology
- 配置与脚本：规则 overlay Webview

## 风险与缓解

- profile agentDir 自定义、投影目录不可变；通过统一 profile resolver 定位源 Agent，并将规则作为哈希修订输入的副本纳入运行 Agent。

## 验证计划

- 最小相关验证：Pi Agent、Pi launch/runner、规则 Webview 测试。
- 单元自测命令：`npm run build` 后精确运行编译后的相关 Node tests。
- 扩展验证：ontology validate。

## 测试与清单同步

- 单元测试新增/更新：Pi Agent 修订内容变化及规则 UI/目标路径测试。
- 单元自测结果：`npm run build` 通过；`node --test dist/test/config/piConfig.test.js dist/test/webview/grokRulesFiles.test.js` 通过（16/16）；ontology validate 通过。
- 失败处理记录：Pi 全局规则定向测试均通过。额外运行 `node --test dist/test/webview/clipagescriptruntimecoverage.test.js` 得到 225/226；唯一失败为既有 Pi 会话模型选项断言“模型配置管理入口可在 Pi 会话选项加载前打开”（实际 true、期望 false），与全局规则路径/overlay 无关，未修改该范围外行为。测试中其余预期错误日志均通过。
- 功能清单：需要，用户可见规则目标新增 Pi。
- 相关文档同步：Pi 配置责任与全局规则路径。

## 任务列表

- [x] 核对 Pi 全局上下文发现规则及档案 Agent 目录投影行为
- [x] 接通规则面板、宿主路径与 Pi 修订快照刷新
- [x] 增加回归并更新产品、设计及 ontology
- [x] 构建、定向测试与本体校验

## 决策记录

- 2026-12-13：Pi 官方 Agent 文件 `AGENTS.md` 为用户级全局上下文；规则必须随 profile Agent 目录而非固定写入默认 `~/.pi/agent`。

## 当前结论

已确认原生 Pi 会加载 Agent 目录 `AGENTS.md`；仓库配置档案有隔离修订目录并把非配置资源符号链接。若规则仅通过符号链接透传，修改不会更换修订指纹并导致 runner 重建，需将上下文文件内容纳入修订并物化为副本。
