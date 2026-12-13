# 配置中心请求命令分发设计

- 日期：2026-11-07
- 状态：已实现并接线；完整构建、领域/集成回归与页面测试通过。
- 配置请求命令路由的类型化执行记录：[行为保持接线重构归档](../exec-plans/completed/2026-11/2026-11-07-refactor-config-request-command-routing.md)。原独立设计文档计划路径 `.ch/docs/exec-plans/completed/2026-11/2026-11-07-docs-config-request-command-routing.md` 已无归档文件；基础计划路径 `.ch/docs/exec-plans/completed/2026-11/2026-11-07-config-request-command-routing.md` 的迁移映射见[测试计划删除审计](../exec-plans/migrations/test-plan-removals/2026-11-11-nov-active.json)，其 `reference_path` 指向该重构归档。审计仅保留状态及历史命令、红灯、结果和限制的概述，不含具体命令或测试计数；本文既有回归记录仍作为历史记录保留，不代表均可从审计恢复。

## 背景与选择

重构前，`src/webview/configPanel.ts` 的 `handleRequest` 通过 switch 分发 `src/webview/configProtocol.ts` 的 24 个动作，同时负责配置服务调用、Skills 交互、导出 IO、模型导入及统一异常应答。`src/test/config/cliPageConfigCoverage.test.ts` 按面板源码中的 `case` 文本检查动作覆盖，测试与实现结构耦合。当前已替换为实例级 typed registry，并以真实生产表的自有键集合和数量检查覆盖。

本次采用局部静态 Command 表与显式依赖注入，目标是隔离可独立测试的请求处理职责，保持现有可观察行为。不建立通用命令框架、基类、DI 容器、动态插件发现或第二套协议。`src/extension.ts` 虽更大，但跨域接线改造风险高；CLI 参数、模型选择、配置运行时和模型导入已有策略，不以文件大小为由重做这些边界。

本文记录当前生产依赖方向、动作边界与行为不变量。2026-11-07 的请求分发重构保持了当时的协议、配置服务和浏览器资产。后续全局 Skills 卡片修复已同步到下方 Skills 模块。

## 领域与事实来源

- ontology 概念：`.ch/docs/ontology/domains/cli-plugin-runtime.json` 中的 `plugin.config_profile`。配置档案是本地配置、全局 Skills 与模型设置的编辑/持久化边界；不是“配置文本推断出来的当前激活身份”。
- 产品承诺：`.ch/docs/product-specs/FEATURE_INVENTORY.md` 中配置中心相关条目；保持激活档案写盘后等待模型刷新、Skills 安装/复制和路径边界等既有语义。
- 分层：`ARCHITECTURE.md`；面板承接 VS Code 宿主交互，配置服务承接业务与持久化，领域命令只编排既有服务。
- 协议和应答：`src/webview/configProtocol.ts`；既有业务实现：`src/config/configService.ts`、`src/config/configPaths.ts`、`src/config/cliGlobalSkills.ts`、`src/config/modelimport.ts`。
- 当前顺序和宿主细节：`src/webview/configPanel.ts`；现有回归入口：`src/test/config/cliPageConfigCoverage.test.ts`、`src/test/config/modelimport.test.ts`。

2026-11-07 按 ontology skill 查询配置档案并核对既有来源。业务概念、权限与状态语义不变；接线后在 `plugin.config_profile.source_refs` 补充本设计、router、两张领域表及生产表回归入口，作为实际实现导航，不增加新业务规则。

## 独立交付接口

两模块均已交付并由面板使用，位于扩展宿主侧而非浏览器端；只接受窄服务与交互端口，不运行时加载配置服务或 VS Code。

### 配置档案模块

