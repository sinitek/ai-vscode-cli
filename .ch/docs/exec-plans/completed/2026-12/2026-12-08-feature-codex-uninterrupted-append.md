# Codex 不中断追加

- 日期：2026-12-08
- 类型：feature
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-08
- claim_ttl：已收尾
- handoff_to：-

## 背景与目标

AI 对话面板在运行中发送消息时原来只提供“加入队列”和“暂停并发送”。本功能为普通 Vibe Codex 对话增加“不中断追加”，让当前工具和回合继续执行，补充指令直接交给同一活动回合。

## 范围与非目标

覆盖 Webview 冲突弹窗、typed 追加消息、原运行校验、当前 Codex runner/app-server 连接、用户消息持久化和回归验证。原有两个按钮语义保留；其它 CLI、Loop/Loop+、子任务、reviewer 与压缩不开放追加。没有版本变更、打包、安装或发布，也未读取 `~/.sinitek_cli` 运行数据。

## 验收标准

- [completed] 使用隔离 CODEX_HOME / 临时工作区验证原生 `turn/steer`，并以改动后的生产 runner 再次调用真实模型。
- [completed] 普通 Codex 运行冲突弹窗显示“不中断追加”，复用原运行/线程/模型/配置，不停止工具、不启动新回合、不重置任务列表。
- [completed] 校验 Tab、session、startedAt、appender、原生 turnId 和连接 owner；异步准备、停止、终态、重复发送及工作区切换均有明确边界。
- [completed] 确认后保存独立用户消息及执行快照，失败保留输入；后台/迟到确认和新草稿不被误清理。
- [completed] 构建、相关 Node 回归、Ontology 校验和 Chromium 宽窄屏验证通过。
- [completed] 同步功能清单、CLI 运行参考与本体。

## 影响面

- `src/webview/`：冲突弹窗、中文说明、按钮注册、按 Tab 的追加请求、回执和局部 hidden 样式。
- `src/panelMessageHandlers/prompt.ts`、`src/sessionMessageHandlers.ts`、`src/extension.ts`：typed 消息路由与组合根装配。
- `src/extensionHost/promptAppend.ts`、`promptExecutionShared.ts`、`promptInteractiveRuntime.ts`、`interactiveTurnStrategy.ts`、`interactiveTurnCodex.ts`：原运行检查、attempt appender 生命周期、独立用户消息和最新最终答复锚点。
- `src/interactive/codexRunnerCore.ts`、`codexAppServerPoolCore.ts`：同一活动连接的 `turn/steer`，发送前所有权门禁、回执确认、15 秒未确认边界及最终答复兜底协调。
- 对应 Node 单测；功能清单、运行参考和 `plugin.rule.codex_active_turn_steer` 本体规则。
- 配置与依赖：无变化。

## 关键决策与风险缓解

- Codex 0.174.0 的 `--help` 提供 `codex queue --thread <THREAD> --message <TEXT>`；schema 同时提供 `turn/steer`。实际功能使用 `turn/steer`，没有调用 CLI queue，也没有验证或依赖它连接 daemon 的行为。
- 原生请求为 `{ threadId, expectedTurnId, input }`，回包 `turnId` 必须一致。直接在当前 owner 连接发送，不进入等待当前完整操作结束的 operation queue，不获取第二份 thread lease，不新开 writer。
- 只在当前普通 Codex coding attempt 安装 appender；结束/重试等待后移除。回合已收尾、压缩、Loop 身份及 owned execution 均拒绝。原生拒绝只影响追加，不中断原任务。
- 同时只允许一条在途追加；15 秒未确认提示核对原会话，不自动重发。服务确认接收后以最新追加消息为最终答复判断锚点。等待回执时原最终答复兜底不终止回合。
- 成功清空草稿前核对原请求和当前文本；工作区/Tab/会话或运行已变化时不向新目标保存，明确说明原生已接收并避免重复追加。
- 不改变原有持久化格式、技术栈、配置或依赖；Windows/Linux 仅保持现有路径和进程抽象，未做原生运行验证。

## 验证记录

所有本任务临时脚本、报告、截图和模型验证目录均集中在 `/Users/fangjiawei/work/tmp/20261208/`。复制到隔离 CODEX_HOME 的 config/auth 已在验证结束后删除，未写入仓库。

### 构建

- `npm run build`：最终退出 0（TypeScript 与 prompt-rule lock 构建通过）。
- 最初捕获本功能 getTab 类型、冗余函数条件的编译错误并修正；中途共享工作区新增的 `chatMarkdown.test.ts` 曾出现 this 类型错误，后由并行修改修正，最终标准构建通过。本功能没有修改该独立范围。

### Node 回归

最终回归 596 项全部通过，无失败、取消、跳过或 TODO：

