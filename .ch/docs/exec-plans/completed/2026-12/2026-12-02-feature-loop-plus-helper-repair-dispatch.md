# Loop+ 主任务通过决策 helper 派发等待返修

- 日期：2026-12-02
- 类型：feature
- 状态：completed
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-02-feature-loop-plus-parallel-repair-limit.md`

此前的宿主验证直接提交完整子任务对象。主任务使用的 helper 模板只描述新任务，验收轮次还要求给每个新任务声明归属。此次让主任务按原 ID 选取等待返修，宿主取回原任务定义、写入范围和个人报告。

## 决策协议与恢复

主任务的 v1 context 通过可选的 `waitingRepairs` 提供原 ID 和可用名额。`dispatch` 和 `accept` 均可选择 `repairSubtaskIds`。新任务、本批验收失败的自动返修和所选返修共享名额。零名额时提示继续等待。纯报告轮次和验收前的新任务补派窗口保持各自的许可动作。

helper 校验本轮快照，宿主在派发时复核最新限额、运行、排队及已预留数。重复、失效或超额选择均返回字段级纠正提示。拒绝时保留等待记录，下一轮可用最新名额重新选择。已有 v1 context 和用完整子任务对象选取返修的调用继续兼容，任务记录沿用既有数据结构。

调度设计、并行验收说明、主任务规则、功能清单和业务本体已同步。

## 验证记录

- 主工作区与仅含本次改动的验证工作树均通过 `npm run build`。验证工作树以 `d72bfdb2` 为基线，便于与同时进行的 Codex 会话绑定改动独立核对。
- 通过 49 个 Loop+ 与规则测试文件，共 1105 项。Grok 编排测试使用合成回执，并在冻结提示和名额变更后的新提示上调用编译后的 helper。上限从 4 调到 3 时，两项已生成的选择被宿主拒绝。helper 随后选取一个原 ID，宿主仅重启这一项。覆盖只派返修、与新任务混派、当前失败项自动返修，以及超过 64 项的等待清单。
- `node scripts/loop_plus_protocol_regression_smoke.cjs --fixture-only` 通过 9 个协议场景。使用 `--scenario=clone-review-extension-host` 在隔离的 VS Code 1.144.0 中验证返修名额。5 项验收失败时先显示“修复中 2、等待返修 3”。上限从 2 调到 3 后，主任务调用真实 `template` 和 `build`，将标准输出原样交回宿主，界面显示“修复中 3、等待返修 2”。
- 扩展宿主使用合成模型答复。整套烟测复跑时，原生 Codex 九项验收场景曾在收到 6 项输入后等待剩余 reviewer 超时。共享工作区的 Codex 传输诊断另增了 `slotItems`，与整套烟测中的旧字段断言冲突。单独运行共享工作区的返修场景已通过，计数见上述记录。
- `search_ontology.py --validate`、9 项本体单测、烟测脚本语法检查及 `git diff --check` 均通过。
