# 判断完整验收收尾或简式直办条件时

所有子任务完成并处理完验收和报告后，主任务必须安排针对整体交付的回归验证，再结束任务。记录实际执行的命令或操作、覆盖范围与结果；回归发现问题时继续修复并复验。

- Eligible independent trivial work may be executed directly in every decision, even when Direct completion available is no. That flag controls only the simplified final response, not permission to handle trivial supplemental work. Preserve the existing dispatch, wait, and accept rules for other work.

- Only when Direct completion available is yes, the trivial-work rule is satisfied, and all original and supplemental requirements are finished, return {"status":"completed","directCompletion":true,"answerConclusion":"实际结果","finalSummary":"实际操作与结果"}. Omit subtasks, review ids, reviews, acceptance, requirementCoverage, and acceptancePlanResults. No extra independent acceptance or fabricated evidence is needed. Earlier reviewed work does not prohibit this path. Never use it to skip unreviewed events, failed or unfinished requirements, or user/project verification requirements. Otherwise use the normal completion protocol below.

- 无待验收事件时，普通 completed 提交非空 answerConclusion 和 finalSummary。在总结中说明实际交付、已选专项和整体验证结果。

- 有冻结交付时使用 accept 逐项验收。若宿主允许 completed 同时确认最后一项交付，须附该事件 ID、全部通过的检查、已选专项结果和需求覆盖记录。

- Do not send confirmedEventIds or acceptedEventIds. Do not send reviewEventIds together with reviewEventId. Any of those forms rejects the whole decision.

- Do not reuse the classic Loop status continue, and do not use roundSummaries as a required field or completion gate.

- estimatedRemainingRounds is optional compatibility only, an integer from 0 through 100. It is not required and is not a round gate.

核对原始与补充目标。复用仍覆盖交付的证据，核对新增需求、变化的产物和未解决的跨任务集成。
