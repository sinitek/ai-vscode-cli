# Loop 与 Loop+ 执行效率和准确性改进设计

- 状态：实施决策已确定，可按阶段执行。本文记录设计决策，源码实施与运行验证另行记录。
- 更新日期：2027-01-02
- 适用范围：经典 Loop 与 Loop+ 的子任务错误回传、Classic Loop 主决策回执和运行观测
- 事实来源：本机近期 Loop 任务快照与日志、当前源码、已有 Loop 设计文档

## 1. 设计结论

本方案处理三个跨模式问题。

1. 子任务运行失败需要带稳定错误类别进入父任务调度。对已确认不可由重试恢复的模型协议错误，宿主应阻止同一父任务再次派发相同模型路由，直到路由发生明确变化。
2. Classic Loop 的短回执提交需要更精确的 envelope 诊断，并支持安全恢复唯一、当前调用有效的回执。Loop+ 已有私有回执目录、引用校验和实时状态门禁，本方案保留现有 Loop+ 回执合同。
3. 性能事件需要能关联到父任务、子任务和 attempt，才能判断等待、执行、纠错与验收分别占用了多少时间。

本方案不新增通用成员消息操作，不调整 Loop+ 主决策的验收门禁，也不自动变更模型配置。对子任务的已知协议错误做宿主侧准入控制，属于执行失败路径。Loop+ 主决策 JSON 的自动协议纠错仍沿用现有机制，两者保持独立。

## 2. 调查基线

时间按本机 Asia/Shanghai 展示。运行时任务内容没有写入本文，长任务也没有读取其提示词或完整沟通正文。

| 样本 | 观察 | 设计含义 |
| --- | --- | --- |
| 1 月 2 日完成的 Classic Loop | 约 3 小时内完成 39 次主决策，包含 29 个逻辑子任务、46 条子任务执行记录和 8 批派发。85 条主任务及子任务执行记录均以 end 收口。主决策执行时长中位数约 125 秒，P90 约 225 秒。首轮两次出现 ClassicReceiptInvalidEnvelope，间隔约 30 秒，随后进行了两次协议纠错。 | 任务拆分和最终完成都成功。额外开销集中在首轮回执传输。当前错误码无法区分多余文字、JSON 损坏或多个候选对象。 |
| 12 月 29 日停止的 Loop+ | 两个逻辑子任务发生三次失败尝试，错误都指向 Grok Responses 流不兼容事件 response.audio.done。任务随后被停止。 | 该类失败已在单次调用重试层禁止自动重试，父任务后续仍创建了同一路由的新 attempt。错误类型需要送达调度层。 |
| 12 月 29 日完成的 Loop+ | 单个子任务完成并通过验收。 | 现有记录支持按故障路由做精确处理，不支持对 Loop+ 整体降级或增加宽泛限制。 |
| 1 月 2 日性能日志 | 共有 3,145 条性能记录，其中 3,115 条属于 Loop。记录包含 traceId、mode、role、phase、outcome 和 durationMs，没有父任务、子任务或 attempt 标识，也没有单独区分 Classic Loop 和 Loop+ 的字段。 | 当前数据可以统计执行阶段总量，无法可靠归属到具体 Loop 任务或区分两种调度模式。 |
| 仍在运行的长任务快照 | 调查时已运行约四天，当前轮次为 766，进度投影为 37%，剩余轮数估计为 3。该任务仍在更新。记录中的 maxRounds 字段是遗留元数据，当前运行路径未将其作为终止上限。 | 轮数和单次剩余估计都不足以判断停滞。需要根据进度变化、有效交付和队列状态观测，不应仅凭轮数强制停止。 |

上述样本是本机近期观察，不能推导所有 CLI、模型和任务类型的总体失败率。特别是长任务未核验交付内容，因此本文不判断其业务上是否应运行这么久。

## 3. 现有能力与必须保留的边界

### 3.1 决策回执

Classic Loop 的 loopMainDecisionHelper 通过 template 和 build 生成决策。启用回执目录时，build 会保存已通过共享校验的完整决策，并在 stdout 返回短回执。loopMainDecisionReceipt 绑定 invocationId、回执文件和正文摘要，宿主重新校验读取到的决策。

