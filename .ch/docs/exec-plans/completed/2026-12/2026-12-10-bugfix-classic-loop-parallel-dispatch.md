# 经典 Loop 按剩余名额充分并行派发

- 日期：2026-12-10
- 类型：bugfix
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-05-feature-classic-loop-child-refill.md` 提供现有补派和准入机制
- 状态：completed
- 负责人：Codex

## 背景与目标

经典 Loop 主模型容易少派，现有规则只允许补派，决策模板以一个子任务示意字段。首轮拆分和逐项补派都应按宿主给出的剩余名额选择尽量多的可独立交付项。

## 范围与验收

- [x] 索引、内联、全文回退和纠错提示均传递按当前余量并行派发的要求。
- [x] 可执行工作不足时说明实际依赖、写入范围、续接来源或资源限制，子任务具有独立交付价值。
- [x] 复用现有容量和冲突准入，覆盖待启动占额、部分占用和满额场景。适用范围为经典 Loop 主任务。

## 影响面与风险

涉及经典主模型提示、随包规则、回归测试、功能清单及 ontology。通过宿主已有并发和冲突门禁约束派发；已完成的交付和验证继续按现有规则复用。

## 验证计划

- `npm run build`，经典主决策、子任务执行、helper 和规则库测试。
- 校验 ontology 并运行其工具测试。
- 修改前的独立工作树基线构建和 181 项定向单测已通过。

## 任务列表

- [x] 核对旧规则、容量计算和补派入口。
- [x] 修改主决策提示、规则和回归测试。
- [x] 验证并同步功能清单、提示规则设计及 ontology。

## 验证结果

- 在隔离 worktree 完成 `npm run build`。
- 在构建后执行 `node --test dist/test/extensionHost/loopMainDecisionParsing.test.js dist/test/extensionHost/subtaskCliExecution.test.js dist/test/core/promptRuleLibrary.test.js`，185/185 项通过。提示回归覆盖额度 1/10、额度 21/30 的宿主准入路径、内联及索引模式；运行回归覆盖单项结束后回填名额与等待收尾。
- `npm run validate:whitespace` 及 `git diff --check` 通过。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过；Ontology 工具 Python 单测 9 项通过。
- 未运行真实模型或已安装扩展宿主，本任务修改的是决策引导与规则交付，没有更改运行时并发调度、额度和冲突检查。
- 同步功能清单、运行时参考、规则索引设计说明和经典 Loop 派发 ontology。

## 最终结论

经典 Loop 主任务明确盘点首轮及每次补派时可独立推进的工作，并在满足并行前提时尽量占满当前空闲名额。少派需要给出实际依赖或资源冲突原因。运行时的既有额度、写入冲突及错峰启动门禁保持原样。
