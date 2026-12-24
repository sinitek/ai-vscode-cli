# 本地开发与打包手册

本文档吸收了原 `docs/DEBUG.md`、`docs/DEVELOPMENT.md` 以及旧开发手册中仍有效的运行方式，作为当前仓库的本地开发 runbook。

## 适用范围

- 本地开发 VS Code 插件
- 调试 Webview 与 Extension Host
- 打包导出 VSIX

## 日常开发命令

### 1. 安装依赖

```bash
npm install
```

### 2. 构建插件

```bash
npm run build
```

开发构建会保留 `dist/` 中已有的文件，类型检查失败时保留上一次输出。涉及删除或重命名源码时，可在开发宿主退出后运行 `npm run clean && npm run build`。VSIX 打包入口 `vscode:prepublish` 会先清理旧产物，应在独立副本执行。

### 3. 开发期持续编译

```bash
npm run watch
```

### 4. 同步内置官方 Skills 快照

```bash
npm run sync:official-skills
```

默认会刷新 Claude / Codex 的内置官方 Skills 归档，并输出 OpenCode 空平台占位。Gemini 已从当前配置中心支持范围移除，仓库不再保留 Gemini 官方 extensions 的 ZIP 快照或同步参数。

如需审计历史 Gemini catalog 与快照变更，只查 Git 历史，不要恢复 `media/official-skills/gemini`，也不要放回当前 VSIX。

> 说明：当前同步脚本只接受 Claude、Codex、OpenCode；历史 Gemini 资料不属于当前 catalog、打包资源或可执行维护路径。

### 5. 验证 Loop 子任务规则隔离

Loop 主任务保持真实工作区和项目规则。Loop 子任务必须从临时隔离根执行，根 `AGENTS.md`、`CLAUDE.md` 和项目 Skills 目录不得暴露给子 CLI。修改该边界后执行：

```bash
npm run build
node --test \
  dist/test/loop/loopSubtaskExecutionRoot.test.js \
  dist/test/cli/opencodeCommandRunner.test.js \
  dist/test/loop/loopPromptBuilders.test.js \
  dist/test/loop/loopPromptQueue.test.js \
  dist/test/loop/loopMainFailure.test.js \
  dist/test/loop/loopSubtaskThinking.test.js
```

#### DSH Loop+ 真实会话续接验证

已有可用的本机 DSH、激活档案和凭据后，构建并显式启用真实测试（会向当前配置的模型服务发送两个子任务请求，可能产生费用）：

```bash
npm run build
SINITEK_DSH_LOOP_LIVE=1 node --test dist/test/extensionHost/dshLoopSessionResumeLive.test.js
```

PowerShell 先设置 `$env:SINITEK_DSH_LOOP_LIVE='1'`，再运行相同 `node --test` 命令；结束后用 `Remove-Item Env:SINITEK_DSH_LOOP_LIVE` 取消。可选 `SINITEK_DSH_COMMAND` 指向要测试的 DSH 可执行文件。未显式开启时这些测试默认跳过。

测试只读取本机激活的 `active-profile.json` 和 `active-patch.yaml`，凭据仅注入新 DSH 子进程环境；会话、文件和 HOME 全部使用独立临时目录并在测试后清理，不改用户配置或已有会话。第一项真实协议测试确认换 cwd 拒绝、原 cwd 恢复；第二项用生产 Loop+ 调度适配器和 DSH 执行策略，以脚本主模型触发失败验收，再销毁原进程，让真实 DSH 续接并凭上一轮仅在上下文中提供的校验码修复文件。输出只记录断言结果，不输出配置、凭据或模型正文。图形 Extension Development Host 点击和真实主模型决策不在此用例范围内。

#### Loop+/Codex 一键修复检测（macOS / Windows）

前置条件：安装项目要求的 Node.js/npm、git、Codex，并已在仓库安装依赖。macOS 终端、Windows PowerShell 和 CMD 使用同一命令：

```text
npm run verify:loop-plus
```

根目录另提供 Python 3.9+ 入口，复用同一检测流程，不额外安装依赖或改变验收范围：

```text
macOS：python3 verify_mac.py
Windows：python verify_win.py
```

参数直接透传，例如 `python3 verify_mac.py --codex "/opt/local CLI/bin/codex" --runs 3 --report "/tmp/loop-fix.json"`；Windows 使用 `python verify_win.py --codex "C:\Program Files\Codex\codex.cmd" --report "C:\Temp\loop-fix.json"`。`--help` 查看同一份参数说明，不开始检测。入口按自身位置定位仓库，不依赖当前目录；保留检测退出码，中断返回 130，找不到 Node 或脚本时返回 1。它们不是独立安装包，仍需完整仓库、Node/npm、git、Codex 与已安装的项目依赖。

也可双击 `scripts/verify_loop_plus_fix.command`（macOS）或 `scripts/verify_loop_plus_fix.cmd`（Windows）。启动器不依赖当前工作目录，转发参数并保留检测退出码；Windows 无参数双击时暂停供查看结果。macOS 如未保留可执行权限，使用 `bash scripts/verify_loop_plus_fix.command`。需要显式原生入口时运行 `node scripts/verify_loop_plus_fix.js --live`；`--help` 不构建、不启动 Codex。

确认支持即时卸载的版本保留共享池，pool 默认三轮约需 3–5 分钟（每轮约 60 秒的原生默认延迟）；旧版/未知能力使用专属进程并确认原进程实际退出，不强行注入未知参数、不换新 CLI、不以缩短等待伪造释放。自动顺序执行：