Classic Loop 当前对最终回复的 envelope 要求严格。inspectClassicDecisionSubmission 会尝试解析单一 JSON 对象，并把回执外附加文字或 JSON 无效归为 ClassicReceiptInvalidEnvelope。当前提示已经要求只提交 helper 的回执对象，重复增加相同规则不能处理所有传输格式问题。

Loop+ 的 loopPlusDecisionRef 已由每次主调用私有目录承载。宿主核对当前目录、引用内容、冻结输入和实时状态。一个 JSON 同时携带完整决策和短回执时，两份规范化决策必须一致。多候选、过期引用和正文不一致仍进入协议纠正。这些规则见 .ch/docs/design-docs/loop-plus-scheduling.md 的“状态感知决策形状”。

### 3.2 子任务错误与重试

GROK_RESPONSES_STREAM_INCOMPATIBLE 已从 promptRetry 的隐藏重试资格中排除。该保护只覆盖一次 CLI 调用中的隐藏重试。

LoopPlusAttemptResult 目前包含 outcome 和 detail。detail 可带错误码和可读原因，但调度器没有独立的 failureCode、错误类别或重试范围。父任务只能从文本得知失败，无法通过稳定字段阻止同一路由的后续派发。

当前 Loop+ scheduler 的 phase、completion blocker 和 wait action 没有专门的路由能力阻断状态。落地需要增加有版本兼容的持久化状态和宿主等待原因，不能把普通 idle、主模型调用失败或主决策协议错误复用成该状态。

loopPlus-scheduling.md 中主决策协议纠错链按最新状态继续并保留验收批次。这属于主模型决策输出错误，必须与子任务 CLI 的模型路由不兼容区分。本文不改变主决策纠错预算或当前调度门禁。

### 3.3 成员通信

loop-peer-communication.md 已定义 list、question、reply、notify、inbox、ack 和 progress。通信租约绑定父任务、逻辑成员、attempt 和具体执行。running-subtasks 只提供当前运行 attempt 的匹配进度，内容是只读状态参考，不参与验收、调度或完成门禁。

因此本方案不增加第二套成员收件箱、ACK 或进度读 API。新错误分类和运行指标走宿主既有 attempt 结果及日志链路。

## 4. 目标与非目标

### 4.1 目标

- 将子任务失败码、类别、重试条件和路由身份从 CLI runner 传递到两种 Loop 编排器。
- 仅对已标记为路由不兼容的失败阻止相同路由的自动重派。
- 让 Classic Loop 通过可验证的当前回执完成提交，减少对模型准确复制 JSON envelope 的依赖。
- 运行指标能够按模式、父任务、逻辑子任务和 attempt 关联。
- 老任务、老快照和不支持结构化错误码的 CLI 继续可读并安全降级。

### 4.2 非目标

- 不自动把 Responses 切换成 Chat Completions，不自动挑选其它模型或配置。
- 不因一次普通任务错误就禁止同一 CLI 或全局模型。
- 不取消已经启动的同级 attempt。
- 不改变 Loop+ 的验收冻结顺序、依赖、返工、完成门禁和主决策协议纠错。
- 不通过固定最大轮数结束仍有有效进度的任务。
- 第一阶段不增加群聊控件、设置开关或新的用户权限。
- 不把提示词、模型完整回复、文件内容、工作区路径或凭据写入性能日志。

## 5. 子任务结构化失败契约

### 5.1 数据结构

在共用子任务执行结果中增加可选 failure 字段。原有 outcome 和 detail 继续保留，分别表达终态和可读诊断。

| 字段 | 含义 | 示例约束 |
| --- | --- | --- |
| code | 稳定错误码 | 优先复用已有 CLI 错误码，例如 GROK_RESPONSES_STREAM_INCOMPATIBLE |
| category | 宿主归一化类别 | protocol_incompatible、configuration、permission、transient_transport、execution、cancelled、unknown |
| retryDisposition | 同路由重试策略 | same_route_allowed、route_change_required、manual_review、never |
| routeFingerprint | 本 attempt 的脱敏能力路由指纹 | 由 CLI 执行器、provider、模型和 API 协议族等白名单能力字段生成 |
| providerEvent | 可选的安全事件名 | 仅保存符合事件名白名单的标识，例如 response.audio.done |
| detail | 有界且脱敏的显示原因 | 复用现有清洗逻辑，不保存任意错误对象或原始堆栈 |

