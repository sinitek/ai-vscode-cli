# CLI 配置统一编辑模型与分层可视化

- 日期：2027-01-02
- 类型：refactor
- 关联计划：无
- 状态：draft
- 负责人：Codex / 人类
- owner：
- claimed_at：
- claim_ttl：
- handoff_to：

## 背景

配置中心目前由各 CLI 独立的源码草稿、可视化状态和保存逻辑组成。字段布局与交互不一致，用户难以比较连接凭证、模型归属和默认模型。不同 CLI 的官方配置结构也确有差异，不能把一份原生 JSON 形状强行用于全部 CLI。

本计划把“连接凭证和模型关系”作为可复用核心，以各 CLI 原生配置适配器保留格式、扩展字段和运行行为。凭证按用户定义理解为一组 URL 与 key。一个凭证可关联多个模型。协议类型及其它连接参数随凭证或 CLI 原生扩展字段保存。

DSH 当前插件档案只有一组根级 `baseURL`、`api`、`apiKey` 和 `models[]`，属于 C 类。DSH 官方 patch 支持 `providers` 下多个 provider，每个 provider 有自己的连接凭证与模型，因此目标是把 DSH 插件配置提升为 B 类。已有 DSH 模型必须迁入原 provider 并保持可运行。

## 目标

- 配置中心有一套一致的连接、凭证、模型绑定和默认模型编辑核心。
- CLI 特有字段由 adapter 声明并以内嵌扩展区呈现，原生结构仍由对应 adapter 读取和写回。
- B 类的关键关系可直接编辑，即多组 URL+key 凭证，每组各自关联多个模型。
- DSH 从单凭证多模型提升为多凭证多模型，保留旧档案与模型选择兼容。
- 运行时、模型导入、模型选择和配置保存使用同一稳定的连接与模型身份。

## 范围

### 能力分类与适配边界

以已核对的官方配置能力为基线，分类描述数据关系，不要求所有 CLI 采用同一原生文件形状。

| 分类 | 配置关系 | CLI / 本计划处理方式 |
| --- | --- | --- |
| A | Claude 使用专用环境变量、模型槽位等结构 | 保留 Claude adapter，复用公共表单容器与校验/状态交互；专用槽位由扩展字段呈现 |
| B | 多组凭证，每组凭证关联多个模型 | OpenCode、DSH、Kimi Code、ZCode、Pi。采用公共连接列表与分组模型列表，各 adapter 映射到自己的原生结构 |
| C | 一组凭证共享多个模型 | DSH 当前插件档案形状，作为迁移来源；迁移目标为 B |
| D | 凭证字段位于各模型配置项，可按模型分别设置 | Grok。公共视图允许识别或重复使用相同 URL+key 连接，保存时仍按模型级原生字段写回，并保留每模型覆盖值 |
| E | 可配置多个 provider，但运行配置选择一个 provider 与模型 | Codex。公共连接/模型组件按其选定 provider 的能力工作，继续使用 Codex 原生 provider 选择语义 |

B 类还需按 CLI 细分 native provider ID、协议字段、凭证来源、模型别名、默认模型表达方式及导入能力。B 类只共享“一个连接关联多个模型”这一关系，不共用 CLI 原生序列化规则。

### 规范化编辑模型

建立面向配置中心的规范化草稿和 adapter 契约，初步形状如下，字段名以实施阶段源码契约为准。

```ts
type ConnectionRef = { connectionId: string };
type ModelRef = { connectionId: string; modelId: string };

type NormalizedConnection = {
  id: string;
  name?: string;
  baseUrl: string;
  apiKey?: string;
  protocol?: string;
  nativeProviderId?: string;
  extensions?: Record<string, unknown>;
};

type NormalizedModel = {
  id: string;
  connectionId: string;
  displayName?: string;
  extensions?: Record<string, unknown>;
};
```

- `ModelRef` 必须由 `{connectionId, modelId}` 结构化表达。不能拼接字符串后再用 `/` 或其它分隔符拆开，因为模型 ID 本身可能包含 `/`，且不同 provider 可配置同名模型。
- `connectionId` 是插件内稳定标识，adapter 可以将它映射成原生 provider ID。不能只凭 URL 或模型名推导身份。
- URL+key 是凭证身份核心。API 协议、请求参数和 provider ID 由 adapter 明确声明，不用 URL 文本承载这些含义。
- API key 在编辑草稿中按密码字段处理。错误信息、日志、诊断事件和普通展示字段不包含 key。清空与保留现有 key 必须有明确操作语义。
- 原生模型字段、CLI 扩展字段和暂未建模字段由 adapter 保留并往返序列化，不因切换可视化模式而丢失。

### Adapter 与 UI