1. 构建当前源码，定位实际 Codex 可执行文件并记录版本、平台、架构、源码版本、commit 和 dirty。
2. 执行必要回归集：同 session 并发所有权、迟到回调、完成摘要轮次边界、面板状态恢复、正常关闭与失败保留 Tab、主任务不可重试错误仅调用一次/普通错误五次暂停/原因展示、原会话交接及检测脚本自身。主子交接与验收另覆盖模型路由与切换续跑、验收 JSON 协议与修复提示、验收方案与反馈、新批次依赖优先/四项上限、冻结前缀事件归属及最终完成门禁、停止接线和崩溃后完成回报。显式存储与交接门禁清单还必须包含 `loop/loopTaskStore.test.js`、`loop/loopTaskStoreCoreCoverage.test.js`、`loop/loopTaskStorePersistence.test.js`、`extensionHost/loopPlusHandoffContracts.test.js`、`extensionHost/loopPlusAcceptanceCompletionGate.test.js`（均位于 `dist/test/`）；缺少任一文件立即失败。
3. 按实际能力重复原 thread 交接与完整清理：共享池复现真实 writer 冲突，保留旧进程另一 thread；专属策略实际拒绝其它 owner，确认目标原进程退出后恢复，同样保留另一原会话的进程。ACK、kill 请求或逻辑关闭不算释放。
4. 通过公共 runner 和实际版本能力探测，检查真实释放先于恢复、另一 thread 继续运行、探测/运行子进程退出、stdio 关闭和临时目录删除。能力未知不强行启用 `thread_unload_delay_secs=0`。

检测不调用真实模型、不读写真实任务/会话、不自动安装或重载扩展、不发布。默认用插件相同的命令解析规则解析 `codex`，**不读取激活档案中的自定义命令**；有自定义配置时应显式传入插件实际使用的路径。`--codex` 优先于 `CODEX_COMMAND`，两者均未指定时才解析默认命令。版本检查及全部原生阶段固定使用同一路径。带空格路径必须加引号，例如：

```text
npm run verify:loop-plus -- --codex "C:\Program Files\Codex\codex.cmd" --report "C:\Temp\loop-fix.json"
npm run verify:loop-plus -- --codex "/opt/local CLI/bin/codex" --report "/tmp/loop-fix.json"
```

以上是路径格式示例，使用前替换为真实路径；`--codex` 只接受可执行文件路径，不接受带配置参数的整段命令。可用 `--runs 1` 做快速诊断（允许 1–20）；报告记录实际轮数，单轮通过不能替代默认三轮验收。

默认报告位于系统临时目录，终端输出具体位置。`--report <文件.json>` 同时生成同名 `.log` 阶段日志与 `.runner.json` 公共 runner 详细协议报告；已有任一文件时拒绝启动，避免覆盖证据。失败发生在公共 runner 前时没有该阶段报告，不伪造通过。报告保留失败阶段、退出码、监督/清理证据、单测统计和每轮结果；`checks` 中 `name=regression` 的 `evidence.files` 列出实际执行的测试文件（仓库相对路径，统一使用 `/`），便于核对本次覆盖范围。

- **退出 1 / `passed=false`**：任一步失败、单测跳过/取消/TODO、缺失或不一致的协议证据、非正常退出、输出未完成或清理未确认。不能只凭某条 `handoff_verified` 或退出码 0 判定成功。查看报告和日志，不要静默换另一版本的 Codex 让结果变绿。
- **退出 0 / `passed=true`**：只代表该报告所列平台、源码和 Codex 版本的必要回归与隔离运行时通过。`fullyVerified=false` 与 `notCovered` 始终保留：本入口没有验证已安装扩展、真实 VS Code 多窗口/成功自动关闭 Tab、真实模型完整任务、其它平台、其它 CLI 或全仓单测。
- 要判断跨平台是否完全修复，需在 macOS 与 Windows 对同一源码分别运行并保留报告，再对实际安装的新扩展补做真实 Loop+ 端到端验收：运行中不得假完成；同 session 重复继续不能打断原调用；正常完成自动关闭子 Tab；失败保持失败且保留证据。未执行的项目不得写成已通过。

Windows 用户请把**同一轮最终源码**放在另一台 Windows 机器，安装 Python 3.9+、项目要求的 Node/npm、git、Codex，并在仓库目录安装项目依赖。PowerShell 示例（将路径替换为实际目录；报告文件名每次使用新名称）：

```powershell
Set-Location "C:\work\sinitek cli"
npm install
$report = Join-Path $env:TEMP ("loop-plus-windows-" + [guid]::NewGuid().ToString() + ".json")
python verify_win.py --report "$report"
$LASTEXITCODE
```

不传 `--runs` 即默认三轮；若不用 `--report`，从终端读取系统临时目录下的报告位置。成功标准为退出码 `0`、JSON 的 `passed=true`，必要回归无失败/跳过/取消/TODO、`evidence.files` 包含上述五项、三轮 pool 与公共 runner 均通过，且进程退出、stdio 关闭与临时目录删除证据完整。请保留 `.json`、`.log`、`.runner.json` 三份文件；`fullyVerified` 仍须为 `false`，覆盖边界见前述 `notCovered`。若失败，保留失败报告交回排查，不换另一个 CLI 覆盖结果。未显式 `--codex` 时保留默认 CLI 解析；插件实际使用自定义路径时，使用上面的加引号路径方法。