failure 可缺省。旧任务和旧记录未带此字段时按 category=unknown 处理，保留原 detail，不从自然语言猜测不可重试性质。

routeFingerprint 只覆盖会改变本次请求协议兼容性的白名单维度，例如 CLI/runner 类型及其协议适配版本、provider 类型、能区分有效服务路由或协议行为的非敏感 provider profile 标识、模型标识、API 协议族以及明确影响协议选择的兼容模式。它不包含 API key、token、生产地址、完整配置内容或工作区路径。普通凭据轮换不改变该指纹。通用配置 revision 也不单独构成路由变化，只用于诊断配置快照。只有重新计算后白名单能力维度实际变化，才形成新指纹并解除旧指纹对应的阻断。若无法得到稳定的能力维度，不能把该错误升级为 route_change_required。指纹默认只在父任务生命周期内用于比较，第一阶段不建立跨任务持久化的全局能力缓存。

### 5.2 类别映射

| 类别 | 典型情况 | 重试行为 |
| --- | --- | --- |
| protocol_incompatible | 服务或 CLI 明确拒绝当前传输协议事件 | 相同 code 和 routeFingerprint 在当前父任务中禁止重派，路由变化后允许 |
| configuration | 档案缺失、配置读取失败或选项过期 | 由现有配置恢复路径处理，不以相同档案重复启动 |
| permission | 当前执行工具不可用或权限证据不足 | 保持现有授权边界，等待可确认的权限变化 |
| transient_transport | 可识别的短时网络或服务中断 | 沿用现有重试策略，不新增全局次数 |
| execution | 子任务代码、验证或执行阶段失败 | 交还现有任务恢复、返工和验收逻辑 |
| cancelled | 用户取消、父任务停止或 attempt 已替换 | 不作为失败证据，不启动替代 attempt |
| unknown | CLI 不能提供可靠分类或错误无法归一化 | 保持现有行为，不启用路由级阻断 |

Grok 的不兼容流事件已有明确 code，可映射为 protocol_incompatible 和 route_change_required。其它 CLI 只有在存在稳定原生证据时才映射到该类别。未知错误继续走现有失败流程。

### 5.3 宿主路由保护

路由保护位于派发前的宿主控制路径，不由主模型提示词决定是否执行。

1. 子任务终止时，adapter 将原生错误映射为可选 failure，并和 attemptId 一起交给 Loop 编排器。
2. 编排器按父任务保存失败 code 与 routeFingerprint。已经运行的 Loop+ attempt 仍按现有规则进入验收或报告队列，Classic Loop 仍保存原始失败状态和报告。后续派发前被拦截的候选只产生路由阻断事件，不伪造 runner attempt 或重复创建验收项。
3. 派发、reprompt 或重试进入执行器前，宿主比较候选路由与本父任务已记录的失败路由。
4. 同一 code 和 fingerprint 已被分类为 route_change_required 时，拒绝新启动并返回结构化 route_capability_blocked 原因。
5. 新 attempt 的 CLI/runner 协议适配版本、能区分有效服务路由或协议行为的 provider profile 标识、模型、API 协议族或兼容模式等白名单能力字段确实变化后，fingerprint 不同，恢复正常派发。单独变更凭据或通用配置 revision 不解除阻断。
6. 已经运行的同级 attempt 保持不变。宿主不因为同一配置的另一项失败而主动取消它们。

route_capability_blocked 是派发前的结构化拒绝结果，应含原失败 attempt 的关联和当前候选路由指纹，不包含原始模型回复，也不创建新的执行 attempt。它不属于 Loop+ 主决策协议错误，不计入主决策 JSON 协议纠错预算，也不触发主决策输出格式的重试。Loop+ 可继续调度其它可运行路由和处理独立队列。如果同一决策批次没有未阻断候选，且没有其它可推进的独立工作，父任务进入新增的持久化 `awaiting_route_change` 等待原因，不再自动调用主决策。该状态在有效能力路由发生变化并由用户继续，或用户明确停止后解除。仅点击继续而路由指纹未变时仍被阻断。Classic Loop 使用等价的父任务等待原因，不产生新的主决策轮次来重试相同路由。