- `src/webview/configRequestHandlers/profiles.ts` 导出 `createConfigProfileRequestHandlers(services, host = {})`，返回下表 12 个配置动作处理器。
- `services` 使用既有配置服务类型的窄 `Pick`，只含下表所需的 12 个服务函数；可用类型导入描述既有服务，不得运行时导入 `configService` 单例或 VS Code。平台归一复用既有 `normalizeConfigPlatform`，不复制归一规则。
- `host.onConfigChanged?: () => void | Promise<void>`；`host.getActiveConfigId?: (cli: CliName) => Promise<string | null>`。省略 host 时读写仍工作，缺省 active id 为 `null`。
- 每项 handler 的消息参数为 `Extract<ConfigRequestMessage, { action: 对应动作 }>`，第二参数为既有 `ConfigResponseMessage`，返回 `Promise<void>`。handler 按原顺序写入本次请求 response 的 `data`，不新建应答信封、不吞异常、不重建业务校验；不同请求不共享 response。

| 动作 | 既有服务与参数（按原样传入） | `response.data` | 写 data 后等待通知 |
| --- | --- | --- | --- |
| `getList` | `getConfigList(message.platform)` | 服务结果 | 否 |
| `getOrder` | `getConfigOrder(message.platform)` | 服务结果 | 否 |
| `setOrder` | `setConfigOrder(message.platform, message.order)` | `true` | 是 |
| `getById` | `getConfigById(message.platform, message.id)` | 服务结果 | 否 |
| `save` | `saveConfig(message.config)` | 原 `message.config` | 是 |
| `copy` | `copyConfig(message.payload)` | 服务结果 | 是 |
| `delete` | `deleteConfig(message.platform, message.id)` | `true` | 是 |
| `getCurrent` | `getCurrentConfig(message.platform)`，随后调用归一平台的 host | 展开 current 后追加 `activeConfigId` | 否 |
| `apply` | `applyConfig(message.platform, message.payload)` | 服务结果 | 是 |
| `backup` | `backupConfig(message.platform)` | 服务结果 | 否 |
| `getBackups` | `getBackupList(message.platform)` | 服务结果 | 否 |
| `initDefault` | `initDefaultConfig(message.platform)` | 服务结果，包括可能的 `null` | 是 |

### Skills 模块

- `src/webview/configRequestHandlers/skills.ts` 导出 `createConfigSkillRequestHandlers(services, interaction)`，返回下表 7 个 Skills 动作处理器。
- `services` 为既有服务类型的窄 `Pick`，含下表 7 个函数；不得运行时依赖 `configService` 或 VS Code，不在模块内访问网络/磁盘、不重建 ZIP、平台或路径安全校验。
- 必需交互端口固定为 `pickLocalSkillZip(): Promise<string | null>` 与 `pickSkillPlatforms(): Promise<string[] | null>`，不传 VS Code 对象。服务签名直接复用既有类型，不在此重定义载荷。
- handler 的两个参数、返回类型、原地写 data 和异常传播约定与配置档案模块相同。

| 动作 | 既有服务与参数 | `response.data` |
| --- | --- | --- |
| `getCliSkillsList` | `getCliSkillsList(message.platform)` | 服务结果 |
| `openCliSkillsDirectory` | `openCliSkillsDirectory(message.platform)` | 服务结果 |
| `deleteCliSkill` | `deleteCliSkill(message.platform, message.name)` | 服务结果 |
| `copyCliSkill` | `copyCliSkill(message.platform, message.name, message.targetPlatform)` | 服务结果 |
| `searchLobehubSkills` | `searchLobehubSkills(message.payload)` | 服务结果 |
| `installLobehubSkill` | `installLobehubSkill(message.payload)` | 服务结果 |
| `pickAndInstallLocalSkillZip` | 先选 ZIP，再选平台；`installLocalSkillZipFromPath({ platforms }, zipPath)` | 取消为 `null`，否则服务结果 |

ZIP 第一级取消时不得调用平台选择器；第二级返回 `null` 或空数组都视为取消，两级取消均不得安装。选择器拒绝或安装失败应原样向外抛出。宿主适配器保留原 ZIP 文件筛选、单文件限制及标题和提示。

