# 面板设置队列所有权修复

- 日期：2026-12-03
- 类型：bugfix
- 关联计划：`.ch/docs/exec-plans/completed/2026-11/2026-11-22-bugfix-tool-settings-window-sync.md`（恢复其中已声明的按序处理契约，不重做跨进程存储）
- 状态：completed
- 负责人：Loop+ 主审与唯一全栈实现任务
- 父任务：msg_1796278805358_82965bb54475d8

## 背景与目标

原需求要求查找至多三处补丁累积且有明显收益的代码；不凑数。两条只读调查已完成：CLI/config 无高收益候选，Webview 只有设置队列一处候选。主审经 CodeGraph 与当前磁盘核对：`handlePanelMessageWithDeps` 每消息新建 registry；`createPanelMessageHandlerRegistry` 在工厂内部新建 Promise 队列；Webview 回调不阻塞后续消息，`cliEnabled.*` 可等待 `setCurrentCli`。因此 11 月 22 日加入的局部队列无法兑现跨消息顺序。尚无运行复现，先补可控异步回归验证，再修复真正的所有权边界。

## 范围与非目标

- 唯一实施项：由长期面板消息 dispatcher 拥有窄的设置队列，只序列化 updateSetting 与 refreshToolSettings；每消息仍创建新依赖/registry并使用执行时 getter，不能缓存 CLI/工作区/配置快照。
- 预计修改 sessionMessageHandlers、panelMessageHandlers/index、extension 的最少装配与相应 session 测试；旧公开兼容入口保留，生产使用长期 dispatcher。
- 不改 Webview/消息协议、视觉、文案、CLI 原生协议、Loop+ 调度/克隆验收、持久化格式、配置存储算法、技术栈或依赖。不重复今天其他父任务的三个维护性重构。
- 工作区已有 dirty 改动。保留现有差异，只按本范围窄改，不提交、不推送、不发布。临时文件与中间证据置于 ignored `.tmp/loop-patch-debt-msg_1796278805358_82965bb54475d8/`。

## 验收标准

- 可控 deferred 回归经真实 dispatcher/registry/setting router：第一条设置阻塞期间同面板设置/刷新不能抢先读写或回显；不同面板与非设置消息不受阻塞。
- 原任务拒绝仍向调用方传播，内部队列尾部恢复，后续设置照常执行；同步抛错同样不破坏队列。
- 每条 queued 动作执行时读取当前 CLI/工作区/配置；CLI 切换完毕才重定向子任务选择、发布状态，成功只刷新一次。保留保存失败、未知/无 key/非法设置行为。
- 不以全局队列、deps/回调身份 WeakMap 或串行全部消息修补；每 dispatcher 单一 Promise 尾部，无重复业务状态或轮询。
- 实际仓库标准 build、最小相关单测、空白校验成功。启动接线变化补隔离真实 Extension Host 激活/入口证据，不以 build 替代启动。
- 主审检查调用契约与实际 diff，完成维护性、性能、UX 三项附加审查。视觉/键盘/窄屏未改时明确不适用，设置回显顺序由定向回归验证。

## 风险与缓解

队列所有权不应扩大到无关消息，也不应使一个失败永久阻塞后续动作。保留单次 Promise 的拒绝语义，仅内部 tail 消费错误。组合根窄改且先保存当前文件证据；其它并发变更不认领为本任务产物。扩展宿主验证使用隔离 HOME/用户数据、无凭据、禁用真实 CLI，不操作用户当前任务。

## 验证计划

唯一执行者顺序运行 `npm run build`，然后相关编译后 `node --test`（sessionMessageHandlersCoreCoverage、sessionMessageActions 及实际触及 dispatcher/setting router 测试），最后空白校验；不得并行写/读 dist。先用旧生产路径证明新回归失败，再修复通过，记录实际命令和结果。必要的实际启动依据 vscode-extension-host-smoke skill，在隔离的当前构建运行最小激活与面板入口 smoke，确认当前 extensionPath 与同次进程退出/资源清理。Windows/Linux 原生、真实模型/CLI、全仓单测与性能基准未执行时明确限制，不虚报。

