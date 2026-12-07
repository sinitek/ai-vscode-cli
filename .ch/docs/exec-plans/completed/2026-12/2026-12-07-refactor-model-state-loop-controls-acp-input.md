# 模型设置状态、Loop+ 改派与 ACP 输入分派重构

- 日期：2026-12-07
- 类型：refactor
- 状态：completed
- 负责人：Loop+ 主审协调，三个实现任务各自负责源码及对应测试
- 关联计划：无。本项独立于现有的 Loop 验收选序、存储和群聊名单计划。

## 目标与范围

基线为 `370f424e`。通过 CodeGraph 定位调用方，再对照当前源码和测试，选定三个可独立交付的维护问题。

| 功能 | 现状 | 实施边界 |
| --- | --- | --- |
| 模型设置 | `createModelSettingsHost` 的 105 个入口共用 `wrap`。单个查询也会同步 12 项本地状态并回写 11 项，异步操作在结束时再次回写。 | 使用现有宿主读写端口作为状态来源，按操作获取所需字段，保留面板、历史和配置调用契约。 |
| Loop+ 中断与改派 | `planControlCommands` 和 `recordControlledSubtask` 各自计算替换任务的写入范围、分类、验收和依赖。 | 把共有的字段策略提为可测试的纯转换，让调度命令和记录各自投影；保留控制预检、提交及提交后通知的现有顺序。 |
| DSH / Kimi 交互流 | 两个 runner 的 `readLoop` 和 `handleMessage` 重复实现响应、服务端请求、会话更新、坏帧与 EOF 分支。两种解析器已调用同一个 ACP 解析函数。 | 提取组合式 ACP 输入分派器，复用请求关联器；权限处理、回放、压缩、发送、进程和会话逻辑继续由各 runner 负责。 |
| Loop / Loop+ 子任务气泡 | 只有能与权威完成摘要精确匹配的已完成子任务气泡折叠，普通子任务发言仍直接展开；已有验收结果 disclosure 共用主题焦点和悬停状态。 | 将群聊中子任务生成的发言/报告统一使用同一原生 disclosure 样式并默认折叠。保留任务名、状态可辨识性、增量刷新时已展开状态、验收定位和完整 transcript。 |

此次不调整协议、持久化格式、页面设计或 CLI 能力。实现者应验证已有回调可见的状态、返回值、诊断和错误时序，遇到无法证明等价的局部差异先保留原语义。

## 验收标准与风险

- [x] 从模型宿主公开 API 验证只读查询不写回无关字段，异步交错不覆盖后来更新的无关状态；核对模型与工作区切换、持久化失败和 OpenCode 主/子模型展示。
- [x] 从 Loop+ 入口验证 close 和 reprompt 的字段继承、显式清空、验收默认、旧记录回退、冻结批次和预检失败后原任务仍可执行。
- [x] 从两个 runner 的输入流验证响应关联、空行、坏帧、正常/意外结束及通知顺序，保留提供方各自的错误、权限和会话行为；每帧只解析一次。
- [x] 变更通过独立验收及整体回归。复核可维护性、热路径工作量、用户可见反馈；实际覆盖与不适用的视觉维度分别记录。
- [x] Loop / Loop+ 的子任务消息默认折叠，摘要能识别任务；鼠标、键盘展开和窄屏阅读可用，异步 timeline 刷新不会意外丢失用户主动展开状态；验收定位仍能找到对应内容。

## 验证计划与事实来源

局部构建使用各自独立位置，临时文件按项目规则放入 `~/work/tmp/YYYYMMDD/`。先构建，再运行编译后的 Node 测试。模型方向覆盖 `opencodethinkingrefreshstate`、`opencodethinkingintegration`、`dshModelSelection`、`workspaceHarnessInitialization` 和新增的状态行为用例；控制方向覆盖 `loopPlusOrchestration` 及控制策略用例；输入方向覆盖 `acpRequestBroker`、`dshRunner`、`kimiRunner` 和协议测试。

