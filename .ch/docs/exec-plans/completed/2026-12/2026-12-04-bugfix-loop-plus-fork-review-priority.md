# Loop+ 原生 fork 验收优先

- 日期：2026-12-04
- 类型：bugfix
- 状态：completed
- 负责人：Codex
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-04-feature-loop-plus-review-batch-queue.md` 定义冻结批次及 reviewer 创建协议。

## 背景和目标

主会话曾在可分叉的单项交付上直接提交普通通过。群聊恢复时，默认续跑文字又占用了用户消息队列，导致同一冻结事件失去 fork 选项。Codex 和 Grok 在开关开启时均应优先取得当前批次的原生验收回执，实际启动的会话显示 🏥 验收标签。

## 范围与验收

- [x] 单项、多项、冷恢复与等待报告使用同一优先级。宿主拒绝提前提交普通通过、失败或收尾，保留冻结批次和显式撤销。
- [x] 默认续跑、真实补充消息和免验报告按各自的含义处理，技术失败或范围变化交主审兜底。已验证回执及迟到事件保持各自的归属。
- [x] 从两种主 CLI 的正常入口检查原生 reviewer、验收标签、失败原因和普通验收，覆盖禁用设置、停止及恢复。

## 影响面和风险

变更覆盖群聊继续、主任务决策协议、提示和验收调度。复用已有原生分叉、绑定、FIFO、报告校验、标签创建与回收。重点检查并发期间新消息和报告仍待主任务读取，以及失败后对同一冻结项只尝试一次。

## 实施与回归

- 压缩与 fork 准入允许重叠。压缩结束后按宿主当前的主任务、工作区、标签 ID、会话及原生线程重新取绑定。相同配置的并发探测复用原绑定。工作区、会话、线程或模型确实变化时，群聊分别显示原因。
- 主审先对冻结的队首授权 fork。临时的供应商读取失败或刷新超时，在任务和冻结前缀仍有效时重试一次。原主连接丢失且尚未启动 reviewer 时，可在同一批次接回原会话，再由主审授权。
- 群聊默认续跑只恢复调度。切模型可以独立唤醒主任务。自定义消息保留给主任务结合验收回执确认。Responses 同时出现进度和唯一末尾最终答复时，宿主从最终答复读取逐项回执。
- 保留冻结材料、父任务及回执所属事件的核对。手动停止单个 reviewer 或单项缺少凭据时，其他可核实的交付继续结算。

## 验证结果

- 在 macOS 验证工作区源码，执行 `python3 verify_mac.py`。构建及 1,931 项项目回归全过，真实 Codex 连续三次完成原会话交接，公共 runner 交接与清理通过。
- 指定真实 `CODEX_REVIEW_TEST_EXECUTABLE`、`GROK_REVIEW_TEST_EXECUTABLE`，运行验收编排、主任务恢复、群聊、绑定、回执和 transport 的 Node 测试，908 项通过、零跳过。两组测试有重叠。
- 隔离安装同一 VSIX，使用本地模拟供应商和真实 CLI。Codex 通过 `scripts/fixtures/loop_plus_installed_review.cjs` 的 `--single --review-tabs --review-phases`、`--compact-before-review --review-tabs`、`--permit-recovery --review-tabs` 和 `--stop-review-tab`。分别验证单项显示一个标签、准入等待同线程原生压缩后九项由三个标签完成、首次配置探测失败后有凭据的两项成功分叉，以及停止一个标签仅将其三项交回主审。
- 在同一 VSIX 的另一隔离实例中，从 Grok 主会话的群聊继续九项交付。真实 Grok 通过本地 Chat Completions 服务启动三个并行会话，三个验收标签均可见，九项保存正式验收报告，普通验收请求为零。
- 初次扩大回归时，巡检测试的模拟宿主缺少当前标签归属解析，另一个集成用例揭示默认续跑文字此前兼作切模型唤醒信号。前者改为执行实际解析逻辑并覆盖旧消息与当前主任务归属冲突，后者已用显式调度唤醒恢复。
- 本轮安装包实测环境为 macOS 和隔离的本地模型服务。Windows、Linux 和线上供应商实测不在本轮覆盖内。
- 已同步 `.ch/docs/product-specs/FEATURE_INVENTORY.md`、`.ch/docs/design-docs/loop-plus-scheduling.md`、`docs/LOOP_PLUS_PARALLEL_CLONE_REVIEW.md`、`.ch/docs/runbooks/PITFALLS.md` 和运行时 ontology。执行 `python3 .agents/skills/ontology/scripts/search_ontology.py --validate` 通过。

## 进度

- [x] 对照目标任务主会话、调度日志和已安装实现。
- [x] 实施并补回归。
- [x] 验证、同步事实来源并归档。
