# 经典 Loop 子任务首条消息身份

- 日期：2026-12-10
- 类型：bugfix
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-10-bugfix-loop-patrol-recovery-gaps.md`
- 状态：completed
- 负责人：Codex

## 背景与目标

真实 Extension Development Host 模拟中，经典 Loop 四个 CLI 子进程已经接收任务，但首次输出前成员全部显示等待巡检。经典编排继承主请求的 `preloadedUserMessageId`，交互运行器跳过子 Tab 首条消息，导致实际 Tab 查询缺少子任务与 attempt 的消息身份。

## 范围与验收

- 子任务调用清除父请求的预加载消息 ID，在自身 Tab 创建完整任务消息。
- 覆盖不同 CLI、前后台执行、会话续接及并行场景。
- 隔离真实宿主验证四项并行、冲突依赖自动启动及自然五分钟巡检恢复。

## 风险与验证

修复位于经典子请求派生边界。定向回归检查父请求不被修改，子请求具有独立消息及 attempt 身份。执行隔离副本的 `npm run build`、相关 Node 测试及真实宿主模拟。所有模拟资料位于 `~/work/tmp/20261210/classic-loop-live-smoke/`。

## 任务列表

- [x] 复现并确认首次输出前身份缺失。
- [x] 修复子请求派生并补回归。
- [x] 完成真实模拟及文档记录。

## 修复与回归

经典子请求在 `runLoopPrompt` 的派生边界清除 `preloadedUserMessageId`，由子 Tab 创建携带执行身份的首条消息。主请求保留自身的预加载消息 ID。`subtaskCliExecution.test.ts` 在已有 CLI 组合、前后台和连续会话场景中增加断言。

功能清单、群聊状态边界和 `plugin.rule.classic_loop_live_dispatch_and_child_cancel` 已同步。该修复沿用既有 task、subtask、round、attempt 字段。

## 验证记录

- 隔离产品副本位于 `~/work/tmp/20261210/classic-loop-live-smoke/product/`。在该目录运行 `npm run build` 成功，最终构建输出保存于同级 `build-final.log`。
- 定向命令为 `node --test dist/test/extensionHost/loopMainDecisionParsing.test.js dist/test/extensionHost/subtaskCliExecution.test.js dist/test/extensionHost/loopWaitWatchdog.test.js dist/test/loop/loopGroupChatPanel.test.js dist/test/loop/loopGroupChatPanelState.test.js`。最终复核 330 项通过，失败、取消、跳过均为 0，输出保存于同级 `regression-final.log`。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate`、Ontology 工具 9 项 Python 单测及 `git diff --check` 通过。
- 真实宿主命令为 `node /Users/fangjiawei/work/tmp/20261210/classic-loop-live-smoke/run.cjs`。复用 `runGroupContinueHost`，参数包含 `classicLoop: true`、`timeoutMs: 900000` 以及日期目录下的独立运行与证据路径。环境为 macOS arm64、Node v24.22.2、VS Code 1.149.0。
- 真实 Extension Development Host 激活了隔离构建副本，验证扩展路径和独立 HOME，并通过同一宿主 CDP 操作实际面板。CLI 由本地 DSH stdio 模拟器提供确定性决策与挂起控制。
- A、B、C、D 四个子进程接收请求后保持无助手输出。持久记录和群聊均显示四项 `running`，逐页读取侧栏得到四个对应的运行子 Tab。加上主任务，侧栏运行总数为 5。
- E、F 声明相同写入路径后，F 保持 `pending`，群聊显示“待启动 依赖[子任务 5：模拟子任务 E]”，且尚无 F 的 CLI 请求。释放 E 后，原批次自动启动 F。两项依次写入 `shared.txt`，最终正文断言为 F 的交付。
- 在主任务调用保持忙碌时，向隔离任务记录注入已启动但失联的 G，以及脱离批次、尚未启动的 U。保持真实 `300000ms` 巡检周期，最终运行在注入后约 292176ms 的下一个自然周期发现两项，G 转为 `blocked`，U 保持 `pending` 且带 `not-started` 恢复通知，两项通知均送达原主任务。
- 主任务恢复响应后沿 G、U 原逻辑 ID 重新派发，生成新的 attempt 和运行 Tab，群聊显示运行中。主任务输入包含实际运行中的子任务 ID、Tab ID 和 attempt ID。最终 A、B、C、D、E、F、G、U 八项模拟子任务全部 `completed`，父任务 `completed`。
- 同次运行 Webview 错误和插件错误均为空。VS Code 自身 AgentHost 存在 `policy-context-unavailable` 警告，记录在报告的 `knownHostWarnings`。宿主自然退出 0、无 signal，进程组自然清空，独立运行根已清理。
- 最终证据保存在 `~/work/tmp/20261210/classic-loop-live-smoke/evidence/classic-dispatch-patrol.json`，截图为 `four-parallel.png`、`conflict-queued.png`、`patrol-recovered.png`。早期复现失败的模拟资料单独保留在 `failed-synthetic-runtime/`。

## 验证边界

本次覆盖真实 macOS 扩展宿主、Webview、调度、持久化、自然五分钟巡检和主任务协议恢复。模型回复由本地模拟器生成，失联状态及超过五分钟的记录年龄通过隔离数据注入。Windows、Linux 原生及付费模型执行另需对应环境证据。

## 验证夹具修正

首次通过后复核发现模拟器 E、F 的落盘文件名与声明路径存在偏差。已修正为两者均写入 `shared.txt`，增加最终正文为 F 交付的断言，再完整执行一次真实宿主和自然五分钟巡检。最终报告采用这次重跑结果。

## 当前结论

首条消息身份缺失已修复。经典 Loop 在首次助手输出前即可匹配实际执行 Tab，真实宿主中的并行、冲突依赖排队和自动启动、主任务忙碌期间的自然五分钟巡检与原 ID 补发均通过。源码与模拟副本在修复边界仅有注释差异。
