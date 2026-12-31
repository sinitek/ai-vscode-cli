# Vibe 点名并行比较与工具气泡

- 日期：2026-12-30
- 类型：feature
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-29-feature-vibe-cli-delegation.md`，续接普通委派
- 状态：completed
- 负责人：Codex

## 背景

点名两个 CLI 的并行查询未形成提案，返回的工具帧标识与本轮不匹配，页面直接显示了 JSON。

## 目标

用用户指定的目标产生可核对的同题提案，支持受限的 Grok 与 Pi，并清晰呈现工具请求。

## 范围

普通 Vibe 的点名识别、父轮提案、目标准入与消息显示。

## 非目标

不变更 Loop 调度、历史数据、用户配置或普通 Grok 会话。

## 验收标准

- [x] 原句出现双目标提案，确认后各启动独立子任务。
- [x] 错误标识不能触发执行，单个目标失败可见。
- [x] 流式与历史工具帧可读，用户引用保留。

## 影响面

- 代码目录：src、src/extensionHost、src/webview
- 文档目录：.ch/docs
- 配置与脚本：只复用现有配置。

## 风险与缓解

- 风险：误授权、工具输出混淆、目标越权。
- 缓解：严格识别、仅生成提案、逐项验证，渲染不执行。

## 验证计划

- 最小相关验证：协议与宿主回归。
- 单元自测命令：npm run build 和 node --test。
- 扩展验证：隔离 CLI、生成的 Webview 与宿主。

## 测试与清单同步

- 单元测试新增/更新：点名、错误帧、隔离目标、气泡。
- 单元自测结果：构建通过，507 项定向测试通过。原生 Claude 与 DSH 的独立集成套件未启用，另做了 DSH 父端桌面测试。
- 失败处理记录：修正 Grok 辅助标题请求与正文请求混淆、Pi 0.73.1 不识别启动参数和宿主在子任务未结束时过早汇总的问题。每次修正后均已重验。
- 功能清单：已同步普通 Vibe 的点名比较、气泡与 Grok 和 Pi 能力边界。
- 相关文档同步：运行时设计、CLI 参考、委派说明、排障手册及本体。

## 任务列表

- [x] 还原终止原因
- [x] 修复流程与呈现
- [x] 验证并同步文档

## 决策记录

- 2026-12-30：协议标识继续严格核验，用户输入只能产生提案。

## 当前结论

原始请求没有被识别为多目标委派，父模型返回的帧头与当轮标识不同。宿主没有执行查询或创建任务，界面却把协议内容当成普通答复。无法从现有记录确定模型生成错误标识的原因。

- 普通只读点名比较接受完整分工，缺项、回合提前结束或标识不符时，宿主按原问题和新查询的选项生成待确认方案。每个目标独立答题，实时内容要求说明来源与时间。无效帧中的参数不会执行。用户在父卡确认后才启动可用项，某一目标被拒绝不会丢弃另一个目标。
- 在真实 macOS VS Code 隔离开发宿主中，用临时改编的桌面烟测驱动、本机合成模型和真实 DSH、Grok、Pi 进程复现。普通发送双目标上海天气查询，父模型返回错误标识。页面显示两行可读操作，确认前没有子 Tab。点击「本轮委派」后同时出现 ⭐️ Grok 和 ⭐️ Pi，两个任务完成后原父消息收到一次汇总。单独验证 Pi 0.73.1 和 1.10.0 的工作区内读取、0.73.1 写入拒绝及 Grok 单次发送与取消。Chromium 检查了 320 像素宽度、流式显示、历史回放、损坏帧和用户引用。
- 测试使用隔离配置和本机模型替身。没有调用用户的模型服务，未用原 Codex 会话做桌面复跑，未验证实时天气、Windows 或 Linux。Grok 限纯模型问答，Pi 限工作区读取和搜索。当前没有遗留的实施或文档任务。

定向验证使用本机 Chromium、Playwright、Grok 可执行文件和独立烟测临时目录。运行命令如下。

```sh
npm run build
node --test dist/test/{vibeDelegation*,extensionHost/{vibeDelegation*,loopPlusGrokReviewTransport,interactiveTurnGrok,promptInteractiveRuntime,promptParallelRuntime,interactiveLaunchStrategy,interactiveTurnPi},webview/{vibeDelegation*,finalAnswerPolicy},interactive/{piRunner,piVibeDelegationReadOnlyExtension}}.test.js scripts/vibe_cli_delegation_smoke.test.cjs
python3 .agents/skills/ontology/scripts/search_ontology.py --validate
python3 -m unittest discover -s .agents/skills/ontology/tests -p 'test_*.py'
```

本体验证通过，9 项本体测试通过。
