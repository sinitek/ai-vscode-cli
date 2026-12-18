/** 主模型报告的诊断；字段完整不代表宿主已验证其真实性。 */
export type LoopBlocker = {
  kind: "recoverable" | "impossible" | "admin_required";
  cause: string;
  constraintSource?: string;
  /** 历史诊断可以缺省。新业务熔断须通过宿主的外部前置门禁。 */
  externalPrerequisite?: LoopExternalPrerequisite;
  affectedRequirements: string[];
  evidence: string[];
  attempts: string[];
  nextSteps: Array<{ owner: string; action: string; verification: string }>;
  recoveryOptions?: LoopBlockerRecoveryOption[];
  resumeCondition?: string;
  alternatives?: string;
};

type LoopBlockerRecoveryOption = { label: string; action: string; verification: string };

export type LoopExternalPrerequisite = {
  kind: "environment" | "external_input";
  check: string;
  observed: string;
};

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function textList(value: unknown): string[] | null {
  return Array.isArray(value) && value.length > 0 && value.every((item) => text(item))
    ? value.map((item) => (item as string).trim()) : null;
}

export function readLoopExternalPrerequisite(value: unknown): LoopExternalPrerequisite | undefined {
  const raw = record(value);
  const kind = raw?.kind;
  const check = text(raw?.check);
  const observed = text(raw?.observed);
  if ((kind === "environment" || kind === "external_input") && check && observed) {
    return { kind, check, observed };
  }
  return undefined;
}

export function getLoopBlockerPauseIssue(blocker: LoopBlocker | undefined): string | undefined {
  if (!blocker) return "缺少完整 blocker。";
  if (blocker.recoveryOptions?.length) {
    return "还有恢复方案待执行。选择可行方案并实际验证，或派发给子任务。全部不可行时在 attempts 里提供依据并省略 recoveryOptions。";
  }
  if (!blocker.constraintSource) return "blocker.constraintSource 须指明当前交付实际依赖的要求或限制。";
  if (!blocker.externalPrerequisite) {
    return "blocker.externalPrerequisite 须提供 environment 或 external_input、在实际环境中执行的 check，以及直接观察到的 observed。内部技术问题和额外审批假设应改为继续处理。";
  }
  return undefined;
}

export const LOOP_SCOPED_AUTHORIZATION_INSTRUCTION = "用户已明确交办、规则未要求另行审批的范围内，直接实施、修复和验证。不要自行添加授权、签字、确认或评审前置。服务实际拒绝访问、正式要求的外部原件或运行条件缺失时，按事实判断。";

export const LOOP_BLOCKER_ACTION_POLICY = [
  LOOP_SCOPED_AUTHORIZATION_INSTRUCTION,
  "有可执行工作时，继续修复、换可行实现、拆分或补派。局部失败只影响依赖它的交付，独立工作照常推进。只在存在影响结果且无法按现有要求决定的范围或取舍时使用 clarify。",
  "全局 blocked 仅适用于已实际核查且当前无法自行获得的外部前置。用 blocker.constraintSource、externalPrerequisite.kind（environment 或 external_input）、check 和 observed 记录依据、实际核查动作及观测结果。还有可执行恢复方案时先做并验证。",
].join("\n");

export function buildLoopBlockReviewPrompt(summary: string, options?: readonly LoopBlockerRecoveryOption[]): string {
  return [
    "熔断复核。旧结论作为线索，逐项核对剩余要求与独立工作。",
    "在原执行环境检查前置条件的实际入口（如服务、配置、登记或收件位置）。缺少本次观测时，执行定向检查，或派发到正确环境核查并取回结果。重读旧汇报、没有新消息或再次执行相同失败动作均不能代替验证。",
    "剔除仅由旧计划或子任务提出的附加条件，核对替代实现能否满足同一交付要求。若仅缺历史回执，且交付要求允许本地重建，可用仓库模板重建指定产物并按原要求验证。实际发布权限和必要验收仍按适用要求核查。",
    "能自行推进时执行或派发，用实际交付证据决定后续。只有确认全部剩余事项都依赖当前无法获得的外部前置时，才提交带本次核查结果的 blocked。",
    ...(options?.length ? [`恢复方案（供选择和实际验证）：${JSON.stringify(options)}`] : []),
    `上次诊断（待核实）：${summary.trim().slice(0, 12000) || "无"}`,
  ].join("\n");
}