最终源码检测应从实际仓库串行运行 `python3 verify_mac.py`（默认三轮，可用 `--report` 指定全新报告路径），由入口自身执行一次标准构建和必要回归，无需预热 build。共享 `dist/` 在同一阶段必须指定单一构建/验证执行者，其它执行者使用唯一临时副本并保留脚本相对结构。验证记录遵循[测试基线](../TESTING.md)，不额外采集或核对文件指纹，正常并行修改不作为额外补跑的依据。入口自身 Node/Python 回归只验证检测流程及失败边界，不能代替默认三轮平台入口，也不能代替 Windows 本机或真实扩展验收。

旧 `verify_codex_thread_handoff.js` / `verify_codex_thread_handoff_acceptance.js` 仅保留 pool 专项诊断；`verify_codex_runner_unload.js` 为公共 runner 专项诊断。判断此次完整源码修复优先使用统一入口，不能只跑旧脚本。

本入口属于开发测试工具，不新增插件用户可见能力；本次脚本优化无需再次变更功能清单，前一轮运行时修复的功能条目仍为事实来源。

2026-11-17 Round 17：显式依赖及补充四项验收实现、局部夹具和约定 macOS 源码范围已通过主审，见[唯一归档 feature 计划](../exec-plans/completed/2026-11/2026-11-17-feature-loop-plus-explicit-dependencies.md#最终-macos-原生证据及边界)。在实际仓库一次执行 `python3 verify_mac.py --report <全新临时目录>/verification.json`，默认三轮、退出 0；标准 build 成功，75 文件 1350/1350，无失败/取消/跳过/TODO，五项存储/交接/完成门禁均实际列入。三轮 pool 与公共 runner 的交接、原进程退出、stdio 关闭、临时目录清理和监督收尾全部通过。环境为 macOS 15.6.1 arm64、Node 24.22.2、npm 11.19.1、默认 PATH Codex 0.167.2；未减少轮数、换 CLI、预热构建或调用付费模型。局部冻结批次夹具显式 `subtaskRoundLimit=100`，生产默认 200 不变；隔离真实 TypeScript 编译及精确定向 1 项通过。

报告稳定后四处外部测试变化，加上主审观察到的 `loopPromptQueue.test.ts`、`opencodeloopmodewebview.test.ts`、`conversationTabLock.test.ts` 三处后到夹具变化，共七处均不在此次 75 文件清单；产品源码、规定回归源文件、脚本和构建配置在指纹核对时仍匹配。入口后共享 dist 已被其它构建接管；原始执行通过事实保留，但不能证明七处外部测试当前内容或当前 dist。`fullyVerified=false`；Windows、已安装扩展/图形宿主、真实模型完整业务任务、其它 CLI 及全仓单测未覆盖，不宣称发布或整仓完全验证。此前入口的 1322 通过/1 失败（生命周期恢复）与随后 1349 通过/1 失败（局部预算夹具）及修复按原因保留于归档计划，不与本次 1350 相加；未变范围的 Dependencies、adapter、存储和宿主报告继续复用。本次最终文档仍待独立主审。

历史记录保留如下，统计均为各次独立执行。

2026-11-13 本机验证：macOS arm64 / Node 24.22.2，显式固定 Codex 0.167.0，默认三轮完整入口退出 0；构建通过，必要回归 717/717（无跳过），pool 交接耗时 60080 / 60048 / 60037ms，公共 runner 以真实 `thread/closed` 在 26ms 后交接。四组进程退出、stdio 关闭、临时目录删除均确认，另核对自有 PID 已不存在；重复指定已有报告时退出 1 且文件未改。ontology 校验与 9 项 Python 测试通过，启动器本机帮助调用及语法检查通过。检测暴露的空白命令能力探测已修复并补回归：空白不再默认探测另一个 Codex。

本机默认命令解析另有 Codex 0.145.0，与显式通过的 0.167.0 不同；上述通过记录不覆盖 0.145.0，更不能反推历史任务的实际版本。Windows 启动参数及失败收尾有自动化断言，但 Windows 原生运行和真实安装扩展的 Loop+ 端到端验收未执行。全仓单测不在本入口范围，不能把必要回归通过写成全仓通过。

2026-11-16 复验：macOS arm64 / Node 24.22.2，`python3 verify_mac.py` 默认解析 Codex 0.167.2。原清单 900/900 通过后，补入 15 个已有交接、验收及恢复测试文件；补充范围与检测器最小回归 229/229、Python 入口 11/11 通过。修改后完整入口重新构建并退出 0，66 个文件共 1114/1114 通过，无失败、跳过、取消或 TODO。当前能力探测使用专属进程策略，三轮原会话交接为 41/44/41ms，公共 runner 为 44ms，均取得原进程实际退出证据；四组清理通过，另核对 16 个自有 PID 已不存在、临时目录已删除及报告文件清单有效。ontology 与差异空白校验通过。本次只补齐开发检测范围和报告，不改变插件行为，功能清单和业务 ontology 无需更新；未执行 Windows 原生、真实模型或已安装扩展端到端验收。

2026-11-16 Round 10 最终源码隔离运行时检测：从 `/Users/fangjiawei/sinitek/sinitek-ai-vscode-cli_2` 执行 `python3 verify_mac.py --report /var/folders/49/shyk0sxs3qg15d9w_npw48z80000gn/T/loop-final-macos-round10-cpaevitv/verification.json`，未指定 `--runs` 或 `--codex`，03:46:23–03:47:13 UTC，退出 0。实际环境 macOS arm64、Node v24.22.2、源码版本 1.9.9、commit `c9c135fe935d6a016cb2b28ac4b31c827ab4e990`、dirty=true；默认配置 `codex` 经 PATH 解析为 `/Users/fangjiawei/.nvm/versions/node/v24.22.2/bin/codex`，版本 0.167.2，全阶段固定同一路径。入口标准 build 通过，71 个必要回归文件 1209/1209，fail/cancelled/skipped/todo 全为 0；报告执行清单与实际 Node 参数一致，包含上述五项必跑文件。

能力探测为 unknown，按既有策略使用专属进程，没有强行启用零延迟。三轮 pool 原会话交接分别为 44/49/42ms，公共 runner 为 46ms；均确认原进程实际 `process/exit` 后恢复原 thread，另一会话继续运行。公共 runner 的释放/恢复/另一会话继续协议序号为 43/46/64，四个被监督验证进程正常退出、输出关闭且未强制终止；四组清理均确认退出、stdio 关闭与临时目录删除，另以 signal 0 只读核对 16 个 Codex 子进程和 4 个自有验证进程 PID 已不存在。检测前后 693 个源码/测试/脚本文件 SHA-256 一致。

本次三份报告（系统临时目录证据，需保留备查）：

- JSON：`/var/folders/49/shyk0sxs3qg15d9w_npw48z80000gn/T/loop-final-macos-round10-cpaevitv/verification.json`
- 阶段日志：`/var/folders/49/shyk0sxs3qg15d9w_npw48z80000gn/T/loop-final-macos-round10-cpaevitv/verification.log`
- 公共 runner：`/var/folders/49/shyk0sxs3qg15d9w_npw48z80000gn/T/loop-final-macos-round10-cpaevitv/verification.runner.json`

同目录 `console.log`、`source-before.json`、`source-after.json` 与 `evidence-audit.json` 提供额外核对依据。本次 `passed=true`、`fullyVerified=false`，只覆盖所列 macOS 源码与真实 Codex 进程/本机模拟模型隔离运行时；不覆盖 Windows 原生、真实模型完整任务、已安装扩展/图形宿主或全仓单测。主审已接受本次源码修复、公共契约及上述 macOS 约定范围，收口见[已归档修复计划](../exec-plans/completed/2026-11/2026-11-16-bugfix-loop-handoff-contracts.md)。Windows 仍需用户在另一台机器对同一源码运行 `python verify_win.py` 并保留三份实际报告；Windows、真实模型、已安装扩展/图形宿主、其它平台/CLI 及全仓单测的未测状态属于覆盖限制，不表示本次约定修复仍未完成。本次 1209/1209 是一次真实执行统计，不与此前独立存储、scheduler、宿主或入口结果相加。

### 6. 一键启动开发主机（Windows / macOS / Linux）

需要 Python 3.9+、Node.js/npm 和 VS Code。Windows 运行：

```powershell
python run_dev.py
```

macOS / Linux 运行：

```bash
python3 run_dev.py
```

该脚本会：

- 按本机 `node_modules` 布局安装依赖：已有 pnpm 布局且本机有 pnpm 时用 `pnpm install`，否则用 `npm install --no-fund`（仅关闭赞助提示，保留警告和错误）
- 若本机是 pnpm 布局但没有 pnpm，会删除该 `node_modules` 后改走 `npm install`，避免直接混用
- 不自动执行构建，直接启动 VS Code 开发宿主；需要更新 `dist/` 时请单独运行 `npm run build` 或 `npm run watch`
- 以 `--new-window --extensionDevelopmentPath` 方式在独立窗口启动 VS Code

脚本始终以脚本所在仓库为工作目录，支持从其他目录启动。macOS 优先使用 `/Applications/Visual Studio Code.app` 内置的 `code`；其他情况查找 PATH，Windows 还会查找用户安装目录和 Program Files 中的 `code.cmd`。

可用 `--code` 指定 VS Code 命令路径；依赖已准备好时可用 `--skip-install` 跳过依赖安装：

```powershell
python run_dev.py --skip-install
python run_dev.py --code "C:\Program Files\Microsoft VS Code\bin\code.cmd"
```

`package-lock.json` / `pnpm-lock.yaml` / `yarn.lock` 因机器环境而异，已加入 `.gitignore`，不要提交。不要在 pnpm 的 `node_modules` 上手动执行 `npm install`。

如果脚本找不到 `code` 命令，会在安装依赖前退出，并提示配置 PATH 或通过 `--code` 指定命令路径。

#### npm 安装与构建警告

- `Unknown user config` 指向用户级配置。用 `npm config get userconfig` 定位文件，先在仓库外备份，再移除废弃的 `sass_binary_site`、`always-auth`，保留 registry、认证和其他配置。嵌套的 `npm run clean` 也会读取配置，因此同一问题可能重复显示为 `Unknown user config` 和 `Unknown env config`；如果清理后仍有 `Unknown env config`，检查启动环境中是否单独设置了对应的 `npm_config_*` 变量。
- `not yet covered by allowScripts` 表示 npm 跳过了未获准的依赖安装脚本。项目的 `allowScripts` 只按确切版本放行已核对的 VSCE 签名工具和系统凭据存储依赖。依赖升级后用 `npm install-scripts ls` 查看未覆盖项，核对来源和脚本后再按包更新放行，不要全量批准。

### 7. 统计代码行数

```bash
npm run stats:loc
```

默认统计 `src` 与 `media`。行数会去掉空行和注释，源码与单测分开汇总后再合计；第三方目录、压缩/生成文件、二进制和非代码文件会被跳过。可加 `--by-file` 看每个文件，或 `--json` 做机器可读输出：

```bash
node scripts/count_effective_loc.js --by-file
node scripts/count_effective_loc.js --json
```

## 推荐调试流程

### Extension Host 调试

1. 在仓库根目录执行 `npm run build`
2. 用 VS Code 打开当前仓库
3. 按 `F5` 启动 Extension Development Host
4. 在新的开发主机窗口中验证侧边栏、命令和 Webview 行为

macOS 自动化模拟宿主（含 VSIX 安装后的首次打开和重启）使用临时 HOME，并将 `scripts/fixtures/vscode_smoke_args.cjs` 的 `smokeSecretStorageArgs()` 展开到 VS Code 应用参数中。`--use-inmemory-secretstorage` 隔离扩展密钥，`--use-mock-keychain` 隔离 Chromium 的钥匙串访问。若出现「重设」和系统密码窗口，可按启动时段核对 macOS 统一日志中的 `loginKC:queryCreate`、`loginKC:showPasswordUI`，以及 Code 进程的 `KClogin` 事件。修正测试入口后用两个全新临时 HOME 连续验证。

性能排查查看 `~/.sinitek_cli/logs/sinitek-cli.performance.*.log`。调试日志默认开启时会记录执行模式、阶段、结果和耗时，可通过 Trace ID 关联同次调用；关闭调试后不写性能日志。错误日志不受该开关影响。日志按 `historyRetentionDays` 自动清理。

### 本地临时会话无法续接

在 `~/.sinitek_cli/logs/sinitek-cli.*.log` 中搜索以下事件，按时间和 `tabId` 或会话 ID 串联。错误事件无需开启调试日志，成功的会话迁移仅在调试开启时记录。

- `interactive-cli-command-start-failed` 的 `reason=command-not-found` 表示 CLI 命令未找到。
- `interactive-session-resume-blocked` 的 `reason=missing-remote-id` 表示本地历史缺少可续接的原生会话 ID。不要手工补写映射绕过拒绝。
- `session-local-promoted` 记录本地会话、目标会话、迁移来源和受影响的 `updatedTabIds`，用于核对任务与标签是否仍对应预期会话。

- `session-messages-read-error`、`session-messages-write-error` 或 `session-file-write-error` 出现在迁移期间时，分别核对来源与目标消息、消息写入和工作区索引。保留原文件与映射，恢复读写后用原会话重试。
- `session-migration-cleanup-deferred` 表示备份更新或后续清理未确认。磁盘索引可能已接管，保留来源供旧备份恢复。`session-retention-workspace-skipped` 会记录未确认备份导致的跳过。验证故障恢复时使用隔离夹具重启并检查目标历史完整性，不手工删除来源。[本地会话迁移的提交顺序](../design-docs/session-message-repository.md#本地会话迁移的提交顺序)

### 共享文件锁恢复

运行记录 `~/.sinitek_cli/tasks.json.lock`、工作区设置文件旁的 `.lock` 及全局工具设置 `~/.sinitek_cli/settings.json.lock` 使用 `src/shared/fileLock.ts`。采集故障时先核对报错来自运行记录、工作区设置或工具设置。Loop/Loop+ 任务身份目录另有 `loop-task-identities/transaction.lock` 和 `catalog.json`，诊断见下节。

争用方以版本、平台与主机名、PID、进程启动身份及 token 核对旧锁。同主机上仅当 PID 已不存在或可验证的启动身份不同，才争取 `<lock>.<ownerToken>.recover`。原认领进程已退出时，下一代排他创建 `<lock>.<ownerToken>.recover.<previousClaimToken>`。最多检查 32 个认领路径。已退出的祖先认领保留至旧锁删除，删除前复核设备、inode 和文件内容。回收以后仍需排他创建新锁。

争用预算为 1.5 秒，轮询间隔最多 25 毫秒。一次检查未能回收时，至少等待 250 毫秒才再次检查。当前进程的启动身份成功后缓存，失败间隔 5 秒重试。身份不可用时仍可排他创建新锁，写入的 `processStart: null` 留给人工处置。macOS 和 Windows 的身份查询子进程超时为 500 毫秒与剩余争用预算的较小值。Linux 身份含 boot ID、PID namespace 和启动 ticks，boot ID 或 namespace 不一致时拒绝判定原进程已退出。macOS 的 `ps lstart` 为秒精度，同秒 PID 复用可能保守拒绝回收。Windows 使用 PowerShell 读取 UTC 启动 ticks。Linux 和 Windows 分支现有验证为合成输入，原生恢复待验证。

以上人工处置说明适用于 `src/shared/fileLock.ts` 管理的运行记录、工作区设置和工具设置锁。Loop / Loop+ 任务身份目录使用独立的事务锁恢复规则。

#### Loop/Loop+ 身份事务锁恢复

经典 Loop 和 Loop+ 共用 `~/.sinitek_cli/loop-task-identities/transaction.lock`，用它串行更新身份目录及任务记录位置映射。正常和带 owner marker 的锁按既有同机进程身份、排他认领和文件身份校验回收。兼容旧版留下的 0 字节锁时，必须先确认目标是支持的本机文件系统，再由操作系统查询打开该文件的进程；只有查询成功且没有持有进程、锁文件设备/inode/时间身份连续未变，并成功取得排他恢复认领时才自动移除。

macOS 和 Linux 使用 `lsof` 检查句柄，Windows 在固定 NTFS/ReFS 卷上使用 Restart Manager。远程或未知文件系统、系统工具缺失或超时、句柄结果不确定、发现任一持有进程时都保留原锁并拒绝写入。锁龄、空内容或一次无句柄结果不能单独授权删除；不清理任务记录、身份目录或其它锁。自动恢复回归命令见[测试基线](../TESTING.md#测试基线)。

### Loop+ 持久化中断诊断

按原任务 ID 及同一子任务的 `attemptId` 查 `loop-plus-acceptance-withheld`（验收提交被拒及原因）、`loop-plus-finish-checkpointed`（完成回执已保存）、`loop-plus-orphan-queued-for-review`（失联成员已入待验收）和 `loop-plus-main-woken`（从持久快照恢复主任务）。用 `userStopSource` 区分用户手动中止，查看冻结批次、同级回执和运行 Tab 确认验收进度。宿主巡检只处理 AI 助手面板中仍打开且首次中断不超过一小时的主任务 Tab；重复自动续跑沿用首次中断时间，关闭的标签不重新创建，超时及旧数据无可靠中断时间时只能显式继续。可用 `node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=group-watchdog-crash` 在隔离的 VS Code 宿主中复验：两个原 attempt 进入验收、未选中的原主标签恢复一次、已关闭主标签任务不变及群聊中止来源正确。

排查子任务 Tab 积压时，在普通日志及同日分卷里按 `attemptId` 搜索。默认调试配置下，`loop-plus-subtask-tab-bound` 将本次派发和 `tabId` 关联，可用该标签核对 `runPrompt-interactive-start` 和 `conversation-tab-close`。巡检判定执行失联时写 `loop-plus-attempt-lost`，关闭调试日志后也会保留。按 `source` 和 `outcome` 查看巡检路径和执行结果，`closeRequested=false` 表示本次失联处置没有请求关页。后续关页仍按该标签的关闭记录核对。

有本次执行句柄时，`stage` 和 `stageElapsedMs` 标出最后进入的阶段和停留毫秒数，例如配置读取（`read-config`）、会话解析（`resolve-session`）、会话接管（`take-over-session`）或交互运行已注册（`run-registered`）。`openTabCount` 为当前窗口的对话标签总数。按 `pid` 对照 `hostRssMiB` 以及本次执行期间的宿主 CPU 毫秒数 `hostCpuMs` 与经过时间 `attemptElapsedMs`；并行执行的采样区间可能重叠。宿主重建后若 `handleState=missing`，上一次执行的内存阶段和 CPU 耗时无法恢复。

排查中断卡时，先按卡片更新时间定位 `loop-task-runtime-state-reconciled`，再按逻辑子任务查其后各次派发与验收。旧版 `loop-task-owner-route-rejected` 中的 `pid` 指发起读取的进程。锁持有者需用同次锁的 `holderPid` 或持锁记录确认。

在 `~/.sinitek_cli/logs/sinitek-cli.YYYY-MM-DD.log` 搜索 `loop-plus-persist-failed`、`loop-task-store-update-rejected` 和 `loop-task-store-write-error`；这些错误日志不依赖调试开关。调试开启时还会记录 Loop+ 决策协议、派发、等待、验收和恢复阶段。Loop+ 事件记录 `stage`、固定 `reason`、调度 phase/seq 及运行、待派发、待验收计数；更新和写入拒绝记录阶段、身份拒绝分类、进程 PID 和存储文件名。候选发现失败只记录固定 `reason`，不记录错误正文、路径或私有标识。事件不记录原始异常堆栈、会话 ID 或提示词；部分经过校验的任务/attempt ID 用于关联同一故障链。

- `loop-task-store-update-rejected` 的 `identity-lock-present` 或 `identity-lock-contended` 只说明该次更新在提交前遇到身份目录锁，不是相邻读失败的原因证明。不要按相邻时间或 PID 猜测，不要为此清锁、补写运行记录或改调度重试。
- `readLoopTaskRecord` 的 `onUnavailable` 只在当次读取返回空时提供原因；`task-not-found` 表示此次未找到对应记录，不证明任务曾被删除。`loop-task-store-readdir-error` 的 `candidate-scan-unavailable` 表示同一次目录扫描遇到非 ENOENT；`loop-task-store-read-error` 的 `store-read-rejected` 表示候选存储没有读成。这两种都不是任务已删除。已提交的迁移目标仍可直接读成功。旧任务目录这次没扫完时，读取不会迁移剩余文件，也不会清理空目录。早先读到的旧文件路径如果在后来的成功迁移中被删掉，下一次读取先核对已提交的新目标并直接返回它，不因为旁边有一个读失败的无关候选而改口，也不能回退到已删除的旧副本。没有缓存的第一次读取也一样：这次发现刚提交的目标要先按任务核对，不要先解析旁边的普通候选。旧目录扫描遇到非 ENOENT 时，普通读取记 `candidate-scan-unavailable`；要求抛错的读取应传出原始扫描异常，而不是 `task-not-found`。这种未完成扫描不会迁移剩余文件，也不会清理空目录。不要用上一次错误、相邻日志或再扫目录来补原因，也不要在发现不完整时采用可能过期的副本。
- Loop+ `stage=finish-read` 指向完成回调读取失败；`finish-commit` 指向子任务结果提交失败；`pause-commit` 指向错误/暂停状态写入失败。`reason=update-unconfirmed` 表示更新未获持久化确认，`exception` 表示底层写入抛错；再按相邻存储事件判断具体拒绝点。
- 无存储层配对事件时，结合同 PID 的 `loop-plus-consumer-failed` 及任务文件现状判断是编排之外异常还是插件宿主被终止；不据日志重试、清锁或重写任务记录。

该诊断从包含改动的扩展运行实例加载后才生效；源码构建或另一窗口加载的版本不能补记既往事件。

### Pi 请求中断诊断

在本机 `~/.sinitek_cli/logs/sinitek-cli.YYYY-MM-DD.log` 及同日分卷中查找 `pi-prompt-lifecycle`。扩展初始化日志后，Pi 交互主请求即使关闭调试日志也会写入这些事件。先按日志 UTC 时间定位调用，再按随机 `correlationId` 和同一请求的 `elapsedMs` 对照时序。事件只包含固定分类和有界字段。

- `written` 表示插件调用了 stdin 写入，Pi 是否读取要看匹配的 `ack`。`timeout` 表示截止前未获得匹配回执。仅在管道仍能读取对应响应时记录 `late-response`。`unmatched-response` 没有请求关联，每个 prompt 至多记录一条。`command-mismatch` 表示响应 ID 对应的命令不符。
- 压缩事件记录 `reason` 和 `result`。普通自动压缩失败可与后续正常答复同时出现。`agent-settled` 记录原生结算，`settled` 记录插件调用结果。`lastStopElapsedMs` 是插件观察到最后一个助手停止原因时的相对耗时。
- `process-error` 和 `process-exit` 记录关联进程事件。`teardownStarted` 表示插件在该事件前已开始清理子进程，是否由清理导致仍需结合本链的超时、流关闭和退出情况判断。

### Webview 调试

在 VS Code 或开发主机中执行：

```text
Developer: Toggle Developer Tools
```

适用场景：

- 排查聊天面板脚本错误
- 查看 `postMessage` / `onDidReceiveMessage` 行为
- 检查 Webview DOM、样式与运行时异常

## 打包 VSIX

### 1. 安装依赖

```bash
npm install
```

### 2. 导出插件

```bash
python3 scripts/export_vscode_extension.py
```

默认仍导出通用包，不按构建机平台删除 SDK 的其他平台资源。如只分发给某个平台，可显式导出更小的平台包：

```powershell
python scripts/export_vscode_extension.py --target current
python scripts/export_vscode_extension.py --target win32-x64
```

`current` 按运行打包脚本的 Node.js 平台/架构解析；支持 `darwin-arm64`、`darwin-x64`、`linux-arm64`、`linux-x64`、`win32-x64`。平台包带 VSIX target 标记，文件名为 `dist/sinitek-cli-tools-<version>-<target>.vsix`，只能分发到对应平台；不要拿 macOS 平台包替代 Windows/Linux 通用发布。SDK 本身不包含 Windows ARM64、Linux ARM32 或 Alpine 专属 ripgrep，本脚本不宣称新增这些平台支持。

建议在目标系统安装完整依赖后打包；跨平台打包必须已经安装目标平台的 sharp/libvips，否则预检失败，不会静默删除图片处理能力。平台裁剪只生成临时 ignore 文件，不移除本机依赖包，也不修改项目 `.vscodeignore`。

导出脚本会：

- 读取 `package.json` 中的版本号
- 优先调用项目内 `node_modules/.bin/vsce package`，若缺少本地依赖则回退到全局 `vsce`
- 统一传入 `--no-rewrite-relative-links`，避免 vsce 对非 GitHub/GitLab 仓库猜测图片地址；随后仅在 VSIX 内将 README 的介绍图转换为当前发布者、插件名和版本的 Gallery `assetbyname` HTTPS 地址，并在 `extension.vsixmanifest` 中登记为 `Microsoft.VisualStudio.Services.Screenshots.1` 可寻址资产。仓库 README 保持相对路径，图片字节保持不变，无需另建公开图床
- 新增本地 README 图片时，在 `scripts/export_vscode_extension.py` 的 `README_IMAGE_ASSETS` 中登记路径和唯一截图资产类型；审计会拒绝未转换的相对图片、不安全的 HTTP 地址、缺失文件或错误资产登记。外部图片仍应使用可匿名访问的 HTTPS 地址
- 新资产地址只有发布对应版本后才能访问；已发布版本不能覆盖，应先由维护者升级 `package.json` 版本再运行发布脚本，不能用当前市场旧包验证尚未上传的图片资产
- 若当前 `node_modules` 是 pnpm 布局，先复制到临时目录安装成 vsce 可识别的 hoist 布局再打包；本机没有 pnpm 时临时目录改走 `npm install`。不要直接对 pnpm 树执行 `vsce package`（它会跑 `npm list` 并 `ELSPROBLEMS`）
- 若 `node_modules/node_modules` 是指回外层 `node_modules` 的符号链接，导出前只解除这条链接，避免 `npm list` 误报依赖缺失；普通目录、其他链接和已安装依赖不受影响
- 若工作区还没有 `vsce`，会先按本机布局安装依赖
- 按 `.vscodeignore` 排除根级 harness、文档、CodeGraph、本地脚本、`.tmp` 截图与页面、测试产物、构建 source map、SDK 类型声明以及所有层级的 Python 缓存；开发构建仍保留 source map
- 使用 Python 标准库读取 ZIP 清单并审计，若 `.agents/`、`.ch/`、`.codegraph/`、`.tmp/`、`docs/`、`scripts/`、`dist/test/`、构建 source map 等开发态内容误入包内会直接失败；无需安装 unzip
- 校验关键运行时文件仍在包内，包括 `dist/extension.js`、配置页三段脚本与 Monaco loader、workspace scaffold、沟通文件预览的 `marked` 依赖、模型导入的 `jsonc-parser` 包描述与 CommonJS 入口，以及 Claude SDK、内置 `cli.js`、全部 WASM、rg 与 ripgrep.node；审计失败会打印具体缺失文件，不再只显示子进程退出码
- 平台包仅保留对应平台的 SDK ripgrep 和 sharp/libvips，额外检查目标平台原生依赖，拒绝混入其他平台资源；保留 SDK 和原生依赖的许可证
- 默认输出到 `dist/sinitek-cli-tools-<version>.vsix`，结束时打印实际 MiB/字节大小

扩展运行时直接导入的 npm 包必须显式列在 `package.json` 的 `dependencies`，并沿用 `.vscodeignore` 的对应包放行约定；不能依赖 `@vscode/vsce` 等开发工具间接安装。否则本地构建和单测可能正常，但 VSIX 收集生产依赖时遗漏模块，安装后激活报 `Cannot find module`。修复后必须重新导出并安装 VSIX，单纯重载已安装的旧包不会补齐依赖。`jsonc-parser` 已纳入所有打包目标的资源审计。

Claude SDK 的内置 `cli.js` 是 Windows `.cmd` 启动路径的后备；SDK WASM、原生 ripgrep 和 sharp/libvips 都属于运行时能力，不可为了缩包一并删除。`.vscodeignore` 由 vsce 实现的否定模式优先于排除模式，不能再加 `!node_modules/@anthropic-ai/**` 等宽泛放行，否则会让平台裁剪与类型声明排除失效。对应护栏见 `src/test/shared/vsixPackaging.test.ts`。

Claude SDK 固定为 `0.2.12`：新版 SDK 已改为按平台拆分原生 CLI，不能直接沿用当前通用包的资源布局与审计规则。需要升级时必须先同步实现平台依赖解析、打包裁剪、审计及跨平台真实验证。

## 发布到 VS Code 市场

市场发布者 ID 为 `sinitek`，插件 ID 为 `sinitek.sinitek-cli-tools`，以 `package.json` 为准。市场列表图标使用根字段 `icon` 指向的 `media/icon.png`（128×128 PNG）。侧栏的 `media/logo.svg` 不会出现在市场页面；更换图标后必须发布新版本。

首次在本机终端登录，输入具有 Marketplace `Manage` 权限且有权管理 `sinitek` 的 PAT；不要把令牌粘贴到聊天、脚本或仓库文件中：

```powershell
.\node_modules\.bin\vsce.cmd login sinitek
python scripts/publish_vscode_extension.py
```

以上命令必须在插件项目根目录执行，不是在上级 `sinitek` 目录。也可直接使用项目 `node_modules/.bin/vsce` 的绝对路径登录。项目依赖为 `@vscode/vsce`；不要在其他目录运行 `npx --no-install vsce`，否则缺少本地可执行文件时会尝试解析旧的非 scoped `vsce` 包，并因禁止安装而失败。

脚本先验证发布者与鉴权，再调用 Python 导出脚本构建、审计 VSIX，最后通过 `vsce publish --packagePath` 上传同一份产物。非交互环境支持通过安全环境变量注入 `VSCE_PAT`，兼容 `VSCODE_MARKETPLACE_PAT`，前者优先；令牌不放入命令行参数。缺少 vsce 时复用项目依赖安装流程；无凭据或鉴权失败会在构建之前退出。
交互式终端中，无论发布成功或失败，脚本都会保留窗口并等待按 Enter 关闭，便于查看失败原因；CI 与管道调用不会等待输入。

默认发布通用包 `dist/sinitek-cli-tools-<version>.vsix`；确有平台分发需求时，可用 `python scripts/publish_vscode_extension.py --target current` 或导出脚本已有的显式平台值。平台包不替代其他系统的通用包。Windows 使用 `python`，Linux/macOS 使用 `python3`；发布、导出和进程调用不依赖 Windows 专属模块或 Git Bash/WSL，路径含空格受支持。跨平台命令执行由 `scripts/vscode_extension_process.py` 统一处理，仅 VS Code 的 Windows 安装路径探测保留在 `scripts/vscode_extension_win.py`。

市场不允许覆盖已发布的同版本包；脚本不会自动改版本、创建提交或 tag。需要更新时先手动调整 `package.json` 的版本再重跑。上传失败保留本次导出的 VSIX；仅需离线安装包时仍使用 `python scripts/export_vscode_extension.py`，不需要市场凭据。

## Loop 子任务规则隔离发布前验证

对涉及 Loop 子任务调度、cwd、CLI 参数或项目规则加载的修改，执行以下验证。`npm run build` 会清理共享 `dist/`，因此构建与测试应由同一验证流程顺序运行。

```bash
set -euo pipefail
npm run build
node --test \
  dist/test/loop/loopSubtaskExecutionRoot.test.js \
  dist/test/cli/opencodeCommandRunner.test.js \
  dist/test/loop/loopPromptBuilders.test.js \
  dist/test/loop/loopPromptQueue.test.js \
  dist/test/loop/loopMainFailure.test.js \
  dist/test/loop/loopSubtaskThinking.test.js
git diff --check
```

## 最小交付前检查

因为本项目是 Node/TypeScript 插件，文档、配置或代码变更收尾前至少要确认：

```bash
npm run build
```

## 关键路径

- 入口：`src/extension.ts`
- 聊天面板 Webview：`src/webview/viewContent.ts`
- 配置中心面板：`src/webview/configPanel.ts`、`src/webview/configView.ts`
- 打包脚本：`scripts/export_vscode_extension.py`
- 本地开发脚本：`run_dev.py`

## 常见问题

### `code` 命令不存在

在 VS Code 中执行：

```text
Cmd+Shift+P -> Shell Command: Install 'code' command in PATH
```

### 构建后看不到最新效果

优先确认：

- 是否执行了 `npm run build` 或 `npm run watch`
- 是否重开了 Extension Development Host
- 是否需要重新加载 Webview / 打开开发者工具检查前端报错
