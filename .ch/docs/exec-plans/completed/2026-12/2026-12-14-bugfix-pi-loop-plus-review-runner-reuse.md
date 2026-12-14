# 修复 Pi Loop+ 连续批次验收的原生绑定

- 日期：2026-12-14
- 类型：bugfix
- 关联计划： [Pi 主会话映射修复](2026-12-14-bugfix-pi-loop-plus-review-session-mapping.md)，先修复单批准入的原生会话文件映射，再验证连续批次。
- 状态：completed
- 负责人：Codex
- owner：Codex

## 背景和范围

指定任务的首个 reviewer 已启动。主任务继续调度时，Pi 的查找指纹、登记指纹和启动后会话元数据不一致，已核验的进程可能被释放。后续批次遇到旧许可的绑定版本。范围包括 Pi 主进程复用、连续批次的授权与冻结边界、隔离宿主验证及本地安装包。

## 验收标准

- [x] Pi 从首回合进入后续回合时复用同一原生会话和主进程，真实配置变化仍使进程失效。
- [x] 新批需要的绑定许可可由当次原生主回合签发，冻结批次依旧按原绑定核对。
- [x] 在真实 VS Code 和 Pi 下复现第一批 reviewer 与后续调度重叠，修复后两批回执均持久化，父任务完成。
- [x] 构建、定向回归、文档及 ontology 校验通过，生成本地可安装 VSIX。

## 验证计划

- 使用隔离 HOME、VS Code profile、工作区和可控本地 provider 对照修复前后版本。
- 覆盖 Pi 交互策略、生命周期、材料授权、编排和会话映射。
- 关联原任务只读取证，使用 `export_vscode_extension.py` 构建本地包。

## 实现及回滚

Pi 交互策略用同一配置与规则指纹查找和登记 runner。进程启动后登记常规参数和已确认的原生会话文件，第一次落盘晚于启动时在回合内补登记。配置或规则变化仍按旧进程退出后恢复的流程执行。材料服务继续核对原生 ID、CLI、模型和思考档，仅在新批次碰到旧绑定编号时请求重新授权。已冻结批次仍按原绑定校验。若需回滚并行验收，可关闭全局开关，或移除 Pi 的并行验收能力声明，保留会话文件映射和 runner 生命周期修复。

## 验证结果

- `npm run build` 通过。`node --test --test-concurrency=1` 运行编译后的 `interactiveTurnPi`、`loopPlusReviewMaterials` 和 `manager` 定向用例，54 项通过。扩展至 Pi 配置、会话、压缩、回放、运行器、共享授权与编排的 24 个文件后，525 项通过，1 项可选真实 Grok ACP 用例跳过。两组存在重叠。新增材料夹具首跑缺少 scheduler `maxConcurrency`，补齐必填参数后通过。
- 使用 `node host-smoke.cjs before` 和 `node host-smoke.cjs after` 在 macOS arm64 的 VS Code 1.149.0 + Pi 1.10.0 下运行同一双交付用例。基线含此前的 Pi 会话映射修复。第二个交付等待首 reviewer 启动，首 reviewer 等到第二次主任务授权再返回。基线新批报 `route-changed`，首批回执报 `stale`，两项改由主任务验收。修复版两批各有一个 reviewer，均经两次就绪握手，持久化 `parallelReviewed`、`reviewReport` 和 `acceptance: passed`，父任务保存为 `completed`。首次基线启动因隔离工作区缺少激活夹具文件超时，补齐该文件后完成对照。
- `TMPDIR=<证据目录> python3 scripts/export_vscode_extension.py --target current` 通过 VSIX 内容审计，生成 `sinitek-cli-tools-1.11.1-darwin-arm64.vsix`。`node host-smoke.cjs vsix <VSIX>` 通过 VS Code CLI 安装到隔离 profile 后复测，两个回执均持久化，父任务完成。证据位于 `~/work/tmp/20261214/pi-review-tab-regression/`，基线、源码和安装包分别见 `before-host.log`、`after-host.log`、`vsix-host.log`。测试使用本地可控 provider。交付范围为本地 macOS arm64 包。
- 功能清单、调度设计、Pi 运行时参考、排障手册和 ontology 已同步。`git diff --check` 与 `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过。