`src/config/cliGlobalSkills.ts` 导出的 `CLI_GLOBAL_SKILL_PLATFORMS` 是全局 Skills 的平台来源。原生 ZIP 选择器按 Claude、Codex、OpenCode、Grok、DSH、Kimi Code、ZCode 排列。`src/webview/configView.ts` 从同一集合派生并注入浏览器目标，市场和复制多选沿用 Claude、OpenCode、Grok、Codex、DSH、Kimi Code、ZCode 的顺序，复制时排除来源 CLI。

`media/config/assets/config-app-ui.js` 用注入的目标判断当前卡片是否显示管理入口和加载列表。八张卡片复用同一个弹层和按 CLI 持久化的请求，DSH 和 ZCode 可以查看列表、打开目录、复制和删除。切换档案会关闭旧弹层并使旧列表及操作响应的界面回写失效，旧删除确认也随之失效。安装完成事件只刷新当前卡片对应且出现在安装目标中的 CLI。

`scripts/config_webview_bridge_smoke.cjs` 的 `checkSkillsCards` 在两种窗口宽度覆盖入口、列表、迟到响应、打开目录、复制、删除和 ZIP 刷新。命令参数见本文的浏览器复验说明，修复与证据见[全局 Skills 卡片修复归档](../exec-plans/completed/2026-12/2026-12-10-bugfix-config-card-skills-capabilities.md)。

## 生产面板与路由

`src/webview/configPanel.ts` 构造函数将两张领域表与五项宿主命令组合为私有 `requestHandlers: ConfigRequestHandlers`，每个面板实例只构造一次。真实服务 namespace、通知/active id host 与 VS Code 选择器以端口注入；服务和回调在调用时读取，不提前解构、不缓存结果。每次 `handleRequest` 新建独立 response，可并发执行，不全局排队。

```text
Webview bridge → ConfigManagerPanel.handleRequest（创建应答、catch、发送）
              → routeConfigRequest（安全查找、await、返回是否命中）
              → 实例 requestHandlers
                ├─ profiles / skills → 注入的 configService 方法
                └─ 五项宿主命令 → 设置读取 / 模型导入入口 / 导出 IO
```

`src/webview/configRequestRouter.ts` 的 `ConfigRequestHandlers` 将 `ConfigAction` 映射为对应 `Extract` 请求与既有 response，允许同步或异步 handler。联合索引的受限断言只存在于分发边界；生产表不使用 `any`。router 先检查 action 为字符串，再检查自有键，不对 action 对象做字符串强制转换，错误原样交给面板。

完整 registry 为 12 个配置动作 + 7 个 Skills 动作 + 以下 5 个宿主动作，正好覆盖 `CONFIG_ACTIONS` 的 24 键：

| 宿主动作 | 保持的处理边界 |
| --- | --- |
| `exportConfigs` | 既有文件名处理与文件系统写入；成功响应向调用方返回 `path`、`fileName`、`downloadsDir`；成功导出不发出携带本地路径的 `config-export` 日志 |
| `getCliEnabled` | 请求时读取 `readToolSettings()`，按既有方式归一，缺省 `{}` |
| `getModelImportProviders` | 原样传 `message.payload`，使用既有同步服务结果 |
| `discoverImportModels` | 原样传 `message.payload`，等待既有服务 |
| `applyModelImport` | 原样传 `message.payload`，等待既有服务 |

registry 的类型按 `ConfigAction` 映射到各自消息的 `Extract` handler，构造处做编译期穷尽检查；新增/删除协议动作而不更新生产表应不能编译。运行时必须做自有键检查（或等价的无原型安全查找），未知动作、`toString`、`constructor`、`__proto__` 等继承键不得执行。静态类型不能替代这条运行时保护，也不扩展成新一套入参业务验证。

面板继续唯一负责 response 初始化、统一 catch、apply 专用错误提示，以及“当前 panel 存在才 postMessage”的发送行为。router 只选择并等待 handler，不接管服务、UI 或持久化。

## 行为不变量