各项验收、报告处理完后，由主审另派一次整体回归，在最终工作区串行执行构建和全量单测，检查全部三个重构入口及群聊折叠交互、受影响架构说明及 ontology 引用。对运行态差异使用隔离夹具或宿主验证。记录实际命令、通过/失败/跳过数、未覆盖范围和失败归因。整体回归后再决定是否同步其它产品清单和热区记忆，完成后归档。

## 当前进展

三项重构及补充需求已逐项核对。Round 197 的五分钟巡检与 Round 199 的提示词显示回滚均已通过验收。Round 200 的新增衔接用例通过，确认同一子任务的核查补充送达原主会话，且只产生一个待验收事件。最终覆盖范围见本计划的 Round 200 记录。


## Round 21 最终工作树整体回归（2026-12-07）

执行对象为本轮完整工作树，包含未跟踪的 `src/extensionHost/loopPlusControlMapping.ts`、`src/interactive/acpInboundDispatcher.ts` 及其测试。串行执行 `npm run test:unit`，其中 `npm run build`（`tsc -p ./ --noEmitOnError` 与 prompt-rule lock 构建）退出码 0；全量 Node 单测 5982 项：5959 通过、3 失败、20 跳过、0 取消、0 TODO。入口前 `node scripts/run_unit_tests.js --list` 列出 392 个编译后文件；列表包含模型/Loop+控制/ACP runner/状态机与子任务 CLI/群聊面板对应测试，故下述不重复运行全量入口已执行的相关文件。

| 改动或补充 | 本轮证据与结果 |
| --- | --- |
| 模型设置公开 API | `cliModelSelectionStrategies` 的宿主行为完整入口被发现并随全量运行。两例单独复现失败：选择操作后 `optionsByConfigId` 等值但不再保持引用身份；refresh 用例要求 `refreshConfigModels` 返回前按 codex/grok/kimi-code/zcode/dsh 顺序同步触发读端口，当前读取延后，首个同步断言看到空列表。需主审核对 API 契约与实现，不能以当前轮判通过。模型面板的图形宿主、持久化故障恢复真实配置场景未覆盖。 |
| Loop+ close/reprompt 字段策略 | 全量入口发现并执行 `loopPlusControlMapping`、`loopPlusOrchestration` 与运行时集成测试；构建通过。这些是策略映射与公开调度调用点的合成回归，不启动真实 CLI。冷启动、异步调度和历史记录行为以现有模拟覆盖为界。 |
| DSH / Kimi ACP 输入分派 | `acpInboundDispatcher`、`dshRunner`、`kimiRunner` 测试由全量入口发现并运行，未出现在 3 项失败中；覆盖响应/服务端请求、坏帧与 EOF 的模拟输入及提供方行为。真实 DSH CLI 和真实 Kimi/宿主交互未运行。 |
| 停止态补充需求和单次继续 | 全量入口发现并运行 `loopTaskStateMachine`、`subtaskCliExecution`、`loopGroupChatCoordinator` 相关用例；涉及 stopped 续跑读取补充说明、运行中去重、阻塞项结案/沿原 ID 续跑/等待 abort-drain 后替换 ID 的本地状态机与 CLI 模拟。`running`、`pending`、`waiting batch` 父任务持久态及解除阻碍后的结案属于这些模拟的验收面，本轮没有另启真实 CLI。 |
| 群聊 disclosure 与父/子状态反馈 | 两个浏览器烟测均在同一 `dist/` 和真实生成 HTML 上运行。280px、1080px 下 Loop/Loop+ 子任务发言和已完成报告默认折叠；底部“收起此消息”仅收当前气泡，Enter/Space、键盘焦点可见和折叠后焦点恢复通过；验收跳转 4/4 聚焦正确，增量刷新、历史前置、已展开状态保留、280/1080 无横向溢出。父任务补充/验收阶段子任务各自显示运行中、待验收、待启动、并行验收等自己的状态，不继承父阶段标签。 |

**单例失败归因：**

