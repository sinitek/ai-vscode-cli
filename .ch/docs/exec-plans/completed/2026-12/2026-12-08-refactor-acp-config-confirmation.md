# DSH 与 Kimi ACP 配置服务端确认重构

- 日期：2026-12-08
- 类型：refactor
- 状态：completed
- 负责人：经典 Loop 子任务 refactor-acp-config-confirmation
- 关联计划：无；本方向完成后由主任务与另两个重构方向集中回归。

## 背景与目标

DSH/Kimi 的 setModel、setThinkingMode 四处重复请求、应用服务端配置快照、读取 currentValue 和严格确认。以函数组合的 Template Method 归并相同步骤，保留提供方契约和公共入口行为。

## 范围与边界

- 新增无状态 acpConfigApplication helper，接入两个 runner 的四个 setter，增加 helper 及公开 runner 回归。
- 广告值校验、同值路径、session 就绪、requestedThinkingMode 写入、配置解码、provider 错误类/码/文案留在 runner；只包装请求步骤的错误。
- 模型确认后才重应用思考；思考失败时保留已确认模型及服务器快照，不回滚、不乐观写值。
- Kimi setMode 的独立兼容契约、协议、进程和宿主不在归并范围。不新增重试、队列、计时或配置存储。

## 验收标准

- [x] 四个 setter 共享请求→快照→确认顺序，捕获范围和错误对象契约保持不变。
- [x] 两种 runner 的公开入口覆盖请求拒绝、成功但未确认、同值不发送、模型确认后的思考失败；按根因增强模拟服务夹具。
- [x] 独立实体 src/dist 副本 npm run build 与相关回归通过，不争用共享 dist。
- [x] 更新架构职责说明及交付报告，明确主任务尚需完成的合并回归。

## 影响面、风险与回滚

源码限于 src/interactive/acpConfigApplication.ts、dshRunner.ts、kimiRunner.ts；测试为同名三个文件；文档为 ARCHITECTURE.md 与本计划。无配置、脚本和持久化结构变化。主要风险是把解析或确认错误包成请求错误、把模型/思考变更误当原子事务，通过独立错误边界与公开状态断言保护。需要回退时仅恢复本方向 helper 与四个调用点，不覆盖其它未提交工作。

## 验证计划

临时副本、日志均放 ~/work/tmp/20261208/；从当前工作树复制实体 src、scripts、media、package/tsconfig，链接 node_modules。先 npm run build，再运行 helper、DSH/Kimi runner 和协议测试；随后运行 manager、生命周期策略、turn 策略、DSH host wire、promptInteractiveRuntime、contextCompactionRunner 的受影响回归。全部实现完成后的合并构建/全量回归由主任务统一安排。

## 文档与语义判断

ARCHITECTURE.md 记录共享 helper 的职责。预计无需更新 FEATURE_INVENTORY、ontology：用户行为、错误契约、业务语义与事实来源路径不变；实现后再次核对。不将任务级过程写入热区记忆。

## 任务列表

- [x] 读取本轮规则并核对现有代码、夹具、未提交工作。
- [x] 实施模板并补齐公开入口回归。
- [x] 独立构建与定向回归，分类处理失败。
- [x] 交付源码/文档和报告，保留合并回归边界。
- [x] 三个方向交付后完成合并回归并归档计划。

## 当前进展

实施开始时记录（2026-12-08）：目标文件无已有未提交变更；其它方向及既有 Codex/Loop 追加改动保留。当时本方向尚未开始构建和测试；完成结果见后文。

### 首次构建的范围外失败

当前工作树的实体副本 `/Users/fangjiawei/work/tmp/20261208/acp-config-confirmation-ndgvbr4y` 执行 `npm run build > build.log 2>&1` 退出 1：`src/test/config/cliPageConfigCoverage.test.ts(930,61): TS2304 Cannot find name ConfigCloseMessage`。直接读取主工作区确认该文件属于另一在途方向，引用缺少对应 import；本方向不修改该夹具。

改用 `git archive HEAD`（`306034828b86ae816dd9869a92b79cf44feb46a6`）导出独立副本 `/Users/fangjiawei/work/tmp/20261208/acp-config-confirmation-baseline-jbaiufna`，只叠加本方向六份源码/测试和文档后验证。`snapshot.json` 列出基线与叠加文件。原工作区及其它方向修改均保留；这一局部基线结果不能替代三个方向合并后的当前工作树回归。

### 本方向实现与局部验证完成

已新增 `applyAcpConfigOption`，仅捕获请求错误；快照投影和严格确认在捕获范围外。四个 setter 的广告值、同值与 session 检查、请求参数、provider 错误诊断均保留。模型后思考重应用仍在 runner，Kimi mode 未改动。两个模拟服务增加按 configId 控制结果/错误的端口，没有放宽生产协议。

新增 5 项 helper 错误边界测试、每种 runner 各 8 项公开入口测试：model/thinking 请求拒绝、成功但值不符、缺失配置；同值不发请求；模型确认后思考请求拒绝时保留服务器状态及请求顺序。成功路径、广告校验、配置格式差异及 Kimi mode 沿用既有回归。

在基线叠加副本 `/Users/fangjiawei/work/tmp/20261208/acp-config-confirmation-baseline-jbaiufna` 串行执行：

