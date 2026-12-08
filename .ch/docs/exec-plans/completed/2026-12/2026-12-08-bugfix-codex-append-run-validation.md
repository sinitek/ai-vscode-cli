# Codex 不中断追加运行校验修复

- 日期：2026-12-08
- 类型：bugfix
- 关联计划：[不中断追加功能](2026-12-08-feature-codex-uninterrupted-append.md)
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-08
- claim_ttl：已收尾
- handoff_to：-

## 背景与目标

用户实际点击 Codex“不中断追加”后收到“当前会话不支持不中断追加，或运行中的任务已变化”。定位宿主校验拒绝的真实原因，修复同一活动回合的追加，保留过期运行、会话切换和非普通对话的限制。

## 范围与验收

- [completed] 使用生产接线核对普通 Vibe 成功与宿主拒绝边界。
- [completed] 修复活动回合就绪状态同步，补充准备、重试、过期通知及模式残留回归。
- [completed] 构建与相关测试通过，实际 VS Code 面板点击到 Codex 追加成功。
- [completed] 同步事实来源和验证证据。

不发布、不安装、不改变版本、技术栈或其它 CLI；保留当前工作区中的独立修改。所有临时产物进入 `~/work/tmp/20261208/`。

## 验证计划

先运行最小新增回归，再执行 `npm run build` 和 promptAppend、promptInteractiveRuntime、promptQueuePolicy、Codex lifecycle 相关编译后 Node 测试。用独立 HOME、user-data、extensions、workspace 与候选副本启动实际 VS Code Extension Development Host；从同次 Webview 点击追加并观察原生确认、独立用户消息及原回合正常完成。

## 当前证据与缺口

截图报错由 `src/extensionHost/promptAppend.ts` 的 `checkCurrent` 生成，在调用 `turn/steer` 之前。前次 runner 真实模型验证有效，但浏览器测试人工注入可用运行，未覆盖真正的 Extension Host 及 attempt 之间的空窗。

定向查阅截图前后当前工作区及被测试会话的记录后，确认存在两个可复现的实现缺口：Webview 把“正在运行”当作“可追加”，而宿主在准备及自动重试间隙没有 appender；另一个普通请求记录的 workspace mode 为 loop，虽然消息没有 Loop 身份，但之前 coding 条件会拒绝。截图本身没有拒绝条件诊断，因此不能仅据截图确定是哪一项触发。

修复：原生 turn/started 通知或 turn/start 回包触发就绪回调，宿主按当前 attempt 发布可用状态，收尾撤销。Webview 默认禁用，仅接受相同 startedAt 的通知。宿主准备图片后复查 readiness，普通对话按本次请求身份开放；保留 Loop、会话、运行替换和原生 turn 的各层限制。

`npm run build` 成功；四项最小测试 159/159，十项扩展回归 442/442，无失败/取消/跳过。修复前隔离宿主普通 Vibe 基线已通过，`baseline-vibe-result.json` 保留证据；修复后全新隔离宿主普通 Vibe 的完整追加也通过，见下面最终验证。一度复用了先前改为 Loop 的隔离 profile，因夹具污染未进入普通追加路径，分类为测试夹具问题，后续改用全新合成 HOME/user-data/extensions/workspace。

## 验证记录

证据均在 `/Users/fangjiawei/work/tmp/20261208/codex-append-fix/`。

