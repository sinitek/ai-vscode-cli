import type { ClassicLoopSubtaskControl, LoopAcceptance, LoopMainDecision, LoopRoundSummary, LoopSubtaskDecision } from "./loopTaskStore";
import { LOOP_SUBTASK_PROMPT_MIN_LENGTH } from "./loopPromptBuilders";
import { readLoopContinuationSource } from "./loopSubtaskSession";
import { readLoopDecisionProgress } from "./loopProgressEstimate";
import { normalizeLoopSubtaskProgressWeightPercent } from "./loopTaskStore";
import { normalizeLoopAcceptanceChecks, normalizeLoopEstimatedRemainingRounds, normalizeLoopRoundSummaries as readRoundSummaries } from "./loopCompletionFields";
import { buildLoopSubtaskId } from "./extensionHost/loopTaskStateMachine";
import { normalizeLoopWriteFiles } from "./loopParallel";
import { readLoopBlockedDecisionFields } from "./loopBlocker";
import { parseOrchestratorClarification } from "./orchestratorClarification";
import { extractJsonObjectTexts } from "./shared/jsonObjectText";

export type LoopMainDecisionParseOptions = { subtaskMax?: number; requireCurrentFields?: boolean; blockedSubtaskIds?: readonly string[]; resumableSubtaskIds?: readonly string[]; controllableSubtaskIds?: readonly string[] };
export type LoopMainDecisionValidation = {
  decision: LoopMainDecision | null;
  diagnostics: string[];
};

function invalid(field: string, reason: string): LoopMainDecisionValidation {
  return { decision: null, diagnostics: [`${field}：${reason}`] };
}

