# 经典 Loop 的活动续接保留独立派发

- 日期：2026-12-13
- 类型：bugfix
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-13-feature-classic-loop-control-and-dispatch.md`，共用主任务派发入口
- 状态：completed
- 负责人：Codex

## 背景与目标

blocked 成员的旧调用仍持有执行权时，续接提前结束整份决策，独立子任务也未派发。保留已有执行器和占用名额，继续处理本轮已经就绪的其它工作。

## 验收与验证

- [x] 活动 blocked 成员保留原 ID 和调用，无重复启动。
- [x] 独立任务按实际可用名额同轮派发，显式重复指定的原 ID 同样不重启。
- [x] 使用宿主回归和 `npm run build` 验证，更新恢复设计、功能清单和 ontology。


## 验证结果

macOS 工作区的 `npm run build` 成功。编译后定向回归 285 项全部通过，覆盖主决策解析、helper 回执、经典 Loop 状态机、恢复、巡检、子任务生命周期、群聊决策展示和提示规则。Ontology 结构校验与 9 项单测通过。图形扩展宿主及真实模型未纳入本次回归。