- 引入 per-CLI adapter capability 描述，声明连接作用域、一个连接可关联的模型数、默认模型身份、凭证来源、模型导入/发现能力及扩展字段。
- adapter 负责读取原生文档、规范化、校验、写回原生格式、保留未知字段和解析运行模型身份。
- UI 公共部分覆盖连接列表、连接详情、按连接分组的模型列表、模型详情、默认模型选择和表单状态。
- 每个控制项由 adapter 元数据决定是否展示、是否只读、何时禁用及如何校验。Claude、Grok、Codex 等特有字段继续由各自 adapter 提供。
- 统一空、加载、错误、禁用、未保存和悬停状态，沿用项目主题语义及现有配置面板基础设施。
- 源码/JSON/TOML 编辑继续保留。源码模式与可视化模式共享同一档案草稿，非法源码不得覆盖最后一份有效可视化状态。

### DSH 从 C 迁移到 B

- 新 DSH 编辑模型包含多条连接，每条连接含独立 URL+key、API 协议和模型集合。adapter 按 DSH 官方 `providers` map 生成 patch。
- 旧根级 `baseURL`、`api`、`apiKey`、`apiKeyEnv` 与 `models[]` 读取时映射为 ID `sinitek-custom` 的连接。所有旧模型绑定该连接，模型 ID 原样保留。
- 旧 `acpModel` 在不拆解模型 ID 的前提下映射为 `{connectionId: "sinitek-custom", modelId: acpModel}`。新默认值以 `ModelRef` 保存，运行时再转为 DSH 要求的 provider/model wire tuple。
- 先兼容读取旧 schema，再在用户保存时写入新版 schema。旧文件首次打开不自动改写；未知字段按现有已验证规则保留或拒绝，不静默丢弃。
- 每个连接映射到唯一、稳定的 DSH `apiKeyEnv`。旧 `SINITEK_DSH_API_KEY` 映射继续有效。密钥值仅注入当前 DSH 子进程环境，不进入生成的 patch、命令参数、日志或诊断输出。
- 同一 provider 下重名模型按原生规则校验；不同 provider 可使用同一模型 ID。错误 provider/model 组合必须明确失败，不能静默回退到默认模型。

### 主要影响面

- 规范化与 adapter：`src/config/modelimporttypes.ts`、`src/config/modelimportplatformstrategies.ts`、`src/config/configprofilenormalization.ts`、`src/config/configService.ts`、`src/config/configuredModelRepository.ts`
- DSH 档案与运行模型：`src/cli/dshProfileDocument.ts`、`src/cli/dshConfigModels.ts`、`src/config/dshConfig.ts`、`src/extensionHost/modelSettings.ts`、`src/extensionHost/cliModelSelectionStrategies.ts`
- 配置面板：`media/config/assets/config-app-ui.js`、`media/config/assets/config-app-store.js`、`src/webview/configProtocol.ts`、`src/webview/configPanel.ts` 及对应 request handler
- 测试：DSH 档案/配置页/模型路由测试、model import、configured model repository、配置页覆盖和 Webview bridge 测试
- 文档：`.ch/docs/references/dsh-custom-provider-contract.md`、`.ch/docs/design-docs/vscode-cli-extension-runtime.md`、`.ch/docs/product-specs/FEATURE_INVENTORY.md` 及相关运行契约
- Ontology：更新 CLI 配置档案与 provider/model 绑定关系，并核验 source refs

## 非目标

- 不把各 CLI 的原生配置文件统一改成相同 JSON/TOML 格式。
- 不更改 CLI 上游协议、请求行为、模型能力声明或 CLI 启动方式。
- 不把 Claude、Codex、Grok 的特有能力压扁成 B 类配置。
- 不在本阶段重做全局配置中心布局、主题系统或非配置功能。
- 不引入新的 key vault、系统级加密存储或秘密同步服务。现有本地存储安全边界需保持并审计。
- 不静默自动覆盖配置；迁移在验证通过且用户保存后落盘。

## 验收标准

- [ ] UI 对 A、B、C、D、E 类能力使用一致的公共连接/模型交互，并清楚呈现各 CLI 的原生扩展字段和差异。
- [ ] B 类可以创建、编辑、删除多条 URL+key 连接，并为每条连接增加、编辑、删除多个模型。
- [ ] 默认模型及运行时选择使用结构化 `ModelRef`，同模型 ID 跨连接不冲突，包含 `/` 的 ID 不被拆分或改写。
- [ ] OpenCode、DSH、Kimi Code、ZCode、Pi 的原生配置可加载、编辑、保存后保持各自官方语义和扩展字段。
- [ ] Grok 的模型级凭证配置往返无损，多个模型可分别配置或复用同一 URL+key。
- [ ] Claude 与 Codex 的特殊配置语义保持，公共 UI 不引入对它们不成立的字段。
- [ ] 旧 DSH 单连接 profile 可打开和保存。原模型与默认模型均绑定至 `sinitek-custom`，连接和模型数据无损。
- [ ] DSH 两个 provider 配置相同模型 ID 时能够分别选择、运行和切换，wire provider/model tuple 正确。
- [ ] DSH 多连接 key 通过唯一环境变量隔离，只传入目标子进程；patch、日志和渲染文本均无 key。
- [ ] JSON/TOML 源码与可视化切换保留有效草稿和未展示原生字段；非法输入不会替换有效状态。
- [ ] 配置页响应式和可访问性状态覆盖默认、悬停、禁用、空、错误、加载与保存中状态。
- [ ] 更新 feature inventory、运行时/DSH 契约文档和 ontology source refs。

