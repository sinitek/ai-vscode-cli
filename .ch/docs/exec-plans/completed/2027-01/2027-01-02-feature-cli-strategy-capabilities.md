# CLI 功能策略与能力结果

- 日期：2027-01-02
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex 与子任务
- owner：classic-loop-cli-strategy
- claimed_at：2027-01-02
- claim_ttl：本轮任务完成
- handoff_to：主任务

## 背景

插件接入 Codex、Claude、OpenCode、Grok、DSH、Kimi Code、ZCode 和 Pi。现有执行参数、生命周期、提示词运行时、配置、委派和压缩已按不同粒度拆成策略，但各域的能力矩阵与不支持表达不一致，部分路径依赖 CLI 分支或隐式的 undefined / no-op。用户希望共用核心流程，各 CLI 只替换原生 API 适配，并能清楚判断特定功能不受某 CLI 支持。

## 目标

在维持现有 CLI 原生行为和业务边界的前提下，核对当前策略化范围，补齐核心流程外的 CLI 分支，建立可判别的 supported / unsupported 能力结果，覆盖主要执行功能并通过相关回归。

## 范围

- CLI prompt 参数和 execution mode 策略。
- 交互生命周期与 interactive turn 策略。
- one-shot / parallel / interactive prompt 运行时的共享执行和不支持路径。
- CLI runtime config、模型选择、任务摘要、上下文压缩策略。
- Vibe delegation 与 Loop+ review 的 CLI 专属能力门禁。
- 对应单元测试，必要时更新运行时架构/CLI 支持矩阵和功能清单。

## 非目标

- 重写各 CLI 原生协议、统一到同一种 CLI 命令或扩大第三方 CLI 能力。
- 对未支持的原生 API 做模拟执行或自动降级到语义不同的功能。
- 运行真实模型付费调用、发布扩展或修改 CLI/运行时依赖版本。

## 验收标准

- [x] 核心执行路径使用同构流程或策略端口承载 CLI 差异，避免新增重复主流程。
- [x] 已检查的 feature/CLI 组合能返回明确支持状态；unsupported 包含 CLI、功能和原因，并在执行前被调用方处理。
- [x] 不改变已有支持 CLI 的参数、会话、权限、错误和降级语义。
- [x] 覆盖关键 unsupported、supported 和边界行为的回归测试通过。
- [x] `npm run build` 通过，相关文档和功能清单按实际外部行为变化同步。

## 影响面

- 代码目录：`src/cli/`、`src/interactive/`、`src/config/`、`src/contextCompaction/`、`src/extensionHost/`
- 文档目录：`.ch/docs/references/`、`.ch/docs/design-docs/`、`.ch/docs/product-specs/`
- 配置与脚本：无。

## 风险与缓解

- 风险：跨 CLI 的“支持”依赖原生版本、模型公告、配置内容或运行时宿主，静态矩阵可能误示普遍支持。
- 缓解：区分静态 CLI 能力与动态原生广告，运行时动态能力继续以当前快照/协议结果为准。
- 风险：并行修改共享类型和 dist 构建造成临时类型失败或测试相互污染。
- 缓解：共享能力结果集中在 `src/cli/types.ts`；源码稳定后单一构建执行者顺序完成构建及定向测试。

## 验证计划

- 最小相关验证：各子范围报告的定向单测。
- 单元自测命令：`npm run build`；对修改的测试编译产物执行相应 `node --test`。
- 扩展验证：仅在静态测试不能覆盖接口/端到端契约缺口时追加。

## 测试与清单同步

- 单元测试新增/更新：执行模式、CLI 参数、生命周期、交互 turn、提示词运行时、配置策略、模型选择、压缩、Vibe 和 review capability 测试。
- 单元自测结果：`npm run build` 通过；15 个策略相关测试文件共 287/287 通过，0 失败；`git diff --check` 通过。独立 Ontology 校验通过，Ontology 单测 9/9 通过。
- 失败处理记录：并行修改期间曾观察到暂态构建失败；源码稳定后构建通过，整合报告没有发现需要修复的实现、断言、夹具或环境问题。
- 功能清单：已更新 `.ch/docs/product-specs/FEATURE_INVENTORY.md`，修正全局 Skills CLI 数量并补充 Pi Agent `skills/` 路径；既有 Loop+ 并行验收条目已经涵盖 Codex、Grok、Pi。
- 相关文档同步：已更新 `ARCHITECTURE.md`、`.ch/docs/design-docs/vscode-cli-extension-runtime.md` 和 `.ch/docs/references/cli-runtime-reference.md`。Ontology 契约已更新 `.ch/docs/ontology/domains/cli-plugin-runtime.json`。

## 任务列表

- [x] 核对现有各功能的 CLI 策略边界和能力矩阵。
- [x] 补齐共享 capability result 与各执行功能的 unsupported 处理。
- [x] 整合并修复各并行范围的类型与回归问题。
- [x] 完成构建和相关定向验证。
- [x] 按用户可见变化更新事实来源并归档计划。

## 决策记录

- 2027-01-02：使用 `CliCapabilityResult` 作为 CLI 与 feature 的判别能力结果基础，动态原生选项继续由既有运行时广告读取。

## 当前结论

已为执行模式与参数、提示词运行时、交互回合和生命周期、配置、模型选择与导入、全局 Skills、任务摘要、上下文压缩、Vibe 委派和 Loop+ review 补齐或统一 feature 级能力结果。unsupported 与配置缺失、运行条件不可用、原生能力尚未公告和 unknown 保持可区分。八个 CLI 的支持矩阵、共享核心与平台策略边界、Ontology 能力契约已同步。`npm run build`、15 个定向测试文件 287/287、Ontology 校验及 9 项 Ontology 单测均通过。未运行真实 CLI/provider 调用或图形 Extension Development Host 验证，因为静态能力策略和相关接口回归已有覆盖，且没有要求扩展到真实服务调用。
