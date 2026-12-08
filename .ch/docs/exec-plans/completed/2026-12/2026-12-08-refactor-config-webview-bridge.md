# 配置中心浏览器桥类型化 Adapter

- 日期：2026-12-08
- 类型：refactor
- 状态：completed
- 负责人：Codex（经典 Loop 子任务 refactor-config-webview-bridge）
- 关联计划：无；属于本轮最多三项维护性重构的独立浏览器桥候选

## 背景与目标

configView.ts 的 HTML 模板内部维护 24 个请求适配、pending map、响应关联和 OpenCode 旧字段转换，无法由 TypeScript 检查 action/payload 的对应关系。抽出可独立测试的类型化 Adapter，复用 ConfigRequestPayload，保持全局 API 与可观察行为。

## 范围与非目标

只改 configView、配置浏览器桥、直接测试及配置请求设计文档。不改宿主 registry、协议内容、页面布局、持久化、模态/窗口回退或导航时序；不引入打包工具、RPC 框架、超时/取消语义。保留所有已有未提交改动。

## 验收标准

- [x] 24 动作映射由实际 Adapter 执行验证，请求类型来自现有判别联合。
- [x] 并发、乱序、未知/重复应答、失败回退及 OpenCode/Gemini Skills 别名保持。
- [x] HTML 调用同一编译函数生成桥，脱离 Node 模块可运行，无第二份实现。
- [x] 结构断言迁移到可观察协议，保留导航、ready、active identity、模态及窗口回归。
- [x] 独立副本标准 build、配置页定向测试和 headless Chromium 通过；记录合并验证边界。

## 影响面与风险

预计代码为 src/webview/configWebviewBridge.ts、configView.ts，测试为 configWebviewBridge.test.ts 和 cliPageConfigCoverage.test.ts，文档为 config-center-request-commands.md。函数序列化必须无运行时模块闭包；旧别名有方向性优先级，不可改成统一字段合并；response.data 仍为 unknown。以实际生成脚本运行和逐动作请求测试缓解。回滚只撤回上述桥抽取，不迁移用户数据。

## 验证计划

在 ~/work/tmp/20261208 的独立构建副本包含当前工作区源码与资源，软链已有 node_modules，标准 npm run build 后执行桥/config router/profiles/skills/cliPageConfigCoverage 定向单测，再按风险执行 test:page。共享 dist 不参与。Chromium 复用 VS Code mock、getConfigViewHtml 与本地资源路由，检查真实生成 HTML 的请求/失败应答/导航；不宣称真实扩展宿主或其它 OS 已实测。

## 测试、文档及本体

新增成功/边界/失败与协议类型负例；旧结构断言仅在实现结构变更时迁移，失败按根因分类。行为不变，FEATURE_INVENTORY 无需更新。共享 ontology 不直接编辑；需要新增来源引用时提供准确节点供合并阶段统一处理。设计说明同步浏览器边界。不写自动热区摘要。

Tasklist:

- [completed] 实现类型化 Adapter 与现有 HTML 接线
- [completed] 更新测试并在独立副本完成构建、配置页测试和 Chromium
- [completed] 同步设计、记录证据并交接合并回归
- [completed] 完成全部实现后的统一构建与合并回归，同步本体来源并归档计划

## 当前结论

Adapter 实现、局部页面/Chromium 验证及当前完整工作区合并回归均完成。共享本体来源已合并核对，计划标记 completed 并归档，无阻塞或待确认事项；此前独立副本结果与本次合并结果分别记录，不混淆验证范围。

## 已执行验证与失败分流

独立副本：`/Users/fangjiawei/work/tmp/20261208/refactor-config-webview-bridge/product`，复制任务开始时完整源码/资源及未提交工作，软链现有 node_modules；未清理/构建共享 dist，未安装依赖、改版本或运行发布脚本。交付的 5 个源码/测试/浏览器脚本与验证副本逐文件比较一致。