1. **协议与异常**：保留 `config:request` / `config:response`、原 `requestId`、初始 `success: true`、可选 data/error 结构；服务参数、返回 data、`buildErrorDetail(error)` 的异常详情保持。未知动作仍返回 `success: false` 与 `t("config.unknownRequest")`，不执行任何命令。
2. **写操作顺序**：仅 `setOrder`、`save`、`copy`、`delete`、`apply`、`initDefault` 六种动作执行“await 服务成功 → 写 data → await 可选 onConfigChanged”。服务失败不写成功 data、不通知；通知失败交给统一 catch，已写 data 必须保留，不回滚、不删除，不能提前返回成功。`backup` 不新增通知。
3. **激活身份**：`getCurrentConfig` 先收原 platform；之后仅 host 收 `normalizeConfigPlatform(message.platform)`，将 host 结果或缺省 `null` 追加为 `activeConfigId`，覆盖 current 同名字段。不得从配置文本、文件路径或缓存猜测，也不得把归一后的值提前替换所有服务参数。
4. **Skills 取消与错误**：ZIP 两级选择顺序不变；取消写 `null` 且无安装；成功安装的参数顺序、平台数组与返回结果不变。错误只由既有异常边界处理。
5. **apply 提示**：任何 `apply` 异常（包括通知失败）仍由外层设置失败应答，并 `void showErrorWithActions(t("config.applyFailedTitle"), error, { detailTitle: t("config.applyFailedTitle") })`；其他动作不新增该专用提示。
6. **导出 IO**：保留现有 payload/content 类型检查，不额外禁止空字符串；文件名先 `path.basename` 再用既有规则替换非法字符，缺省时间戳文件名及大小写敏感的 `.json` 后缀处理不变。递归创建 Downloads 失败才回退 home；UTF-8 写入失败不新增回退或重试；成功后 data 仍为 `{ path, fileName, downloadsDir }`，并向调用方返回这三项。导出成功不发出携带本地路径的 `config-export` 日志。
7. **范围隔离**：不改 HTML、CSS、主题、文案、布局、交互、网络策略、路径安全、配置服务校验与持久化契约；不新增重复 IO，不引入用户可见能力或发布动作。

## 验证契约与交接

- 配置模块独立测试：覆盖全部 12 键、服务参数/结果、六种写操作时序、服务失败不通知、通知失败保留 data、可选 host、归一平台 active id 及 host 异常；不依赖真实用户配置或 VS Code。
- Skills 模块独立测试：覆盖全部 7 键、参数/结果、ZIP 两级取消与空平台、选择器/服务异常、正常安装调用顺序；不得访问真实网络或安装目录。
- 集成测试：执行真实生产 registry，与 `CONFIG_ACTIONS` 比较自有键集合和数量，替代要求面板 `case` 文本的正则断言；仍保留 Webview bridge/协议一致性断言。测试不能只比较另造的一份动作清单。
- 集成回归：24 动作分发、requestId/data/error、未知/原型键、apply 专用提示、导出清理/后缀/目录创建失败回退/UTF-8 写入/日志、panel 缺失、通知等待和 CLI enabled 动态读取。编译检查穷尽性和消息类型关联，不以运行时键数代替类型检查。
- 接线后实际串行执行 `npm run build`、六文件相关回归（213/213）与 `npm run test:page`（含再次 build，433/433）；具体命令、日志和未运行项见执行计划。不使用接线前基线替代验收；未运行发布脚本或浏览器 smoke，本次没有 UI 改动。

## 配置档案复制：Facade 与纯策略（2026-11-08）

复制规则在 `src/config/configCopy.ts` 内使用模块级 `Record<CurrentConfigPlatform, ConfigCopyStrategy>` 覆盖七种目标格式，构造函数按目标命名，不引入基类、插件发现或每次调用创建的注册表。请求协议和 UI 均不改变：配置页仍只复制当前 CLI，服务仍保留 Claude/Codex/Grok 之间历史跨平台路径，不能以 UI 当前限制删除服务兼容行为。