1. `node --test --test-name-pattern='host delegates four CLIs, persists through the host, and isolates Grok profiles' dist/test/extensionHost/cliModelSelectionStrategies.test.js` 退出 1，断言在 `src/test/extensionHost/cliModelSelectionStrategies.test.ts` 的 Grok store 行为：值相等但 `optionsByConfigId` 引用不相等。是模型宿主/策略行为或所有权契约差异，非环境故障；交主审核对后决定修实现或重定契约。
2. `node --test --test-name-pattern='host publishes identities before concurrent reads and isolates one CLI refresh failure' dist/test/extensionHost/cliModelSelectionStrategies.test.js` 退出 1；公开 `refreshConfigModels` 调用后同步端口读取顺序断言失败，真实读取在下一异步阶段发生。是读取时序与测试/调用方契约差异，非环境故障；交主审核对同步时序是否必须保持。
3. `node --test --test-name-pattern='the member action focuses and scrolls its target, closes the drawer and honors reduced motion' dist/test/loop/loopGroupChatAcceptance.test.js` 退出 1，VM 中的合成 anchor 没实现 `querySelectorAll`，而真实 Chromium 定位 smoke 通过并完整展开 disclosure。归因为旧测试夹具未跟随新增 DOM 调用，不是页面交互失败；需修夹具后重跑单例。

上述 3 项均单独稳定复现，入口/行号及临时日志已发给主审安排跨模块修复。本轮未改生产源码或断言，避免整体回归执行者直接修改竞争中的共享契约。

**Chromium 操作：**

- `PLAYWRIGHT_MODULE=/tmp/zq-playwright-smoke/node_modules/playwright LOOP_PLUS_UI_EVIDENCE="$HOME/work/tmp/20261207/round-21-final-regression/acceptance-navigation" node scripts/loop_plus_acceptance_navigation_smoke.cjs`：退出 0；结果 `outcome=passed`、4 个验收跳转均定位并聚焦，经典 Loop 与 Loop+ 在 280/1080 的默认折叠、键盘和箭头、增量刷新、旧历史补入、验收锚点、溢出检查均通过；页面/console/HTTP/requestFailed 错误数均为 0。真实 headless Chromium 141.0.7390.37。
- `PLAYWRIGHT_MODULE=/tmp/zq-playwright-smoke/node_modules/playwright LOOP_PLUS_REGRESSION_TMP="$HOME/work/tmp/20261207/round-21-final-regression/continue-refresh" LOOP_CHAT_BUBBLE_EVIDENCE_DIR="$HOME/work/tmp/20261207/round-21-final-regression/continue-refresh/screenshots" node --test scripts/loop_plus_continue_refresh_smoke.cjs`：退出 0，28/28 通过、0 跳过；覆盖 260/1280 状态标签、刷新中按钮反馈/恢复、补充期间父子状态独立和对话交互。合成 Webview + 模拟 VS Code API，不是扩展图形宿主。

环境：macOS 15.6.1 arm64、Node v24.22.2、npm 11.19.1、Python 3.12.2、Playwright 1.56.1、Chromium 141.0.7390.37。真实 CLI、VS Code Extension Development Host、Windows/其它平台、真实模型/API 均未覆盖。全量 20 项跳过是环境/真实服务门禁：真实 DSH 续跑需 `SINITEK_DSH_LOOP_LIVE=1`，真实 Grok 用例需 Grok 可执行文件，Codex app-server/Codex 审查传输需要实际 Codex，另有 Vibe compaction 的宿主用例标为 skipped；这些不是本轮改动相关逻辑的通过证据。

其它结构校验：`git diff --check` 退出 0；`python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 退出 0（2 domains / 18 concepts / 16 relations / 189 rules / 2 workflows / 3 documents）；`python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'` 9/9 通过。

**维护边界与热路径观察：**模型宿主边界在 `createModelSettingsHost`，读取/提交仍通过既有宿主端口；本次收敛目标是每个调用只读所需字段，不把全部局部状态复制并全量回写。Loop+ 共用策略落在 `loopPlusControlMapping` 纯转换，调度计划与已存记录分别投影；热路径每个 close/reprompt 字段策略计算一次，调用方各自保留预检、提交和通知顺序。ACP 输入分派落在共享 dispatcher；每个输入帧走一次分派/关联，权限、回放、压缩、发送与进程/会话归 runner。UI 仍由群聊 Webview 自己管理 disclosure、焦点和局部刷新。测试验证这些行为，不是性能基准；没有量化 CPU/延迟。

