# 经典 Loop 宿主中断后的显式续跑

- 日期：2026-12-28
- 类型：bugfix
- 关联计划：无
- 状态：completed
- 负责人：Codex
- owner：Codex
- claimed_at：2026-12-28
- claim_ttl：本轮任务完成
- handoff_to：无

## 背景

用户报告一个长时间运行的经典 Loop 突然停止，随后通过继续入口无法继续。定向运行记录显示父任务存在宿主中断标记，最后一条已保存主决策仍要求继续。需要沿持久化、面板状态、执行权核验和原主会话恢复路径定位实际拒绝点，修复根因并保留主动停止、身份不匹配和活动执行保护。

## 目标

使因 VS Code 扩展宿主中断而停止的经典 Loop 可以通过群聊显式继续恢复，并在可恢复状态下沿用原任务身份与已有工作。确认宿主中断前的停止原因，不修改用户本机任务记录。

## 范围

- 经典 Loop 中断状态投影与群聊“继续执行”门禁。
- 续跑时的原任务身份、执行权、会话恢复与状态提交。
- 对应扩展宿主单元测试、产品行为说明和设计文档。

## 非目标

- 不自动恢复用户主动停止、完成或无法核验身份的任务。
- 不改变 Loop+ 调度、验收或阻塞语义。
- 不直接编辑 `~/.sinitek_cli/` 中的运行记录。

## 验收标准

- [x] 原会话被普通对话接管的经典 Loop 可恢复到任务绑定的空白主会话，并保留旧对话。
- [x] 用户主动停止、任务或工作区身份变化、标签重复或被其他任务占用、原会话仍活动时仍拒绝绕过恢复门禁。
- [x] 回归测试覆盖本次拒绝条件、空白标签重试复用和历史主调用存在时跳过旧 session 回填。
- [x] `npm run build` 通过，产品清单、设计说明与 ontology 已同步。

## 影响面

- 代码目录：`src/extensionHost/`、`src/loopGroupChat.ts`、相关 Loop 测试。
- 文档目录：`.ch/docs/design-docs/loop-crash-recovery.md`、`.ch/docs/product-specs/FEATURE_INVENTORY.md`。
- 配置与脚本：无。

## 风险与缓解

- 风险：恢复门禁放宽可能重复启动仍存活的主调用或活动子任务。
- 缓解：仅在同一任务版本、执行权已确认、没有匹配活动调用时续跑；针对拒绝边界补回归测试。

## 验证计划

- 最小相关验证：续跑 coordinator、Loop 状态投影与经典宿主恢复回归。
- 单元自测命令：按 `.ch/docs/TESTING.md` 执行对应 Node 测试和构建。
- 扩展验证：确认停机原因与调用日志证据；不对用户运行中的 Loop 发起真实续跑。

## 测试与清单同步

- 单元测试新增/更新：待根因确认后补对应恢复和拒绝边界。
- 单元自测结果：在 `$HOME/work/tmp/20261228/loop-interrupted-continuation/source` 执行 `npm run build` 通过；随后 `node --test dist/test/extensionHost/loopCrashRecovery.test.js dist/test/extensionHost/classicLoopStoppedNewSession.test.js dist/test/extensionHost/loopMainDecisionMessageIdentity.test.js` 共 44 项通过、0 失败、0 跳过。
- 失败处理记录：隔离源码副本不含 `.git`，其中 `npm run validate:whitespace` 无法执行 `git ls-files`。改在当前工作区执行同一命令通过；`git diff --check` 通过。此为校验入口依赖 Git 元数据的环境限制，不是产品测试失败。
- 功能清单：需要同步显式恢复行为。
- 相关文档同步：核对 Loop 宿主中断恢复设计。

## 任务列表

- [completed] 读取规则、任务记录与 Loop 恢复设计入口。
- [completed] 对照第 764 轮主决定、调度冲突和中断状态确认根因边界。
- [completed] 修复普通用户接管原会话后的续跑恢复并补安全边界回归。
- [completed] 同步产品、设计和 ontology，完成构建与 Loop 测试。

## 决策记录

- 2026-12-28：本机任务记录只读调查；工作区代码改动不触碰用户运行数据。
- 2026-12-28：第 764 轮主调用以 `end` 结束，主决定仍为 `continue`。五项候选中有一项与活动子任务 `backend-workbook-spill-rich-value-pivot-and-export-stage-publish` 冲突，因此批次整体暂缓；这解释了本轮未派发，但不是 Loop 进入 stopped 的直接证据。
- 2026-12-28：任务随后变为 `stopped + runtimeInterrupted`，`userStopSource` 为空、主模型失败计数为零，沟通记录显示当时已无活动子任务。日志没有保留导致运行所有权丢失的宿主级异常或退出原因，因此只将其定性为运行时所有权中断，不推断具体是崩溃、重载或其它进程退出。
- 2026-12-28：显式继续两次均在 `restore_original_runtime` 阶段以 `original_runtime_unavailable` 被拒。原主会话之后出现普通用户轮次，消息上下文解析不再把该会话判为原 Loop 主会话。续跑改为在工作区匹配、旧会话标签唯一且空闲时新建绑定原任务的空白主标签，保留用户原对话。

## 当前结论

第 764 轮主模型调用正常结束，主决定为 `continue`。调度校验发现其中一项候选与仍活动的子任务冲突，按既有安全规则暂缓整批派发并等待活动成员结算。随后权威记录成为 `stopped + runtimeInterrupted`，主动停止来源为空、主模型失败计数为零且没有完成摘要；在中断前后的本机日志里未发现能进一步区分扩展宿主崩溃、重载或其它运行所有权丢失原因的诊断。准确根因边界是主控制器运行所有权中断，冲突只解释了该轮的批次延后。

继续失败的直接根因已确认。原主会话含有 Loop 主任务消息之后的普通用户轮次，身份解析因而不再把它视为该 Loop 独占的主会话。恢复入口没有为这种已被普通对话接管的旧 Loop 创建独立主会话，返回 `original_runtime_unavailable`。实现已增加受约束的恢复路径，并覆盖主动停止、忙碌会话、工作区不匹配及唯一空闲标签条件。

验证完成。新增恢复入口仅在原任务为同工作区、明确宿主中断、无用户主动停止来源，且旧会话唯一匹配一个空闲且未被其他任务或子任务占有的标签时启用。新主标签带原任务的待绑定身份，强制留在空白 session，跳过历史主调用的 session 回填；重试复用该待绑定标签。Ontology 校验通过，构建及 44 项定向 Loop 回归通过，空白校验和 diff 检查通过。未在真实用户 Loop 上触发续跑，运行数据保持只读。
