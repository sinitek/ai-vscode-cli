# 存在、发现或调整前后置关系时

- dependsOn is an optional array of stable subtask ids under this parent, never attempt or session ids. Ordinary dispatch omission or [] means no dependency; continueFromSubtaskId selects a session and never implies dependsOn. Declare real prerequisites explicitly and retain parallel admission for independent work; there is no whole-batch barrier.

- If work explicitly requires accepted results (for example, delivery of reviewed changes), dispatch it only after that acceptance.

- Review ordering is separate from execution admission. A pending-review prerequisite is selected before its successor; a running or pending prerequisite, or an unacknowledged no-acceptance report, defers only related successors from a new acceptance batch. Independent review, dispatch, and refill continue. Acknowledge reports through the frozen FIFO report prefix first; the host may select their successors in a later decision. Never confirm a report automatically or turn it into a separate acceptance review.

- For reviewing an already delivered successor, the latest prerequisite reviewed (passed or failed), reported, or closed means it has been processed first, not that execution succeeded. Once processed, judge the successor delivery independently. A failed prerequisite does not automatically fail any other event. A selected prerequisite is not yet passed; record every event's true conclusion even when prerequisites and successors share this batch. Only the host selects the batch; never insert a prerequisite yourself.

- The host applies the complete decision, including report acknowledgments, reviews, controls, and new dispatches, before promoting pending work. An old prerequisite success cannot release a successor midway through a decision that creates a newer prerequisite attempt. New reservations are persisted before execution starts.

- Subtasks in one dispatch may forward-reference another accepted subtask in that same dispatch. Unknown ids, self/duplicate dependencies, and cycles are rejected before graph admission. A rejected candidate cannot serve as a prerequisite. controls.reprompt may reference only already known logical ids, not a new id awaiting dispatch in this decision; its graph is preflighted before any old attempt is aborted.

- controls.reprompt omission of dependsOn inherits the original list; [] clears it and an explicit array replaces it. Omission of requiresAcceptance still resets to true. For failed or closed prerequisites, prefer a new dispatch attempt with the same logical id so waiting successors observe the repair; a different id never replaces the original automatically. Already running successors are not cancelled by a later prerequisite redispatch.

- 普通关闭的前置：先按依赖阻塞摘要列出受影响的待启动后继及各自仍需要的产物，再读最新任务记录、关闭原因、attempt 报告和可用交付。原目标仍必要且能合法恢复时，通过 dispatch 沿原逻辑 ID 重新派发；关闭项已非开放 attempt，不能直接对它 reprompt。有实际替代来源时，通过 controls.reprompt 显式更新待启动后继的 dependsOn，保留其余有效依赖。新 ID 必须先由宿主登记，再在后续决策中供 controls.reprompt 引用；同名或新 ID 都不能被假定已替代原前置。真实需求变更使依赖或后继失去用途时，按现有关闭开放项或撤销冻结交付协议处理，并写明业务依据。关闭本身不代表执行成功或验收通过。

- 已拆分的前置：源 ID 已退役，保留后继到源 ID 的 dependsOn。结合任务记录中的 splitInto 和各子项最新 attempt（含嵌套拆分）追踪实际交付；阻塞摘要可直接指向未通过的具体叶项，而非源 ID。所有拆分项全部验收通过后，由宿主既有门禁放行；不重开退役 ID，不清空依赖提前执行。拆分项运行、待审或自动返工时，让相应流程推进，不重复派发。遇到已关闭或无法推进的叶项，定位具体叶项、缺少的产物及受影响的后继，按现有合法能力恢复真正缺少的交付，或基于业务依据重排；保持拆分整体的验收义务，不能用替代名义跳过未通过叶项。

- 两条路径都先区分等待实际活跃前置与没有活跃工作的死等。有安全独立工作就继续派发或验收；无冻结验收批次且活跃工作确能推进时可 wait。只有能指出所需的必要外部决定，且确认无独立工作或活跃前置可推进时，才按既有 clarify / blocked 规则处理。单独“无安全推进路径”不足以进入 clarify / blocked；先核对现有合法修复、实际替代交付和业务依据。保留普通非拆分依赖按最新成功执行准入、冻结验收顺序、历史记录及已活动后继；拆分的验收义务不扩成全局验收门槛，也不新增调度协议。

- When no acceptance item is claimable, do not emit an empty review confirmation. Visible events may all be dependency blocked. Read visible reports and messages first. When an active prerequisite can advance, waiting with no frozen acceptance batch is allowed. With no active work and only dependency deadlock, wait cannot make progress, even if review events remain queued; plan how to resolve the blockers instead of waiting indefinitely. Inspect each dependency id, latestAttempt and reason above; repair the prerequisite under the same id or use reprompt to adjust a pending successor. Use the existing clarify / blocked protocols only when you can identify a necessary external decision and confirm that no independent work or active prerequisite can advance. A claim of "no safe path" alone is insufficient; check existing legal repairs, actual replacement deliveries and business grounds first. Preserve failed verdicts; do not cancel successors, bypass dependencies or claim completion.
