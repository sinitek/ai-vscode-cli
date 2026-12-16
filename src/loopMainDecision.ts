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
import { diagnoseJsonFormat, type JsonFormatDiagnostic } from "./shared/jsonFormatDiagnostic";

export type LoopMainDecisionParseOptions = {
  subtaskMax?: number;
  requireCurrentFields?: boolean;
  blockedSubtaskIds?: readonly string[];
  resumableSubtaskIds?: readonly string[];
  controllableSubtaskIds?: readonly string[];
  /** Only helper build uses the frozen membership to preflight new dispatch candidates. */
  preflightDispatchIds?: boolean;
};
export type LoopMainDecisionValidation = {
  decision: LoopMainDecision | null;
  diagnostics: string[];
  issue?: LoopMainDecisionIssue;
};

type LoopMainDecisionIssue = JsonFormatDiagnostic & { path: string; reason: string; actual?: string };

function describeValue(value: unknown): string {
  if (value === undefined) return "缺失";
  if (Array.isArray(value)) return `数组（${value.length} 项）`;
  if (isRecord(value)) return "对象";
  if (typeof value === "string") return JSON.stringify(value.length > 64 ? value.slice(0, 64) + "…" : value);
  return String(value);
}

function fieldIssue(path: string, reason: string, actual: unknown, code = "InvalidField"): LoopMainDecisionIssue {
  return { path, reason, actual: describeValue(actual), code };
}

function invalidIssue(issue: LoopMainDecisionIssue, related: readonly LoopMainDecisionIssue[] = []): LoopMainDecisionValidation {
  const diagnostics = [issue, ...related].map(({ path, reason, actual, code, position, snippet }) => {
    const location = position ? ` 第 ${position.line} 行第 ${position.column} 列` : "";
    const fragment = snippet === undefined ? "" : `，附近 ${JSON.stringify(snippet)}`;
    return `${path}：${reason}${actual === undefined ? "" : ` 实际值：${actual}。`} [${code}${location}]${fragment}`;
  });
  return { decision: null, issue, diagnostics };
}

