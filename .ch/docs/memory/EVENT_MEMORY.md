---
memory_type: event_memory
scope: project
status: active
last_verified_at: 2026-12-28
source_of_truth: .ch/docs/memory/EVENT_MEMORY.md
derived_from: []
supersedes: []
related_paths: []
---

# 事件记忆

这个文件是记忆金字塔的 **L2**：从滚动摘要、执行计划和 runbook 中抽取重要事件。

事件记忆只保留以后会影响判断的节点，例如失败原因、成功方案、关键迁移、事故复盘、用户明确改变方向的决定。每条应给出可追溯来源和可复用结论。

## 什么时候更新

- 某次失败已经找到明确原因，未来可能复发
- 某次成功方案被验证有效，未来可能复用
- 某次迁移、回滚、事故、重大决策会影响后续判断
- 滚动摘要里出现了应长期记住的事件节点

## 不该写什么

- 普通任务流水账
- 没有明确结果或原因的临时观察
- 已经完全转化为 runbook、skill 或设计文档且不再需要事件索引的重复内容
- 与 `ROLLING_SUMMARY.md` 相同的任务回复、prompt 或阶段流水账

## 维护规则

- 每条事件必须能指回原始来源。
- 事件应写清“发生了什么、结果或原因是什么、可复用结论是什么”。
- 如果事件形成稳定规则，应继续上提到 L3 项目/用户画像或 L4 程序性经验。

## 当前事件

仅收录会影响后续实现或验证判断的事件；已迁入稳定规则、runbook 或设计文档的细节只留必要的历史出处。

