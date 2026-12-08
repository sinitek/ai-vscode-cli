# 会话 Tab 宿主状态所有权收敛

- 日期：2026-12-08
- 类型：refactor
- 关联计划：无；经典 Loop 独立实现项，合并回归由主任务统一安排
- 状态：completed
- 负责人：Codex（refactor-session-tabs-state）

## 背景与目标

`createExtensionSessionTabsHost` 在工厂内复制组合根的 CLI、session store 等状态，通过通用 `wrap` 在每次公开调用结束时写回。跨工作区 retention cleanup 等待期间，组合根的新 CLI/store 会被旧 Promise 的 finally 覆盖。改为实时读取现有端口，仅在明确的状态命令中写入，保持组合根/controller/lifecycle 为各自状态的唯一拥有者。

## 范围与非目标

- 修改 `src/extensionHost/sessionTabs.ts` 及其回归测试，保留工厂依赖和返回方法契约，不改组合根接线。
- 同步运行时设计及必要的功能清单；共享 ontology 的语义/来源变化交给合并阶段统一处理。
- 不调整 Loop 调度、CLI 协议、会话磁盘格式、现有未提交工作或其它实现项。

## 验收标准

- [x] 工厂没有镜像状态同步或通用完成时回写，查询/清理不会隐式提交 CLI/store。
- [x] 等待成功或失败期间根状态替换仍保留；查询读取最新 store/controller/lifecycle。
- [x] 显式 CLI 切换、session 更新及关闭流程保留原门禁、正文/配置/校准顺序、目标身份检查。
- [x] 独立副本标准构建、相关单测和最小真实 Extension Host 检查完成，结果与限制据实记录。

## 影响面、风险与缓解

影响 Tab 宿主的状态访问及显式 CLI 写入。风险在于移除通用回写后遗漏本来依赖它的状态提交，或异步关闭覆盖新目标。逐项检查赋值位置；同步函数使用局部快照，明确命令保留 setter，异步后保留既有目标校验。使用现有真实 controller 测试及新外部状态替换回归，不引入第二套状态容器。可单独回退本项文件，不触碰其它未提交工作。

## 验证计划

所有临时产物在 `~/work/tmp/20261208/refactor-session-tabs-state/`；复制 src/package/tsconfig/scripts/media，复用 node_modules，在独立副本执行 `npm run build`，不写共享 dist。

- 新用例先在原实现上确认失败，再测试重构实现。
- 相关单测：sessionTabCliSwitch、historySessionProjection、loopTabMemberTooltip；按影响补 lifecycle、宿主提取契约和 Loop 恢复/adapter 关闭回归。
- 最小真实宿主：隔离 HOME/user-data/extensions/workspace，禁用 CLI；当前副本激活、打开面板并检查同次 Webview，再执行真实宿主内状态端口回归，核对退出和进程排空。
- 合并阶段由主任务统一标准构建和整体回归；本项验证不声称全仓、Windows/Linux 原生或真实 CLI 通过。

## 测试与清单同步

- 单元测试：新增 7 项，覆盖外部 CLI/store 替换、只读无 setter、加载结果由调用者接管、异步拒绝/成功、controller 的显式状态提交。同步与异步委托都去除通用回写，现有嵌套调用继续直接读取端口。
- 原实现基线：独立副本标准构建成功后，新用例 0/7 通过，均捕获旧状态覆盖或多余 setter。首次新增夹具漏填 `sessionIdByCli` 导致类型错误，补齐必需字段后取得上述基线；没有调整产品类型迎合夹具。
- 最终单元自测：独立副本 `npm run build` 通过；7 文件 256/256，无失败、取消、跳过或 TODO。入口为 `node --test dist/test/session/sessionTabCliSwitch.test.js dist/test/session/historySessionProjection.test.js dist/test/session/loopTabMemberTooltip.test.js dist/test/session/sessionLifecycleCoreCoverage.test.js dist/test/extensionHost/extensionHostExtractionContracts.test.js dist/test/extensionHost/loopCrashRecovery.test.js dist/test/extensionHost/loopPlusRuntimeIntegration.test.js`，`TMPDIR` 指向本项 dated 临时目录。
- 真实宿主：VS Code 1.149.0 / macOS arm64 / Node 24.22.2，激活路径为本项独立 build；隔离 HOME/workspace，禁用 CLI；同次输入框可见（231×58.5），页面错误 0、插件 ERROR 0。宿主内 cleanup 等待后替换状态、实时查询和 0 隐式写入探针通过。launch PID 41797 / Extension Host PID 41815，进程表和宿主日志确认关联，宿主退出 0、无 signal。启动器首次退出 1 仅因立即采样发现同组助手 PID 41914；后续只读复核确认全部自然排空，未发信号，保留初次与最终证据，隔离运行数据/日志已删除。端口探针使用合成数据，不能当成完整多窗口实操证明。
- 静态验证：定向 `git diff --check` 和 ontology `--validate` 通过。
- 功能清单：已补“会话 Tab 的状态接管”，原有未提交内容保留。
- 相关文档：已同步 `vscode-cli-extension-runtime.md`；本项实施时未直接写共享 ontology；合并阶段已补 `plugin.rule.session_tabs_host_state_ownership`，最终归档时核对来源存在。

Tasklist:

- [completed] 核对状态写入及边界，补回归并重构
- [completed] 独立构建和相关回归
- [completed] 最小真实宿主、事实文档和交付报告
- [completed] 完成全部实现后的合并回归与共享本体同步

## 决策记录

- 2026-12-08：保留 `ExtensionSessionTabsHostDeps` 与公开返回方法；不删兼容端口，不改变 extension.ts。改为局部快照/实时 getter，不用装饰器或新增状态框架。

## 当前结论

本项实现、局部验证、最小真实宿主及当前完整工作区合并回归均已完成。组合根和工厂契约保持不变，共享本体来源已核对，计划标记 completed。原局部证据仍在 `~/work/tmp/20261208/refactor-session-tabs-state/`；后续全量与遗留覆盖边界见下方最终收尾记录。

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
