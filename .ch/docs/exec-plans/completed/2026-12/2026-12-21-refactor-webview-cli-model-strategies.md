# Webview CLI 模型与思考档 Strategy 重构

- 日期：2026-12-21
- 类型：refactor
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-21
- claim_ttl：本轮 Loop 子任务
- handoff_to：主任务汇合验证

## 背景

Webview 的模型能力判断、模型选项描述、思考档选项与归一化分散在 `modelManager.ts` 和 `modelAndPanelState.ts` 的 CLI 条件分支中。新增 CLI 或调整原生能力时需要同步多个运行时字符串函数，测试也需手工抽取函数并拼装依赖。本次以纯 Strategy 注册表收拢规则，DOM controller 保持现有交互和消息发送职责。

## 目标

- 建立带类型的纯 `WebviewCliModelStrategy` 注册表，覆盖能力判断、模型选项描述、思考档选项、归一化和默认值。
- 复用公共默认策略，仅对存在真实差异的 CLI 显式特化。
- 按现有 runtime-source 注入方式接线，保持用户可见行为和消息协议不变。
- 新增可直接导入的纯策略单元测试，并仅调整受内部抽取影响的既有夹具。

## 范围

- `src/webview/viewContentScript/cliModelStrategies.ts`
- `src/webview/viewContentScript/modelManager.ts`
- `src/webview/viewContentScript/modelAndPanelState.ts`
- `src/webview/viewContentScript.ts`
- `src/test/webview/` 中策略测试及受影响夹具
- `src/test/loop/opencodeloopmodewebview.test.ts`：直接抽取已改为 Strategy 委托的能力函数，需同步注入纯运行时。

## 非目标

- 不修改 HTML、布局、主题、简体中文文案、设置存储或 Webview 消息协议。
- 不修改 `src/extensionHost/cliModelSelectionStrategies.ts`，不让 Webview 反向依赖 extension host。
- 不实施消息渲染候选，不重写全部模型 DOM，不引入框架。
- 不触碰 Loop/Loop+ 崩溃恢复或群聊重连在途范围。

## 验收标准

- [x] 纯策略注册表覆盖现有 CLI，并集中承载模型/思考档规则。
- [x] 现有 DOM controller 通过注入策略运行，Claude、OpenCode、Codex、Grok、Kimi、DSH、ZCode、Pi 行为保持。
- [x] 新增带类型的纯策略测试，受影响旧测试完成接线调整。
- [x] 汇合阶段 `npm run build` 与最小相关测试集合通过。

## 影响面

- 代码目录：主聊天 Webview 的模型选择、Loop 角色模型与思考档控件。
- 文档目录：仅本执行计划；稳定用户行为与业务语义不变。
- 配置与脚本：无依赖、构建脚本、设置格式或协议变化。

## 风险与缓解

- 风险：把 OpenCode primary/small、Pi 会话绑定或各 CLI 思考档差异误统一。
- 缓解：策略输入保留必要上下文，OpenCode/Pi 等显式特化；DOM 消息发送与焦点/IME 逻辑不迁移。
- 风险：runtime-source 注入遗漏函数依赖，只有真实生成脚本执行时才暴露。
- 缓解：注入完整纯函数依赖集，增加运行时注入同构测试；汇合阶段执行现有 Webview 集成回归。
- 回滚：改动集中在策略新增文件、两个运行时模块及组合入口，可按文件整体回退，无持久化迁移。

## 验证计划

- 首轮验证：运行 `npm run build`，退出码 0。
- 最小与补充单测：构建后一次运行 13 个编译后测试文件，333 项通过、0 失败、0 取消、0 跳过、0 TODO。
- 真实生成页面：使用 `getWebviewHtml` 生成完整主 Webview HTML，在 macOS Google Chrome headless 页面中注入合成 VS Code API，验证脚本加载和状态消息切换。Codex 显示六档，ZCode 收到 `low/high` 后选择合法回退 `high`，Kimi 收到 ACP `off/low/ultra` 后只显示 `low` 并回退到 `low`。临时页面及 Chrome profile 位于 `~/work/tmp/20261221/webview-cli-model-strategy-smoke/`，验证后已删除。
- 页面验证边界：未启动 Extension Development Host 或真实 CLI；合成状态覆盖页面运行时注入、状态消息及控件选项回退。

## 测试与清单同步

- 单元测试新增/更新：已新增 `src/test/webview/cliModelStrategies.test.ts`，覆盖能力表、三类归一化、动态档位、默认值及 runtime-source 同构；已为内部函数抽取夹具显式注入策略运行时。
- 静态复核结果：逐段对照 `HEAD` 中能力判断、选项、归一化和默认值分支，未发现行为差异；引用核查发现并补齐 `grokmodelselection.test.ts` 中两个独立夹具的遗漏注入。`git diff --check` 通过，Strategy 文件未检出 DOM、VS Code、消息或 extension-host 依赖。
- 单元自测结果：`npm run build` 成功；交接的 13 个编译后测试文件共 333/333 通过。
- 失败处理记录：首次测试发现策略测试把 Kimi Loop 角色能力期望为固定五档，而已有实现及重构前规则都优先使用 ACP 公布的合法档位。归类为测试夹具断言错误，将期望修正为 `['low']` 后重跑整组通过。Chromium 验证过程中两次临时脚本构造未遵循主机消息字段形式，未改产品代码，按既有消息协议修正后完整页面验证通过。
- 功能清单：无需更新 `FEATURE_INVENTORY.md`，本次只调整内部策略归属，不改变用户可见能力、默认行为或验收承诺。
- Ontology：无需更新，不新增/修改业务概念、关系、权限、状态机、输入输出或事实来源路径。
- 相关文档同步：本计划记录内部模块边界；不改变 `ARCHITECTURE.md` 的既有分层。

## 任务列表

- [x] 建立计划并恢复现有行为边界。
- [x] 实现纯 Strategy 注册表并接入 Webview 运行时。
- [x] 新增纯策略测试并调整受影响夹具。
- [x] 静态复核、执行汇合构建和回归测试。
- [x] 用合成状态验证真实生成 Webview 页面并清理临时文件。
- [x] 归档执行计划并核对仓库内计划引用。

## 决策记录

- 2026-12-21：策略只承载纯规则；控件、焦点、IME、状态读写和 `vscode.postMessage` 继续由现有 DOM controller 负责。
- 2026-12-21：保留 `generic`、`role-payload`、`subtask` 三种归一化上下文，避免统一掉 Kimi `off/ultra`、Claude/Pi `off` 和 DSH 子任务白名单差异；选项来源区分固定、ACP 公布及按模型动态读取。
- 2026-12-21：Kimi 角色档位也优先使用 ACP 公布的合法值，过滤 `off/ultra`；无有效公告时才回退官方五档。
- 2026-12-21：计划于构建、13 文件单测和真实生成页面验证完成后标记 completed 并归档。

## 当前结论

纯策略注册表、运行时注入和 controller 委托已完成。构建退出码为 0，13 个编译后测试文件的 333 项断言全部通过，真实生成页面的 Chromium 状态切换及档位回退验证通过，临时产物已清理。没有未完成的本地验证项。