| 日期 | 类型 | 事件 | 结果/原因 | 可复用结论 | 来源 |
| --- | --- | --- | --- | --- | --- |
| 2026-12-28 | 可复现配置损坏风险 / 修复 | Codex Loop runner 持久化 workspace trust 时可能损坏合法 TOML | 旧文本更新按整行匹配 table header，带尾随注释的既有 section 会被误判为不存在并重复追加；已用 parser 写前校验阻止写坏。事故原文件被配置切换覆盖，无法确认这是否为历史写入者 | Loop 启动会写配置，即使任务主体无配置操作也存在此路径；排障要区分“启动前读到坏配置”和“runner 启动时写配置”，且不能只凭复现认定历史来源 | [Codex 运行配置完整性计划](../exec-plans/completed/2026-12/2026-12-28-bugfix-codex-runtime-config-integrity.md) |
| 2026-12-24 | 失败原因 | 经典 Loop 主决策已返回，改派仍阻塞 | 巡检补报漏发压缩通知，取消等待者又遗留启动标记 | 同时检查成功回执、会话等待和宿主启动状态 | [续接与改派排查](../runbooks/PITFALLS.md#经典-loop-续接与改派停在会话等待) |
| 2026-12-18 | 失败原因 / 成功方案 | 经典 Loop 反复巡检后仍显示熔断 | 主调用成功恢复，每次只核对历史汇报便再次返回阻塞，漏查实际外部条件 | 对齐日志与群聊决策，复核原环境并派发可执行工作，确认缺外部前置后持久等待 | [反复熔断排查](../runbooks/PITFALLS.md#loop-巡检后很快再次熔断) |
| 2026-12-17 | 失败原因 / 成功方案 | Loop 与 Loop+ 新任务在身份目录提交前报锁忙 | 两种模式共用的 `transaction.lock` 遗留 0 字节空锁且没有进程句柄；仓库原始锁逻辑在真实 UI 对照中保留空锁并未创建经典 Loop。空锁最初为何留下仍未证实 | 不删除锁保护；仅在确认是本机文件系统、系统句柄查询成功且无人持有，并复核文件身份不变后自动回收。修复后真实 UI 与本地 DSH 替身验证两种模式新任务启动 | [身份事务锁恢复计划](../exec-plans/completed/2026-12/2026-12-17-bugfix-loop-identity-lock-recovery.md)；[本地开发手册](../runbooks/local-development.md#共享文件锁恢复) |
| 2026-12-11 | 失败原因 | 重启后旧 Loop 群聊继续执行被拒绝 | 同一 CLI 会话最近一轮属于后续任务，标签按消息归属被排除 | 显式续跑根据任务的持久会话绑定找回空闲标签，并核对后续任务执行权 | [宿主中断恢复](../design-docs/loop-crash-recovery.md) |
| 2026-12-05 | 失败原因 | Loop+ 已打开验收 Tab，首份回执却被转交主审 | 宿主把执行规则和程序方法名当成缺失的交付文件 | 用原报告和当时的文件回放，核对最后保存的并行验收结论，并移走一个必需文件验证兜底 | [并行验收回执排查](../runbooks/PITFALLS.md#loop-并行验收回执解析失败) |
| 2026-12-03 | 失败原因 / 成功方案 | Loop+ 生成器通过了三项验收，宿主却重复请求同一批次 | 模型重抄长 JSON 时提前关闭验收数组，后续片段又覆盖了字段诊断 | 用按调用隔离的短回执选择已校验正文，按冻结批次重新验证后提交 | [决策交接](../design-docs/loop-plus-scheduling.md#状态感知决策形状) |
| 2026-11-28 | 失败原因 / 成功方案 | 合法的 Loop+ 完成回复被显示为执行中断 | 末次验收与完成结论分开写，身份锁使后续写入超时 | 在快照副本核验后一次提交。遇到提交前的身份锁就保留原回复并自动重试保存 | [完成回复遇到任务存储锁](../design-docs/loop-plus-scheduling.md#完成回复遇到任务存储锁) |
| 2026-11-28 | 失败原因 / 成功方案 | Loop+ 四次缺少运行记录耗尽空回复预算 | 准备时读到身份锁，旧适配器把提前结束交给决策解析 | 先按批次核对执行证据。只在发送前等待短锁，已打开的调用保留现场 | `docs/LOOP_PLUS_DECISION_BLOCKING_ROOT_CAUSES.md` 的“四次缺失回复” |
| 2026-11-24 | 失败原因 / 关键决策 | Loop+ 决策被拒绝后手动继续成功 | 旧版两次自动纠错中，首答及第一次续答将派发写入 `controls`，最后一次结构合法但目标在主模型调用期间已结束，通用错误掩盖了控制目标变化 | 首次协议失败直接续跑同一任务一次，按当前快照处理，控制拒绝提供目标 ID，二次失败暂停并保留验收 | `.ch/docs/design-docs/loop-plus-scheduling.md#协议失败后的自动续跑` |
| 2026-11-23 | 失败原因 / 成功方案 | Grok Loop+ 旧任务升级后无法续跑 | Grok `session/load` 依赖原 cwd，而 1.9.x attempt 清理会删除空临时根；升级后的根身份校验因此拒绝旧绑定 | 从原生索引唯一核验旧 cwd 后按原 session 恢复；无法安全确认时显式新建会话继续当前子任务，保留旧会话数据，不能静默假装上下文已继承 | `.ch/docs/exec-plans/completed/2026-11/2026-11-23-bugfix-grok-loop-legacy-resume.md`；`.ch/docs/runbooks/PITFALLS.md` |
| 2026-11-21 | 失败原因 / 成功方案 | UI 会话映射遮蔽了仍有效的子任务会话和回执 | Tab 关闭后本地普通会话映射不可读，但持久化执行绑定和原 Owner 回执仍存在 | 跨 Tab 续接与结果对账使用任务/子任务/attempt 的持久身份及精确匹配回执，不以 UI 标签或活动会话映射替代；清理和结算继续独立核验 | [Loop 子任务会话复用](../design-docs/loop-subtask-session-reuse.md)；[Loop+ 当前回执规则](../product-specs/FEATURE_INVENTORY.md#当前清单)；历史计划 `git show 1ff7fde243b9`、`git show 9dca1e2f0467`、`git show 2830122650f3` |
| 2026-11-20 | 失败原因 / 成功方案 | 免验收成功汇报被结算门禁误判 | 旧聚合门禁只认 `reviewed`，遗漏成功且已确认的 `reported` 结果 | 核对最新 attempt、持久状态和对应证据；`reported` 与正式验收分别结算，清理/占用状态单独核验 | [当前 Loop+ 汇报规则](../product-specs/FEATURE_INVENTORY.md#当前清单)；历史记录 `git show 0c1eda79d7dc` |
| 2026-11-19 | 失败原因 / 成功方案 | 构建清理与扩展宿主 Worker 启动竞争 | 宿主从共享 `dist/` 加载时，构建先清理输出会造成 Worker 短暂缺失 | 读取共享产物的运行与构建串行；必须并行时使用独立构建副本，或等宿主退出后清理。项目当前约束见[测试规则](../TESTING.md) | 历史计划 `git show 2bf3f7c96396` |
| 2026-11-13 | 失败原因 / 成功方案 | Loop+ 未完成轮次误用历史完成状态，跨 Tab 继续又替换同会话活跃 runner | 历史摘要未以最近用户轮次为界，宿主只按目标 Tab 判断运行；新增会话门禁、状态恢复校准和迟到回调保护，保留写锁交接 | 完成展示、真实运行与 Tab 关闭分别验证；平台差异需固定实际 CLI 版本和 canonical 临时路径，不回滚释放安全保护 | `.ch/docs/runbooks/PITFALLS.md#loop-假完成必须核对轮次与会话所有权`；`.ch/docs/design-docs/vscode-cli-extension-runtime.md#Tab-运行状态与配置协调` |
| 2026-11-04 | 失败原因 / 成功方案 | macOS 人工交互通知命令成功但用户看不到提示 | 裸脚本缺少有效应用身份、系统拒绝授权、JXA 将空触发器桥接为 `NSNull` 分别阻断展示；改为固定身份的后台应用、现代通知 API、主线程桥接及 `$()` nil 后，用户确认看到“携宁 CLI 提醒” | 通知验收必须分开核对授权、系统投递和用户可见性；授权等待不能占用窗口提醒清理队列 | `.ch/docs/runbooks/PITFALLS.md#macos-通知命令成功不等于实际展示`；文档交付来源：`.ch/docs/exec-plans/completed/2026-11/2026-11-04-docs-human-interaction-desktop-attention.md#验收与结果` |
| 2026-11-02 | 失败原因 / 成功方案 | Loop+ DSH 验收修复复用同一会话仍失败 | HOME 已正确找回，但每轮随机 cwd 被 DSH 的 canonical workspace 检查拒绝；稳定空执行根后，真实 DSH 跨进程续接并完成文件修复 | 恢复身份不止 session ID；还需稳定 HOME 与 cwd，且不能牺牲项目规则隔离。旧随机 cwd 会话明确失败，不假恢复 | `.ch/docs/design-docs/loop-subtask-session-reuse.md`；`src/test/extensionHost/dshLoopSessionResumeLive.test.ts` |
| 2026-10-24 | 失败原因 / 成功方案 | Grok 分类器用 `trim()` 丢弃纯空白 `agent_message_chunk` 和 `agent_thought_chunk` | 分块边界把 `Hello` + 空格 + `world` 收成 `Helloworld`，换行和缩进同样丢失。撤销该判断后，非空文本原样保留 | 空字符串才可忽略。宿主期望不能反过来定义丢空白。展示层负责隐藏纯空白气泡 | `.ch/docs/runbooks/PITFALLS.md` 的“Grok 分类器不能按 trim 丢弃纯空白分块”；`src/interactive/grokAppServerProtocol.ts`；`src/test/interactive/grokAppServerProtocol.test.ts` |
| 2026-10-27 | 失败原因 / 成功方案 | Kimi 默认配置精简掉 `capabilities` / `support_efforts` 后，界面仍请求 `high`，ACP 报 `available: (none)` | 保存链路只补缺失的 `thinking` 能力与五档列表，默认配置和范例同步带声明；隔离官方 ACP 实测 `high` 与完整六值广告 | UI 可选值依赖配置声明时，精简范例不能删除隐式前置条件；补齐应放在统一提交契约并保留显式限制 | `.ch/docs/exec-plans/completed/2026-10/2026-10-27-feature-kimi-config-simplification.md#2026-10-27-思考声明回归修复`；`.ch/docs/runbooks/kimi-code-config.md` |
| 2026-10-27 | 失败原因 / 成功方案 | Kimi 新增配置模型后，长驻 ACP runner 仍缓存旧模型广告，下一轮可能报 `model ... is not advertised` | 配置写入按 `KIMI_CODE_HOME` 推进修订号；旧 runner 不再复用，新 runner 恢复原 ACP 会话后取得新广告。官方 2.3.2 隔离验证新增别名生效且 session ID 不变 | ACP 的配置广告是进程启动快照；会话内动态切换不能替代配置变更后的进程失效与恢复 | `.ch/docs/exec-plans/completed/2026-10/2026-10-27-bugfix-kimi-replay-model-selection.md#验收标准`；`.ch/docs/exec-plans/completed/2026-10/2026-10-27-feature-kimi-model-management.md#当前结论`；`.ch/docs/runbooks/kimi-code-config.md` |