```sh
npm run build > build.log 2>&1
TMPDIR='/Users/fangjiawei/work/tmp/20261208/acp-config-confirmation-baseline-jbaiufna/runtime-tmp' node --test dist/test/interactive/acpConfigApplication.test.js dist/test/interactive/dshRunner.test.js dist/test/interactive/kimiRunner.test.js dist/test/interactive/dshAppServerProtocol.test.js dist/test/interactive/kimiAppServerProtocol.test.js > targeted-tests.log 2>&1
TMPDIR='/Users/fangjiawei/work/tmp/20261208/acp-config-confirmation-baseline-jbaiufna/runtime-tmp' node --test dist/test/interactive/runnerLifecycleStrategies.test.js dist/test/interactive/manager.test.js dist/test/extensionHost/interactiveTurnStrategy.test.js dist/test/extensionHost/dshInteractiveHostWire.test.js dist/test/extensionHost/promptInteractiveRuntime.test.js dist/test/core/contextCompactionRunner.test.js > related-tests.log 2>&1
```

三条命令均退出 0；第一组 **128/128**，第二组 **223/223**，合计 **351/351**，失败、取消、跳过、TODO 均为 0。环境 macOS、Node 24.22.2。本方向没有测试失败；首次完整工作树构建失败按范围外在途配置页测试错误记录，未改其它方向文件。

工作区六份交付源码/测试与通过副本逐字节核对一致；`git diff --check` 对修改的五份跟踪文件通过，新文件另检查尾随空白及末尾换行。`ARCHITECTURE.md` 已增加共享 helper 职责说明。业务语义、用户功能、权限、状态机与持久化没有变化，无需修改 FEATURE_INVENTORY 或 ontology；无可复用事故/新运维知识，不写热区记忆。

**当前结论**：本方向实施、351 项局部验证以及当前完整工作区合并构建/全量回归均已完成，计划标记 completed 并归档。此前 ConfigCloseMessage 缺失导入已由配置桥方向修正，当前标准构建通过。未改 ACP 生产契约，无需新增本体或产品规格变更。未做真实 CLI、图形宿主或 Windows/Linux 原生验证；这些边界与最终全量证据见下方记录。

## 2026-12-08 合并回归与最终收尾

三个重构方向已在实际完整工作区完成标准构建与全量组合回归，状态标记 completed 并归档到 completed/2026-12。未改产品实现；仅同步三处已在 HEAD 基线复现的过期测试契约：

- loopSubtaskLifecycle.test.ts 改为分别检查 runLoopSubtaskWithRetry 的委托和 executeLoopSubtaskWithRetry 的完成生命周期，保留自动重试/批次与手动续跑原断言。
- loopSubtaskProgress.test.ts 检查实际 executeLoopSubtaskWithRetry 到 waitForLoopSubtaskLaunchDelay 的函数范围，保留进度建立、消息读取/发送和 finally 收口断言。
- jsonTreeMessageRender.test.ts 验证 JSON 容器的 data-json-tree-open 默认 2 / 折叠 0，保留完整数据、转义与渲染契约，并将测试夹具的可选 options 类型与实际函数对齐。首次构建因该夹具类型未同步报 TS2554；修正后构建、定向和全量均通过，不改生产参数或实现。

证据目录：`/Users/fangjiawei/work/tmp/20261208/round11-regression-close`。以下命令在实际仓库串行执行，TMPDIR 均指向该目录下的 runtime-tmp：

```sh
TMPDIR=/Users/fangjiawei/work/tmp/20261208/round11-regression-close/runtime-tmp npm run build
TMPDIR=/Users/fangjiawei/work/tmp/20261208/round11-regression-close/runtime-tmp node --test dist/test/loop/loopSubtaskLifecycle.test.js dist/test/loop/loopSubtaskProgress.test.js dist/test/webview/jsonTreeMessageRender.test.js
TMPDIR=/Users/fangjiawei/work/tmp/20261208/round11-regression-close/runtime-tmp npm run test:unit
```

- 最小标准 build 退出 0，日志 `build-final.log`；失败的首次类型检查保留在 `build.log`。
- 受影响三文件 **17/17**，0 失败/取消/跳过/TODO，退出 0，日志 `targeted.log`。
- 全量入口包含再次标准 build，**6219 项：6199 通过、0 失败、20 跳过、0 取消/TODO，退出 0**，日志 `test-unit.log`；测试阶段 46428.950459ms。399 个编译后测试文件均为 dist/test/**/*.test.js，清单 `unit-files.txt`。
- 20 项跳过保持原有门禁：DSH 实机/loopback 3 项、Grok native fork 1 项、Codex app-server 配置修复 1 项、Codex/Responses 评审 15 项；逐项名称/原因见 `skipped-tests.txt`。不将跳过项计作已覆盖，不将命令退出 0 称为零跳过验收。
- 此前协议 helper 的一次约 20 秒 status=null 暂态，已在定向、HEAD 基线和本次全量通过；现有超时和断言契约未改。此前三项确定性失败及 HEAD 对照保留于 `../round9-combined-regression/`，其中最终旧结果为 6196 通过/3 失败/20 跳过；不改写旧报告，也不与本次计数累加。
- 复用此前各方向定向、配置页 Chromium、最小真实宿主与本体校验报告；本轮只更新测试与计划/引用，运行时路径未变化，未重复这些有效检查。会话状态规则 `plugin.rule.session_tabs_host_state_ownership`、配置桥 implementation_paths 与 source_refs 已核对存在。

当前无未完成实施或需主任务确认事项。保留 Windows/Linux 原生、真实 CLI/付费模型完整业务任务、未启用 live 用例等覆盖边界；本轮没有发布、改版本或改变运行时契约。无新的用户行为/业务语义变化，FEATURE_INVENTORY 与 ontology 本轮无需再改；仅更新失效计划引用，不写自动热区摘要。