- `npm run build`：退出 0，`build.log`。
- `node --test dist/test/extensionHost/promptAppend.test.js dist/test/extensionHost/promptInteractiveRuntime.test.js dist/test/webview/promptQueuePolicy.test.js dist/test/interactive/codexRunnerLifecycle.test.js`：159/159，`regression.log`。
- `node --test dist/test/webview/cliPageStaticRenderCoverage.test.js dist/test/webview/clipagescriptruntimecoverage.test.js dist/test/webview/looppluswebviewintegration.test.js dist/test/webview/loopPlusModeEntry.test.js dist/test/loop/loopPromptQueue.test.js dist/test/session/sessionMessageActionsCoreCoverage.test.js dist/test/session/sessionMessageActions.test.js dist/test/interactive/codexThreadHandoff.test.js dist/test/interactive/codexRunnerReuse.test.js dist/test/extensionHost/interactiveTurnCodex.test.js`：442/442，`extended-regression.log`。两组共 601 项，无失败、取消、跳过。
- `node /Users/fangjiawei/work/tmp/20261208/codex-append-fix/panel-smoke.cjs`：320px 深色、1280px 浅色通过，浏览器错误为空，检查默认禁用、过期通知、恢复可用、失败保留草稿、重复点击、原运行结束禁用及其它 CLI 隐藏。复用前次脚本时 Playwright 临时依赖已被清除；只在本次临时目录安装后成功，未修改项目依赖。`panel-result.json`、`panel-320-dark.png`、`panel-1280-light.png` 已查看。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate`：通过，190 rules；`python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'`：9/9；`git diff --check`：通过。
- `APPEND_TEST_RETRY=1 node /Users/fangjiawei/work/tmp/20261208/codex-append-fix/host-click.cjs`：同一隔离 VS Code 1.149.0 宿主中对主运行注入一次合成临时失败，真实 thread 创建后由测试结束该次尝试，再进入产品自动重试等待。等待时按钮禁用、草稿与弹窗保留；释放等待后真实 Codex 0.174.0 的新 attempt 恢复可用，实际点击收到无错误的原生追加回执。最终回复在 120 秒预算内未返回，因此此项是部分验证，不记为完整成功。宿主自然退出 0；`retry-partial-result.json`、`retry-summary.json`。
- 最终 `node /Users/fangjiawei/work/tmp/20261208/codex-append-fix/host-click.cjs`：全新 HOME/user-data/extensions/workspace 与当前构建副本，实际 VS Code 1.149.0 Extension Development Host 激活路径核对成功；真实 Codex 0.174.0 普通回合中从面板点击追加。原生回执无错误，独立追加用户消息恰好 1 条，assistant delta 包含 HOST_APPEND_CONFIRMED，runStatus=end，草稿为空，宿主自然退出 0/null signal。`host-result.json`、`host-summary.json`、`append-diagnostic.json`。退出后检查本次根目录关联的进程已不存在，无需发送信号；已删除隔离 HOME、用户数据、扩展目录、工作区与候选副本及原始 VS Code 日志，配置/凭据副本随 HOME 清理，仅保留合成场景证据。

真实宿主夹具的早期尝试还包括：未激活隔离配置导致未发送；故障注入先命中标题生成器；新会话未生成原生 thread 就抛错而不满足续跑条件。均属于夹具未走到目标路径，已限定注入 cwd 与真实主 turn 后才验证，不更改产品重试条件以使测试通过。

## 验证边界与记忆判断

未运行全仓单测、Windows/Linux 原生或用户当前已安装扩展覆盖安装。稳定状态契约进入功能清单、CLI 参考和本体，无需额外写热区或 EVENT_MEMORY；不修改 ROLLING_SUMMARY。用户提供截图及按工作区/会话定位的运行记录只用于当前诊断，不复制到仓库。没有发布、安装或版本变更。

## 当前结论

源码修复与约定验证完成。真实重试等待/恢复/原生追加确认已观察，但该注入场景的最终完成仍保持未确认，不借用普通会话结果覆盖。普通 Codex 会话的完整实际点击路径通过；现有安装未替换，需加载本次构建才包含修复。

## 风险与文档判断

不得删除运行身份校验以掩盖错误。会话和运行恢复时的身份必须来自宿主；如改变状态同步契约，同步功能清单、运行参考与本体。验证结束记录真实通过范围，避免把 runner 或合成面板结果描述为完整宿主通过。