export function readLoopBlocker(value: unknown, mode: "classic" | "event_driven" = "classic"): { blocker?: LoopBlocker; issue?: string } {
  const raw = record(value);
  if (!raw) {
    return { issue: "blocked 缺少 blocker 诊断对象，不能只提供一句 finalSummary。" };
  }
  const issues: string[] = [];
  const kind = raw.kind;
  const adminRequired = mode === "event_driven" && kind === "admin_required";
  if (kind !== "recoverable" && kind !== "impossible" && !adminRequired) issues.push(mode === "event_driven"
    ? "kind 必须是 recoverable、impossible 或 admin_required" : "kind 必须是 recoverable 或 impossible");
  const canResume = kind === "recoverable" || adminRequired;
  const cause = text(raw.cause);
  if (!cause) issues.push("cause 必须解释具体卡点及为什么不能继续");
  const affectedRequirements = textList(raw.affectedRequirements);
  if (!affectedRequirements) issues.push("affectedRequirements 必须列出未完成要求");
  const evidence = textList(raw.evidence);
  if (!evidence) issues.push("evidence 必须列出实际证据或明确尚缺哪项证据");
  const attempts = textList(raw.attempts);
  if (!attempts) issues.push("attempts 必须列出已尝试动作与结果，未尝试须说明原因");
  const nextSteps: LoopBlocker["nextSteps"] = [];
  if (!Array.isArray(raw.nextSteps) || (canResume && raw.nextSteps.length === 0)) {
    issues.push("nextSteps 必须列出继续前必须解决的事项");
  } else {
    for (const value of raw.nextSteps) {
      const step = record(value);
      const owner = text(step?.owner);
      const action = text(step?.action);
      const verification = text(step?.verification);
      if (!owner || !action || !verification) {
        issues.push("nextSteps 每步必须包含 owner、action 和 verification");
        break;
      }
      nextSteps.push({ owner, action, verification });
    }
  }
  const resumeCondition = text(raw.resumeCondition);
  const alternatives = text(raw.alternatives);
  const recoveryOptions = kind === "recoverable" ? readLoopBlockerRecoveryOptions(raw.recoveryOptions) : undefined;
  const constraintSource = text(raw.constraintSource);
  const externalPrerequisite = readLoopExternalPrerequisite(raw.externalPrerequisite);
  if (raw.externalPrerequisite !== undefined && !externalPrerequisite) {
    issues.push("externalPrerequisite 必须提供 kind（environment 或 external_input）、check 和 observed");
  }
  if (canResume && !resumeCondition) issues.push("resumeCondition 必须说明什么结果满足后可继续");
  if (adminRequired && !constraintSource) issues.push("constraintSource 必须说明为何只能由 Loop+ 管理员解除阻塞");
  if (adminRequired && raw.recoveryOptions !== undefined) issues.push("admin_required 不能同时提供可自行执行的 recoveryOptions");
  if (kind === "impossible" && !alternatives) issues.push("alternatives 必须说明可行替代方案或无可行路径的依据");
  if (issues.length > 0) return { issue: `blocker 诊断不完整：${issues.join("；")}。` };
  return {
    blocker: {
      kind: kind as LoopBlocker["kind"], cause: cause!, affectedRequirements: affectedRequirements!,
      evidence: evidence!, attempts: attempts!, nextSteps,
      ...(constraintSource ? { constraintSource } : {}),
      ...(externalPrerequisite ? { externalPrerequisite } : {}),
      ...(recoveryOptions ? { recoveryOptions } : {}),
      ...(resumeCondition ? { resumeCondition } : {}), ...(alternatives ? { alternatives } : {}),
    },
  };
}

export function readLoopBlockerRecoveryOptions(value: unknown): LoopBlockerRecoveryOption[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > 3) return undefined;
  const options: LoopBlockerRecoveryOption[] = [];
  for (const candidate of value) {
    const raw = record(candidate);
    const label = text(raw?.label);
    const action = text(raw?.action);
    const verification = text(raw?.verification);
    if (!label || label.length > 80 || !action || action.length > 500 || !verification || verification.length > 300
      || options.some((option) => option.label === label || option.action === action)) return undefined;
    options.push({ label, action, verification });
  }
  return options;
}

const LOOP_BLOCKER_SUMMARY_HEADER = "### 当前结论\n子任务多次尝试仍无法解决问题，触发熔断；整体任务尚未完成。";
const CLASSIC_EXTERNAL_BLOCKER_SUMMARY_HEADER = "### 当前结论\n外部前置条件尚未满足，整体任务尚未完成。";
const LOOP_PLUS_BLOCKER_SUMMARY_HEADER = "### 当前结论\n整体任务尚未完成。";

export function isLoopBlockerSummary(summary: string | undefined): boolean {
  return [LOOP_BLOCKER_SUMMARY_HEADER, CLASSIC_EXTERNAL_BLOCKER_SUMMARY_HEADER, LOOP_PLUS_BLOCKER_SUMMARY_HEADER]
    .some((header) => summary?.startsWith(`${header}\n`));
}

