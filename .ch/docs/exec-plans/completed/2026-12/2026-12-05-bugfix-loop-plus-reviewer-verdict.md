# Loop+ 由并行验收会话裁决交付

- 日期：2026-12-05
- 类型：bugfix
- 状态：completed
- 负责人：Codex
- 关联计划：`.ch/docs/exec-plans/completed/2026-12/2026-12-05-bugfix-loop-plus-review-evidence-references.md`（报告引用和回执补正）

## 背景与目标

新任务中原生分叉已启动，审核答复到达后，宿主因忽略规则检查命令提到二进制产物而转主审。上次按引用种类细分文件仍然让报告的措辞决定能否结算。由 reviewer 按派发、报告和证据给出正式通过、返修或明确无法裁决的结论。

## 范围与验收

- Codex 和 Grok 的同一 reviewer 可阅读所属报告、选择补读材料、提交个人报告。报告中的文件名和自动附件数量不决定裁决。
- 普通验收只接手没有可提交结论的项。有效结论继续驱动已有依赖、返修和拆分流程。
- 限制只读范围、绑定当前事件与 attempt，保留首次读取的内容和停止语义。
- 从空工作区新建任务，观察验收标签与实际保存的结论，另测证据不足、返修和隔离边界。

## 原因与修复

原生 fork 约十九秒后已返回答复。旧宿主在解析回执前把 `git check-ignore` 的 `.class` 实参列作缺少的文本附件，以 `receipt-evidence` 将单项退回主审。在上一版 VSIX 上固定报告、执行记录、三份交付文件和测试回执，只从报告中删去这个命令实参，结果即从退回变为通过。此前修正过方法名和规则路径的识别，自动附件仍掌握裁决权，因此新的报告措辞会再次触发降级。

宿主现在将交付要求、验收标准、该项报告路径、正文和文件预览交给 reviewer。Codex 与 Grok 共用按事件补读的流程，首次读取后固定内容。可归属的通过和失败报告直接进入已有调度流程。报告字段需要补正时在同一 fork 处理。reviewer 明确无法判断时逐项交回主审。日志区分 reviewer 补读、报告补正和明确放弃裁决。主任务、事件与 attempt 的归属核对用于处理并发、停止和迟到答复。

## 验证结果

- 完整原报告在修复前后回放。新代码接受通过回执，移走派发要求的验证源码后接受 reviewer 的正式失败和返工指引，reviewer 明确无法裁决时交回对应项。证据在本地 `.tmp/loop-plus-reviewer-verdict/replay.json`。运行数据按任务定向只读。
- `npm run build` 通过。指定本机原生 Codex、Grok 的九文件专项回归 179 项通过，覆盖补读未预览的文件、失败自动返修、第五次失败待拆分和同批有效报告继续提交。`python3 verify_mac.py --report .tmp/loop-plus-reviewer-verdict/macos-final/verification.json` 的 2,035 项回归、三轮进程池交接和公共 runner 交接均通过。两个测试集合有重叠，均无跳过。Ontology 验证及其九项工具用例通过。
- 同一最终 VSIX 安装在隔离的 macOS VS Code 1.149.0。`scripts/fixtures/loop_plus_installed_review.cjs --fresh-live` 从空工作区的聊天面板新建 Loop+ 任务，主任务、执行子任务和并行 reviewer 均调用已配置的真实 Codex 模型。验证实际编译产物、运行中的 Tab、六项检查、`parallelReviewed=true` 和父任务完成。该包的十个修复模块已与构建产物逐字节核对。
- 使用真实 CLI 和本地模拟供应商复验边界。Grok 按路径补读原事故报告，在同一 fork 补正并通过，普通主审调用为零。Codex 的 `--report-evidence --mutate-after-read` 和 `--missing-evidence` 分别核对首次读取的文件与带返工指引的并行失败。九项交付由三个验收 Tab 全部结算，`--reconnect-next-batch` 在同一原生线程更换连接后，两个批次各用一个 Tab 结算，均无普通主审调用。安装包夹具可识别当前与先前版本的验收标签图标。
- 验收协议、调度设计、功能清单、测试说明、排障手册及运行时 ontology 已同步。安装包和宿主证据在 `.tmp/loop-plus-reviewer-verdict/`。本机实测平台为 macOS，日常窗口的安装与发布独立于此次隔离验证。
