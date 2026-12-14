# 修复 Pi Loop+ 并行验收的主会话匹配

- 日期：2026-12-14
- 类型：bugfix
- 关联计划：`2026-12-14-feature-pi-loop-plus-parallel-review.md` 记录 Pi 原生分支接入及传输验证
- 状态：completed
- 负责人：Codex

## 背景与目标

实际 Pi Loop+ 的 Java 和 Python 两个冻结批次都在准入时以 `thread-mismatch` 回退，未启动 reviewer。宿主的会话元数据读取返回 Pi 会话 ID，而 Pi 绑定验证需要已登记的原生会话文件。回合策略已写入文件路径，但会话元数据存储只处理 Codex、Claude。

## 范围、影响与验收标准

- [x] 通过现有会话元数据入口保存和读取 Pi 原生路径，维持 UI 会话 ID 和路径语义分离，删除记录时清理映射。修改范围为 `src/interactive/metaStore.ts` 和 `src/sessionLifecycle.ts`。Pi 文件路径不参与通用会话历史迁移。
- [x] 以相同的合成交付和模型输出在实际 macOS VS Code 宿主与 Pi 上复现 `thread-mismatch`，并确认修复后建立 reviewer，提交持久化并行结论。
- [x] 通过构建及会话、Pi、Loop+ 相关回归。

回滚可恢复 Pi 原先的会话元数据行为，受影响的并行批次会退回普通验收。旧会话元数据可直接读取，后续主回合会写入映射。现有个别已回退批次仍按其冻结状态处理。

## 验证结果

- `npm run build` 通过。`src/test/session/sessionLifecycleCoreCoverage.test.ts` 补充 Pi 写入、JSON 重载、CLI 隔离和删除断言。
- `dist/` 下用 `node --test --test-concurrency=1` 串行执行生命周期、Pi runner / turn / transport 与 Loop+ 许可、准入、编排、回执等 14 个定向测试文件。261 项通过，现有可选的真实 Grok ACP 测试跳过，输出在当日临时目录 `pi-review-regression/tests.log`。
- 仓库根运行 `node --test --test-concurrency=1 dist/test/extensionHost/promptInteractiveRuntime.test.js dist/test/core/piContextCompaction.test.js dist/test/extensionHost/piContextCompactionCommand.test.js`，99 项通过。首次从 `dist/` 运行时，提示词回归的 fixture 读取了不存在的 `dist/src/extension.ts`。改用仓库根后恢复，通过日志为 `extra-tests.log`。
- 在临时目录用 `node host-smoke.cjs before` 和 `node host-smoke.cjs after` 做对照。两轮分别激活独立扩展副本，使用独立 HOME、工作区和用户目录。本机 VS Code 1.149.0 的聊天面板发起新任务，由实际 Pi 1.10.0 调用本地可控模型端点。旧版准入为 `thread-mismatch`，`startedSlots:0`。修复版准入为 `eligible`，完成两次握手及 reviewer 请求，`reviewed:1`，保存 `parallelReviewed:true`、通过结论和个人报告，父任务为 `completed`。另核对修复版主会话映射指向真实原生 JSONL 文件。对照日志和复测入口保存在当日临时目录 `pi-review-regression/`。原用户任务只做定向日志诊断。
- 已同步功能清单、调度设计、Pi 运行时参考、运维排查与 ontology。`git diff --check` 和 ontology 校验通过。

本次覆盖单槽准入及提交、普通交互准备和手动压缩回归。对照使用本地模型端点，线上供应商、原用户任务的续跑和其它操作系统未列入本轮验证。