function invalid(field: string, reason: string, actual: unknown = undefined): LoopMainDecisionValidation {
  return invalidIssue(fieldIssue(field, reason, actual));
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
  if (!content || /^[ \t\r\n]*$/u.test(content)) {
    return invalidIssue({ path: "decision", code: "EmptyDecision", reason: "没有收到主任务决策 JSON，请提交一个完整对象。" });
  }
  // 新回复必须能直接渲染为 JSON。历史文本仍可从说明或代码围栏中读取决策对象。
  const candidates = options?.requireCurrentFields ? [content] : extractJsonObjectTexts(content);
  let result = invalid("decision", "没有找到完整 JSON 对象。");
  for (const candidate of candidates) {
    let value: unknown;
    try {
      value = JSON.parse(candidate);
    } catch {
      result = invalidIssue({
        ...diagnoseJsonFormat(candidate, "InvalidJson", true, true),
        path: "decision",
        reason: "JSON 语法无效。请修正标出的语法并提交一个完整对象。",
      });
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
  if (!isRecord(raw)) return invalid("decision", "必须是 JSON 对象。", raw);
  const { status, batchDelivery } = raw;
  if (status !== "completed" && status !== "continue" && status !== "waiting" && status !== "blocked" && status !== "clarify" && status !== "steer") {
    return invalid("status", "必须为 completed、continue、waiting、blocked、clarify 或 steer。", status);
  }
  const blocker = status === "blocked" ? readLoopBlockedDecisionFields(raw) : undefined;
  if (blocker?.blockerIssue && (options?.requireCurrentFields || !allowIncompleteBlocker)) {
    return invalid("blocker", blocker.blockerIssue, raw.blocker);
  }
  const estimatedRemainingRounds = normalizeLoopEstimatedRemainingRounds(raw.estimatedRemainingRounds);
  const progressPercent = readLoopDecisionProgress(raw);
  if (options?.requireCurrentFields) {
    if (estimatedRemainingRounds === undefined || estimatedRemainingRounds !== raw.estimatedRemainingRounds) {
      return invalid("estimatedRemainingRounds", "必须是 0 至 100 的整数。", raw.estimatedRemainingRounds);
    }
    if (status === "completed") {
      if (estimatedRemainingRounds !== 0) return invalid("estimatedRemainingRounds", "completed 决策必须填写 0。", raw.estimatedRemainingRounds);
      if (raw.progressPercent !== 100) return invalid("progressPercent", "completed 决策必须填写 100。", raw.progressPercent);
    } else {
      if (raw.progressEstimate === undefined) return invalid("progressEstimate", "当前决策必须填写 delivered、implementation、verification、rework。");
      if (batchDelivery === undefined) return invalid("batchDelivery", "当前决策必须提供 none、partial 或 all。");
    }
  }
  if (progressPercent === null) {
    return invalidIssue(describeProgressIssue(raw));
  }
  if (batchDelivery !== undefined && batchDelivery !== "none" && batchDelivery !== "partial" && batchDelivery !== "all") {
    return invalid("batchDelivery", "必须为 none、partial 或 all。", batchDelivery);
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
    const controls = readClassicSubtaskControls(raw.controls, options?.controllableSubtaskIds);
    if (!Array.isArray(controls)) return invalidIssue(controls);
    return valid({ status, ...progress, controls, estimatedRemainingRounds, finalSummary: trimmed(raw.finalSummary) });
  }
  if (raw.controls !== undefined && status !== "continue") return invalid("controls", "仅 steer 和 continue 决策可以提交 controls。", raw.controls);
  const blockedSubtaskActions = readBlockedSubtaskActions(raw.blockedSubtaskActions, options);
  if (blockedSubtaskActions && !Array.isArray(blockedSubtaskActions)) return invalidIssue(blockedSubtaskActions);
  if (status === "waiting") {
    const missing = options?.resumableSubtaskIds?.filter(id => !blockedSubtaskActions?.some(action => action.subtaskId === id));
    if (missing?.length) return invalid("blockedSubtaskActions", `子任务 ${missing.join("、")} 已退出，等待前请逐项处置。未完成的工作用 continue 沿原 ID 续跑。`, raw.blockedSubtaskActions);
  }
  if (status === "completed") {
    const index = blockedSubtaskActions?.findIndex(action => action.action !== "complete") ?? -1;
    if (index >= 0) return invalid(`blockedSubtaskActions[${index}].action`, "completed 仅接受有成功证据的 complete。", blockedSubtaskActions?.[index].action);
    const missing = options?.blockedSubtaskIds?.filter(id => !blockedSubtaskActions?.some(action => action.subtaskId === id));
    if (missing?.length) return invalid("blockedSubtaskActions", `完成前必须逐项依据成功证据 complete 子任务 ${missing.join("、")}。`, raw.blockedSubtaskActions);
  }
  const finalSummary = trimmed(raw.finalSummary);
  if (status === "completed") {
    if (!finalSummary) return invalid("finalSummary", "完成决策必须提供非空总结。", raw.finalSummary);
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
  const controls = raw.controls === undefined ? [] : readClassicSubtaskControls(raw.controls, options?.controllableSubtaskIds);
  if (!Array.isArray(controls)) return invalidIssue(controls);
  const closeCount = controls.filter(control => control.action === "close").length;
  const subtasks = readSubtasks(raw, options, closeCount);
  if (!Array.isArray(subtasks)) return invalidIssue(subtasks);
  for (const [index, control] of controls.entries()) {
    if (subtasks.some(item => item.id === control.id) || blockedSubtaskActions?.some(item => item.subtaskId === control.id)) {
      return invalid(`controls[${index}].id`, "控制目标不能同时出现在 subtasks 或 blockedSubtaskActions 中。沿原 ID 调整请使用 reprompt。", control.id);
    }
  }
  if (options?.preflightDispatchIds) {
    const hasArray = Array.isArray(raw.subtasks);
    const conflicts = subtasks.flatMap(({ id }, index) => {
      const blocked = options.blockedSubtaskIds?.includes(id);
      const controllable = !blocked && options.controllableSubtaskIds?.includes(id);
      // Explicit blocked actions can retain or settle the existing invocation before dispatch.
      const ownedBlocked = blocked && options.resumableSubtaskIds !== undefined
        && !options.resumableSubtaskIds.includes(id)
        && !blockedSubtaskActions?.some(action => action.subtaskId === id);
      if (!controllable && !ownedBlocked) return [];
      const field = hasArray ? `subtasks[${index}].id` : "subtask.id";
      const reason = controllable
        ? "本次主调用开始时，该 ID 的子任务正在运行或已派待启动。请保留独立候选，将此 ID 移出派发项。需要沿原 ID 调整时，可使用 controls 的 reprompt。"
        : "本次主调用开始时，该 blocked 子任务仍有执行所有者。请保留独立候选，将此 ID 移出派发项。需要让原调用继续时，可使用 blockedSubtaskActions 的 continue。";
      return [fieldIssue(field, reason, id, "DispatchIdConflict")];
    });
    if (conflicts.length) return invalidIssue(conflicts[0], conflicts.slice(1));
  }
  const acceptance = normalizeLoopAcceptance(raw.acceptance);
  return valid({ status, ...progress, ...(acceptance ? { acceptance } : {}), ...(controls.length ? { controls } : {}),
    subtask: subtasks[0], subtasks, parallelReason: trimmed(raw.parallelReason), estimatedRemainingRounds, ...(blockedSubtaskActions ? { blockedSubtaskActions } : {}) });
}

function describeProgressIssue(raw: Record<string, unknown>): LoopMainDecisionIssue {
  const { progressPercent, progressEstimate } = raw;
  if ("progressPercent" in raw && (typeof progressPercent !== "number" || !Number.isInteger(progressPercent)
    || progressPercent < 0 || progressPercent > (raw.status === "completed" ? 100 : 99))) {
    return fieldIssue("progressPercent", "请提供整数百分比。进行中为 0 至 99，完成为 100。", progressPercent);
  }
  const keys = ["delivered", "implementation", "verification", "rework"];
  if (!isRecord(progressEstimate)) return fieldIssue("progressEstimate", "请提供含四项工作量的对象。", progressEstimate);
  for (const key of keys) {
    const value = progressEstimate[key];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
      return fieldIssue(`progressEstimate.${key}`, "请填写非负安全整数。", value);
    }
  }
  if (Object.keys(progressEstimate).length !== keys.length) {
    return fieldIssue("progressEstimate", `只填写 ${keys.join("、")}，请移除其它字段。`, Object.keys(progressEstimate).join("、"));
  }
  const total = keys.reduce((sum, key) => sum + (progressEstimate[key] as number), 0);
  return fieldIssue("progressEstimate", "四项工作量的总和必须是大于零的安全整数，请调整各项数值。", total);
}

function readClassicSubtaskControls(value: unknown, allowedIds?: readonly string[]): ClassicLoopSubtaskControl[] | LoopMainDecisionIssue {
  if (!Array.isArray(value) || value.length === 0) return fieldIssue("controls", "请提供非空的活动子任务操作数组。", value);
  const controls: ClassicLoopSubtaskControl[] = [];
  const seen = new Set<string>();
  for (const [index, item] of value.entries()) {
    const field = `controls[${index}]`;
    if (!isRecord(item)) return fieldIssue(field, "操作必须是对象。", item);
    const id = trimmed(item.id);
    if (!id || seen.has(id)) return fieldIssue(`${field}.id`, "必须是唯一的活动子任务 ID。", item.id);
    if (allowedIds && !allowedIds.includes(id)) {
      return fieldIssue(`${field}.id`, "不在本次提示的可控制子任务中，请从本次上下文中选择。", id);
    }
    seen.add(id);
    if (item.action === "close") {
      const reason = trimmed(item.reason);
      if (!reason) return fieldIssue(`${field}.reason`, "必须说明取消原因。", item.reason);
      controls.push({ id, action: "close", reason });
    } else if (item.action === "reprompt") {
      const title = trimmed(item.title);
      const prompt = trimmed(item.prompt);
      if (!title) return fieldIssue(`${field}.title`, "必须提供调整后的子任务标题。", item.title);
      if (!prompt || prompt.length < LOOP_SUBTASK_PROMPT_MIN_LENGTH) {
        return fieldIssue(`${field}.prompt`, `必须提供至少 ${LOOP_SUBTASK_PROMPT_MIN_LENGTH} 个字符的自包含新指令。`, prompt?.length ?? item.prompt);
      }
      controls.push({ id, action: "reprompt", title, prompt });
    } else {
      return fieldIssue(`${field}.action`, "必须为 close 或 reprompt。", item.action);
    }
  }
  return controls;
}

function readBlockedSubtaskActions(value: unknown, options?: LoopMainDecisionParseOptions): NonNullable<LoopMainDecision["blockedSubtaskActions"]> | LoopMainDecisionIssue | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return fieldIssue("blockedSubtaskActions", "必须是动作数组。", value);
  const seen = new Set<string>();
  const known = new Set(options?.blockedSubtaskIds ?? []);
  const actions: NonNullable<LoopMainDecision["blockedSubtaskActions"]> = [];
  for (const [index, raw] of value.entries()) {
    const field = `blockedSubtaskActions[${index}]`;
    if (!isRecord(raw)) return fieldIssue(field, "动作必须是对象。", raw);
    const subtaskId = trimmed(raw.subtaskId);
    const action = raw.action;
    if (!subtaskId || (options?.blockedSubtaskIds && !known.has(subtaskId))) return fieldIssue(`${field}.subtaskId`, "子任务 ID 未知或当前不可处置，请使用本次 blocked 列表中的 ID。", raw.subtaskId);
    if (seen.has(subtaskId)) return fieldIssue(`${field}.subtaskId`, "同一子任务不能重复处置，请保留一个动作。", subtaskId);
    if (action !== "complete" && action !== "continue" && action !== "skip") return fieldIssue(`${field}.action`, "必须为 complete、continue 或 skip。", action);
    const evidence = trimmed(raw.evidence);
    if (action === "complete" && !evidence) return fieldIssue(`${field}.evidence`, "complete 必须提供实际汇报或产物证据。", raw.evidence);
    if (action === "skip" && !evidence) return fieldIssue(`${field}.evidence`, "skip 必须说明跳过理由。", raw.evidence);
    seen.add(subtaskId);
    actions.push({ subtaskId, action, ...(evidence ? { evidence } : {}) });
  }
  return actions;
}

export function normalizeLoopMainDecision(value: unknown, options?: LoopMainDecisionParseOptions): LoopMainDecision | null {
  return validateLoopMainDecisionValue(value, options, true).decision;
}

function readSubtasks(raw: { subtasks?: unknown; subtask?: unknown }, options?: LoopMainDecisionParseOptions, closeCount = 0): (LoopSubtaskDecision & { id: string })[] | LoopMainDecisionIssue {
  const hasArray = Array.isArray(raw.subtasks);
  if (options?.requireCurrentFields && raw.subtasks !== undefined && !Array.isArray(raw.subtasks)) {
    return fieldIssue("subtasks", "请提交子任务数组。", raw.subtasks);
  }
  const values = Array.isArray(raw.subtasks) ? raw.subtasks : raw.subtask ? [raw.subtask] : [];
  const limit = Math.min(200, (options?.subtaskMax ?? 200) + closeCount);
  if (!values.length) return fieldIssue("subtasks", "continue 决策必须提供至少一个子任务。", raw.subtasks);
  if (!Number.isSafeInteger(limit) || limit < 0 || values.length > limit) {
    return fieldIssue("subtasks", `当前可派发 ${limit} 个子任务，本次提交了 ${values.length} 个。请按当前名额选择任务。`, values.length, "DispatchCapacity");
  }
  const ids = new Set<string>();
  const subtasks: (LoopSubtaskDecision & { id: string })[] = [];
  for (const [index, item] of values.entries()) {
    const field = hasArray ? `subtasks[${index}]` : "subtask";
    const subtask = readSubtask(item, field, options?.requireCurrentFields);
    if ("code" in subtask) return subtask;
    if (ids.has(subtask.id)) return fieldIssue(`${field}.id`, "子任务 ID 重复，请使用唯一且稳定的 ID。", subtask.id);
    ids.add(subtask.id);
    subtasks.push(subtask);
  }
  return subtasks;
}

function readSubtask(value: unknown, field: string, strict = false): (LoopSubtaskDecision & { id: string }) | LoopMainDecisionIssue {
  if (!isRecord(value)) return fieldIssue(field, "必须是对象。", value);
  if (strict && value.id !== undefined && !trimmed(value.id)) return fieldIssue(`${field}.id`, "请提供非空的稳定子任务 ID。", value.id);
  const title = trimmed(value.title);
  if (!title) return fieldIssue(`${field}.title`, "标题必须是非空文本。", value.title);
  const prompt = trimmed(value.prompt);
  if (!prompt || prompt.length < LOOP_SUBTASK_PROMPT_MIN_LENGTH) {
    return fieldIssue(`${field}.prompt`, `必须是自包含的子任务指令，至少 ${LOOP_SUBTASK_PROMPT_MIN_LENGTH} 个字符。`, prompt?.length ?? value.prompt);
  }
  const continueFromSubtaskId = readLoopContinuationSource(value.continueFromSubtaskId);
  if (continueFromSubtaskId === null) return fieldIssue(`${field}.continueFromSubtaskId`, "续接来源必须是非空子任务 ID。", value.continueFromSubtaskId);
  const progressWeightPercent = normalizeLoopSubtaskProgressWeightPercent(value.progressWeightPercent);
  if ((strict || value.progressWeightPercent !== undefined) && progressWeightPercent === undefined) {
    return fieldIssue(`${field}.progressWeightPercent`, "必须是 0.1 到 100.0 之间、最多一位小数的数字。", value.progressWeightPercent);
  }
  if (strict && value.writeFiles !== undefined) {
    if (!Array.isArray(value.writeFiles)) return fieldIssue(`${field}.writeFiles`, "必须是文件或目录路径数组。", value.writeFiles);
    const index = value.writeFiles.findIndex(item => !trimmed(item));
    if (index >= 0) return fieldIssue(`${field}.writeFiles[${index}]`, "请提供非空的文件或目录路径。", value.writeFiles[index]);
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
  return Array.isArray(subtasks) ? subtasks : null;
}

export function normalizeSingleLoopSubtaskDecision(value: unknown): LoopSubtaskDecision | null {
  const subtask = readSubtask(value, "subtask");
  return "code" in subtask ? null : subtask;
}

export function normalizeLoopRoundSummaries(value: unknown): LoopRoundSummary[] | null {
  return Array.isArray(value) ? readRoundSummaries(value) : null;
}

export function normalizeLoopAcceptance(value: unknown): LoopAcceptance | null {
  if (!isRecord(value)) return null;
  return { passed: value.passed === true, summary: typeof value.summary === "string" ? value.summary : undefined,
    checks: normalizeLoopAcceptanceChecks(value.checks) };
}
