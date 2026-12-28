# 测试基线

这个仓库是 VS Code Extension / Node.js / TypeScript 项目。测试基线以 `npm run build` 产出的 `dist/` 为执行对象，单元测试优先使用 Node 内置 `node:test`。

## 当前定位

- 统一构建命令：`npm run build`。
- 全量单元入口：`npm run test:unit`，会先构建，再通过 `scripts/run_unit_tests.js` 枚举 `dist/test/**/*.test.js` 的编译后 JavaScript 清单并交给 Node 原生 `node --test` 执行；该入口不得退回裸 `node --test` 自动扫描仓库。
- 单测发现范围核对：`node scripts/run_unit_tests.js --list` 只应输出 `dist/test/**/*.test.js`，不应包含 `src/test/**/*.ts`。
- 最小相关单测：先 `npm run build`，再运行 `node --test dist/test/<相关测试>.js ...`。
- Loop+/Codex 隔离修复检测：macOS / Windows 执行 `npm run verify:loop-plus`，或运行对应 `scripts/verify_loop_plus_fix.command` / `.cmd`。它会构建并运行所有权、完成状态、Tab、交接回归，以及默认三轮真实 pool 和一次公共 runner 交接；使用临时 HOME 与本机模拟模型，不使用用户会话或产生真实模型费用。参数、报告和边界见[本地开发手册](runbooks/local-development.md#loopcodex-一键修复检测macos--windows)。退出 0 只表示当前平台源码与隔离运行时通过；单测跳过、缺证据、异常退出或资源清理未确认都算失败。
- 共享 `dist/` 在每个验证阶段由单一执行者负责构建；其它执行者不得同时清理、构建或运行依赖该输出的测试。入口自身回归可使用唯一临时副本，须保留 `scripts/` 与 `dist/test/` 相对结构。不要把构建与读取 `dist/` 的测试并行执行。
- 验证记录保留实际命令、范围和结果即可，不要求保存或比对源码、测试及脚本的开始/结束指纹；正常并行修改不作为额外补跑的依据。
- 构建会先清理 `dist/`，可能导致并行测试出现模块暂时缺失的 `ENOENT` 或 `MODULE_NOT_FOUND`；多个含构建的入口应串行执行。
- 常用分组：`npm run test:core` 覆盖核心运行时，`npm run test:page` 覆盖 Webview / 配置页相关测试。
- 严格覆盖率入口：`npm run test:core-coverage`、`npm run test:page-coverage` 对 statements、branches、functions、lines 均要求 100%；即使用例全部通过，覆盖率不足仍会返回失败。已确认的历史覆盖缺口见[技术债跟踪](exec-plans/tech-debt-tracker.md)，不得降低门槛或把覆盖率失败混写为行为回归。
- 静态空白校验：`npm run validate:whitespace`，也可在必要时用脚本参数限制到本次改动范围。
- Python 开发、导出与发布脚本：`python3 -m unittest discover -s scripts/tests -p 'test_*.py'`（Windows 可用 `python`），覆盖依赖布局、失败中止、macOS 路径选择、Windows `.cmd` 参数传递、发布鉴权与 VSIX ZIP 审计。
- 跨平台原生源码验证：macOS 在实际仓库串行执行默认三轮 `python3 verify_mac.py`；Windows 必须在 Windows 本机对同一源码执行 `python verify_win.py` 并保留报告。两者转发到同一 Loop+/Codex 验收脚本并各自构建，不需预热 build；macOS 或入口单测结果不能替代 Windows 原生验证。
- 验收入口最小回归：`python3 -m unittest discover -s scripts/tests -p 'test_verify_loop_plus.py'`，覆盖含空格路径、参数/退出码透传、缺工具、人工中断，以及从其它目录调用两个入口的帮助、非法参数和真实缺 Node 检查；这些检查不运行真实检测。Node 检测器自身回归另验证真实缺 npm 时构建阶段失败、保存失败报告且不启动 Codex。
- 统一入口的必要回归还覆盖主子模型路由与切换续跑、验收协议及其修复提示、验收方案与反馈、新批次依赖优先选序/四项上限、冻结前缀提交和最终完成门禁、运行时停止接线、宿主崩溃恢复和子任务完成关页。存储及交接/完成门禁显式必跑 `loopTaskStore.test`、`loopTaskStoreCoreCoverage.test`、`loopTaskStorePersistence.test`、`loopPlusHandoffContracts.test` 和 `loopPlusAcceptanceCompletionGate.test` 的编译后 `.js` 文件；任一缺失立即失败，不得改成可选。报告 `checks[name=regression].evidence.files` 记录实际执行的相对路径清单；这些是自动化回归证据，不能代替真实模型验收。
- 暂停/旧 CLI 回归已纳入上述统一入口：不可重试会话错误一次暂停、普通错误五次门槛、旧记录原因重建及事件驱动轮次展示；确认支持即时卸载时验证共享池，否则验证专属 owner 隔离及原进程实际退出。不得用终端另一 Codex 版本的通过结果覆盖插件默认路径失败。临时 HOME 的多个 app-server 依次完成首次初始化，避免 SQLite 初始化竞争被误认为产品交接缺陷。
- Loop+ 一键检测运行 `loopPlusReviewMaterials.test` 与 `loopPlusOrchestrationCloneReview.test`，覆盖混合文件引用的报告取证、reviewer 裁决与明确无法判断时的逐项兜底，以及 Codex、Grok 打开验收 Tab 后保存并行验收结论。
- 依赖真实 CLI、用户配置、日志、Webview 或 Extension Development Host 状态的问题，单元测试之外还要补充最小本机真实验证，并记录命令、关键输出和结论。
- 中断成员迷你续跑按钮的组合回归：`node --test dist/test/extensionHost/loopPlusInterruptedSubtaskResume.test.js`；从真实生成的 Webview 消息经过面板、当前 `extension.ts` 会话/路由闭包、经典或 Loop+ 恢复入口，到可计数的模拟 CLI。Chromium 入口为 `node --test scripts/loop_interrupted_panel_resume_smoke.cjs`，支持 `LOOP_INTERRUPTED_BUILD_DIR` 指定独立编译目录、`PLAYWRIGHT_MODULE` 指定本机 Playwright、`LOOP_INTERRUPTED_EVIDENCE_DIR` 保存截图；覆盖两种模式、260px/1280px、键盘/点击、重复请求、失败后重试。该入口不启动 VS Code 图形宿主或付费模型。隔离编译需保持 `<临时根>/dist`、`media` 和 `node_modules` 的相对布局；Markdown 资源缺失会使 `user: h2` 断言失败，不能据此修改产品断言。使用 indexed prompt rules 的宿主测试还需该临时根内的真实规则副本及匹配的 `dist/prompt-rule-version.json`。
- 普通 Loop+ 定向检查（先构建）：`node scripts/loop_plus_protocol_regression_smoke.cjs --fixture-only` 验证派发及续跑协议；`node --test scripts/loop_plus_continue_refresh_smoke.cjs` 使用 Playwright/Chromium 验证群聊刷新、续跑按钮和宽窄屏状态标签。这两项都是合成输入；后者渲染真实生成的 HTML，但不启动扩展宿主。macOS 的隔离真实扩展宿主入口用同一协议脚本显式指定 `--scenario=group-continue-restart` 或 `--scenario=group-continue-crash`，模型仍由本地替身提供。
- Loop 与 Loop+ 身份事务锁遗留恢复（先构建）：`node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=classic-group-continue-empty-identity-lock --scenario=loop-plus-group-continue-empty-identity-lock` 在隔离 HOME 中预置无人持有的 0 字节 `transaction.lock`，通过真实工作台 UI 创建任务并运行到本地 DSH 替身。确认锁自动清除、任务执行链完成、插件无报错且宿主进程组自然排空。此场景不改写用户运行数据、不调用真实模型；平台原生覆盖以实际运行平台为准。
- Loop+ 双模型真实门禁：`npm run build && node scripts/verify_loop_model_routing.js --live`。该命令使用真实 Codex runner 调用 `gpt-6.1-sol` / high 与 `gpt-6.1-terra` / low，会产生模型费用，使用系统临时工作区和隔离任务存储；只有完整派发、子任务执行、验收收口、session 参数及产物都通过才成功。429 等上游错误必须保持失败，不能用参数正确替代完整真实验收；此脚本不发布扩展。

### 经典 Loop 1.11.5 宿主回归

两个独立入口都应从短路径下的源码副本运行，避免影响当前工作区。可在仓库根目录准备副本，依赖复用本地 `node_modules`：

```sh
REPO_ROOT="$PWD"
SHORT_ROOT="$HOME/work/tmp/YYYYMMDD/c107"
mkdir -p "$SHORT_ROOT/source"
rsync -a --delete --exclude='.git' --exclude='dist' --exclude='.codegraph' --exclude='.tmp' --exclude='node_modules' "$REPO_ROOT/" "$SHORT_ROOT/source/"
ln -s "$REPO_ROOT/node_modules" "$SHORT_ROOT/source/node_modules"
cd "$SHORT_ROOT/source"
```

macOS 下过长的 `user-data` 路径可能使 VS Code 创建单实例 socket 时返回 `listen EINVAL`，宿主未必已启动。保持源码副本、`--temporary-root` 和证据目录在 `~/work/tmp/YYYYMMDD/` 下的短路径。出现该错误时先按环境路径问题判断，不能当作产品回归结果。

- **缺失主标签后的空闲判定**。`node scripts/verify_classic_loop_session_idle_host.js` 不接收参数。入口自行复制源码、安装仅用于探测的隔离补丁、在副本内运行 `npm run build`，然后运行 `busy` 和 `unknown` 两个真实 Extension Development Host 场景。两者向空闲谓词注入合成的活动记录或合成不可读状态，用来确认拒绝路径，不代表真实 CLI 活动或原生文件读取故障。真实宿主空闲判断正例可结合 `node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=classic-group-continue-crash-missing-shadowed-main-auto-restore` 的既有验证记录判读。对照观察空闲判定是否实际进入、返回值、是否重建原会话标签、原任务和停止对照的持久状态，以及 DSH 续跑计数。按钮可见或可用不是会话空闲证据。
- **派发启动日志**。保持上面的 shell 会话，在副本执行 `npm run build` 后运行以下入口。三个选项均必需，参数值必须是绝对路径。

  ```sh
  npm run build
  node scripts/verify_classic_loop_startup_observability_host.js \
    --product="$SHORT_ROOT/source" \
    --temporary-root="$SHORT_ROOT/r" \
    --evidence-dir="$SHORT_ROOT/e"
  ```

  判读时按同一 `taskKey`、`subtaskKey`、`attemptId` 和 `tabId` 关联宿主事件。`waiting-lease`、`lease-acquired`、`attempt-reserved` 与 `interactive-runner-registered` 分别说明等待、取租、宿主预留和 runner 登记；再核对持久任务终态的 `classicAttemptId` 与该 `attemptId` 一致。仅看到某子任务 `completed`，若没有相同 attempt 的预留和 runner 登记序列，不能据此补齐完整启动链。`localStubDispatchObserved` 只证明合成 prompt 到达本地 DSH 替身；`opencode-process-handle` 只证明观察到进程句柄。这些证据不代表外部 CLI 原生 ACK 或第三方服务受理。日志中的 attempt 预留、runner 登记、本地替身收件、持久终态和外部 CLI 接受应分别报告，不把它们合并成同一种证据。

经典 Loop 群聊重启和强崩溃入口包括 `node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=classic-group-continue-restart`、`--scenario=classic-group-continue-crash-auto-restore` 与 `--scenario=classic-group-continue-crash-task-id`。场景复用隔离的 Extension Development Host、HOME、任务存储和本地 DSH stdio 替身。正常重启与按任务 ID 路径仍检查显式继续；强崩溃 serializer 场景检查宿主中断对账后自动沿原主会话续跑一次，不需要用户点击继续。场景还核对原任务、群聊页面、会话身份、重复调用、用户停止收尾和进程排空。Windows/Linux 原生与真实模型不在此 macOS 证据范围。

- **运行隔离**。在 `~/work/tmp/YYYYMMDD/` 下使用独立的短路径源码和构建副本（例如 `r13/p`），宿主运行根也用短路径。CLI 入口会把证据写进运行副本。直接调用 `runGroupContinueHost` 时可用 `temporaryRoot` 指定短路径运行根，并用绝对 `evidenceDir` 指定证据目录。确认测试进程排空后清理专用目录。
- **强杀前置条件**。两种强崩溃场景均确认原任务仍为 `running`，通过 `node:sqlite` 只读轮询隔离工作区 `state.vscdb` 中的 `memento/workbench.parts.editor`，最多等待 90 秒，等 VS Code 自然保存各场景所需的布局后才执行 `SIGKILL`。布局等待超时属于强杀前的夹具准备失败。
- **自动恢复**。保留原群聊编辑器，确认落盘绑定匹配原任务 ID、工作区和 CLI，记录绑定会话是否与原生会话一致，并确认替身已收到原生会话的初始调用。首轮进程组退出后，核对同一工作区存储 ID 和原绑定仍在。新宿主应自行恢复原编辑器和页面，全程无需补开群聊或先激活主任务 Tab。恢复超时后查看群聊标签快照。未见编辑器记为 `group-chat-not-restored`。已有编辑器但页面无法绑定时记为 `group-editor-restored-page-unavailable`，结合 serializer、HTML 提交和 CDP iframe 定位中断环节。
- **按任务 ID 打开**。强杀前关闭群聊编辑器，等 VS Code 自然保存无群聊的布局。仅关闭界面就强杀可能让旧布局自动恢复，混入按 ID 路径并出现同名双编辑器。重启后须确认执行 `sinitek-cli-tools.openLoopGroupChat` 命令前群聊编辑器数量为 0，打开后只有一个群聊编辑器和一个群聊 Webview，页面 `data-task-id` 精确匹配原任务。无关对话保留并在点击继续前保持选中，期间未先激活主任务 Tab。
- **续跑判读**。打开阶段出现“先打开主任务标签”的回退时记为 `main-tab-fallback` 并判失败。已确认 `task-id-direct` 后，若续跑等待超时，保留该恢复路径并报告续跑阶段失败。按钮可用只证明页面已允许操作。点击后须由替身账本确认原生会话收到恰好一次续跑，并满足其余验收断言，才算场景通过。
- **仅扩展宿主崩溃**。运行 `node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=classic-group-continue-host-only-auto-restore`。候选装入隔离工作台的扩展目录，以便 VS Code 在扩展宿主退出后自动重启宿主。两次确认进程归属后只终止该宿主 PID。要求应用 PID 和工作台 CDP 页面保持原样、宿主 PID 更换、无关对话保持选中。原群聊仍在但继续按钮未启用时，分别记录持久任务状态和页面控件状态。
- **仅扩展宿主崩溃后的显式重连**。运行 `node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=classic-group-continue-host-only-explicit-reconnect`。该入口复用仅扩展宿主退出的隔离工作台，等待原 iframe 的「重新连接群聊」链接，再由 CDP `Input.dispatchKeyEvent` 聚焦后发送可信 Enter。合成 DOM click 不满足此门禁。重连前后 DSH 账本必须为零，旧 iframe 必须被替换为同组唯一、任务 ID 精确匹配的群聊，无关编辑器和未选中的对话保留。随后按原群聊显式继续，原任务及原生会话只续跑一次，重复操作不增调，错误、退出和进程排空断言仍与其它宿主场景相同。该场景不能替代自动恢复入口。

  新宿主启动扫描可能先自动重建群聊并替换旧 iframe，使显式回退入口无法触发。此夹具仅对本轮隔离合成任务暂时写入可解析但不匹配的 `workspaceKey`，观察新宿主启动且旧 iframe 仍唯一后，原子恢复该任务记录，再从旧页进行可信 Enter 重连。身份校验和自动接回成功场景不变；若恢复前任务身份或临时绑定已变化，夹具拒绝覆盖并保留运行证据。复现命令仍为上方标准场景选择器；可设置 `SINITEK_LOOP_CONTINUE_TEMP_ROOT` 指向 `~/work/tmp/YYYYMMDD/<短目录>`，并将 `SINITEK_LOOP_CONTINUE_TMPDIR` 指向经验证足够短的临时目录，规避 macOS Unix socket 路径限制。
- **原主 Tab 缺失，原会话无遮蔽**。运行 `node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=classic-group-continue-crash-missing-main-auto-restore`。首轮应用退出并排空后移除合成主标签记录，保留原群聊和原生会话消息。启动若提前重建了主标签，通过侧栏关闭该空闲标签。点击前要求侧栏和持久记录都无原标签、原会话标签数为零，且精确原任务主消息仍在。点击后核对唯一新标签、原任务和原生会话，以及重复操作后的最终账本。
- **原主 Tab 缺失，原会话被较新停止任务遮蔽**。从独立构建副本运行 `node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=classic-group-continue-crash-missing-shadowed-main-auto-restore`。沿用缺失标签的准备步骤，在首轮进程组排空后写入独立的合成停止对照和对应主标记，保留原任务消息与顺序。点击前重新确认侧栏和持久记录均无旧标签、原会话标签数为零、无关对话仍选中、原群聊编辑器和 Webview 各一个且任务 ID 精确。要求同工作区、CLI 和原生会话的对照记录为 `stopped`，对照的精确 `main` 标记晚于原任务的精确 `main` 标记，且 `laterControlIsLatestMainMarker` 为真。继续后须只重建一个原会话标签，原任务恢复运行，对照仍停止。重复操作前后均须为一次续跑，最终 `continueSessions` 仅含原生主会话。
- **原生主消息身份与续跑账本**。在首次点击前读取 `nativeMainMessageEvidence`。`originalMessagesPresent` 仅表示先前记录的消息 ID 仍存在，不单独证明消息属于原任务 main。身份依据是 `messagesReadable` 为真且 `originalMainMarkerPresent` 为真，该标记按原任务的 `loopTaskId` 与 `taskRole: "main"` 精确匹配。再核对 `laterControlMainMarkerPresent`、`laterControlStopped` 和 `laterControlFollowsOriginalMainMarker`，确认同会话中较新的停止对照。顺序字段为 `null` 或消息不可读时，顺序未知，不能当作身份/顺序通过；证据字段缺失也不算通过。此身份取证不表示已经续跑。点击后的原生会话替身账本须完整且无损坏，`continueCalls` 恰为 1，`continueSessions` 恰为只含原主会话 ID 的数组；缺失、损坏或空值不满足恰好一次投递。

## 最近一次 Loop+/Codex 原生源码验证

2026-11-17 Round 17：显式依赖及补充四项验收实现、局部夹具和约定 macOS 源码范围已通过主审，见[唯一归档 feature 计划](exec-plans/completed/2026-11/2026-11-17-feature-loop-plus-explicit-dependencies.md#最终-macos-原生证据及边界)。在实际仓库一次执行 `python3 verify_mac.py --report <全新临时目录>/verification.json`，默认三轮、退出 0；标准 build 成功，75 文件 1350/1350，无失败/取消/跳过/TODO，五项存储/交接/完成门禁均实际列入。三轮 pool 与公共 runner 的交接、原进程退出、stdio 关闭、临时目录清理和监督收尾全部通过。环境为 macOS 15.6.1 arm64、Node 24.22.2、npm 11.19.1、默认 PATH Codex 0.167.2；未减少轮数、换 CLI、预热构建或调用付费模型。局部冻结批次夹具显式 `subtaskRoundLimit=100`，生产默认 200 不变；隔离真实 TypeScript 编译及精确定向 1 项通过。

报告稳定后四处外部测试变化，加上主审观察到的 `loopPromptQueue.test.ts`、`opencodeloopmodewebview.test.ts`、`conversationTabLock.test.ts` 三处后到夹具变化，共七处均不在此次 75 文件清单；产品源码、规定回归源文件、脚本和构建配置在指纹核对时仍匹配。入口后共享 dist 已被其它构建接管；原始执行通过事实保留，但不能证明七处外部测试当前内容或当前 dist。`fullyVerified=false`；Windows、已安装扩展/图形宿主、真实模型完整业务任务、其它 CLI 及全仓单测未覆盖，不宣称发布或整仓完全验证。此前入口的 1322 通过/1 失败（生命周期恢复）与随后 1349 通过/1 失败（局部预算夹具）及修复按原因保留于归档计划，不与本次 1350 相加；未变范围的 Dependencies、adapter、存储和宿主报告继续复用。本次最终文档仍待独立主审。

### 历史记录：2026-11-16

2026-11-16 Round 10：在实际共享仓库运行 `python3 verify_mac.py --report <全新临时路径>/verification.json`，默认三轮，退出 0。macOS arm64 / Node v24.22.2 / 默认 PATH Codex 0.167.2；源码 1.9.9、commit `c9c135fe935d6a016cb2b28ac4b31c827ab4e990`、dirty=true。71 个必要回归文件共 1209/1209，无失败/取消/跳过/TODO，包含五项存储/交接/完成门禁文件。三轮专属进程原会话交接 44/49/42ms，公共 runner 46ms，均确认真实 `process/exit` 后恢复及其它会话保留；四组退出/stdio/临时目录清理通过，20 个自有诊断 PID 已不存在。检测前后 693 个源码/测试/脚本指纹一致。三份报告及完整边界见[本地开发手册](runbooks/local-development.md#loopcodex-一键修复检测macos--windows)。`fullyVerified=false`；主审已接受本次源码修复、公共契约及上述 macOS 约定范围，收口见[已归档修复计划](exec-plans/completed/2026-11/2026-11-16-bugfix-loop-handoff-contracts.md)。Windows 原生仍由用户另机验证；真实模型、已安装扩展/图形宿主端到端、其它平台/CLI 及全仓单测未执行，属于覆盖限制，不表示本次约定修复尚未完成。

## 什么情况下默认要补单元测试

- 新增或修改稳定业务逻辑、领域规则、状态转换、计算逻辑。
- 新增或修改输入边界校验、权限判断、序列化/反序列化、适配器逻辑。
- 修复明确可复现的 bug，且该 bug 可以通过小范围自动化断言稳定复现。
- 抽取共享工具、SDK、公共组件行为或错误模型。

## 最低覆盖要求

- 至少覆盖一个成功路径。
- 至少覆盖一个边界条件或空值场景。
- 至少覆盖一个失败路径、拒绝路径或异常路径。
- 对已知回归问题，至少补一条能防止再次出现的回归用例。

## 任务后自动单元自测

有一定复杂度的功能、非平凡 bug 修复、稳定逻辑调整、共享工具抽取完成后，代理必须主动执行单元自测，而不是只说明“建议测试”。

执行顺序按项目实际情况选择，优先级从高到低：

1. 本次新增或修改测试的最小相关命令。
2. 被改模块、包、应用或业务域的单元测试命令。
3. 项目文档、局部 `AGENTS.md`、CI 配置或脚本中声明的统一单元测试命令。
4. 如果没有现成命令，至少说明已检查哪些入口、为什么无法稳定执行，以及后续最小补齐动作。

自测记录至少写清：

- 实际运行的命令。
- 结果是通过、失败、无法运行还是部分运行。
- 失败时的关键错误摘要。
- 未覆盖的风险和后续动作。

## 单测失败后的处理策略

单测失败不能直接归因为“测试坏了”，也不能为了绿灯改无关代码。先按下面类型判断：

- **实现缺陷**：新代码行为不符合需求、规格或既有契约。修实现，重跑相关单测。
- **测试断言过期**：需求或公开契约已经明确变化，旧断言不再成立。更新测试表达的新行为，保留必要的回归用例，重跑相关单测。
- **夹具或测试数据问题**：测试准备数据、mock、fixture、时钟、随机性、隔离性不符合当前契约。优先修夹具，不把业务代码改成迎合坏夹具。
- **环境或依赖问题**：缺少服务、依赖未安装、权限、网络、平台差异、缓存污染导致无法稳定执行。记录证据、影响范围和最小恢复动作；能局部绕开时只运行不依赖该环境的最小相关单测。
- **历史失败或范围外失败**：失败与本次改动无关且可由已有记录、基线或对比命令证明。记录证据，不在本次任务里扩大修复范围；如果风险高，写入执行计划或技术债跟踪。

每次修复后都要重新执行最小相关单测。若连续修复仍失败，应缩小到单个用例、读取失败上下文，再决定继续修复、记录阻塞或请求人工确认。

## 可以暂不补的情况

- 纯文案改动、纯静态排版调整、无行为变化的结构整理。
- 当前仓库还没有对应测试基建，且本次任务范围也不适合顺手引入整套框架。
- 依赖外部系统、真实环境或高成本夹具，短期内无法稳定自动化。

以上情况也不能直接跳过，必须在执行计划、任务收尾或相关规格里写清：

- 为什么本次没补
- 风险是什么
- 后续最小补齐动作是什么

## 目录与命名建议

- 优先让测试与被测代码在目录结构上可映射，避免散乱堆放。
- 如果技术栈支持 colocate，则测试文件应尽量贴近被测模块。
- 如果技术栈偏向集中式测试目录，则 `tests/` 应镜像业务域或模块边界。
- 测试名称要表达行为，而不是只写实现细节。

## 与计划和收尾的联动

- 执行计划必须记录：本次改动涉及哪些单元测试、已经验证了什么、还没验证什么。
- 有一定复杂度的功能完成后，执行计划或收尾说明必须记录单元自测命令和结果。
- 如果单测失败后自动修复，记录失败类型、修复动作和最终重跑结果。
- 功能或行为变更若会影响用户可见能力，应同时同步功能清单，避免“有测试没清单”或“有清单没测试”。
- 收尾时至少说明：运行了哪些测试命令、没运行哪些、原因是什么。

## 明确禁止

- 不要用手工点点点代替本可自动化的单元测试。
- 不要把端到端测试当作所有逻辑问题的唯一护栏。
- 不要把生产数据、密钥、客户真实数据当作测试夹具。

## 当前仍需持续补齐的内容

- 新增稳定能力时保持测试文件与被测模块可映射。
- 对依赖真实 CLI / Webview 状态的历史问题，优先补可自动化的回归测试，再用本机真实验证覆盖环境差异。
- 若新增 CI 或测试分组，必须同步本文件、相关局部 `AGENTS.md` 或运行手册。