依赖方向与责任边界：

```text
profiles.ts 的 copy handler
  → configService.copyConfig（Facade：读取源、检查限制、名称、ID/时间、保存编排）
    → configCopy（纯策略：命名/限制/构造；显式 metadata，无 I/O）
    → saveConfig（原有校验/归一/锁/原子写/权限/激活配置处理）
  → 写 response.data，再 await 可选 onConfigChanged
```

- handler 仍原样传递 payload，不新增 UI 重名拒绝规则到服务，不改变通知和异常边界。
- facade 严格依次归一源/目标平台、读取源并先报既有 notFound、检查跨平台限制、读取目标名称、确定名称、生成时间/ID、构造、`await saveConfig`、返回原构造对象，不重新读取保存对象。时间仍先捕获，再由既有 generateId 生成 ID。legacy gemini 仅经既有 normalizeConfigPlatform。
- `createConfigCopyName` 保留“原名_副本”、冲突递增 2/3 及编号空隙行为。显式名称由 facade trim 后使用，空白/缺省才生成；显式重名仍由原有服务路径处理，不新增拒绝。
- `assertConfigCopyAllowed` 按 OpenCode、DSH、Kimi Code、ZCode 顺序执行原限制与原错误文案，这四者仅同平台复制；涉及多个限制时错误优先级不变。构造函数不重复检查，避免将检查推迟到名称读取/metadata 生成之后。
- `buildConfigCopy(source, targetPlatform, metadata)` 只消费传入的 id/name/createdAt/updatedAt，不生成随机数或读取时钟，不导入 configService、VS Code，不执行文件或网络操作。复用 canonical 内容、既有 JSON/JSONC 解析器和 Kimi/ZCode 纯范例构造；格式默认分支保留但 facade 仍拒绝不允许的路径。
- 字段集合及数组语义不变：Codex/Grok/DSH/Kimi/ZCode 使用 `configContent ?? content`，空字符串优先；Claude 同平台保留 content/mcpContent，跨平台沿用原 MCP 提取/空对象回退；Codex authContent 默认 `{}`。同平台 Skills 复制数组、保留元素引用；OpenCode 历史跨来源辅助分支仍逐元素复制 Claude/Codex Skills，不把这种内部构造兼容变成服务支持路径。DSH/Kimi/ZCode 不携带其他 CLI 凭据或 Skills。
- OpenCode 仍按 JSONC 读取 content，仅在 mcpServers 是对象且 mcp 不是对象时转换，再两空格格式化并加末尾换行；旧 Codex 行式 TOML MCP 提取器保持原容错与解析局限，不趁机扩展。构造不会修改源对象。
- saveConfig 未更改：策略不能绕过原格式校验、归一、原子写、权限、SharedRuntimeConfig 锁和激活配置应用。

原实现自测（round 2）：隔离 HOME/USERPROFILE/缓存并清除继承的 CLI 路径覆盖后，标准 build 通过，新增纯策略测试 22/22（其中逐项检查 49 组平台限制），既有 configService、opencodeConfigService、configprofilenormalization、configProfileRequestHandlers 回归 186/186。纯策略测试还禁止文件/网络/子进程操作、时钟与随机数，检查固定 metadata、精确字段、空值、源不变和 Skills 引用语义；当时未执行另一任务的公开 API/真实临时文件独立验收。

主审修复前合并验证：标准 build 及包含 configCopyCompatibility 的六文件测试 333/333 通过，日志在 `/tmp/sinitek-copy-main-review.yyBDvc/build.log`、`tests.tap`。这些功能证据未发现回归，但主审另行确认 configService 仍遗留无调用的 readJsonObjectText，以及仅为它保留的 parseJsonObjectText/JsonObjectParseMode 和不再使用的 ConfigPathPlatform 导入，属于抽取遗漏与可维护性问题。

