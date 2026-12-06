# Loop+ 并行授权决策重试
- 日期：2026-12-06
- 类型：bugfix
- 状态：completed
- 归档日期：2026-12-06
- 负责人：Codex

## 背景与目标

指定任务的 `parallel_review` 提示要求模型只返回状态与冻结事件 ID，但宿主对所有决策统一要求 `progressEstimate`。解析器把缺失估算映射成通用 `validation.invalid_decision`。修正提示契约、helper 的冻结字段生成和拒绝诊断，避免语义不变的字段错误导致无效重试。

## 范围与验收

- [x] 并行授权明确要求按实际工作量提供 `progressEstimate`。
- [x] helper 从冻结 context 生成事件标识，等价的单项 ID / 单项数组都能规范化；不推导工作量或验收结论。
- [x] 进度形状、并行能力、冻结批次及附加字段错误映射为具体受控诊断。
- [x] 近期同类日志按 task ID 定向核对，并对具体决策正文作有限回放。

## 调查结果

`~/.sinitek_cli/logs` 中两个指定任务共见 19 条 `validation.invalid_decision`。其中 15 条原始回复都是只有 `parallel_review` 和冻结事件 ID 的 JSON，缺少必填 `progressEstimate`，同一原因重复请求并行授权。另有两条是 helper 短回执，回执引用的本地正文已不可读取，不能归因。两条完整的 `steer` 决策用现行解析器回放均通过。控制计划的拒绝分支此前也会落到通用校验码，现已映射到 `state.controls.unavailable`。

## 验证

- `npm run build`：通过。
- 7 个定向测试文件共 247 项通过，0 失败，执行约 18 秒。
- `python3 .agents/skills/ontology/scripts/search_ontology.py --validate`：通过。
- `git diff --check`：通过。

未运行全量测试，也未修改 `~/.sinitek_cli` 数据。