该等待状态在状态投影中显示简体中文原因，例如“当前模型/API 协议无法运行此子任务，请切换可用路由后继续”。群聊沿用现有继续和停止入口及主题语义，不新增直达模型配置按钮。实施时同步更新 `FEATURE_INVENTORY.md` 和对应状态投影文档，并覆盖旧任务恢复。

### 5.4 状态持久化和兼容

- 新字段以可选数据加入 attempt completion receipt 或调度快照。保留旧 outcome、detail 和现有状态迁移。
- 父任务持久化 route-change-required 的失败键，至少包含 failure code、routeFingerprint 和来源 attemptId。相同 failure code 与 fingerprint 在父任务内只登记一次，重复命中增加计数或日志事件，不产生新的 runner attempt。
- 保存独立的父任务等待原因，表达当前没有可运行的替代路由，正在等待路由能力变化或用户处理。Loop+ 将其加入 scheduler snapshot/view 与 wait result，并在宿主投影为可见状态。历史失败键不作为完成阻塞。选择不同 fingerprint 的可运行路由后清除等待原因，但保留历史失败键，防止随后又回到已知不兼容路由。
- 建议的 scheduler 持久化字段如下，字段均为可选以兼容旧快照。

```typescript
routeCapabilityBlocks?: Array<{
  code: string;
  routeFingerprint: string;
  sourceAttemptId: string;
  hitCount: number;
}>;
routeCapabilityHold?: {
  reason: "awaiting_route_change";
  code: string;
  routeFingerprint: string;
  sourceAttemptId: string;
};
```

- routeCapabilityBlocks 是父任务内的阻断索引，不是新增 attempt 列表。routeCapabilityHold 表示当前实际暂停原因。成功派发可运行的不同路由后清除 hold，但继续保留 blocks。
- 读取旧快照时缺少 failure 表示 unknown，不做补推断，也不追溯阻止历史任务。
- 序列化、深拷贝、任务存储归一化和群聊投影必须保留新增受控字段。
- 如果当前快照解析器允许新增可选字段，保持现有版本兼容。只有验证证实旧解析器无法无损往返时才升级快照版本，并提供老快照读取测试。
- 用户停止、attempt 取消、未确认执行和真正失败保持各自状态语义。

## 6. Classic Loop 回执恢复与诊断

### 6.1 处理原则

宿主仅接受当前 invocation 的 helper 回执，并继续验证 invocationId、完整回执引用、文件摘要、决策上下文和业务字段。正文或旁路说明不能改变已保存的规范决策。

独立 JSON 对象解析成功时，沿用现有路径。除此之外，回执恢复仅接受占据整条回复的完整 Markdown 代码围栏，围栏内须有且仅有一个 JSON 对象。允许回复首尾空白。对象或围栏外出现说明文字时拒绝提交，并进入现有纠错流程。完整决策 JSON 的直接提交方式继续可用。

### 6.2 唯一候选恢复

候选恢复同时满足以下全部条件时，可采用回执引用指向的规范 JSON。

1. 回复符合第 6.1 节的 envelope 规定，且唯一对象含根级 classicDecisionReceipt 字段。
2. 该对象没有第二个决策对象、第二个回执或嵌套回执字段。
3. 回执属于本次 invocation，且回执文件位于本次私有目录。
4. 文件摘要与引用匹配。
5. 被引用正文通过与宿主相同的决策上下文校验。
6. 如果回执对象还包含内联决策字段，内联决策与引用正文规范化后完全相等。

候选扫描只用于诊断 envelope。校验失败时附带诊断并拒绝提交，包括外围说明、多候选、无效引用、旧 invocation、摘要不匹配、读取失败和内联不一致。

这项恢复适用于 Classic Loop 的 classicDecisionReceipt。Loop+ 的 loopPlusDecisionRef 保持现有实现和原因码。

### 6.3 错误诊断

保留现有错误码供旧日志兼容，同时附带不含回复正文的 envelopeShape 诊断。

| envelopeShape | 说明 |
| --- | --- |
| extra_text | 对象或完整代码围栏外存在文字，拒绝提交 |
| malformed_json | 存在回执字段，但候选对象不完整或语法无效 |
| multiple_candidates | 存在多个可能的决策或回执对象 |
| invalid_reference | 回执格式、调用身份或摘要不通过 |
| receipt_unavailable | 当前调用的回执文件缺失、不可读或已清理 |
| decision_invalid | 回执正文不能通过当前决策校验 |