本轮尚不能把整体回归标为通过：全量 3 项失败待主审处理与复验。活动计划保持 `in-progress`，不宣称整仓、跨平台或发布验证完成。


## Round 23 按审查意见修复与复验（2026-12-07）

按个人审查报告修复 Round 21 的三处失败：

- `src/extensionHost/modelSettings.ts`：模型宿主仍使用克隆后的字段快照检查提交冲突，但将宿主原始 `modelStore` 作为选择操作输入，保持内嵌 options/config 对象的引用契约。无既有状态锁时，`withStateLocks` 立即进入操作并同步启动读端口；遇到同字段的待完成异步调用时仍排队串行。
- `src/test/loop/loopGroupChatAcceptance.test.ts`：VM anchor 夹具实现 `querySelectorAll` 与 `matches`，并表达自身 disclosure / 子级 disclosure 两种路径，和页面 DOM 调用一致。

两项模型宿主失败各以原 `--test-name-pattern` 命令复验，均 1/1 通过；验收定位 VM 单例在夹具补齐后 1/1 通过。`npm run build` 两次均退出 0。修复后第一次 `npm run test:unit` 有 5985 项、5964 通过、1 失败、20 跳过；唯一失败是本轮未修改的 `loopTaskStorePersistence.test.js` 身份竞争测试，子进程断言一次读到的状态缺少 `completed`。原 `--test-name-pattern='ordinary update retries identity-check contention with fresh task and sibling records'` 单例通过，完整 `node --test dist/test/loop/loopTaskStorePersistence.test.js` 为 72/72；未修改该模块。随后第二次 `npm run test:unit` 退出 0，构建退出码 0，5985 tests / 5965 pass / 0 fail / 20 skipped / 0 cancelled / 0 todo。证据表现为间歇失败而非三处修复的稳定回归；完整复验通过，但该竞争测试的一次全量失败仍作为稳定性风险记录。

本轮 `git diff --check` 退出 0。前轮两项 Chromium smoke 与 Ontology 检查未因本轮宿主代码和 VM fixture 的局部修复而重跑；其原始结论保留于 Round 21 报告，不作为本轮新执行结果。真实 CLI、图形 Extension Development Host、真实模型/API、Windows及其他平台仍未覆盖。全量 20 跳过仍为真实 CLI/宿主环境门禁。日志放在 `~/work/tmp/20261207/round-23-final-regression/`。

Round 21 的三个失败已修复并通过单例；第二次最终全量单测通过。活动计划仍保持 `in-progress`，等待主审复核实现、一次间歇性身份竞争失败和未覆盖的平台/真实宿主边界，不据本轮自测自动归档。


## Round 27 按个人审查补齐最终树浏览器与 Ontology 复验（2026-12-07）

个人审查指出 Round 23 缺少最终交付树上的两项 Chromium smoke 与两项 Ontology 结果。本轮没有修改源码、测试或 smoke fixture；在当前工作树重新构建后，运行两项指定 smoke、Ontology validate 与 Python 单测。临时证据及截图在 `~/work/tmp/20261207/round-27-final-regression/`，详细命令与统计见 Round 27 子任务沟通报告。

