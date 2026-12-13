# Pi 可视化配置改为模型优先

- 日期：2026-12-13
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-13
- claim_ttl：本轮任务
- handoff_to：无

## 背景

Pi 可视化编辑器目前把同一连接的 provider 默认值和模型覆盖值分成两个可编辑区，模型详情重复展示 Base URL、API 和 API Key。用户希望与 Grok 一样保留公共参数及左侧模型列表、右侧模型配置，不再提供独立 provider 配置区。

## 目标

收敛 Pi 可视化编辑器到公共参数和模型列表/详情结构，并把单个共享凭据和连接参数放入公共参数区，供一个 provider 下多个模型使用；模型 Base URL 可选覆盖公共默认，旧档案与模型引用继续兼容。

## 范围

- 调整 `media/config/assets/config-app-ui.js` 的 Pi 模型详情、列表及新增模型交互。
- 更新 `src/test/config/piConfigPage.test.ts` 覆盖公共 provider 凭据、模型 URL 覆盖、默认回退、旧字段保留和新增模型行为。
- 更新 `.ch/docs/product-specs/FEATURE_INVENTORY.md` 与 Pi 配置本体事实，记录界面结构变化。

## 非目标

- 不更改 Pi Agent 原生 JSON schema、运行时模型引用映射或凭据解析。
- 不迁移或删除既有 provider 配置数据，不触碰 `~/.pi/agent`、会话或其它本地运行数据。
- 不改变 Grok 配置行为。

## 验收标准

- [x] Pi 可视化仅显示公共参数及左侧模型列表、右侧模型详情，不显示独立 provider 配置表单。
- [x] 公共 Base URL 供当前 provider 下多个模型共享；API 类型按模型配置，模型可选填写优先级更高的 Base URL 覆盖。
- [x] API Key 在公共参数配置并由当前 provider 下多个模型共享，Pi 原生请求实测携带该密钥。
- [x] 旧档案、多个 provider、重复模型 ID、默认模型引用及未展示字段维持原配置格式并可编辑保存。
- [x] 新增模型归属当前 provider，使用共享连接和凭据参数，保留已有模型参数复制行为。
- [x] 构建、Pi/Grok 37 项定向测试、Pi 1.10.0 本机请求、Chromium 宽屏/窄屏、Impeccable detector 和 ontology 校验完成。

## 影响面

- 代码目录：`media/config/assets/config-app-ui.js`
- 测试目录：`src/test/config/piConfigPage.test.ts`
- 文档目录：`.ch/docs/product-specs/FEATURE_INVENTORY.md`、`.ch/docs/ontology/`
- 配置与脚本：不变

## 风险与缓解

- 风险：既有档案可能包含多个 provider，公共连接参数需要明确对应当前编辑模型的 provider。
- 缓解：公共参数绑定当前所选模型的 provider，切换模型时更新对应值；无模型时采用已有默认 provider、首个 provider，空档案则按需创建默认 provider。

## 验证计划

- 最小相关验证：Pi 页面、Pi 配置/session/Loop 及 Grok 配置页 37 项定向测试通过。
- 单元自测命令：`npm run build` 后执行 `node --test dist/test/config/piConfigPage.test.js dist/test/config/grokConfigPage.test.js`。
- 扩展验证：`npm run test:page`、Pi 原生多模型共用 provider 凭据和模型 baseUrl 覆盖的临时 Agent 运行验证、配置页 Chromium 宽屏/窄屏交互验证及 Impeccable detector。

## 测试与清单同步

- 单元测试新增/更新：Pi 可视化公共字段、共享凭据、URL 覆盖和新增模型交互回归。
- 单元自测结果：`npm run build` 通过；Pi 配置/profile/launch/session/turn 与 Grok 配置页定向测试 37/37 通过。`npm run test:page` 为 584/585，其中一项未改动 Pi 聊天模型下拉测试仍断言模型选项未到达时下拉启用并含管理项，当前页面实现会等待会话模型选项并禁用，因此该断言与当前行为不符。
- 后续字段调整回归：`npm run build` 通过；`node --test dist/test/config/piConfigPage.test.js dist/test/config/piConfig.test.js dist/test/config/grokConfigPage.test.js dist/test/config/newConfigFromExample.test.js` 35/35 通过；ontology 校验通过且 9/9 ontology 测试通过。Pi 配置页 Chromium smoke 在 1280px 与 320px 下通过，页面错误为空，窄屏无横向溢出；截图与结果保存在本机验证目录。
- 失败处理记录：完整配置页回归的单项失败定位于 `src/test/webview/clipagescriptruntimecoverage.test.ts` 的 Pi 聊天面板下拉可用性旧断言，与本次配置中心文件及交互无关。本次不扩大到聊天面板运行行为。Ontology 校验和 9 项 ontology 测试通过。
- 功能清单：已更新 PI-14 配置页字段与共享参数行为。
- 相关文档同步：已更新 `plugin.config_profile` 的 provider 共享凭据、公共 Base URL/API、模型 URL 覆盖及旧多 provider 编辑规则。

## 任务列表

- [x] 核对 Pi 配置事实来源、既有实现和前序配置页计划。
- [x] 将 Agent 目录、共享 API Key 与公共 Base URL 归入公共参数；模型详情承载 API 类型和 Base URL 覆盖，隐藏默认模型、默认 thinking、provider ID 和模型名称入口。
- [x] 验证公共凭据实际请求、URL 覆盖、响应式布局并同步产品清单与 ontology。

## 决策记录

- 2026-12-13：按用户确认采用单个 provider 共享凭据与多个模型的 Pi 原生结构；API Key、API、Base URL 位于公共参数，模型仅可选覆盖 Base URL。
- 2026-12-13：headless Chromium 核对 1280px 与 320px；本机 Pi 1.10.0 使用隔离 Agent 目录和本地 HTTP 替身实际发送请求，`Authorization: Bearer fixture-shared-key` 到达服务端。
- 2026-12-13：按后续确认移除公共默认模型/默认 thinking、模型名称和可视 provider ID 表单；API 类型移到模型详情，新建模型及快捷导入将所选 API 写入 `models[].api`，未设置时沿用 provider 默认值。既有 JSON 字段继续保留。

## 当前结论

CodeGraph、Pi 配置页测试、Pi 1.10.0 原生 `models.schema.json` 和产品清单确认现有 UI 重复显示 provider 与 model 连接字段，并把 `apiKey` 提供为不受原生模型 schema 支持的模型字段。实现将保留 provider 层凭据及源码编辑路径，不迁移数据。