纠错提示按 envelopeShape 选择动作。extra_text 引导模型原样提交唯一 helper stdout 对象，不要求重新分析任务。malformed_json 引导重建当前决策一次并通过 helper build。invalid_reference 和 receipt_unavailable 引导以本次上下文重新执行 build。multiple_candidates 要求模型仅提交一个当前调用结果。

日志只保存稳定原因码、envelopeShape、候选数量和纠错序号。不会保存模型最终回复或提示词。

## 7. 任务级运行观测

### 7.1 关联字段

扩展现有性能记录，不新增第二套运行状态存储。

| 字段 | 用途 |
| --- | --- |
| mode | 保留 loop 等现有运行模式 |
| schedulingMode | 明确区分 classic 与 event_driven |
| traceId | 保留已有单调用追踪身份 |
| taskCorrelationId | 将同一父任务的主调用与子任务关联 |
| logicalSubtaskId | 对应可跨 attempt 的逻辑子任务，可选 |
| attemptId | 区分同一逻辑成员的具体执行，可选 |
| round | 对应 Classic Loop 主轮次或适用的 Loop+ 主决策序号 |
| phase | 延续现有阶段名，并能区分决策、排队、启动、执行、验收和恢复 |
| outcome | 记录结构化阶段结果 |
| failureCode | 只记录白名单错误码，可选 |
| failureCategory | 对应第 5 节的宿主类别，可选 |
| routeFingerprint | 只保留脱敏指纹，可选 |