| 验收对象 | 调用点/测试证据与结果 |
| --- | --- |
| 模型设置按需读写、异步交错与失败回滚/面板状态 | Round 23 全量单测 5985 项（5965 通过、0 失败、20 跳过）及 `cliModelSelectionStrategies` 宿主入口通过；嵌套引用、读取启动顺序和单 CLI 刷新失败隔离有单例证据。调用点仍通过宿主读写端口按操作读取。真实图形宿主和真实配置持久化故障未覆盖。 |
| Loop+ close/reprompt 字段映射与调度顺序 | `loopPlusControlMapping`、`loopPlusOrchestration`、运行时集成入口由 Round 23 全量发现执行并通过；映射纯转换每次 close/reprompt 计算一次，预检、提交和提交后通知顺序由各调用点控制。 |
| DSH/Kimi 共享 ACP 帧分派 | `acpInboundDispatcher`、`dshRunner`、`kimiRunner` 测试由 Round 23 全量发现执行并通过，覆盖响应关联、坏帧、EOF、通知和 provider 权限边界。每帧分派/关联一次；真实提供方 CLI 未覆盖。 |
| 停止态群聊补充与继续只启动一次 | `loopTaskStateMachine`、`loopGroupChatCoordinator`、`subtaskCliExecution` 全量测试覆盖停止态读取补充、普通继续单次消费和运行任务去重。 |
| blocked 子任务结案、原 ID 续跑与替代 ID 改派 | 同一状态机及 `subtaskCliExecution` 模拟覆盖按证据结案、沿原 ID/来源会话继续，或等待 abort/drain 后跳过旧项并派出替代 ID。 |
| 父任务 running/pending/waiting batch 持久状态 | `subtaskCliExecution` 模拟核对执行中、待启动、批次等待期间父任务持久状态及解除阻碍后的收尾；未启动真实 CLI。 |
| 子任务状态不继承父阶段 | 本轮 `node --test scripts/loop_plus_continue_refresh_smoke.cjs` 28/28 通过。260/1280 页面状态记录显示补充/验收期间子任务分别处于运行中、待验收、并行验收、待启动；无横向溢出。 |
| Loop/Loop+ disclosure、刷新、定位与窄宽交互 | 本轮 `node scripts/loop_plus_acceptance_navigation_smoke.cjs` 退出 0，4/4 验收定位成功；280/1080 下默认折叠、底部箭头只收起当前气泡、Enter/Space、焦点恢复、增量刷新、历史补入与验收定位通过，错误计数均为 0。第二项刷新 smoke 同时覆盖 260/1280、消息更新、继续交互和验收状态。 |

本轮命令：`npm run build` 退出 0；上述两项 Chromium 命令均退出 0；`python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 退出 0（2 domains / 18 concepts / 16 relations / 189 rules / 2 workflows / 3 documents）；`python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'` 为 9/9；`git diff --check` 退出 0。环境为 macOS 15.6.1 arm64、Node 24.22.2、npm 11.19.1、Python 3.12.2、Playwright 1.56.1、Chromium 141.0.7390.37。

全量单测未重跑，按审查意见复用 Round 23 最终入口结果；本轮先重新构建当前源码再执行 smoke，期间源码、测试和脚本没有变化。Round 23 首次全量运行的一次 `loopTaskStorePersistence` 竞争失败在单例、文件级和最后全量复跑中均未复现，根因仍未确定。20 项最终跳过涉及真实 DSH/Codex/Grok CLI 或宿主门禁及 Vibe compaction 跳过用例。新增浏览器验证使用合成 Webview 和模拟 VS Code API，没有运行真实图形 Extension Development Host、真实 CLI/API/模型；没有测量 CPU/延迟；Windows 与其他平台未覆盖。活动计划维持 `in-progress`，待主审整体验收与收尾。


## Round 37 最终整合回归（2026-12-07）

在 lp36 reviewer 首条提示交付之后对最新工作树重新执行最终回归。详细命令、失败复现、宿主观察及覆盖边界见 [Round 37 子任务报告](/Users/fangjiawei/.sinitek_cli/loop-communications/msg_1796607430423_b614969f4925f/subtasks/round-37-final-regression-through-reviewer-prompt.md)。本轮没有修改源码、测试或 smoke fixture；所有中间产物放入 `~/work/tmp/20261207/round-37-final-regression/`。

