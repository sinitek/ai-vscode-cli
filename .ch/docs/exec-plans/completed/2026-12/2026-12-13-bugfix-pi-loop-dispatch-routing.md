# 修复 Pi 主任务派发时丢失子任务路由

- 日期：2026-12-13
- 类型：bugfix
- 状态：completed
- 负责人：Codex
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-13-bugfix-pi-loop-role-models.md` 已接入角色选择，本计划核对发送到执行的链路。

## 背景与范围

Pi 作为主 CLI 时，面板发送的全栈配置可能在宿主解析时被清空。任务随后以默认全栈模式派发，子执行在启动前失败。本次修复角色字段及力度传递，覆盖同 CLI 和跨 CLI 路由，复用现有工作区执行方式。

## 验收与验证

- [x] 从面板发送 Pi Loop+ 时保留指定的主模型和全栈子 CLI、档案、模型和力度。
- [x] 覆盖全栈与前后端分离入口，并保持现有 CLI 行为。
- [x] 独立构建通过。Loop+ 全栈及分离两种配置下分别通过 Pi 原生 RPC 派发，实际交付到各自工作区，并由 Pi 主任务普通验收。
- [x] 经典 Loop 经 Pi 主任务派发、子任务交付、回报后收尾。

## 实现

Pi 加入宿主的主子模型快照和角色思考力度解析路径，修复缺少后端 CLI 覆盖时提前忽略全栈和前端配置的问题。Pi 用作跨 CLI 前端执行端时，按 Pi 解析档位。调度、持久化和普通验收复用共享路径。

## 验证记录

- 独立源码工作树执行 `npm run build`，成功。
- 最终隔离源码快照再执行 `npm run build` 和 `node --test dist/test/session/sessionMessageActions.test.js dist/test/extensionHost/loopModelRouting.test.js dist/test/extensionHost/loopPlusRuntimeIntegration.test.js dist/test/loop/loopSubtaskExecutionRoot.test.js`，254 项通过。
- VS Code 1.149.0 Extension Development Host 使用 Pi 1.10.0 和本地 OpenAI-compatible 模型替身，通过真实面板各完成一次经典 Loop、Loop+ 全栈及 Loop+ 分离派发。在每个隔离工作区写入 `delivery.txt` 并核对内容、任务路由、子任务汇报及验收进度；三次宿主退出码均为 0、无信号且进程组排空。
- 将 Pi 1.10.0 通过本机 loopback OpenAI-compatible 模型连接 Loop+ 运行时夹具，执行两个并发子任务，实际调用 Pi `write` 工具写入 `BubbleSort.java` 和 `bubble_sort.py` 到指定工作区；分别运行 `javac` / `java` 和 `python3 -B` 均输出 `[-1, 0, 2, 5, 5]`。原指定工作区 `~/work/search` 也已创建这两份交付文件并单独复验。
- 上述实际 Pi 子任务及文件是本轮的本机 loopback 模型替身实验，不是用户配置的真实模型会话。Extension Development Host 面板闭环使用独立临时工作区，不改用真实模型。
- `node --test` 定向测试共 392 项通过。85 项覆盖 `sessionMessageActions`、`interactiveLaunchStrategy`、`interactiveTurnPi`、`loopPlusAcceptanceCompletionGate`；307 项覆盖 `sessionMessageActionsCoreCoverage`、`clipagescriptruntimecoverage`、`loopPlusFullstackMode`、`loopPlusRuntimeAdapter`、`loopSubtaskThinking`。
- macOS VS Code 1.149.0 Extension Development Host 使用 Pi 1.10.0、隔离 HOME 和本地 OpenAI-compatible 模型替身。用真实面板选择独立主子模型并发送。经典 Loop 完成派发、Pi 原生工具写入、子任务汇报和收尾。Loop+ 分别以全栈和分离配置完成派发、写入、普通 `accept` 和 `completed`，持久任务进度均为 100%。逐项核对模型路由和交付内容，三个宿主退出码为 0、无信号且进程组已退出。
- 复现入口为临时验证目录下的 `node smoke.cjs loop`、`node smoke.cjs fullstack`、`node smoke.cjs split`。首次经典 Loop 夹具的子任务说明短于协议要求，修正夹具后通过。三条验证链路无需真实供应商调用，Windows/Linux、真实供应商和跨 CLI 宿主运行未覆盖。跨 CLI 前端档位通过消息路由回归覆盖。

## 风险与处理

当前工作区含 Pi 接入的未提交改动。保留这些改动，在独立源码副本构建并验证。任务历史和用户配置仅定向读取。