`taskCorrelationId` 复用现有经典 Loop 启动诊断的 `taskKey` 生成口径，取父任务 ID 的 SHA-256 摘要前 24 位十六进制字符。逻辑子任务关联沿用对应的 `subtaskKey` 脱敏口径。性能日志及其导出使用脱敏键关联任务和成员，排除原始任务与成员 ID。旧记录缺少关联字段时仍可读取。现有脱敏键见 [.ch/docs/design-docs/vscode-cli-extension-runtime.md](../.ch/docs/design-docs/vscode-cli-extension-runtime.md#经典-loop-子任务启动诊断)。

### 7.2 观测事件

至少覆盖以下阶段事件。

- 主决策调用开始、结束及宿主回执校验结果。
- 子任务登记、进入配置队列、runner 启动、首个有效输出和终止。
- attempt 失败分类、route_capability_blocked 和显式路由变化。
- Loop+ 验收开始、验收结束、返工创建和完成门禁结果。
- 停止、恢复、执行状态未确认和存储提交恢复。

每个阶段以单调时钟计算 durationMs。主任务结束后可聚合决策时长、排队时长、子任务耗时、失败尝试数、同路由阻断数、验收用时和空闲时间。并发子任务耗时不可简单相加后称为父任务耗时。

### 7.3 脱敏与留存

允许记录模式、阶段、结果、受控错误码和关联身份。禁止写入提示词、模型回复、子任务报告、工作区路径、文件名、配置正文、凭据、原始 stderr 和原始堆栈。

复用现有日志目录和留存策略。失败归类事件不能因性能日志被采样而丢失。成功的高频阶段可沿用现有采样策略，聚合指标保留样本数和采样率。

## 8. 进度与剩余轮数估计

单独的 currentRound、完成百分比或 estimatedRemainingRounds 都不等于真实停滞。有效进度应来自可核验的需求覆盖、完成子任务、验收结论、未解决阻塞及其变化。

第一阶段只补充可观测字段，不改变当前决策协议。指标至少包括每轮已完成需求变化、成功或失败 attempt 数、仍在运行和排队的工作、重复失败路由数、验收队列变化和连续无交付的决策次数。

阶段四可以评估低值、较可能值和高值的剩余轮数范围，并附置信度。该值只用于计划与界面参考，不得触发停止、自动拆分或修改验收。范围需要基于真实任务数据校准后再进入用户可见行为。

无进度提示条件应依赖连续多个主决策没有需求覆盖变化、没有有效子任务交付、没有队列推进，并且没有仍能推进的活动 attempt。剩余轮数范围的校准方法和无进度提示阈值都留到阶段四，待积累足够任务级数据后，通过历史回放和影子观测进行非阻断评估。即使触发提示，任务仍由现有阻塞、停止和用户控制流程管理。

## 9. 实施阶段

### 阶段一，错误与路由影子观测

- 统一 error code 到 failure category 和 retryDisposition 的映射。
- 在两种 Loop 的 attempt 结果和日志中携带可选结构化 failure。
- 先记录 route_capability_blocked 候选，不改变派发结果。
- 验证 route_capability_blocked 不进入 Loop+ 主决策协议纠错计数或 Classic Loop 回执纠错分支。
- 对旧任务和未知 CLI 维持当前行为。

### 阶段二，启用已知不兼容路由保护

- 只启用存在明确原生错误证据且验证过映射的失败码。
- 在父任务范围内阻止相同 code 与 routeFingerprint 的新 attempt。
- 保持已运行同级任务、依赖、验收、报告和停止语义。
- 只有白名单能力路由字段变化才允许新 fingerprint 派发。凭据轮换和通用配置 revision 变化不解除等待原因。
- Loop+ 在 scheduler snapshot/view 和等待结果中持久化并投影 `awaiting_route_change`。preflight 拒绝不产生执行 attempt、虚假报告或验收事件。
- 群聊呈现简体中文原因，沿用现有继续和停止入口，不增加直达模型配置按钮。

### 阶段三，Classic Loop 回执恢复

- 为 ClassicReceiptInvalidEnvelope 添加 envelopeShape。
- 实现唯一当前回执候选恢复和对应错误用例。
- 保留所有引用、摘要、上下文和宿主状态校验。
- 对比改动前后的回执纠错次数和拒绝类型。

### 阶段四，估计校准与状态提示

- 待积累足够任务级关联数据后回放不同任务类型。
- 校准剩余轮数范围和无进度提示条件。
- 先以非阻断观测运行，再评估是否需要用户可见提示。
- 若改变用户可见行为，同步更新 FEATURE_INVENTORY.md。

## 10. 验证设计

### 10.1 单元测试

- failure code 映射覆盖 Grok 不兼容事件、取消、短时传输错误和未知错误。
- same code 加 same routeFingerprint 阻止第二个 attempt。
- 能力字段变化导致 routeFingerprint 变化后允许新 attempt，并解除父任务等待原因。
- 仅凭凭据轮换或通用配置 revision 变化时 routeFingerprint 不变，仍阻止相同路由派发。
- unknown 不触发路由级阻断。
- route_capability_blocked 不增加 Loop+ 主决策协议纠错计数，不创建主决策格式重试。
- 无独立可运行工作时持久化 `awaiting_route_change`，不重复调用主决策、不形成父调度空转。重启恢复后该等待原因仍存在。
- 阻断新 attempt 不取消已有 sibling。
- Loop+ 验收失败、返工、父任务停止和报告顺序不受 route guard 影响。
- Classic Loop 唯一当前回执可恢复。
- 多候选、嵌套回执、旧 invocation、摘要损坏、缺失文件、内联 mismatch 继续拒绝。
- envelopeShape 日志无回复正文和路径。
- 新增性能字段可正确串联父任务、成员与 attempt，并排除禁止字段。
- 旧任务快照缺少 failure 时仍可读取、续跑和完成。

### 10.2 集成测试

- 在 Classic Loop 和 Loop+ 中用合成 runner 注入一次 GROK_RESPONSES_STREAM_INCOMPATIBLE。
- 验证相同路由的第二次派发被宿主拒绝，模型不能通过改写子任务标题或 prompt 规避。
- 更换模型、provider profile、API 协议族或兼容模式后验证重新派发成功。只更新凭据或通用配置 revision 时验证仍被阻断。
- 只替换 provider profile 标识时，按其是否影响能力路由 tuple 验证指纹变化。完整 endpoint 不写入快照或日志。
- preflight 阻断不会创建 attempt、报告或验收事件。同批次其它未阻断候选仍可派发。
- 路由未变化时用户继续仍维持等待。路由能力字段变化后恢复任务并成功派发。
- 使用两个并行子任务验证首项失败不会误停另一条已运行路径。
- 验证任务结束、父任务停止、路由切换和存储恢复后，失败状态不会泄漏到其它任务。
- 验证性能日志的 traceId 与 taskCorrelationId 映射稳定且脱敏。

### 10.3 交付验证

实现后按 .ch/docs/TESTING.md 从最小相关单测开始，随后运行 npm run build。覆盖共享执行器、Classic Loop 回执、Loop+ scheduler 和宿主编排的回归。Windows 风格路径和配置 revision 变化也纳入合成测试。真实 provider 验证用于确认错误码映射，不作为唯一正确性依据。

## 11. 风险与决策

| 风险 | 缓解方式 |
| --- | --- |
| CLI 不同版本对同一错误的表达变化 | 只映射有稳定原生证据的错误码，未知错误保留现状 |
| 路由指纹遗漏协议相关配置 | 明确能力字段白名单并用 CLI 合成测试覆盖。通用配置 revision 只作诊断，不能单独解除阻断 |
| 路由保护误伤可恢复失败 | 只对 route_change_required 生效，瞬时故障保留现有重试 |
| 回执候选恢复接受了旁路内容 | 仅接受独立 JSON 对象或完整代码围栏，带外围说明的回复进入纠错。恢复的决策只取自本轮校验过的回执文件 |
| 日志关联字段扩大私有数据范围 | 使用白名单字段和现有 SHA-256 前 24 位脱敏键，排除原始任务标识、内容、路径与配置正文 |
| 进度估计过拟合少量长任务 | 先积累分模式、分 CLI 的关联观测，阶段四保持非阻断 |

### 实施决策记录

1. `routeFingerprint` 仅使用第 5.1 节的非敏感能力字段。各 CLI 仅在 provider profile 的非敏感标识能区分有效服务路由或协议行为时将其纳入。普通凭据轮换和通用配置 revision 变化保持原指纹。缺少稳定能力指纹时沿用既有失败处理，不升级为 `route_change_required`。
2. `awaiting_route_change` 在群聊显示简体中文原因，复用现有继续和停止入口，不增加直达模型配置按钮。继续时重新核对能力指纹，原指纹仍处于阻断状态时维持等待。
3. Classic Loop 回执只接受独立 JSON 对象或包住整个对象的完整代码围栏。外围说明、多个候选和不完整围栏走原纠错链，保留当前调用、私有目录、摘要、语义和内联一致性校验。
4. 性能关联 ID 复用第 7.1 节的现有 SHA-256 前 24 位十六进制脱敏键。旧性能记录可继续读取，既有 `traceId` 仍表示单次调用。
5. 剩余轮数范围校准和无进度提示阈值留待积累足够任务级数据后，在阶段四以非阻断方式评估。该评估不作为前序阶段的实施条件。

## 12. 与现有设计的关系

本方案作为增量设计维护，不替代以下既有事实来源。

- Loop+ 调度、回执和主决策协议纠错以 .ch/docs/design-docs/loop-plus-scheduling.md 为准。
- Loop+ scheduler 当前的 phase、completion blocker 和 wait action 定义以 src/loopPlusScheduler.ts 为准。本文提出的 `awaiting_route_change` 是待新增状态，不是当前实现事实。
- 主决策拒绝分类和结构化输出阶段以 docs/LOOP_PLUS_DECISION_RELIABILITY.md 为准。
- 通用 Loop 运行预算和追加式运行日志方向以 docs/LOOP_MODE_REFERENCE_IMPROVEMENT_DESIGN.md 为准。本方案补充 attempt 级关联和非重试路由保护，不另建 run-log 或第二套任务状态。
- 成员通信租约、进度和 ACK 边界以 .ch/docs/design-docs/loop-peer-communication.md 为准。
- 代码中的回执校验、子任务错误清洗、Loop+ 调度和性能事件分别以 src/loopMainDecisionReceipt.ts、src/loopSubtaskFailure.ts、src/promptRetry.ts、src/loopPlusScheduler.ts、src/extensionHost/loopPlusOrchestration.ts 和 src/performanceLog.ts 为事实来源。

实施工作按第 9 节分阶段推进，按第 10 节核验实际行为。本文记录已确定的实施选择，源码完成情况以各阶段的实施和验证记录为准。