function valid(decision: LoopMainDecision): LoopMainDecisionValidation {
  return { decision, diagnostics: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function trimmed(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

export function parseLoopMainDecision(content: string | null, options?: LoopMainDecisionParseOptions): LoopMainDecision | null {
  return validateLoopMainDecisionText(content, options).decision;
}

export function validateLoopMainDecisionText(content: string | null, options?: LoopMainDecisionParseOptions): LoopMainDecisionValidation {
  if (!content?.trim()) return invalid("decision", "没有收到主任务决策 JSON。");
  // 新回复必须能直接渲染为 JSON。历史文本仍可从说明或代码围栏中读取决策对象。
  const candidates = options?.requireCurrentFields ? [content] : extractJsonObjectTexts(content);
  let result = invalid("decision", "没有找到完整 JSON 对象。");
  for (const candidate of candidates) {
    let value: unknown;
    try {
      value = JSON.parse(candidate);
    } catch {
      result = invalid("decision", "只提交一个完整 JSON 对象，请检查语法并移除代码围栏或附加文字。");
      continue;
    }
    result = validateLoopMainDecision(value, options);
    if (result.decision) break;
  }
  return result;
}

export function validateLoopMainDecision(raw: unknown, options?: LoopMainDecisionParseOptions): LoopMainDecisionValidation {
  return validateLoopMainDecisionValue(raw, options, false);
}

function validateLoopMainDecisionValue(
  raw: unknown,
  options: LoopMainDecisionParseOptions | undefined,
  allowIncompleteBlocker: boolean,
): LoopMainDecisionValidation {
  if (!isRecord(raw)) return invalid("decision", "必须是 JSON 对象。");
  const { status, batchDelivery } = raw;
  if (status !== "completed" && status !== "continue" && status !== "waiting" && status !== "blocked" && status !== "clarify" && status !== "steer") {
    return invalid("status", "必须为 completed、continue、waiting、blocked、clarify 或 steer。");
  }
  const blocker = status === "blocked" ? readLoopBlockedDecisionFields(raw) : undefined;
  if (blocker?.blockerIssue && (options?.requireCurrentFields || !allowIncompleteBlocker)) {
    return invalid("blocker", blocker.blockerIssue);
  }
  const estimatedRemainingRounds = normalizeLoopEstimatedRemainingRounds(raw.estimatedRemainingRounds);
  const progressPercent = readLoopDecisionProgress(raw);
  if (options?.requireCurrentFields) {
    if (estimatedRemainingRounds === undefined || estimatedRemainingRounds !== raw.estimatedRemainingRounds) {
      return invalid("estimatedRemainingRounds", "必须是 0 至 100 的整数。");
    }
    if (status === "completed") {
      if (estimatedRemainingRounds !== 0) return invalid("estimatedRemainingRounds", "completed 决策必须填写 0。");
      if (raw.progressPercent !== 100) return invalid("progressPercent", "completed 决策必须填写 100。");
    } else {
      if (raw.progressEstimate === undefined) return invalid("progressEstimate", "当前决策必须填写 delivered、implementation、verification、rework。");
      if (batchDelivery === undefined) return invalid("batchDelivery", "当前决策必须提供 none、partial 或 all。");
    }
  }
  if (progressPercent === null) {
    return invalid(raw.progressEstimate === undefined ? "progressPercent" : "progressEstimate",
      raw.progressEstimate === undefined ? "进度百分比无效。" : "delivered、implementation、verification、rework 必须是非负整数，总和大于零。");
  }
  if (batchDelivery !== undefined && batchDelivery !== "none" && batchDelivery !== "partial" && batchDelivery !== "all") {
    return invalid("batchDelivery", "必须为 none、partial 或 all。");
  }
  const progress = {
    ...(progressPercent !== undefined ? { progressPercent } : {}),
    ...(raw.progressEstimate !== undefined && isRecord(raw.progressEstimate)
      ? { progressEstimate: raw.progressEstimate as NonNullable<LoopMainDecision["progressEstimate"]> } : {}),
    ...(batchDelivery !== undefined ? { batchDelivery: batchDelivery as LoopMainDecision["batchDelivery"] } : {}),
  };
  if (status === "steer") {
    if (raw.subtasks !== undefined || raw.subtask !== undefined || raw.blockedSubtaskActions !== undefined) {
      return invalid("controls", "steer 仅提交活动子任务操作，请移除 subtasks、subtask 和 blockedSubtaskActions。");
    }
    const controls = readClassicSubtaskControls(raw.controls);
    if (typeof controls === "string") return invalid("controls", controls);
    const allowedIds = options?.controllableSubtaskIds;
    const unknown = allowedIds && controls.find(control => !allowedIds.includes(control.id));
    if (unknown) return invalid("controls", `${unknown.id} 不在本次提示的可控制子任务中。`);
    return valid({ status, ...progress, controls, estimatedRemainingRounds, finalSummary: trimmed(raw.finalSummary) });
  }
  if (raw.controls !== undefined) return invalid("controls", "仅 steer 决策可以提交 controls。");
  const blockedSubtaskActions = readBlockedSubtaskActions(raw.blockedSubtaskActions, options);
  if (typeof blockedSubtaskActions === "string") return invalid("blockedSubtaskActions", blockedSubtaskActions);
  if (status === "waiting") {
    const missing = options?.resumableSubtaskIds?.filter(id => !blockedSubtaskActions?.some(action => action.subtaskId === id));
    if (missing?.length) return invalid("blockedSubtaskActions", `子任务 ${missing.join("、")} 已退出，等待前请逐项处置；未完成的工作用 continue 沿原 ID 续跑。`);
  }
  if (status === "completed" && blockedSubtaskActions?.some(action => action.action !== "complete")) {
    return invalid("blockedSubtaskActions", "skip 或 continue 不能宣称整体完成。");
  }
  if (status === "completed" && options?.blockedSubtaskIds?.some(id => !blockedSubtaskActions?.some(action => action.subtaskId === id && action.action === "complete"))) {
    return invalid("blockedSubtaskActions", "完成前必须逐项依据成功证据 complete 所有 blocked 子任务。");
  }
  const finalSummary = trimmed(raw.finalSummary);
  if (status === "completed") {
    if (!finalSummary) return invalid("finalSummary", "完成决策必须提供非空总结。");
    const acceptance = normalizeLoopAcceptance(raw.acceptance);
    const requirementCoverage = normalizeLoopAcceptanceChecks(raw.requirementCoverage);
    const roundSummaries = normalizeLoopRoundSummaries(raw.roundSummaries);
    const answerConclusion = trimmed(raw.answerConclusion);
    return valid({
      status, finalSummary, ...progress, estimatedRemainingRounds: 0,
      ...(options?.requireCurrentFields ? { progressPercent: 100 } : {}),
      ...(answerConclusion ? { answerConclusion } : {}),
      ...(requirementCoverage.length ? { requirementCoverage } : {}),
      ...(roundSummaries ? { roundSummaries } : {}),
      ...(acceptance ? { acceptance } : {}), ...(blockedSubtaskActions ? { blockedSubtaskActions } : {}),
    });
  }
  if (status === "blocked") return valid({ status, ...progress, ...blocker, estimatedRemainingRounds, ...(blockedSubtaskActions ? { blockedSubtaskActions } : {}) });
  const summary = finalSummary ? { finalSummary } : {};
  if (status === "waiting") return valid({ status, ...progress, ...summary, estimatedRemainingRounds, ...(blockedSubtaskActions ? { blockedSubtaskActions } : {}) });
  if (status === "clarify") {
    const clarification = parseOrchestratorClarification(raw, "loop-clarify-decision");
    return clarification ? valid({ status, ...progress, ...summary, clarification, estimatedRemainingRounds, ...(blockedSubtaskActions ? { blockedSubtaskActions } : {}) })
      : invalid("clarification.formFields", "表单必须包含 1 至 8 个有效字段，选择题须提供选项。");
  }
  const subtasks = readSubtasks(raw, options);
  if (typeof subtasks === "string") return { decision: null, diagnostics: [subtasks] };
  const acceptance = normalizeLoopAcceptance(raw.acceptance);
  return valid({ status, ...progress, ...(acceptance ? { acceptance } : {}),
    subtask: subtasks[0], subtasks, parallelReason: trimmed(raw.parallelReason), estimatedRemainingRounds, ...(blockedSubtaskActions ? { blockedSubtaskActions } : {}) });
}

function readClassicSubtaskControls(value: unknown): ClassicLoopSubtaskControl[] | string {
  if (!Array.isArray(value) || value.length === 0) return "请提供非空的活动子任务操作数组。";
  const controls: ClassicLoopSubtaskControl[] = [];
  const seen = new Set<string>();
  for (const [index, item] of value.entries()) {
    if (!isRecord(item)) return `[${index}] 必须是对象。`;
    const id = trimmed(item.id);
    if (!id || seen.has(id)) return `[${index}].id 必须是唯一的活动子任务 ID。`;
    seen.add(id);
    if (item.action === "close") {
      const reason = trimmed(item.reason);
      if (!reason) return `[${index}].reason 必须说明取消原因。`;
      controls.push({ id, action: "close", reason });
    } else if (item.action === "reprompt") {
      const title = trimmed(item.title);
      const prompt = trimmed(item.prompt);
      if (!title) return `[${index}].title 必须提供调整后的子任务标题。`;
      if (!prompt || prompt.length < LOOP_SUBTASK_PROMPT_MIN_LENGTH) {
        return `[${index}].prompt 必须提供至少 ${LOOP_SUBTASK_PROMPT_MIN_LENGTH} 个字符的自包含新指令。`;
      }
      controls.push({ id, action: "reprompt", title, prompt });
    } else {
      return `[${index}].action 必须为 close 或 reprompt。`;
    }
  }
  return controls;
}

function readBlockedSubtaskActions(value: unknown, options?: LoopMainDecisionParseOptions): NonNullable<LoopMainDecision["blockedSubtaskActions"]> | string | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return "必须是动作数组。";
  const seen = new Set<string>();
  const known = new Set(options?.blockedSubtaskIds ?? []);
  const actions: NonNullable<LoopMainDecision["blockedSubtaskActions"]> = [];
  for (const [index, raw] of value.entries()) {
    if (!isRecord(raw)) return `[${index}] 必须是对象。`;
    const subtaskId = trimmed(raw.subtaskId);
    const action = raw.action;
    if (!subtaskId || (options?.blockedSubtaskIds && !known.has(subtaskId))) return `[${index}] 子任务 ID 未知或当前不可处置。`;
    if (seen.has(subtaskId)) return `[${index}] 同一子任务不能重复处置。`;
    if (action !== "complete" && action !== "continue" && action !== "skip") return `[${index}] action 必须为 complete、continue 或 skip。`;
    const evidence = trimmed(raw.evidence);
    if (action === "complete" && !evidence) return `[${index}] complete 必须提供汇报或产物证据说明。`;
    if (action === "skip" && !evidence) return `[${index}] skip 必须说明跳过理由。`;
    seen.add(subtaskId);
    actions.push({ subtaskId, action, ...(evidence ? { evidence } : {}) });
  }
  return actions;
}

export function normalizeLoopMainDecision(value: unknown, options?: LoopMainDecisionParseOptions): LoopMainDecision | null {
  return validateLoopMainDecisionValue(value, options, true).decision;
}

function readSubtasks(raw: { subtasks?: unknown; subtask?: unknown }, options?: LoopMainDecisionParseOptions): LoopSubtaskDecision[] | string {
  const values = Array.isArray(raw.subtasks) ? raw.subtasks : raw.subtask ? [raw.subtask] : [];
  const limit = options?.subtaskMax ?? 200;
  if (!values.length) return "subtasks：continue 决策必须提供至少一个子任务。";
  if (!Number.isSafeInteger(limit) || limit < 0 || values.length > limit) {
    return `subtasks：当前可派发 ${limit} 个子任务，本次提交了 ${values.length} 个。`;
  }
  const ids = new Set<string>();
  const subtasks: LoopSubtaskDecision[] = [];
  for (const [index, item] of values.entries()) {
    const field = `subtasks[${index}]`;
    const subtask = readSubtask(item, field, options?.requireCurrentFields);
    if (typeof subtask === "string") return subtask;
    if (ids.has(subtask.id)) return `${field}.id：子任务 ID 重复，请使用唯一且稳定的 ID。`;
    ids.add(subtask.id);
    subtasks.push(subtask);
  }
  return subtasks;
}

function readSubtask(value: unknown, field: string, strict = false): (LoopSubtaskDecision & { id: string }) | string {
  if (!isRecord(value)) return `${field}：必须是对象。`;
  const title = trimmed(value.title);
  if (!title) return `${field}.title：标题必须是非空文本。`;
  const prompt = trimmed(value.prompt);
  if (!prompt || prompt.length < LOOP_SUBTASK_PROMPT_MIN_LENGTH) {
    return `${field}.prompt：必须是自包含的子任务指令，至少 ${LOOP_SUBTASK_PROMPT_MIN_LENGTH} 个字符。`;
  }
  const continueFromSubtaskId = readLoopContinuationSource(value.continueFromSubtaskId);
  if (continueFromSubtaskId === null) return `${field}.continueFromSubtaskId：续接来源必须是非空子任务 ID。`;
  const progressWeightPercent = normalizeLoopSubtaskProgressWeightPercent(value.progressWeightPercent);
  if ((strict || value.progressWeightPercent !== undefined) && progressWeightPercent === undefined) {
    return `${field}.progressWeightPercent：必须是 0.1 到 100.0 之间、最多一位小数的数字。`;
  }
  if (strict && value.writeFiles !== undefined && (!Array.isArray(value.writeFiles) || !value.writeFiles.every(trimmed))) {
    return `${field}.writeFiles：必须是文件或目录路径数组。`;
  }
  const writeFiles = normalizeLoopWriteFiles(value.writeFiles);
  const skillIds = Array.isArray(value.skillIds) ? value.skillIds.map(trimmed).filter((id): id is string => !!id) : [];
  return {
    id: trimmed(value.id) ?? buildLoopSubtaskId(title), title, prompt, conflictGroup: trimmed(value.conflictGroup),
    ...(progressWeightPercent !== undefined ? { progressWeightPercent } : {}),
    writeFiles: writeFiles.length ? writeFiles : undefined,
    ...(skillIds.length ? { skillIds } : {}),
    ...(continueFromSubtaskId ? { continueFromSubtaskId } : {}),
  };
}

export function normalizeLoopSubtaskDecisions(raw: Partial<LoopMainDecision>, options?: LoopMainDecisionParseOptions): LoopSubtaskDecision[] | null {
  const subtasks = readSubtasks(raw, options);
  return typeof subtasks === "string" ? null : subtasks;
}

export function normalizeSingleLoopSubtaskDecision(value: unknown): LoopSubtaskDecision | null {
  const subtask = readSubtask(value, "subtask");
  return typeof subtask === "string" ? null : subtask;
}

export function normalizeLoopRoundSummaries(value: unknown): LoopRoundSummary[] | null {
  return Array.isArray(value) ? readRoundSummaries(value) : null;
}

export function normalizeLoopAcceptance(value: unknown): LoopAcceptance | null {
  if (!isRecord(value)) return null;
  return { passed: value.passed === true, summary: typeof value.summary === "string" ? value.summary : undefined,
    checks: normalizeLoopAcceptanceChecks(value.checks) };
}
