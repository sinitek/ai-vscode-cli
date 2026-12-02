# Loop / Loop+ 收尾进度估算

- 日期：2026-12-01
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex

## 目标与范围

两种主决策在后端复用工作量口径计算百分比，修正只按完成感受填写进度而忽视必需验证及预计返工的问题。前端仍只展示既有百分比；不改变调度、状态、进度更新时机及最终完成门禁。不读写本机任务记录，不采集历史任务或预测工期。

## 验收结果

- [x] 两种模式按有效交付、剩余实施、必需验证和预计返工的同单位工作量计算；新增需求可下调估算。
- [x] 保留旧 `progressPercent` 决策输入及持久化记录；估算对象优先且严格校验；未完成仍不超过 99%。
- [x] 既有面板继续仅显示百分比，无新增 UI 内容。
- [x] 更新提示、功能清单、设计文档和 ontology 来源；完成构建与定向回归。

## 实施

共享解析器严格检查四项非负安全整数，用整数运算求百分比；合法估算优先于旧输入，畸形估算拒绝且不会退回旧百分比。两种模型决策提示和 Loop+ helper 字段模板采用相同口径，归一化后只保存既有百分比字段。

## 验证记录

- `npm run build`：通过。
- 8 个定向测试文件：559 项通过；helper 字段路由调整后再次运行 3 个相关文件：94 项通过。
- `node scripts/loop_plus_protocol_regression_smoke.cjs --fixture-only --scenario=accept-committed-partial-dispatch-reject --scenario=consecutive-correction-progress`：通过。
- `node scripts/verify_prompt_rule_index.cjs`：通过。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate`：通过。
- 全量 Loop+ fixture smoke 另有 `multi-failure-line-correlation` 超时；单独重跑同样超时，`recentProtocolMisses=[]`。进度相关场景通过；该返工关联场景失败原因未确认为本改动引起，不在本次扩大修复。

## 当前结论

任务完成并归档。实现不新增前端文字或控件。未触碰 `~/.sinitek_cli`。
