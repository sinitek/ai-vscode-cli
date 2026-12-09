# 经典 Loop 子任务中断后唤醒主任务

- 日期：2026-12-07
- 类型：bugfix
- 状态：completed
- 负责人：Codex
- 关联计划：[模型设置状态、Loop+ 改派与 ACP 输入分派重构](2026-12-07-refactor-model-state-loop-controls-acp-input.md)（复用既有 blocked 处置协议）

## 目标与范围

经典 Loop 的成员调用停止且已持久化 blocked 时，主控制器应能在同批兄弟仍运行时发现该项，并按原 ID 续跑。原批次晚到的结果必须保留中断语义；整项停止、取消成员、澄清和并发冲突遵循既有门禁。

## 证据与验证

第 187、188 轮主任务都要求续跑 runtime-consolidation-recovery，宿主却以“与尚未退出的子任务同 ID 冲突”拒绝整批派发，随后巡检转为等待。最新记录另显示用户后来明确从群聊停止了整个任务，保留该停止状态。

修复在执行器已退出且持久化 blocked 后立即结算旧批次成员并唤醒主循环；同 ID、同来源的常规派发复用该成员预留并发名额。对仍有运行权的成员继续等待，waiting 漏掉可续跑 blocked ID 时触发协议纠错。整任务停止、澄清及 Loop+ 不因此自动复活。

- npm run build：通过。
- node --test dist/test/extensionHost/loopWaitWatchdog.test.js dist/test/extensionHost/subtaskCliExecution.test.js dist/test/extensionHost/loopMainDecisionParsing.test.js：180/180 通过。
- python3 .agents/skills/ontology/scripts/search_ontology.py --validate：通过。
- git diff --check：通过。
- 本机用户任务状态仅做只读复核，未清除用户停止标记，也未启动原任务。

## 归档复核

2026-12-09 核对既有完成记录并归档。本次 `npm run build` 通过；包含上述三个测试文件及 Loop+ 调度、任务存储、群聊面板回归的十文件联跑共 575/575 通过，未重启用户任务。
