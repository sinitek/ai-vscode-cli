# Loop 群聊续跑恢复共享主会话

- 日期：2026-12-11
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 背景和目标

经典 Loop 的任务记录仍可读取，续跑已通过任务状态检查。原 Codex 会话里后续又启动并停止了另一个 Loop。会话最后一轮属于后一个任务时，主标签查询把前一个任务排除，并因同一会话已经打开而拒绝重建标签。两个群聊继续入口共用这段恢复逻辑。

## 范围和验收

- 群聊显式继续按持久化工作区、CLI 与主会话复用空闲标签。新任务继续创建独立主标签和新会话，只复制原任务执行配置。继续保留原任务 ID，新任务继续使用新的任务 ID。
- 保护在途调用、子任务或验收标签、另一仍在编排的任务以及配置锁恢复。保留自动恢复和其它标签查询的既有身份门禁。
- 源码构建、生产查找与群聊入口组合回归、隔离 VS Code 重启场景通过。真实用户数据只用于只读核对。

## 影响面和风险

涉及群聊协调器、扩展宿主主会话查询与忙闲检测、恢复规格及回归。复用前核对标签形态、会话与运行所有权，避免打断其他任务或重建相同会话的第二个标签。

## 当前进展

- [x] 用已安装的 1.10.23 查找函数和本地消息元数据复现，日志确认拒绝发生于原运行环境恢复。
- [x] 修复显式续跑的主会话查找并补充回归。
- [x] 验证构建、单测、隔离宿主和文档。

## 验证结果

- `npm run build` 通过。定向执行 `node --test`，覆盖 loopMainDecisionParsing、extensionHostExtractionContracts、loopGroupChatCoordinator、conversationTabLock、loopCrashRecovery、loopPlusRuntimeIntegration、loopGroupChatPanel、loopPlusHandoffContracts，共 500 项通过。首轮发现默认查询多传了可选参数，保持原调用参数后重跑通过。
- macOS 隔离 VS Code 使用 `runGroupContinueHost({ product, classicLoop, restartApplication: true, temporaryRoot, evidenceDir })`。classic 与 Loop+ 两次均通过。经典夹具在两次宿主之间给同一会话保存较新的已停主任务及一条主消息，重启后点旧群聊继续，原任务 ID、标签、会话及消息保留，只启动一次模拟 DSH 调用。较新的任务仍为 stopped。两次启动的宿主 PID 均发生变化，末轮正常退出。
- 用指定原任务的持久记录和消息元数据只读回放。1.10.23 选择不到原任务的标签，修复后显式继续选择原会话，忙碌时仍拒绝。
- 两种入口的协调器测试验证目标一致。「新任务继续」直接传入继承的执行配置并创建新的任务，原任务继续传入原任务 ID。「新任务继续」的覆盖为单测。宿主冒烟使用本地模拟 CLI，真实模型及 Windows/Linux 未运行。
- 功能清单、恢复设计、ontology 和事件记忆已同步。ontology 校验和 9 项 ontology 自测通过。
