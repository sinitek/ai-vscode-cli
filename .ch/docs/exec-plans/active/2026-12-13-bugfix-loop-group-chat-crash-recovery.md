# Loop 群聊崩溃恢复错配修复计划

## 目标

排查 VS Code/扩展重启后 Classic Loop 与 Loop+ 群聊页面可能错配的问题。以工作区和完整 task ID 为绑定依据，比较 serializer 冷恢复与主任务标签重开路径。仅在确定性回归证实产品根因后修改实现。

## 调用链与证据

1. `activate` 设置 `activeWorkspaceKey`，初始化面板协调器后注册 `LOOP_GROUP_CHAT_VIEW_TYPE` serializer。
2. serializer 将 VS Code 恢复的 Webview state 和当前 workspace key 交给 coordinator 的 `restore`。
3. `readLoopGroupChatBinding` 校验完整 task ID、工作区、CLI 和 session ID；`readRestoredTask` 从该绑定对应的受控来源读取任务。
4. `present` 为任务创建独立面板及捕获该任务 ID 的消息闭包，加载状态与群聊内容。`handleMessage` 复核面板注册和绑定后将停止、继续消息路由到该 task ID。
5. 主任务标签重开经显式 task ID 打开 coordinator，作为现有正常对照。

## 执行步骤

- [x] 先运行现有冷恢复测试，检查两种调度模式、状态和恢复边界。
- [x] 增加 Classic Loop 与 Loop+ 两个不同完整 task ID 的冷宿主重放测试，核实每个恢复面板、工作区/task 映射、闭包及 stop/continue 的 attempt 目标和调用次数，并核对主任务标签显式重开路径的首个状态。
- [x] 只对回归证实的根因做最小实现修复；本轮重放未复现错配，未取得可支持运行时代码变更的证据。
- [x] 运行 `npm run build`、指定的编译测试及 `git diff --check`。
- [x] 未改变恢复设计边界，因此未改设计文档或功能清单；在本轮报告记录调查结果、命令、观察结果和未验证项。

## 本轮调查结果

双面板合成冷宿主重放中，Classic Loop 和 Loop+ 均恢复到各自的完整任务 ID，继续闭包分别命中对应的任务与 Classic attempt / Loop+ attempt，停止各调用一次且只结算各自任务。主任务标签显式重开保留相同任务状态。现有测试对坏格式、旧版/缺失绑定、跨工作区绑定、重复恢复和终态/非法快照均通过。尚未在真实 VS Code Extension Host 重启场景复现用户报告，因此没有确认产品根因，也没有改运行时代码。

## 验收标准

- 两个不同完整 task ID 的 Classic 与 Loop+ 面板均绑定到各自原工作区任务，消息闭包与任务状态不串线。
- stop/continue 只作用于各自任务及当前 attempt，重复恢复幂等。
- 缺失、坏格式、旧格式、跨工作区和终态数据按现有失败关闭语义处理。
- 构建及本轮指定测试通过，实际 Extension Host 限制如实记录。