收尾修复后复验（round 3）：只删除服务中的该私有死函数及三个无用导入，保留仍使用的 isPlainObject 和 configCopy 内正在使用的辅助函数，不重新抽象工具或更改容错规则。在本轮宿主 cwd、新建隔离 HOME/缓存且清除继承 CLI 路径覆盖的环境，串行执行标准 build → configcopy、configCopyCompatibility、configService、opencodeConfigService、configprofilenormalization、configProfileRequestHandlers 六文件测试，修复后再次 333/333 通过，0 失败/跳过/取消；日志在 `/tmp/sinitek-copy-cleanup.XxnEhh/build.log`、`tests.tap`。TypeScript AST 核查服务中四个遗留标识符均已消失，isPlainObject 的 14 处标识符出现保留；SHA-256 核对确认策略模块及六个测试源码未改。相关空白与 ontology validate 通过。这是本次修复复验，不宣称主任务最终验收完成；没有改公开 API、策略、保存机制或 UI。

配置复制策略重构与关联设计文档交付的可查归档见[重构计划](../exec-plans/completed/2026-11/2026-11-08-refactor-config-profile-copy-strategies.md)。原独立文档计划路径 `.ch/docs/exec-plans/completed/2026-11/2026-11-08-docs-config-profile-copy-strategies.md` 已无归档文件；基础计划路径 `.ch/docs/exec-plans/completed/2026-11/2026-11-08-config-profile-copy-strategies.md` 的迁移映射见[测试计划删除审计](../exec-plans/migrations/test-plan-removals/2026-11-11-nov-active.json)，其 `reference_path` 指向该重构归档；审计保留 build、两组测试命令片段与 333/333 结果摘要，不等同于完整测试计划。本文既有隔离环境、测试计数、失败分类、死代码收尾、日志及未验证边界仍作为原正文历史记录保留，不代表均可从审计完整恢复。本次没有用户可见变化，FEATURE_INVENTORY 无需修改；ontology 概念/关系/权限/状态/输入输出/场景不变，既有 configService 与本设计的事实来源路径仍有效，无需语义更新。浏览器验证不适用，不改布局、主题或交互。

## 浏览器桥：类型化 Adapter（2026-12-08）

`src/webview/configWebviewBridge.ts#createConfigWebviewBridge` 承接浏览器的 26 个请求适配、实例级 pending map、requestId 应答关联和旧字段映射。`configView.ts` 将该工厂编译函数的 `toString()` 放入既有 nonce script，并传入 `postMessage`、requestId 工厂、下载路径和本地化失败文案；只导入 type 的桥模块不依赖 VS Code、文件、浏览器全局或 CommonJS 运行时闭包。单测同时执行工厂和脱离模块的序列化函数，生成 HTML 的 VM/Chromium 检查实际安装路径。

请求函数直接接收 `ConfigRequestPayload` 判别联合；每个 API 包装器的参数类型从对应 `Extract` 推导，静态 `satisfies` 映射检查动作方法完整性，ZIP 方法沿用 `installLocalSkillZip` → `pickAndInstallLocalSkillZip` 别名。没有新增请求协议或响应 schema，`data` 仍是 `unknown`。新增动作时同步此 Adapter 的方法；正常 build 检查遗漏方法和错误 payload，类型负例使用 `@ts-expect-error` 验证边界没有退化。

兼容行为：

- `window.electronAPI.config` 和 `window.sinitekConfigBridge` 的方法、参数、Promise 和下载路径不变。ready 原样调用 transport；openPath/openExternal/close 保留同步异常吞掉的 best effort 行为。
- 请求开始先分配 ID、登记 pending，再发送。ID 工厂同步错误仍同步抛出，postMessage 同步错误仍拒绝该 Promise；不新增重试、超时或取消。实例间 pending 隔离，响应只按 requestId 查找并先移除再 resolve/reject，乱序、未知和重复响应不串请求；失败没有 error 时沿用中文回退。
- OpenCode 读侧优先 `openCodeSkills ?? geminiSkills ?? []`；save 写侧优先旧 `geminiSkills ?? openCodeSkills ?? []` 并移除旧字段；apply 仅在 payload 自有旧字段存在时转换，值为 nullish 时用空数组。保留非 OpenCode、空值、未知字段和不修改输入对象的行为。
- active identity 同步继续使用原始请求返回值，避免读侧映射影响既有识别；导航、ready 时机、资源加载、模态/窗口宿主和刷新后应答仍在原有层处理。