- `npm run build`：通过。首次构建因测试迁移漏保留仍被关闭面板用例使用的 ConfigCloseMessage 导入而报 TS2304；恢复导入后标准构建通过。日志 `build.log`。
- `TMPDIR=/Users/fangjiawei/work/tmp/20261208/refactor-config-webview-bridge/tmp node --test dist/test/config/configWebviewBridge.test.js dist/test/config/cliPageConfigCoverage.test.js dist/test/config/configRequestRouter.test.js dist/test/config/configProfileRequestHandlers.test.js dist/test/config/configSkillRequestHandlers.test.js`：182/182 通过，0 失败/跳过/取消，日志 `focused-final.tap`。其中桥专项 9 项，覆盖全部 24 动作的 native/序列化执行、双向 alias、并发响应、失败回退、transport 与类型负例。
- `TMPDIR=/Users/fangjiawei/work/tmp/20261208/refactor-config-webview-bridge/tmp npm run test:page`：含重新标准 build，560/560 通过，0 失败/跳过/取消，日志 `page-final.tap`。定向测试与页面组有重叠，计数不相加。
- `PLAYWRIGHT_MODULE=/Users/fangjiawei/work/tmp/20261208/codex-append-fix/playwright-runtime/node_modules/playwright CHROMIUM_PATH='/Users/fangjiawei/Library/Caches/ms-playwright/chromium-1194/chrome-mac/Chromium.app/Contents/MacOS/Chromium' CONFIG_BRIDGE_EVIDENCE_DIR=/Users/fangjiawei/work/tmp/20261208/refactor-config-webview-bridge/chromium-verified node scripts/config_webview_bridge_smoke.cjs`：headless Chromium 1280px window/320px native-modal 两场景、各 51 个请求均通过；真实 HTML、本地 React/配置资源和 Monaco worker，VS Code/档案 I/O 为模拟。检查 ready 后精确导航、收起窄屏目录、乱序、save payload、失败 response、导航事件及关闭契约，console/page/network 错误为零。结果 `chromium-verified/result.json`，截图两个 PNG 已人工查看；不是布局审计或真实 VS Code 原生窗口验收。
- Chromium 初期用错误标题 locator，已按真实页面标题“编辑配置: …”修正。随后出现默认 Monaco blob worker 的 importScripts 失败；对 HEAD 原版 configView 以相同夹具复现，证据 `chromium-baseline.log`/`chromium-baseline/result.json`，排除本次桥抽取引入。修正为通过 MonacoEnvironment.getWorkerUrl 加载真实本地 network worker；等待页面资源 networkidle 后再跨配置导航，避免夹具快速销毁尚在初始化的编辑器产生 Canceled。无错误过滤、生产 CSP/Monaco 代码修改或编辑器 mock。
- `node --check scripts/config_webview_bridge_smoke.cjs`、`git diff --check`、`python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 均通过。

新增脚本 scripts/config_webview_bridge_smoke.cjs 超出建议文件清单，原因是用户要求可复用的真实生成 HTML Chromium 验证；复用现有 vscodeMock/getConfigViewHtml/本机 Playwright，不使用通用 authenticated Web 应用 runner，因为它没有 VS Code postMessage host 夹具端口。独立浏览器主题变量模拟由 VS Code 正常提供的语义色，产品样式未改。

## 本体合并与归档

本项实施时未直接修改共享 ontology。合并阶段已在 `.ch/docs/ontology/domains/cli-plugin-runtime.json` 的 `plugin.config_profile` 增加桥 implementation_paths、桥工厂与测试 source_refs，归档时直接核对存在；复用此前本体校验报告。概念、关系与业务规则未变化。

设计文档已记录类型边界、pending、兼容规则、增加动作方法和验证入口，其计划链接同步为本归档路径。FEATURE_INVENTORY 无需调整；本轮不写热区记忆。当前全量及未覆盖平台/实机边界见最终收尾记录。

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