| 验收对象 | Round 37 结果与可追溯证据 |
| --- | --- |
| 模型设置、Loop+ close/reprompt、DSH/Kimi ACP 三项重构 | 全量入口发现 393 个编译测试文件，当前串行最终复跑 6019 项，5999 通过、0 失败、20 跳过；模型宿主、`loopPlusControlMapping`/orchestration、`acpInboundDispatcher`/DSH/Kimi 均包含在清单。 |
| 补充需求 1–8 | 全量入口执行状态机、群聊 coordinator、`subtaskCliExecution`、依赖调度、review helper/materials/session tab 测试；Chromium 验收导航 4/4、刷新及父子状态 28/28。Round 36 的提示逐字一致与普通聊天键盘证据及 lp30 已通过日志审计沿用其专属报告。 |
| 需求 9–11：任务上限、保存/反馈与 reviewer 首条提示 | 派发上限 Chromium smoke 在经典 Loop/Loop+ 均通过，覆盖继承、1–30、旧 17 刷新保持 18、失败回滚 17、切换与窄宽。真实 VS Code 1.149.0 隔离 Extension Host 从当前 Loop+ 群聊读取继承值 6，保存 18 到隔离任务 JSON，并在同面板 coordinator 刷新后读回 18/“当前任务设置”；同场景继续主调用 1 次且重复点击不重启。实际调度容量由 Round 33 production coordinator/模拟 CLI 证据覆盖；本轮宿主 stub 未派发子任务。 |
| UI 与 Ontology | 验收 smoke 在 280/1080px 页面错误均为 0；刷新 smoke 28/28；Ontology validate 通过（2/18/16/189/2/3），Python 9/9，`git diff --check` 通过。 |

全量首跑有 1 项 `loopplusdecisionhelper` 子进程调用超时（该 fixture 的 20 秒 timeout）；精确单例 1/1、整文件 39/39 和串行全量复跑均通过。负载/子进程时限疑似间歇问题，根因未证实；报告保留首跑失败和复验，不计为已修复的实现缺陷。全量 20 项跳过为真实 DSH/Grok/Codex provider/CLI 门禁和 Vibe host compaction 跳过场景。

隔离宿主第一次使用长路径在 ready 前得到 `listen EINVAL`；使用映射到日期临时目录的短根/TMPDIR 后成功。保存验证中临时 fixture 的列表投影起初省略新字段，补入后直接磁盘观察到 18；首次通过重开命令查找 editor 未得到 target，改为验证原面板 coordinator 刷新回执后通过。最终 Extension Host 激活当前独立候选，webviewErrors 为空、断言通过；宿主日志另有 28 条 `AgentHostCustomizationMarketplace` 因 `policy-context-unavailable` 无法读取 SDK 安装回执/MCP 列表的环境错误，以及 2 条隔离 `tasks.json` / `mcp.json` 尚不存在的启动期 trace（详见本轮子任务报告）。任务数据/HOME 隔离，stub 主调用只有 1 次，退出码 0 且进程自然排空。真实外部 CLI、模型/API、Windows/Linux 及性能基准未覆盖；浏览器 smoke 是真实生成 HTML + 模拟 VS Code API。维护边界和性能/交互观察见本轮子任务报告。计划维持 `in-progress`，交主审综合验收，不因子任务自测自动归档。


## 需求 12：孤儿子任务巡检可靠提交（Round 197）

本轮只修复需求 12 的个人审查缺口，不重做需求 1–11 的全量回归。扩展经典持久 attempt 的启动/运行/收尾阶段，保留旧记录兼容；候选限当前工作区打开的原主 Tab，使用任务所有权与版本 CAS。无当前运行标签且五分钟宽限、安全门禁均满足时，经典按约定 completed 但不写成功证据，Loop+ 沿 scheduler unconfirmed 进入待验收。状态、补充、attempt 键 outbox 同次写入；生产接收方按消息 ID 持久去重并唤醒正确主会话，失败后独立于子任务状态重试，经典缺内存监听器时恢复原主循环。

覆盖重点：299999/300000 边界、当前及旧 attempt 标签、活动 CLI/句柄、启动/收尾、回执、停止/暂停/澄清、父会话/工作区/所有权、版本竞争、未确认写入，以及消息写入、唤醒、确认分别失败后的幂等重试。使用文件快照、真实编排/接收函数和 runtime fixture；运行时集成另有实际 Node 子进程退出而完成 Promise 丢失的场景。群聊沿现有已完成/待验收投影，无新控件或布局。最终命令、计数、证据和真实宿主/CLI未覆盖边界见本轮 round-197 报告；不将既有审查报告当新增需求。