`configWebviewBridge.test.ts` 逐动作验证真实工厂及序列化版本发出的完整请求，并覆盖乱序/重复/失败、旧字段双向优先级、边界和控制消息。`cliPageConfigCoverage.test.ts` 不再以模板内部 requestConfig 调用文本判断协议覆盖，而是执行生成 HTML、读取实际全局方法并发送真实调用；原有宿主 registry、active identity、导航和窗口回退用例继续运行。

浏览器复验入口为 `scripts/config_webview_bridge_smoke.cjs`：标准 build 后以 `PLAYWRIGHT_MODULE` 指向现有 Playwright、可选 `CHROMIUM_PATH` 指向本机 Chromium，`CONFIG_BRIDGE_BUILD_DIR` 可指定编译目录，`CONFIG_BRIDGE_EVIDENCE_DIR` 指定证据目录。它模拟 VS Code 与 profile I/O，加载真实生成 HTML 和本地资源，在 1280px 窗口与 320px 原生模态形态下验证请求、失败、乱序、ready/导航、侧栏与关闭行为；严格检查 console/page/network 错误。独立浏览器页通过 Monaco 支持的 worker URL 端口加载真实本地 worker，以避免默认 blob worker 继承合成页面的 nonce-only script CSP；该夹具配置不改产品 CSP，不能证明真实 Extension Development Host 的 worker 行为。

2026-12-08 的桥接重构保持了当时的用户行为、权限和业务契约。合并构建与全量回归记录见[桥接重构归档](../exec-plans/completed/2026-12/2026-12-08-refactor-config-webview-bridge.md)。`plugin.config_profile` 收录桥与测试的来源路径。

## 如何增加动作

1. 在既有 `configProtocol.ts` 的请求联合与 `CONFIG_ACTIONS` 增加动作，不创建另一张业务动作白名单。
2. 按职责在 profiles/skills 增加窄服务与对应 `Extract` handler，或在面板补充确属宿主的命令；保持错误交给面板、响应不跨请求共享。
3. 构建检查生产 registry 完整性；缺少动作、错误请求字段或不匹配的 handler 签名应报类型错误。
4. 增加内存领域测试和必要面板行为回归。真实 registry 自有键与 `CONFIG_ACTIONS` 的集合/数量断言会发现漏接或多接；bridge 一致性断言继续保留。
5. 串行执行 build、相关测试和按风险选择的页面测试，更新本设计及必要事实来源。

可验证收益：两领域模块可脱离 VS Code、真实文件和网络独立测试；router 可单测异步等待、错误传播、原型键和无强制转换；面板测试直接验证生产表而不依赖 switch 文本。无需增加框架或重复业务规则即可定位分发、领域编排和宿主边界的回归。

## 文档治理与回滚

此次是纯内部行为保持重构，未改变功能、权限、流程或用户承诺，因此 `FEATURE_INVENTORY.md` 无需修改。配置档案概念、关系与业务规则不变；`ARCHITECTURE.md` 增加简短导航，ontology 仅补实际来源路径，不改变语义。

回滚仅撤回本次命令抽取/接线与相应结构断言迁移，恢复原 switch 入口；不迁移数据、不回滚用户文件、不改协议。不覆盖其他并行任务修改，不写热区记忆或 `ROLLING_SUMMARY.md`；执行计划在全部验收和文档校验通过后归档。

Pi 的 `readPiAgentConfig` 与 `checkPiMcpStatus` 复用配置请求桥。状态请求仅返回原生服务名和枚举，技能管理请求可携带已保存的 Pi 档案 ID。