- 462 项：`node --test dist/test/extensionHost/promptAppend.test.js dist/test/extensionHost/promptInteractiveRuntime.test.js dist/test/webview/promptQueuePolicy.test.js dist/test/webview/cliPageStaticRenderCoverage.test.js dist/test/webview/clipagescriptruntimecoverage.test.js dist/test/webview/looppluswebviewintegration.test.js dist/test/webview/loopPlusModeEntry.test.js dist/test/loop/loopPromptQueue.test.js dist/test/session/sessionMessageActionsCoreCoverage.test.js dist/test/session/sessionMessageActions.test.js`。
- 134 项：`node --test dist/test/interactive/codexRunnerLifecycle.test.js dist/test/interactive/codexThreadHandoff.test.js dist/test/interactive/codexRunnerReuse.test.js dist/test/extensionHost/interactiveTurnCodex.test.js`。
- 报告：`codex-append-final-regression.log`、`codex-append-native-regression-final.log`。
- 新测试覆盖成功、非 Codex/Loop 拒绝、原运行替换/停止/异步准备、版本不支持、原生 stale/错误回执、重复发送、用户消息/执行快照、后续最终回复、工作区切换以及草稿回执。
- 第一轮 153 项中 1 项揭示结束后旧 appender 仍被旧 run 对象引用，分类为实现缺陷；已改为按原 entry 清理，最终宿主回归通过。原生测试独立验证失败追加后原回合仍能正常完成。

### 真实 Codex

macOS，PATH Codex 0.174.0，隔离 CODEX_HOME 与工作区，使用本机配置的真实模型：

- `python3 /Users/fangjiawei/work/tmp/20261208/codex-append-probe/probe.py`：在 12 秒工具等待期间直接调用 `turn/steer`，确认工具 exit 0、同一回合 completed、最终回复包含 `APPEND_STEER_CONFIRMED`。初始探针自身 5 秒 queue.Empty 超时曾提前结束，修正为等待截止时间后完整成功；不是产品失败。
- `python3 /Users/fangjiawei/work/tmp/20261208/codex-append-probe/runner-live.py`：使用本次构建的 `CodexInteractiveRunner`，8 秒工具执行期间 `runner.steer()` 被接收，工具正常完成，完成回调恰好一次，最终回复包含 `NATIVE_STEER_CONFIRMED`。
- 证据：`codex-append-probe/result.json`、`codex-append-probe/runner-result.json`。两个验证子进程退出 0。

### Chromium Webview

- `node /Users/fangjiawei/work/tmp/20261208/codex-append-probe/panel-smoke.cjs`：真实编译后完整 Webview HTML/runtime、实际 typed handler/host 入口与受控 runner；headless Chrome，320px 深色与 1280px 浅色。
- 验证按钮文字、操作区边界与无重叠、Enter 提交、失败保留草稿、重试、在途重复点击被拒、成功后清空旧草稿、结束后禁用及其它 CLI 隐藏入口；未产生 stopRun/sendPrompt，页面/console/请求错误均为空。
- 首轮界面检查发现全局按钮 display 会覆盖 hidden，分类为实现缺陷，新增 `.run-conflict-actions [hidden]` 规则后两种视口通过。其它早期失败为浏览器测试夹具的脚本结束标签转义和旧 Playwright 与 CSP 的轮询方式，未据此更改产品 CSP 或通用脚本。
- 证据：`codex-append-probe/panel-result.json`、`panel-320-dark.png`、`panel-1280-light.png`；已人工查看截图。
- UI detector（HTML、文案和脚本）：`node /Users/fangjiawei/.codex/skills/impeccable/scripts/detect.mjs --json <本任务 Webview 源文件>` 输出 `[]`（`codex-append-ui-detector.json`）；颜色、布局沿用现有主题。

### 本体与文档

- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate`：通过，190 rules。
- `python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'`：9/9 通过。
- `git diff --check`：通过。
- 记忆判断：稳定协议与行为进入运行参考、功能清单和本体；无需新增热区摘要、EVENT_MEMORY 或 runbook，未修改 ROLLING_SUMMARY。

## 验证边界与当前结论

功能源码、真实 Codex 0.174.0 runner 与上述回归范围已完成。没有执行全仓单测、Windows/Linux 原生 CLI 验证或已安装扩展的 VS Code 图形宿主验证。未执行发布脚本，也未替换用户已安装的 1.10.18 扩展。

## 任务列表

- [completed] 核对 Codex schema 并实际验证活动回合追加
- [completed] 实现原运行校验、runner 追加、消息持久化与 appender 清理
- [completed] 实现 Webview 按钮、可用范围、等待和回执
- [completed] 完成构建、回归、真实 CLI、Chromium 与本体验证
- [completed] 同步事实来源并归档计划
