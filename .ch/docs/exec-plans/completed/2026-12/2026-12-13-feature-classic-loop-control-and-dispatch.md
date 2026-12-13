# 经典 Loop 同轮控制与派发

- 日期：2026-12-13
- 类型：feature
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-13-bugfix-classic-loop-blocked-continuation.md`，共用主任务派发入口
- 状态：completed
- 负责人：Codex

## 背景与目标

经典 Loop 已有独立的 steer 决策。主任务需要在同一份 continue 决策中取消或改派活动子任务，并派发独立或替代工作。

## 验收与验证

- [x] helper 和宿主都接受 continue 中的 controls，单独使用 steer 的入口兼容。
- [x] 旧调用释放执行权后才复用名额，未停止的成员和其它活动任务仍参与容量及冲突判断。
- [x] 验证活动或待启动目标、满额派发、自然完成及未成功控制，通过构建与相关回归，更新协议、功能清单和 ontology。


## 验证结果

macOS 工作区的 `npm run build` 成功。编译后定向回归 285 项全部通过，覆盖主决策解析、helper 回执、经典 Loop 状态机、恢复、巡检、子任务生命周期、群聊决策展示和提示规则。Ontology 结构校验与 9 项单测通过。图形扩展宿主及真实模型未纳入本次回归。
