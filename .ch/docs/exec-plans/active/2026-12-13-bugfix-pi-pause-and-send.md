# Pi 暂停并发送等待原生回合收口

- 日期：2026-12-13
- 类型：bugfix
- 状态：in-progress
- 关联计划：`../completed/2026-11/2026-11-16-bugfix-pause-before-send.md`（复用宿主 Tab 交接门禁）

## 背景与范围

Pi 1.10.0 可在 prompt preflight（含压缩和扩展回调）期间先标忙、随后才回执。宿主回执超时后放弃本地活动回合，却继续复用可能仍忙的 runner；停止又未绑定到旧调用的完整收口。修复 Pi RPC、停止交接和 runner 健康复用，不改变「不中断追加」、会话落盘格式或其他 CLI。

## 验收与验证计划

- [x] 暂停等待 prompt 准入；已启动回合等待 abort、`agent_settled` 和原生空闲状态确认。
- [x] 准入超时、Pi 报忙或停止无法确认时淘汰旧进程，不自动重放输入；同会话恢复前等待旧进程退出并沿用原生 session file。
- [ ] `npm run build` 成功；当前被本工作区其它配置相关改动的 TypeScript 诊断阻断，详见下方记录。
- [x] 六个定向测试套件通过；本机 Pi 1.10.0 隔离 RPC 验证通过；同步功能清单、设计、ontology 和排障记录。

## 当前验证记录

- 定向命令：`node --test dist/test/interactive/piRunner.test.js dist/test/interactive/runnerLifecycleStrategies.test.js dist/test/core/panelDiagnostics.test.js dist/test/extensionHost/interactiveTurnPi.test.js dist/test/session/sessionMessageActionsCoreCoverage.test.js dist/test/extensionHost/promptRunHandoff.test.js`，91/91 通过。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过（domains=2、concepts=18、relations=16、rules=196、workflows=3、documents=3）；`git diff --check` 通过。
- 本机 Pi 1.10.0 隔离 RPC：延迟 `before_agent_start` hook 下复现 prompt 准入超时后同进程 busy；确认旧进程退出后，从相同原生 session file / session ID 恢复并再次收到 `started`。准入后 abort 收到 `agent_settled`，`get_state` 显示空闲且无 pending message。探针使用隔离 HOME 与本地模型替身，不是 VS Code 扩展宿主或原用户会话验证。
- `npm run build` 仍失败，诊断位于 `src/test/config/piConfigPage.test.ts`、`src/test/config/zcodeConfig.test.ts`、`src/test/extensionHost/grokCliHostWire.test.ts`：前两者有类型错误，ZCode 测试另有 `Object.hasOwn` target/lib 和 TS1128 语法错误，Grok 测试夹具有过期字段。它们属于当前并行配置改动范围；未为本次暂停修复改写这些文件。当前没有本次 Pi 暂停代码路径的构建诊断。

## 风险与缓解

进程终止回退只在原生停止不可确认时使用；保留原生历史文件，不重复发送轮次。正常长回合仅等待终态，不新增执行时长上限。