/** 事件驱动诊断摘要在结论标题后原样保留 cause，直到下一诊断小节。 */
export function readDeliveredLoopBlockerCause(summary: string | undefined): string | undefined {
  const header = `${LOOP_PLUS_BLOCKER_SUMMARY_HEADER}\n`;
  if (!summary?.startsWith(header)) return undefined;
  const body = summary.slice(header.length);
  const heading = body.search(/(^|\n)### /);
  const region = (heading === -1 ? body : body.slice(0, heading)).replace(/\n+$/, "");
  const lines = region.length > 0 ? region.split("\n") : [];
  // 无法完成时，构建器会在模型 cause 之后另起一行追加这句话，它不属于原因。
  if (heading !== -1 && lines.length > 1 && lines[lines.length - 1] === "按当前要求无法完成。") lines.pop();
  const cause = lines.join("\n").trim();
  return cause || undefined;
}

export function buildLoopBlockerSummary(blocker: LoopBlocker, mode: "classic" | "event_driven" = "classic"): string {
  const requiredActions = blocker.nextSteps.map(({ owner, action }) => `${owner}：${action}`);
  const prerequisite = blocker.externalPrerequisite;
  return [
    mode === "event_driven" ? LOOP_PLUS_BLOCKER_SUMMARY_HEADER
      : prerequisite ? CLASSIC_EXTERNAL_BLOCKER_SUMMARY_HEADER : LOOP_BLOCKER_SUMMARY_HEADER,
    ...(mode === "event_driven" ? [blocker.cause] : []),
    ...(blocker.kind === "impossible" ? ["按当前要求无法完成。"] : []),
    "", "### 熔断原因与未完成事项", ...(mode === "classic" ? [blocker.cause] : []),
    ...(blocker.constraintSource && (mode === "event_driven" || prerequisite) ? [`阻塞依据：${blocker.constraintSource}`] : []),
    ...blocker.affectedRequirements.map((item) => `- 未完成：${item}`),
    ...(prerequisite ? ["", "### 本次前置条件核查", `- 核查：${prerequisite.check}`, `- 结果：${prerequisite.observed}`] : []),
    "", "### 已知证据", ...blocker.evidence.map((item) => `- ${item}`),
    "", "### 已尝试的处理", ...blocker.attempts.map((item) => `- ${item}`),
    ...(requiredActions.length > 0 ? [
      "", "### 继续前需要解决的事项",
      ...(requiredActions.length === 1 ? requiredActions : requiredActions.map((action, index) => `${index + 1}. ${action}`)),
    ] : []),
    ...(blocker.kind !== "impossible" ? [
      "", "### 恢复条件", blocker.resumeCondition!,
      blocker.kind === "admin_required" ? "请 Loop+ 管理员完成上述事项并核对恢复条件，再点击“继续执行”、提交“补充需求”，或在原主会话的多行输入框执行。"
        : "条件满足后，在群聊点击“继续执行”或提交补充需求，主模型将重新判断并续跑未完成事项；仅点击继续不会解决触发熔断的问题。",
    ] : ["", "### 可行替代方案", blocker.alternatives!]),
  ].join("\n");
}

export function readLoopBlockedDecisionFields(raw: { blocker?: unknown; finalSummary?: unknown }, mode: "classic" | "event_driven" = "classic"): {
  blocker?: LoopBlocker; blockerIssue?: string; finalSummary?: string;
} {
  const { blocker, issue } = readLoopBlocker(raw.blocker, mode);
  return blocker
    ? { blocker, finalSummary: buildLoopBlockerSummary(blocker, mode) }
    : { blockerIssue: issue, finalSummary: text(raw.finalSummary) };
}

export const LOOP_BLOCKER_EXAMPLE: LoopBlocker = {
  kind: "recoverable",
  cause: "接口联调缺少已确认的请求字段，继续实现会猜测接口行为。",
  constraintSource: "用户要求在外部接口联调，必填字段由对方接口契约定义。",
  externalPrerequisite: {
    kind: "external_input",
    check: "读取指定联调环境发布的接口契约和本次对接资料。",
    observed: "目标版本的请求体仍没有必填字段定义，现有样例无法证明哪些字段必填。",
  },
  affectedRequirements: ["接口联调及用户要求的联调验证"],
  evidence: ["子任务报告指出现有接口文档未定义必填字段；尚缺接口负责人确认。"],
  attempts: ["已查阅现有接口文档，无法从中确定缺失字段；不能自行编造约定。"],
  nextSteps: [{ owner: "接口负责人", action: "确认接口必填请求字段。", verification: "核对必填字段是否齐全。" }],
  resumeCondition: "必填字段约定已明确。",
};

export const LOOP_PLUS_BLOCKER_EXAMPLE: LoopBlocker = {
  kind: "recoverable",
  cause: "指定测试服务拒绝访问，无法完成用户要求的在线联验。",
  constraintSource: "用户要求在指定测试服务联验。该服务使用当前测试账号返回 HTTP 403。",
  externalPrerequisite: {
    kind: "environment",
    check: "在指定联验环境用当前测试账号读取目标接口。",
    observed: "收到 HTTP 403，同账号的服务权限检查确认缺少此接口的读取权限。",
  },
  affectedRequirements: ["在指定服务验证响应"],
  evidence: ["已核对目标环境和测试账号，接口返回权限不足。"],
  attempts: ["本地校验已通过。模拟响应无法验证指定服务的实际权限和响应。"],
  nextSteps: [{ owner: "测试服务管理员", action: "授予现有测试账号读取权限。", verification: "用该账号读取指定接口。" }],
  resumeCondition: "指定接口允许该测试账号读取。",
};