Round 197 定向验证结果：`npm run build` 退出 0；同一 `dist` 串行运行 watchdog / Loop+ orchestration / runtime integration / 生产通知接线，498/498 通过；随后存储三套、scheduler 两套、crash recovery、subtask tabs、handoff、完成门禁和群聊投影两套，452/452 通过，均无失败/取消/跳过。`git diff --check` 与 Ontology validate 退出 0，Ontology Python 9/9 通过。首次验证发现并修复经典回执归一化仅保留 Loop+ 的契约缺陷；其它中间失败为类型/夹具对齐，完整经过和日志保留在 round-197 报告及同目录 evidence。以上为需求 12 及必要影响范围，不是最终全量回归。实际 Node 子进程异常退出有执行；VS Code 图形宿主、真实模型/CLI业务任务、多窗口真实锁竞争和新增文案窄屏浏览器渲染未执行。

Round 197 收尾补验：保留共享入口的新任务快照传递等后到修改；一条并发新增 coordinator 测试使用 Object.hasOwn 导致 ES2020 构建失败，仅替换为等价 hasOwnProperty.call。重新正常构建退出 0，串行定向核心 498/498、影响 453/453、coordinator 89/89，共 1040/1040，均无失败/取消/跳过；diff check、Ontology validate/Python 9 项及 status report 再次通过。完整命令、失败归因及日志见 round-197 报告 evidence/round-197/commands-recheck.md。仍非需求 1–11 的最终全量回归，真实宿主/CLI边界不变。

## Round 200 有边界的最终覆盖核对（2026-12-07）

按主任务当前 R-1–R-3、S-01–S-14（含 S-09a/b）逐项记录 owner、当前实现位置、操作、结果与稳定证据，详见 [Round 200 报告](/Users/fangjiawei/.sinitek_cli/loop-communications/msg_1796607430423_b614969f4925f/subtasks/round-200-final-regression-after-watchdog-and-prompt-rollback.md)。遵循 S-13，复用 Round 37 最终全量 5999 pass / 20 skip、Round 197 的 Node 1040/1040 与 Python 9/9、Round 198 的 63/63、Round 199 的 46/46 和 14 个浏览器状态；不同阶段计数不相加，也不描述成当前整棵树重新全量通过。S-11 的首条提示可见要求已经被 S-14 撤回，最终 reviewer 标签只显示批次状态与回执，完整专属输入仍发送 transport。

本轮未改产品或仓库测试，未重跑全量、专项套件、浏览器全套或 build。使用现有 dist 和编译后 fixture 补一条合成事件衔接：生产 runtime 巡检将同一 subtask/attempt 形成唯一 unconfirmed 待验收事件，原主模型输入与会话收到核查补充；同一快照经生产编排和 parallel_review 决策进入 runner，mock transport 收到完整提示，真实标签宿主新建/切回只显示状态，回执随后显示，初始提示气泡为零。最终新增用例 1/1，0 fail/skip/cancelled/TODO，退出 0；git diff --check 通过。临时 fixture 的空种子、已绑定 transport 观察和 JSON 转义断言中间失败已分类记录，不归为产品缺陷。

新证据位于本任务 communication 目录 evidence/round-200，临时脚本与数据在 ~/work/tmp/20261207/round-200-final-regression。新操作是 macOS Node + 注入存储/CLI/外层端口；主消息实际写临时文件，两段任务存储是同一快照的独立 fixture，不声称真实跨文件事务、供应商或完整 VS Code 端到端。历史真实宿主仅覆盖 Round 37 的保存读回与继续，S-12/S-14 的浏览器、真实宿主和平台边界见报告；S-12 通知长文没有新增窄屏实测。维护边界、重复巡检/回执去重及普通消息/焦点依据已列明，没有性能基准。未发现本轮范围内待派修的具体产品回归；计划状态保留供主审结案。
