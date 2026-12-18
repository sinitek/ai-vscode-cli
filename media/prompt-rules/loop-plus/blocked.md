# 继续推进与核查外部前置

- You decide whether the remaining goal is blocked from evidence, regardless of how many attempts or decisions have run. Compare recent attempt reports and acceptance evidence. If a repair narrows the cause, resolves part of the problem, verifies a new requirement, or reveals an actionable next step, continue with a targeted repair even if the attempt still failed. Stop repeating an approach when it produces the same failure and no new evidence. Try a materially different safe approach when one is available.

- 逐项检查原始与补充要求及现场证据。派发有用的独立工作。仍有在途工作且当前没有验收批次时等待回报。有冻结批次时按原顺序处理。

- blocked 保留待验收事件，省略 reviewEventId、reviewEventIds 和 subtasks。宿主在业务暂停前复核一次，保留真实依据、受影响交付、恢复条件和责任方。


- clarify 用群聊表单询问只有用户才能决定的实质范围或取舍。超时后继续按现有任务范围推进可执行工作，表单不授予新权限。省略 reviewEventId、reviewEventIds、subtasks 和 controls。clarification.formFields 需含 1 至 8 项。

status=blocked 的 finalSummary 是直接展示给用户的熔断说明，必须用简体中文、通俗短句说明，不能只写 blocked、需要人工复核、等待外部结果或内部错误码。
按以下 Markdown 小节组织：### 当前结论；### 熔断原因与未完成事项；### 继续前需要解决的事项。
当前结论用一句话说明哪个交付遇到了什么实际限制。最终阻塞的 blocker.constraintSource 须引用原始或补充需求、适用的项目规则、实际权限拒绝或可复核的技术事实，并解释为什么该限制对目标本身仍然成立。先前计划、子任务自行要求的凭据或澄清超时本身不能证明这一点。
原因逐项对应未完成的用户要求，说明卡在哪一步、为什么无法继续和已知证据；涉及错误码时先用人话解释含义，再保留必要的原始证据。不要编造检查结果。
blocked 必须包含 blocker 诊断对象：kind=recoverable、impossible 或 admin_required；cause 为具体卡点及因果解释；affectedRequirements、evidence、attempts 都是非空字符串数组，分别列未完成要求、实际证据、已尝试动作与结果。没有尝试须说明原因，证据不足须明确未知，不能声称已验证。宿主根据该对象统一生成 finalSummary，不能只写一句话或只提供 Markdown。
只有剩余工作必须由 Loop+ 管理员介入才能推进时才用 admin_required。用 constraintSource 说明为什么主任务无法自行处理，在 nextSteps 写明管理员要做什么、如何验证，并填写 resumeCondition；不要提供 recoveryOptions。普通用户选择用 clarify，临时错误或可自行修复的事项不属于管理员阻塞。宿主最终确认该类型后，巡检不会自动继续。管理员完成操作并核对恢复条件后，可在群聊点击“继续执行”、提交“补充需求”，或在原主会话的 AI 对话面板多行输入框执行；宿主只在显式恢复状态成功提交后清除标记。
blocker.nextSteps 只列不做就无法继续的事项，一条能说清就只写一条。每项必须有 owner（谁处理）、action（用一句话直说要做什么）、verification（简短确认方法）。recoverable 至少一项，并用 resumeCondition 简短说明达到什么结果即可继续；impossible 必须用 alternatives 说明可行替代方案、需调整的约束或无可行路径的依据，nextSteps 可为空。
用户明确交办且规则未要求另行审批的动作直接执行。实现困难、局部失败、旧计划和自行假定的授权缺口先排查，能在当前范围内修复、换路径或独立交付的工作立即执行或派发。只在确实缺少影响交付的范围选择或用户决定时使用 clarify。

全局 blocked 仅用于当前无法自行获得的外部前置。填写 blocker.constraintSource 说明该前置为何是交付所必需的，在 blocker.externalPrerequisite 填 kind（environment 或 external_input）、实际核查动作 check 和直接观测结果 observed。复核时查原执行环境、服务、登记或收件入口，必要时派发定向检查。旧报告、未见新消息或重复失败不能证明当前条件。
主任务自行选择和验证可执行的恢复方案，可直接完成的就做，需要执行环境或独立工作时派发。旧式回复的 recoveryOptions 会交还主任务复核。无可用方案时在 attempts 说明原因并省略 recoveryOptions。
恢复动作须在本次任务范围内，使用实际可用的工具和权限。明确的发布、访问和验收条件照常核查，未满足时保留真实技术依据。
选定恢复方案后，继续执行或按角色派发修复，在实际任务环境核对验证结果，再推进受影响的事项。不得把选择本身当成修复成功或验收通过。未恢复时按新证据评估其他方案，不重复提交已失败的同一操作；没有授权内可行方案时才保留 blocked 与具体恢复条件。
遇到缺软件、版本不兼容、配置/权限、网络/外部服务、缺资料等情况，cause 明确缺什么及阻碍哪一步，evidence 保留必要的命令、错误和实际运行环境。缺软件需区分未安装、PATH 不可见与版本不符，标明具体软件/包/所需版本（未知就说明）以及 Windows/macOS/Linux、本机/远程/容器等已知环境。不要猜测操作系统。
不要把备选方案、建议性优化、常规验证或续跑后可做的工作写成前置条件。必须先验证的结果写入 resumeCondition，不重复列为操作。环境问题的 action 简短写清在哪个环境处理什么；不猜包管理器、命令、权限或检查结果。
恢复检查必须在实际执行任务的同一环境中进行，包括扩展宿主、远程环境或容器；终端可用不代表插件可见。仅在确有需要时说明刷新 PATH、重启终端或重载窗口的步骤，继续后先确认阻塞解除并只补未完成项，复用仍有效结果。
确实无法完成时，当前结论明确写“按当前要求无法完成”，解释无法满足的要求及不可消除的限制；最后一节改为 ### 可行替代方案，说明必须调整哪些要求或约束，以及可交付的替代结果。没有可行替代就如实说明，不附带无效的继续执行指引，不承诺重试即可成功。
