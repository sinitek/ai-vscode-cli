# Loop+ 并行验收创建先于主会话自动压缩

- 日期：2026-12-11
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景与目标

主回合收尾在编排器收到决策前就可启动自动压缩。现场两次压缩期间主会话连接切换，验收在压缩后找不到原回合的 reviewer 绑定。有效并行验收决策优先创建该批 reviewer，后续压缩仍使用主标签队列。

## 范围与验收

- 同轮冻结决策完成验证后，待压缩工作等该批全部槽位完成创建或启动失败，再开始压缩。
- 压缩等待仅覆盖创建阶段。reviewer 回执可晚于压缩完成并照常提交。
- 无有效授权、启动失败、中止、过期和协议纠正均可退出等待。队列保留主标签互斥、已有压缩等待和子任务独立派发。
- 用 Node 回归和 VS Code 实际宿主加原生 Codex 的本地供应商场景验证时序。

## 影响面与风险

Loop+ 主模型决策和 reviewer 启动、主标签队列、原生验收安装包夹具。reviewer 准入必须只等已经开始的压缩，否则与等待本批创建的后置压缩互锁。

## 任务列表

- [x] 核对主回合、压缩和 reviewer 调用链。
- [x] 实现顺序及出队边界。
- [x] 运行构建、单测及真实宿主验证。

## 实施与复验

- 每个允许并行验收的主回合把待压缩位置登记在主标签页队列。宿主按冻结决策移交创建等待。全部槽位就绪或启动失败即放行。准入和绑定刷新仍会等待实际已开始的压缩。
- 第一轮隔离宿主验证确认三个 reviewer 先启动，同时复现了压缩切换主运行器后回执全批失效。检查隔离配置后确认验收探测把省略的 `wire_api` 补写为 `responses`，旧指纹将这项等价补写当成配置变化。指纹保留等价默认值、配置来源及实际路由验证。Grok 压缩传递当前配置指纹，并复用同档案下已核验的模型和思考档。
- 第二轮本机 VS Code 1.149.0、Codex 0.174.0、arm64，隔离本地 Responses 服务。三个 reviewer 启动后压缩原线程，主 app-server 仅启动一次，九份回执在压缩后提交，VS Code 退出码 0。

## 最终验证

- 主工作区 `npm run build` 通过。通过 `node scripts/run_unit_tests.js --list` 获取全量清单，使用 `node --test --test-concurrency=4` 执行并启用本机 Grok，6,388 项通过，20 项按条件跳过。先前默认并发一次决策 helper 子进程触及 20 秒时限，单文件重跑 41 项通过，随后低并发全量通过。
- Ontology 校验和 9 项自测通过，`git diff --check` 通过。
- 最终候选 VSIX 通过 `CODEX_REVIEW_TEST_EXECUTABLE="$(command -v codex)" node scripts/fixtures/loop_plus_installed_review.cjs <VSIX> <证据目录> --compact-after-review-starts`。VS Code 1.149.0 的真实扩展宿主及 Codex 0.174.0，使用隔离的本地 Responses 服务。最后一个 reviewer 于 UTC 14:44:18.068 就绪。原线程 UTC 14:44:19.626 完成压缩，三槽共九份回执随后核验并交给主任务，任务完成。原主线程只创建一个 app-server，宿主退出码 0。
- Grok 原生分叉、取证和回执回归通过，Grok 压缩复用参数由单测验证。完整压缩与回执时序覆盖 macOS Codex，未在 Grok 扩展宿主或 Windows、Linux 执行同一场景。
