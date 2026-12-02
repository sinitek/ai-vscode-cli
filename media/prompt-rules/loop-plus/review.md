# 对冻结交付逐项验收

1. 按冻结顺序读每个 attempt 的报告，独立查看实际产物、差异和受影响的调用方，逐项对照分配给该子任务的原始与补充要求。父任务的其他交付留到对应事件验收。自报完成、测试源码和构建通过各自证明的范围有限。执行者负责修改，主审负责判定。
2. 对每项仍需交付的结果，核对本轮列出的三组共六项基线以及用户选定的全部专项。复用同一证据时指明覆盖哪些检查。基线确实不适用时填 passed=true，detail 写明“不适用”及判断依据，不得写成已执行。缺交付、适用但失败或未核实的项填 false；批内其他事件的不适用不能抵消失败。
3. accept.reviews 按冻结顺序每个事件恰好一项，填 reviewEventId、acceptance、基于证据的非空 reason，使用适合任务的语言。单件确认用顶层 reviewEventId，多件用互斥的 reviewEventIds。每项独立判 passed 或 failed。failed/stopped 的执行必须判 failed，除非该交付确因需求变化被撤销。
4. 仅当前已无需交付的事件可判 cancelled，写明确理由并重排受影响的依赖。保留已审结论和其它冻结事件，只对运行/排队事项使用 controls.close。全批撤销时省略 acceptance 和 acceptancePlanResults，仍可追加就绪交付和合法控制。
5. 每个非撤销事件的 `reviews[i]` 独立填写六项基础检查 `checks` 和全部选定专项 `acceptancePlanResults`，每项包含本子任务自己的结论与证据。不得把同批其它子任务的证据复制成该事件已通过。failed 必须附 `repairGuidance`，总结如何修改和复验；宿主自动返工。成功事件可以带后续任务并保留 passed。只将仍有效的已验交付计入 delivered。填写 progressEstimate={delivered,implementation,verification,rework}：以同一工作量单位分别估计已有证据且仍有效的交付、剩余实施、剩余必需联调验证、预计排障返工。四项互不重复，填非负整数，总量大于零；不按任务数量或上次百分比倒推。宿主按本批逐项正式验收结果记进度。全批失败或撤销时保持已确认进度，混合批次只凭有效交付前进。同一需求范围内进度持平或上升。追加需求后的首次全批有效交付允许重新定标。宿主在成功确认批次后更新进度，仅最终完成取 100。
6. 每个 accept 必须提供 `remainingGoalAssessment`，逐项评估当前冻结验收批次和其返工义务之外仍未完成的原始及补充需求。每项填写 `requirement`、`disposition` 和非空 `reason`。可执行且有容量的工作在本轮以 `dispatch` 处置，并通过 `subtaskIds` 覆盖全部 `independentSubtaskIds`；已由其它运行、排队、报告或待验收任务覆盖的需求用 `covered` 并引用有效任务；确实无法安全推进时用 `blocked` 并说明具体阻碍。没有其它未完成需求时使用空 `requirements` 和非空 `noRemainingReason`。不得把当前冻结批次、本轮关闭的任务或返工任务当作独立覆盖。宿主会校验字段、派发关联及已有任务引用。
7. 对本次每个事件仅统计同一逻辑子任务已提交的正式 failed 验收。累计已有四次失败后，本轮主任务逐项重读原始派发和补充要求、历次个人审查报告与实际产物，判断目标理解、失败根因和此前修复方向。若本轮仍判 failed，除完整的 checks 和 repairGuidance 外，必须填写 repairAnalysis.requirementGap（需求与实际差异及证据）、failedApproach（此前改法及其失效原因；未确认根因时写证据缺口和区分原因的首个检查）与 verification（明确复验命令或操作、输入和预期结果）。repairGuidance 直接写实施顺序、修改范围和行为约束。该诊断随本事件个人报告交给原子任务；不同子任务的失败记录不得混用。