## 风险与缓解

- **模型 ID 重复及分隔符歧义**：所有运行时和持久选择改用结构化连接/模型 tuple，边界序列化只在 adapter 内完成。
- **旧 DSH 档案迁移丢字段**：保留 schema v1 读取器，以旧档案 fixture 验证一次规范化和 save round-trip。保存前校验完整 draft。
- **凭证泄漏**：在 adapter 层生成唯一 env 映射，使用结构化日志白名单；测试检查 patch、日志、错误及 UI 输出。
- **原生配置差异导致公共抽象过宽**：capability 仅描述 UI 和关系，不尝试定义统一的原生 schema；扩展字段与读写由 adapter 控制。
- **UI 大组件回归**：分阶段抽取连接与模型控件，保留各 CLI 已有视图状态和源编辑模式，增量添加 UI/bridge 测试。
- **model import 或偏好仓储使用旧字符串键**：先列出全部 `ModelRef` 消费方，再以 adapter 输出转换并按配置档案隔离旧状态；为迁移期旧选择定义可验证回退规则。
- **未保存档案格式被误迁移**：schema 版本只在用户显式保存后升级；备份和激活快照沿用现有原子写入与回滚机制。

## 验证计划

- 最小相关验证：先构建，再运行配置 adapter、DSH profile、模型仓储、导入、模型选择与 Webview bridge 定向测试。
- 单元自测命令：计划实施时依据 `.ch/docs/TESTING.md` 和最终测试文件确认精确命令；最低包含 `npm run build` 与 `npm run test:page`。
- 扩展验证：用 Playwright/Chromium 检查多连接分组编辑、切换连接、同名模型、默认模型、源码/可视化来回切换和窄宽布局；使用本地 DSH ACP fixture 检查多 provider wire 和 key 隔离，不调用真实远程模型。
- 验证配置 round-trip：对 OpenCode、DSH、Kimi Code、ZCode、Pi 和 A/D/E 特殊 adapter 使用脱敏固定 fixture，断言已知、扩展和未知字段按当前契约保留。
- 失败处理：区分实现缺陷、过期断言、fixture 问题和环境失败。失败需先修复对应根因或保留证据，不因测试变绿而弱化密钥/模型绑定断言。
- 当前验证结果：仅完成资料、ontology 与代码影响面核对。没有修改业务代码，也没有执行 build 或单测。

## 测试与清单同步

- 单元测试新增/更新：补 normalized adapter、连接/模型身份、DSH schema migration、凭证注入隔离、未知字段 round-trip、配置页状态和 bridge 测试。
- 单元自测结果：尚未执行，待方案确认和实现。
- 失败处理记录：尚无测试执行。
- 功能清单：需要更新 `.ch/docs/product-specs/FEATURE_INVENTORY.md` 中配置中心和 DSH 配置能力。
- 相关文档同步：需要更新 DSH custom provider contract、CLI runtime reference 或 design doc，并校验 ontology source refs。

## 任务列表

- [completed] 核对配置档案、DSH provider 契约和模型路由影响面
- [completed] 明确统一编辑模型、adapter 边界和 DSH C 到 B 的迁移规则
- [pending] 用户审阅并确认 draft 方案
- [pending] 细化 adapter 契约与 schema 迁移测试设计
- [pending] 实现公共连接/模型编辑核心及分 CLI adapter
- [pending] 完成 DSH 多 provider 迁移与凭证隔离
- [pending] 更新文档、ontology 并执行验证

## 决策记录

- 2027-01-02：DSH 目标由当前插件 C 类升级到 B 类。旧模型统一迁入 `sinitek-custom` 连接。
- 2027-01-02：凭证按 URL+key 组合定义。公共编辑模型按连接关系绑定模型，原生 adapter 负责映射。
- 2027-01-02：模型身份使用结构化连接 ID 与模型 ID，不以模型 ID 内的斜杠推断 provider。
- 2027-01-02：本轮只产出 draft 计划，未授权实施产品代码变更。

## 当前结论

计划处于 draft，范围是跨配置服务、配置面板、模型选择与 DSH runtime 的重构。当前工作树存在与本任务无关的未提交 Loop 改动及另一份 active plan，本文件为本轮唯一新增文件。下一步等待用户审阅本方案。确认后再把状态改为 `in-progress` 并按阶段实施。