## 测试与清单同步

补并发设置/刷新、失败恢复、执行时 getter、独立 dispatcher、非设置并发的行为测试。实现者只负责本范围标准构建与测试所有权；超出范围的历史/并发失败按 TESTING 分类记录，不顺手修复。同步运行时设计的队列所有权和功能清单相应设置条目；Ontology 核对规则/来源，确需更新才改并验证。收尾按 MEMORY 判断，不自动写 ROLLING_SUMMARY。

## 当前进展

唯一实施项已交付，lp4 独立验收通过并已由宿主落库，计划归档。旧生产 `handlePanelMessageWithDeps` + 原 registry + 真实 setting router 的可控 CLI 切换回归失败：切换挂起时后到 refresh 已读全局/工作区并发布状态。新长期 dispatcher 在 provider 创建时实例化，仅排队设置更新与刷新；registry 的无效局部队列删除，原两参数异步兼容入口保留。每消息 deps/registry 继续新建，业务规则未复制。下述执行与 Round 4 记录保留各自当时的过程状态，以本节和末尾收尾结论为当前状态。

Tasklist:
- [completed] 规则、CodeGraph 调用方、ontology status/source refs 与 dirty 基线核对
- [completed] 原路径 red 与显式 dispatcher green，六项真实 handler 并发/边界回归
- [completed] 实际仓库标准 build 和四个相关测试文件 145/145
- [completed] 最小真实隔离 Extension Development Host 激活/面板入口 smoke
- [completed] 文档、ontology 校验、结束指纹与 attempt 报告
- [completed] 主审独立验收（lp4 通过并已落库，计划归档）

当前验证证据根：`.tmp/loop-patch-debt-msg_1796278805358_82965bb54475d8/settings-queue-ownership/`。第一轮 `npm run build` 被范围外并发 `tabRunStatusHarness.ts` 的 TS2353 拦住；未修改该文件，外部随后修正后标准 build 成功。为继续 red 曾执行 `npx tsc -p ./ --noEmitOnError false`（退出 0），并恢复原 registry 后执行严格 `npx tsc -p ./ --noEmitOnError`（退出 0），旧入口 red 退出 1；最终标准 build 退出 0。初轮新失败恢复测试计数少算一次成功刷新，已只校正测试，最终 145/145，无失败/取消/跳过/TODO。

定向命令：`node --test dist/test/session/sessionMessageHandlersCoreCoverage.test.js dist/test/session/sessionMessageActions.test.js dist/test/session/sessionMessageActionsCoreCoverage.test.js dist/test/session/sessionMessageRouter.test.js`。覆盖设置 A 等待真实 `setCurrentCli` 时 B/refresh 不抢先读取/保存/回显、异步拒绝与同步抛错后继续、原拒绝身份、执行时 CLI/workspace/config、独立 dispatcher、stop/requestState/人工回答/发送不阻塞，以及空/未知/非法键、save=false 的原刷新行为；既有 setting router 异常不刷新、配置错误、日志/初始化与禁用选择断言随相关文件运行。

真实宿主首次启动在测试入口前因隔离 user-data 路径超长导致 `listen EINVAL ...main.sock` 退出 1；没有激活/UI 通过证据。已保留 `host-smoke-result-1.json`，仅以指向本次隔离目录的 `/tmp/sq-<driverPid>` 短别名重试，保持独立 HOME/user-data/extensions/workspace、全 CLI 禁用、命令 `/usr/bin/true`、mock-keychain 和 allowlist env。不把此启动失败混记为产品失败或启动通过。

文档同步仅运行时设计“工具设置打开时刷新”、Feature Inventory 同节。Ontology 现有规则 `plugin.rule.refresh_tool_settings_on_open` 窄补 dispatcher 所有权并将源码 anchor 改为 `createPanelMessageDispatcher`；保留文件中他人差异，待 validate/unittest。MEMORY 判断：可复用的队列所有权事实已上提运行时设计，计划记录 red/green；不重复写热区、ROLLING_SUMMARY 或并发 PITFALLS。

