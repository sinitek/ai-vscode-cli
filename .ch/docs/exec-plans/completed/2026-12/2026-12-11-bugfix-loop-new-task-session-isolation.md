# Loop 新任务继续会话隔离

- 日期：2026-12-11
- 类型：bugfix
- 关联计划：.ch/docs/exec-plans/completed/2026-12/2026-12-11-bugfix-loop-shared-main-session-continuation.md
- 状态：completed
- 负责人：Codex

## 背景

旧任务重启后继续需要在必要时找回原主会话，但“新任务继续”不能沿用这个会话。当前入口先恢复原主标签，再把该标签传给新任务创建流程，导致新任务的主消息、会话绑定和状态可能写入旧任务会话。

## 目标

新任务继续创建独立主标签和新会话，只复制旧任务执行配置和接续提示。原任务记录、沟通记录、消息和会话保持独立。

## 验收标准

- [x] 新任务继续不携带原任务的 sessionId，创建流程不写入旧会话。
- [x] 原任务仍保持 stopped，原群聊和旧会话内容不追加新任务消息。
- [x] 继续执行的共享会话恢复行为保持不变。
- [x] 相关单测、构建和隔离 Extension Host 重启验证通过。

## 当前进展

- [x] 定位 continueAsNewTask 复用原 restoreOriginalLoopRuntime / targetTabId 的根因。
- [x] 改为显式创建独立主标签，并让原配置恢复绑定这个新标签。
- [x] 完成构建、单测和宿主验证。

## 验证结果

- npm run build 通过。Loop 群聊协调器、主任务恢复、会话消息处理和标签锁相关 293 项测试通过。Extension Host 抽取契约、Loop+ 运行时集成和交接契约 202 项测试通过。ontology 校验及 9 项 ontology 自测通过。
- 新任务继续现在先创建独立主标签，主标签 sessionId 保持为空，原配置恢复只绑定这个新标签。旧任务的 stopped 状态和原会话不参与新任务写入。
- 本轮使用隔离 worktree 完成源码构建和单测。未再次启动真实模型。上一轮的 macOS Extension Host 重启证据覆盖共享会话的显式继续路径。本轮再次运行 `node scripts/loop_plus_protocol_regression_smoke.cjs --scenario=classic-group-continue-restart`，宿主重启续跑通过，退出码 0。新任务隔离逻辑由协调器和运行时契约测试覆盖，未启动真实模型的新任务宿主场景。
