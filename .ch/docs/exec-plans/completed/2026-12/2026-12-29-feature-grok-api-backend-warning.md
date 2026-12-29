# Grok 配置协议保存警告

- 日期：2026-12-29
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-29
- claim_ttl：本轮任务
- handoff_to：无

## 背景

Grok CLI 的 Responses 流可能返回当前解析器不支持的 `response.audio.done` 事件。携宁 CLI 配置页面允许任意模型继续使用 `api_backend = "responses"`，导致非 Grok 模型配置保存后在运行时中断。

## 目标

在携宁 CLI 配置页面保存 Grok 配置时，若模型名不包含 `grok` 且协议为 `responses`，先警告用户。用户确认后自动改为 `chat_completions` 并保存，用户选择仍使用 `responses` 时保留原配置。

## 范围

- Grok 配置页面的保存前校验、确认交互和配置写回。
- 模型名称大小写不敏感的 `grok` 子串匹配。
- 相关前端、配置处理逻辑和回归测试。
- 功能清单及执行计划验证记录。

## 非目标

- 不改动 Grok CLI 本身或上游流事件解析器。
- 不自动迁移已有磁盘配置，只有本次保存触发提示。
- 不改变其它 CLI 配置页面的保存行为。

## 验收标准

- [x] 模型名包含 `grok` 时允许 `responses` 保存且不弹警告。
- [x] 非 Grok 模型使用 `responses` 时出现中文警告。
- [x] 用户确认后只将相关模型改为 `chat_completions` 并保存。
- [x] 用户选择仍使用 `responses` 时原样保存。
- [x] 其它后端值、模型和配置字段不被意外改写。
- [x] 相关单测和 `npm run build` 通过。

## 影响面

- 代码目录：配置 Webview、配置请求处理器、配置服务和测试。
- 文档目录：`.ch/docs/product-specs/FEATURE_INVENTORY.md`，本计划。
- 配置与脚本：无运行时数据库或发布脚本变更。

## 风险与缓解

- 风险：源码模式与可视化模式的配置字段可能不同步。
- 缓解：复用现有保存入口，覆盖完整配置内容字段并增加回归测试。
- 风险：确认弹窗关闭或取消后的行为不明确。
- 缓解：默认保持原配置，只有明确确认才改写。

## 验证计划

- 最小相关验证：配置保存相关单元测试。
- 单元自测命令：`npm run build`，然后运行新增/相关 `dist/test/**/*.test.js`。
- 扩展验证：检查配置页面调用链和功能清单同步。

## 测试与清单同步

- 单元测试新增/更新：覆盖 Grok 匹配、非 Grok 警告、自动转换、保持 Responses、边界字段。
- 单元自测结果：`npm run build` 通过；`node --test dist/test/config/grokConfigPage.test.js dist/test/config/grokConfigMapping.test.js dist/test/config/cliPageConfigCoverage.test.js` 通过，80/80。
- 失败处理记录：定向配置测试 80/80 通过。完整配置测试集首次为 992/993，唯一失败是 `kimiCodeConfig.test.js` 因仓库缺少该用例使用的 `.tmp` 父目录而报 `ENOENT`，属于测试环境前置条件；补齐目录后该文件 23/23 通过，目录已清理。`git diff --check` 与 `npm run validate:whitespace` 通过。
- 功能清单：已同步 `.ch/docs/product-specs/FEATURE_INVENTORY.md`。
- 相关文档同步：已同步 `.ch/docs/ontology/domains/cli-plugin-runtime.json` 和 `.ch/docs/runbooks/grok-model-config.md`，ontology `--validate` 通过。

## 任务列表

- [x] 定位 Grok 配置保存前后端调用链与现有确认弹窗机制
- [x] 实现非 Grok 模型 Responses 协议的保存警告与确认改写
- [x] 补充回归测试并运行最小构建与配置测试
- [x] 复核功能清单与 ontology 是否需要同步更新

## 决策记录

- 2026-12-29：匹配模型名时按大小写不敏感的 `grok` 子串判断。
- 2026-12-29：警告仅作用于 Grok 配置保存页面，不改变其它 CLI 配置页。

## 当前结论

已确认上游根因是 Responses 流事件兼容性问题。配置页保存入口现在会在写回前检查模型名称和 `api_backend`，按用户选择保留或转换协议。构建、80 个定向回归测试、差异和空白字符检查均通过，计划已完成并归档。