未覆盖 Windows/Linux 原生、真实模型/供应商 CLI、全仓单测、性能 benchmark、视觉/键盘焦点/窄屏。本次没有修改 viewProvider、浏览器脚本、主题/布局/文案、协议、存储、依赖或 Loop+ 调度。


### 本次执行最终验证（2026-12-03）

- 最后一次 `npm run build` 退出 0；四文件相关 Node 回归 145/145，退出 0；六个新增用例实际运行，无失败/取消/跳过/TODO。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 退出 0（184 rules）；ontology unittest 9/9，退出 0。限定本次八个文件的 `npm run validate:whitespace -- ...` 退出 0。
- `node .../settings-queue-ownership/host-smoke.cjs` 重试退出 0。macOS 15.6.1 arm64、Node 24.22.2、VS Code 1.149.0；本次主进程 PID 63856，真实 Extension Host/test-entry PID 64105，日志关联一致。扩展 `sinitek.sinitek-cli-tools` 在本次复制路径 `host-48uO62/extension` 激活，HOME/workspace 为本次隔离目录；`sinitek-cli-tools.openPanel` 已注册并执行。同次 CDP target `A86D1E06116F5B87B1C85F420EAB31C8` 的 `textarea#promptInput` 可见，231×58.5，pageErrors=0。自然退出 0/null signal，已观察自有进程集合全部消失；未发送终止信号。已清除两次运行的隔离 HOME/user-data/extensions/workspace/日志和短别名，仅保留合成证据摘要与启动脚本。首次主进程 PID 54392 的启动前 `main.sock` EINVAL 单列为失败，没有激活证据。
- smoke 使用的副本 `dist/extension.js` 大小 327031，SHA-256 `1e69368f9717083427ee6288e7cd8dc205b8c6d0185d8c84629b53b24232ccd4`。准确 argv、env 白名单、激活路径、输入尺寸、进程集合与清理结果在 `host-smoke-result.json`；启动入口验证不等于真实工具设置并发 UI 端到端，也不等于全仓业务通过。
- 共享差异审计：原 `pre-settings-queue/{sha256.json,existing.diff}` 已复制为本范围 start 证据；用 Git HEAD 与原 diff 在内存中重建三份预存 dirty 文件，哈希全部吻合给定起点。逆去本次窄修改后，ontology 与起点一致；extension 和 Feature Inventory 仍含外部后续变更（子任务启动身份与文档归档/补充），已保留并单独记入 `external-after-start.diff`，未认领或还原。其余四份范围文件基线哈希与给定起点吻合。`our-changes.diff` 只含本次代码/规则/文档的可审阅差异；计划留在 active，未提交/推送/发布。
- 过程边界：首个标准 build 因外部类型错误失败后，准备替代验证期间曾先草拟 dispatcher 改动；正式 red 特意恢复了与给定哈希一致的原 registry，测试仍走未改动的原公开派发函数。正式 red 退出 1 后才切回新 dispatcher 做 green。此时间顺序偏离“先 red 再草拟产品代码”的理想步骤，但 red 确实运行原生产组合，不以新实现失败冒充旧实现回归。
- 可维护性：队列状态从每次 registry 移到明确 provider 生命周期，只有一个 tail，无全局/WeakMap/双层所有权。性能：仅两类消息增加一次 tail 链，其他消息直接推进，无轮询/重试/新缓存；未做 benchmark。UX：设置完成及回显顺序由真实 handler 并发回归证明，未改浏览器实现，视觉、主题、键盘焦点、窄屏未验证。

独立主审仍需核对最终 diff、scope-audit 与指纹。后续若 sessionMessageHandlers、registry、setting router/业务 handler、相关测试改变，对应行为证据应按影响重验；生产装配/依赖或构建改变后，副本 smoke 仅证明上述保存构建，不能替后来版本背书。纯范围外文档变化不使本次行为测试失效。

### Round 4：按个人审查补齐可直接核对的证据（2026-12-03）

个人审查 `8124ac61dbd980f30630989bf47091f36ec60c20a8dddb347541379aec0fa9d7` 未取得上轮报告/源码/测试输出，未提出具体产品缺陷。本轮保留当前实现及共享 dirty，只更新本计划与本轮报告，不增加产品补丁。证据使用新目录 `.tmp/loop-patch-debt-msg_1796278805358_82965bb54475d8/round-4-evidence-a74lt7bc/`，关键源码、命令、输出、指纹及启动事实直接嵌入 `subtasks/round-4-panel_settings_queue_ownership_fix.md`，不只依赖 ignored 文件链接。

- 标准 `npm run build` 退出 0；原四个相关编译后 Node 测试文件再次 145/145，退出 0，无失败/取消/跳过/TODO。
- 新临时副本从 Git HEAD `9e35d7b11206880b01630b321d0d78c93914d7d4` 读取原 dispatcher/registry 源码并独立编译；仅把副本测试工厂映射到原公开入口。同一真实 handler 并发断言退出 1：CLI 切换挂起时 B 已读 CLI/workspace、保存，refresh 已回传状态。探针预期失败确认退出 0；未改工作区源码或共享 dist。
- 本轮 `host-smoke.cjs` 退出 0；新隔离副本 `host-xcCq0O/extension` 在 VS Code 1.149.0 激活，主进程 6752、Extension Host 6855 日志关联，openPanel 执行，同次 target 的 promptInput 可见 231×58.5、pageErrors=0。自然退出 0/null，自有进程全部消失且未发信号；隔离运行目录已清理。副本 extension.js SHA-256 `1e69368f9717083427ee6288e7cd8dc205b8c6d0185d8c84629b53b24232ccd4`。
- 仅对设置两类消息串行、失败恢复/live getter/其它消息独立推进的行为证据来自真实 handler 回归；smoke 仅证明激活/面板入口，不证明设置 UI 并发、原生 Windows/Linux、真实 CLI/模型、全仓单测、性能基准或视觉/键盘/窄屏。
- 本轮未改变规则/source_refs 或用户行为，Ontology 与设计/功能清单无需再次修改；不写新 MEMORY 事件或 ROLLING_SUMMARY。计划继续 in-progress，仍待主审独立验收。

### 独立验收与收尾（2026-12-03）

- 宿主最新任务记录确认 `lp4-panel_settings_queue_ownership_fix` 为 `outcome=completed`、`acceptance=passed`，六项基线与维护性、性能、用户体验三项专项均通过；running、pending、reviewQueue 为空。lp3 的证据读取缺口已经 lp4 补齐并通过复验，不再是未解决事项。
- 收尾前比对 Round 4 的 `end.sha256.json`：八个范围文件均未改变，已有标准 build、145/145 相关单测、空白校验及真实隔离 Extension Development Host 激活/openPanel 证据继续有效。主审验收另核实 Ontology 185 rules 与 9/9 unittest 通过。本轮仅归档计划、刷新机械记忆索引，不重跑未受影响的运行验证。
- 原始要求最多三项且无明显收益可不做；本任务仅优化这一处有实际 red→green 证据的队列所有权问题，CLI/config 调查为零候选，不扩展重构，也不认领其他父任务交付。无补充需求或剩余实施工作。
- 文档/记忆处理：稳定所有权契约已写入运行时设计、Feature Inventory 和对应 Ontology；没有额外值得重复写入热区、EVENT_MEMORY、ROLLING_SUMMARY 或 runbook 的结论。归档未移动任何 Ontology source_refs；生成索引按当前事实源刷新，不手工增加业务事实。临时证据与索引原始快照留在 ignored `.tmp/loop-patch-debt-msg_1796278805358_82965bb54475d8/`。
- 验证边界维持不变：未验证原生 Windows/Linux、真实供应商 CLI/模型、全仓单测、性能基准、完整工具设置弹窗并发端到端以及视觉/键盘焦点/窄屏。未改 Webview DOM/CSS、布局、主题、文案或控件；这些维度没有被表述为已实测。
