import { createHash } from "crypto";
import { diagnoseLoopPlusJsonFormat, type LoopPlusDecisionFormatDiagnostic } from "./loopPlusJsonFormat";
export { diagnoseLoopPlusJsonFormat, type LoopPlusDecisionFormatDiagnostic } from "./loopPlusJsonFormat";
import { readLoopBlockedDecisionFields, type LoopBlocker } from "./loopBlocker";
import { normalizeLoopWriteFiles } from "./loopParallel";
import { CLONE_REVIEW_EVENT_MAX } from "./loopplusclonereview";
import { readLoopPlusDependsOn } from "./loopPlusDependencies";
import { readLoopContinuationSource } from "./loopSubtaskSession";
import { normalizeJsonObjectText } from "./shared/jsonObject";
import { collectJsonObjectCandidates } from "./shared/jsonObjectText";
import { normalizeLoopPlusNextStepPlan, type LoopPlusNextStepPlan } from "./loopPlusNextStepPlan";
import { parseOrchestratorClarification, type OrchestratorClarification } from "./orchestratorClarification";
import { getLoopPlusDefaultAcceptanceCheckNames } from "./loopPlusAcceptancePlan";
export { LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES } from "./loopPlusAcceptancePlan";
import {
  deriveLoopPlusAcceptanceItemPassed,
  getLoopPlusAdditionalAcceptanceCriteria,
  getLoopPlusDefaultAcceptanceCriteria,
  normalizeLoopPlusAcceptanceCriterionResults,
  usesLoopPlusAcceptanceCriteria,
  type LoopPlusAcceptancePolicyVersion,
  type LoopPlusAcceptanceCriterionDefinition,
  type LoopPlusAcceptanceCriterionResult,
} from "./loopPlusAcceptancePolicy";
import {
  LOOP_PLUS_TASK_TYPES,
  normalizeLoopPlusProgressPercent,
  normalizeLoopSubtaskProgressWeightPercent,
  readLoopPlusTaskTypeField,
  type LoopAcceptance,
  type LoopAcceptanceCheck,
  type LoopPlusTaskType,
  type LoopSubtaskDecision,
} from "./loopTaskStore";
import { readLoopDecisionProgress, type LoopProgressEstimate } from "./loopProgressEstimate";
import { classifyLoopPlusFailedExecutionAcceptance } from "./loopPlusScheduler";
import {
  formatLoopPlusRepairGuidance,
  requiresLoopPlusRepairAnalysis,
  requiresLoopPlusRepairSplit,
  readLoopPlusRepairParts,
  LOOP_PLUS_REPAIR_SPLIT_INSTRUCTION,
  type LoopPlusRepairPart,
  type LoopPlusRepairAnalysis,
  type LoopPlusReviewHistory,
} from "./loopPlusRepairAnalysis";

export { LOOP_TASK_DISPATCH_LIMIT_MAX, LOOP_PLUS_DECISION_SUBTASK_MAX, LOOP_PLUS_DECISION_SUBTASK_MIN, LOOP_PLUS_DECISION_SUBTASK_LIMIT, normalizeLoopTaskDispatchLimit, resolveEffectiveLoopTaskDispatchLimit, resolveLoopRuntimeDecisionSubtaskMax, resolveLoopPlusDecisionSubtaskMax } from "./loopDispatchLimit";
import { resolveLoopRuntimeDecisionSubtaskMax } from "./loopDispatchLimit";
export { LOOP_PLUS_ACCEPTANCE_BATCH_MAX } from "./loopPlusAcceptancePolicy";
/** 验收项诊断只使用这些字段名，不接受模型原文或业务 ID。 */
export const LOOP_PLUS_REVIEW_DIAGNOSTIC_FIELDS = [
  "reviewEventId",
  "acceptance",
  "reason",
  "subtaskIds",
  "noRepairReason",
  "repairGuidance",
  "repairParts",
] as const;
export type LoopPlusReviewDiagnosticField = (typeof LOOP_PLUS_REVIEW_DIAGNOSTIC_FIELDS)[number];
export type LoopPlusReviewFieldDiagnostic = {
  code: "EventOrderMismatch" | "InvalidReviewItem" | "FailedRepairMissing";
  /** 仅当该下标能映射到本请求捕获的冻结行时出现。 */
  index?: number;
  field: LoopPlusReviewDiagnosticField;
};
export const LOOP_PLUS_DECISION_STATUSES = [
  "dispatch",
  "accept",
  "parallel_review",
  "wait",
  "steer",
  "blocked",
  "completed",
  "clarify",
] as const;

export const LOOP_PLUS_CONTROL_ACTIONS = ["close", "reprompt"] as const;

const ESTIMATED_REMAINING_ROUNDS_MAX = 100;
const IMPLICIT_QUEUE_CONFIRMATION_KEYS = [
  "confirmedEventIds",
  "acceptedEventIds",
] as const;

export type LoopPlusDecisionStatus = (typeof LOOP_PLUS_DECISION_STATUSES)[number];

export type LoopPlusControlAction = (typeof LOOP_PLUS_CONTROL_ACTIONS)[number];

export type LoopPlusControlDecision = {
  id: string;
  /** 关闭原因，保留给用户及后续恢复。 */
  reason?: string;
  dependsOn?: string[];
  conflictGroup?: string;
  writeFiles?: string[];
  /** 省略时 reprompt 保留原子任务分类。 */
  taskType?: LoopPlusTaskType;
  codingDelivery?: boolean;
  requiresAcceptance?: boolean;
} & (
  | { action: "close"; prompt?: string; title?: string }
  | { action: "reprompt"; prompt: string; title: string }
);

export type LoopPlusAcceptReview = {
  reviewEventId: string;
  acceptance: "passed" | "failed" | "cancelled";
  reason?: string;
  repairGuidance?: string;
  repairAnalysis?: LoopPlusRepairAnalysis;
  repairParts?: LoopPlusRepairPart[];
  noRepairReason?: string;
  subtaskIds?: string[];
  checks?: LoopAcceptanceCheck[];
  acceptancePlanResults?: LoopPlusAcceptancePlanResult[];
};

export type LoopPlusDecision = {
  status: LoopPlusDecisionStatus;
  /** 主任务将本轮不超过三个冻结事件交给并行 reviewer，之后仍由主任务作最终裁决。 */
  parallelReview?: true;
  nextStepPlan?: LoopPlusNextStepPlan;
  progressEstimate?: LoopProgressEstimate;
  progressPercent?: number;
  directCompletion?: true;
  reviewEventId?: string;
  reviewEventIds?: string[];
  reviews?: LoopPlusAcceptReview[];
  subtasks?: LoopSubtaskDecision[];
  /** 主任务显式选取此前等待返修的原逻辑 ID。工作定义由宿主恢复。 */
  repairSubtaskIds?: string[];
  /** accept 中独立推进剩余目标、不归属本批验收事件的新任务 ID。 */
  independentSubtaskIds?: string[];
  controls?: LoopPlusControlDecision[];
  answerConclusion?: string;
  finalSummary?: string;
  blocker?: LoopBlocker;
  /** 宿主解析得到的诊断缺项。 */
  blockerIssue?: string;
  clarification?: OrchestratorClarification;
  acceptance?: LoopAcceptance;
  requirementCoverage?: LoopAcceptanceCheck[];
  /** 已勾选审查项和“其它”的逐项结论。缺失表示这次没有做这些验收。 */
  acceptancePlanResults?: LoopPlusAcceptancePlanResult[];
  estimatedRemainingRounds?: number;
  /** 当前提示报告均已阅读；宿主只会确认冻结批次的 FIFO 前缀。 */
  reportEventIds?: string[];
};

export type LoopPlusAcceptancePlanResult = {
  key: string;
  passed: boolean;
  reason?: string;
  criteria?: LoopPlusAcceptanceCriterionResult[];
};

export type LoopPlusDecisionOptions = {
  subtaskMax?: number;
  waitingRepairs?: LoopPlusWaitingRepairs;
  allowDirectCompletion?: boolean;
  acceptancePlanKeys?: readonly string[];
  requireAcceptanceFeedback?: boolean;
  acceptancePolicyVersion?: LoopPlusAcceptancePolicyVersion;
  frozenReviewOutcomes?: readonly LoopPlusFrozenReviewOutcome[];
  requireProgressPercent?: boolean;
  requireProgressEstimate?: boolean;
  requireProgressWeightPercent?: boolean;
  /** 本请求捕获的冻结验收事件。省略表示调用方未提供冻结依据，沿用回复声明的批次。 */
  frozenReviewEventIds?: readonly string[];
  /** 与冻结事件一一对应的子任务身份，用于校验失败自动返工与控制指令不冲突。 */
  frozenReviewSubtasks?: readonly { eventId: string; subtaskId: string }[];
  frozenReviewHistory?: readonly LoopPlusReviewHistory[];
  allowParallelReview?: boolean;
};

export type LoopPlusFrozenReviewOutcome = {
  eventId: string;
  outcome: "completed" | "failed" | "stopped" | "unconfirmed";
};

export type LoopPlusWaitingRepairs = { ids: readonly string[]; availableSlots: number };

type LoopPlusDecisionValidationOptions = LoopPlusDecisionOptions & {
  reject?: (reason: string, diagnostic?: LoopPlusDecisionValidationDiagnostic) => void;
  rejectReviewField?: (reason: string, diagnostic?: LoopPlusReviewFieldDiagnostic) => void;
};

export type LoopPlusDecisionRejectionKind = "format" | "validation" | "state";

type SubtaskListField = "subtasks" | "subtask";
type SubtaskField = "id" | "title" | "prompt" | "progressWeightPercent" | "continueFromSubtaskId" | "taskType"
  | "codingDelivery" | "writeFiles" | "requiresAcceptance" | "dependsOn";

const SUBTASK_VALIDATION_HINTS = {
  InvalidSubtaskList: "请使用子任务对象数组。",
  InvalidSubtaskCount: "请按本轮允许的数量返回子任务。",
  InvalidSubtaskItem: "请使用包含 title 和 prompt 的子任务对象。",
  DuplicateSubtaskId: "请使用唯一的子任务 ID；省略 ID 时，相同标题也会生成相同 ID。",
  MissingSubtaskTitle: "请提供非空字符串标题。",
  MissingSubtaskPrompt: "请提供非空字符串 prompt。",
  MissingSubtaskProgressWeight: "请填写子任务完成后增加的进度百分比，精确到 0.1。",
  InvalidSubtaskProgressWeight: "progressWeightPercent 必须是 0.1 到 100.0 之间、最多一位小数的数字。",
  InvalidSubtaskContinuation: "请省略该字段，或填写非空的来源子任务 ID。",
  InvalidSubtaskType: `请将 taskType 设为 ${LOOP_PLUS_TASK_TYPES.join("、")}，或省略该字段。`,
  InvalidCodingDelivery: "请使用布尔值，或省略该字段。",
  SubtaskClassificationConflict: `general 任务不能声明写入文件或编码交付；请移除冲突声明，或将 taskType 设为 ${LOOP_PLUS_TASK_TYPES.filter((type) => type !== "general").join("、")}。`,
  InvalidRequiresAcceptance: "请使用布尔值，或省略该字段。",
  InvalidSubtaskDependencies: "请使用非空 ID 字符串数组，不要重复或依赖自身；无依赖时可省略或用空数组。",
} as const;

export type LoopPlusDecisionValidationDiagnostic = {
  code: keyof typeof SUBTASK_VALIDATION_HINTS;
  status: "accept" | "dispatch";
  field: SubtaskListField | SubtaskField;
  index?: number;
};

type RejectSubtask = (code: LoopPlusDecisionValidationDiagnostic["code"], field?: SubtaskField) => null;

export type LoopPlusDecisionParseResult = {
  decision: LoopPlusDecision | null;
  rejectionReason: string | null;
  rejectionKind?: LoopPlusDecisionRejectionKind;
  formatDiagnostic?: LoopPlusDecisionFormatDiagnostic;
  validationDiagnostic?: LoopPlusDecisionValidationDiagnostic;
  /** 验收项字段诊断。行下标只对应本请求冻结行，不含模型原文。 */
  reviewFieldDiagnostic?: LoopPlusReviewFieldDiagnostic;
};

type LoopPlusDecisionNormalizer = (
  raw: Record<string, unknown>,
  estimatedRemainingRounds: number | undefined,
  subtaskMax: number,
  options?: LoopPlusDecisionValidationOptions,
) => LoopPlusDecision | null;

const LOOP_PLUS_DECISION_NORMALIZERS: Readonly<Record<LoopPlusDecisionStatus, LoopPlusDecisionNormalizer>> = {
  dispatch: normalizeDispatchDecision,
  accept: normalizeAcceptDecision,
  parallel_review: normalizeParallelReviewDecision,
  wait: normalizeWaitDecision,
  steer: normalizeSteerDecision,
  blocked: normalizeBlockedDecision,
  completed: normalizeCompletedDecision,
  clarify: normalizeClarifyDecision,
};

function isLoopPlusDecisionStatus(value: unknown): value is LoopPlusDecisionStatus {
  return typeof value === "string" && hasOwn(LOOP_PLUS_DECISION_NORMALIZERS, value);
}

export function parseLoopPlusDecision(
  content: string | null | undefined,
  options?: LoopPlusDecisionOptions,
): LoopPlusDecision | null {
  return parseLoopPlusDecisionWithFeedback(content, options).decision;
}

/** 同一次冻结输入上的解析选项。生成器与宿主都从这里进入协议校验。 */
export type LoopPlusFrozenParseInput = {
  subtaskMax?: number;
  waitingRepairs?: LoopPlusWaitingRepairs;
  allowDirectCompletion?: boolean;
  acceptancePlanKeys?: readonly string[];
  requireAcceptanceFeedback?: boolean;
  acceptancePolicyVersion?: LoopPlusAcceptancePolicyVersion;
  frozenReviewOutcomes?: readonly LoopPlusFrozenReviewOutcome[];
  requireProgressPercent?: boolean;
  requireProgressEstimate?: boolean;
  requireProgressWeightPercent?: boolean;
  /** 本请求捕获的冻结验收事件。生成器与宿主都从这里传入，迟到事件不在其中。 */
  frozenReviewEventIds?: readonly string[];
  /** 与冻结事件一一对应的子任务身份，用于校验失败自动返工与控制指令不冲突。 */
  frozenReviewSubtasks?: readonly { eventId: string; subtaskId: string }[];
  frozenReviewHistory?: readonly LoopPlusReviewHistory[];
  allowParallelReview?: boolean;
};

export function loopPlusFrozenParseOptions(input: LoopPlusFrozenParseInput): LoopPlusDecisionOptions {
  return {
    ...(input.subtaskMax === undefined ? {} : { subtaskMax: input.subtaskMax }),
    ...(input.waitingRepairs ? { waitingRepairs: input.waitingRepairs } : {}),
    ...(input.allowDirectCompletion === undefined ? {} : { allowDirectCompletion: input.allowDirectCompletion }),
    ...(input.acceptancePlanKeys === undefined ? {} : { acceptancePlanKeys: input.acceptancePlanKeys }),
    ...(input.requireAcceptanceFeedback === undefined ? {} : { requireAcceptanceFeedback: input.requireAcceptanceFeedback }),
    ...(input.acceptancePolicyVersion === undefined ? {} : { acceptancePolicyVersion: input.acceptancePolicyVersion }),
    ...(input.frozenReviewOutcomes === undefined ? {} : { frozenReviewOutcomes: input.frozenReviewOutcomes.map((item) => ({ ...item })) }),
    ...(input.requireProgressPercent === undefined ? {} : { requireProgressPercent: input.requireProgressPercent }),
    ...(input.requireProgressEstimate === undefined ? {} : { requireProgressEstimate: input.requireProgressEstimate }),
    ...(input.requireProgressWeightPercent === undefined ? {} : { requireProgressWeightPercent: input.requireProgressWeightPercent }),
    ...(input.frozenReviewEventIds === undefined ? {} : { frozenReviewEventIds: [...input.frozenReviewEventIds] }),
    ...(input.frozenReviewSubtasks === undefined ? {} : { frozenReviewSubtasks: input.frozenReviewSubtasks.map((item) => ({ ...item })) }),
    ...(input.frozenReviewHistory === undefined ? {} : { frozenReviewHistory: input.frozenReviewHistory.map((item) => ({
      ...item, ...(item.recentFailures ? { recentFailures: item.recentFailures.map(failure => ({ ...failure })) } : {}),
    })) }),
    ...(input.allowParallelReview === undefined ? {} : { allowParallelReview: input.allowParallelReview }),
  };
}

export function parseLoopPlusDecisionForFrozenInput(
  content: string | null | undefined,
  input: LoopPlusFrozenParseInput,
): LoopPlusDecisionParseResult {
  return parseLoopPlusDecisionWithFeedback(content, loopPlusFrozenParseOptions(input));
}

export function parseLoopPlusDecisionWithFeedback(
  content: string | null | undefined,
  options?: LoopPlusDecisionOptions,
): LoopPlusDecisionParseResult {
  if (typeof content !== "string" || !content.trim()) {
    return {
      decision: null,
      rejectionKind: "format",
      rejectionReason: "主模型未返回决策 JSON，请按当前快照返回一份完整的 Loop+ 决策。",
      formatDiagnostic: { code: "EmptyResponse" },
    };
  }
  let hasJsonObject = false;
  let firstMalformedObject: string | undefined;
  let firstUnclosedObject: string | undefined;
  let rejection: LoopPlusDecisionParseResult | undefined;
  let hasRecognizedStatus = false;
  // 只按外层边界取一次候选。未闭合对象不解析、不提升内层，也不和区域外的文本拼成对象。
  for (const candidateText of collectJsonObjectCandidates(content, { allowComments: true })) {
    if (!candidateText.closed) {
      firstUnclosedObject ??= candidateText.text;
      continue;
    }
    const jsonText = candidateText.text;
    let candidate: unknown;
    try {
      candidate = parseLoopPlusJsonObject(jsonText);
    } catch {
      firstMalformedObject ??= jsonText;
      continue;
    }
    hasJsonObject = true;
    let candidateRejection: LoopPlusDecisionParseResult | undefined;
    const decision = normalizeDecision(candidate, {
      ...options,
      reject: (rejectionReason, validationDiagnostic) => {
        candidateRejection = { decision: null, rejectionKind: "validation", rejectionReason,
          ...(validationDiagnostic ? { validationDiagnostic } : {}) };
      },
      rejectReviewField: (rejectionReason, reviewFieldDiagnostic) => {
        candidateRejection = { decision: null, rejectionKind: "validation", rejectionReason,
          ...(reviewFieldDiagnostic ? { reviewFieldDiagnostic } : {}) };
      },
    });
    if (decision) {
      return { decision, rejectionReason: null };
    }
    // 优先报告第一份有协议状态的候选，后续逸出的验收行不能覆盖这份诊断。
    const recognized = isRecord(candidate) && isLoopPlusDecisionStatus(candidate.status);
    if (candidateRejection && (!rejection || (recognized && !hasRecognizedStatus))) {
      rejection = candidateRejection;
      hasRecognizedStatus = recognized;
    }
  }
  if (hasJsonObject) {
    return rejection ?? {
      decision: null,
      rejectionKind: "validation",
      rejectionReason: "决策 JSON 未通过协议校验。请核对 status、验收事件、子任务字段、验收反馈及完成条件。",
    };
  }
  if (firstMalformedObject !== undefined) {
    return {
      decision: null,
      rejectionKind: "format",
      rejectionReason: "回复中的 JSON 对象存在语法错误。请按当前快照返回完整对象。",
      formatDiagnostic: diagnoseLoopPlusJsonFormat(firstMalformedObject, "InvalidJson"),
    };
  }
  if (firstUnclosedObject !== undefined) {
    return {
      decision: null,
      rejectionKind: "format",
      rejectionReason: "未找到可解析的 Loop+ 决策 JSON 对象：回复没有完整对象。请按当前快照返回完整对象。",
      formatDiagnostic: diagnoseLoopPlusJsonFormat(firstUnclosedObject, "IncompleteObject"),
    };
  }
  return {
    decision: null,
    rejectionKind: "format",
    rejectionReason: "未找到可解析的 Loop+ 决策 JSON 对象：回复没有完整对象。请按当前快照返回完整对象。",
    formatDiagnostic: { code: "ObjectNotFound" },
  };
}

function parseLoopPlusJsonObject(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return JSON.parse(normalizeJsonObjectText(text, "jsonc", { requireValueBeforeTrailingComma: true }));
  }
}

export function normalizeLoopPlusDecision(
  value: unknown,
  options?: LoopPlusDecisionOptions,
): LoopPlusDecision | null {
  return normalizeDecision(value, options);
}

function normalizeDecision(
  value: unknown,
  options?: LoopPlusDecisionValidationOptions,
): LoopPlusDecision | null {
  if (!isRecord(value)) {
    return null;
  }
  if (hasImplicitQueueConfirmation(value)) {
    options?.reject?.("请勿使用隐式队列确认字段；只确认本次提示列出的验收事件和报告事件 ID。");
    return null;
  }
  if (hasOwn(value, "independentSubtaskIds") && value.status !== "accept") {
    options?.reject?.("independentSubtaskIds 只用于 accept 中独立推进剩余目标的子任务。");
    return null;
  }
  const repairSubtaskIds = readAcceptSubtaskIds(value, "repairSubtaskIds");
  if (!repairSubtaskIds || (hasOwn(value, "repairSubtaskIds") && value.status !== "dispatch" && value.status !== "accept")) {
    options?.reject?.("repairSubtaskIds 只用于 dispatch 或 accept，须填写互不重复的非空原 ID 数组。");
    return null;
  }
  if (hasOwn(value, "directCompletion") && (value.status !== "completed" || value.directCompletion !== true)) {
    options?.reject?.("directCompletion 仅可在宿主允许直接完成时与 completed 一起设为 true，否则请省略。");
    return null;
  }
  const estimatedRemainingRounds = normalizeEstimatedRemainingRounds(value.estimatedRemainingRounds);
  const subtaskMax = resolveLoopRuntimeDecisionSubtaskMax(options?.subtaskMax);
  const status = value.status;
  if (!isLoopPlusDecisionStatus(status)) {
    options?.reject?.(`status 缺失或无效，请选择当前快照适用的值：${LOOP_PLUS_DECISION_STATUSES.join("、")}。`);
    return null;
  }
  if (hasOwn(value, "progressPercent")) {
    const legacyProgress = normalizeLoopPlusProgressPercent(value.progressPercent);
    if (legacyProgress === undefined || (legacyProgress === 100 && status !== "completed")) {
      options?.reject?.("progressPercent 必须是 0 到 99.9 之间、精确到一位小数的数字；只有 completed 可为 100。");
      return null;
    }
  }
  const progressPercent = readLoopDecisionProgress(value, true);
  if (progressPercent === null
    || (options?.requireProgressEstimate === true && !hasOwn(value, "progressEstimate"))
    || (options?.requireProgressPercent === true && status === "accept" && progressPercent === undefined)) {
    options?.reject?.("每个主任务决策都必须填写有效的 progressEstimate，包含 delivered、implementation、verification 和 rework 四项非负整数工作量，且总量大于零。");
    return null;
  }
  const nextStepPlan = hasOwn(value, "nextStepPlan") ? normalizeLoopPlusNextStepPlan(value.nextStepPlan) : undefined;
  if (hasOwn(value, "nextStepPlan") && (
    !nextStepPlan || status === "clarify" || status === "blocked" || status === "completed"
  )) {
    options?.reject?.("nextStepPlan 只能用于有效的继续型决策，且不能与 clarify、blocked 或 completed 同时返回。");
    return null;
  }
  const statusDecision = LOOP_PLUS_DECISION_NORMALIZERS[status](value, estimatedRemainingRounds, subtaskMax, options);
  if (!statusDecision) return null;
  const decision: LoopPlusDecision = {
    ...statusDecision,
    ...(hasOwn(value, "progressEstimate") ? { progressEstimate: value.progressEstimate as LoopProgressEstimate } : {}),
    ...(progressPercent !== undefined ? { progressPercent } : {}),
  };
  if (options?.allowParallelReview && options.frozenReviewEventIds?.length
    && (status === "completed" || status === "accept" && !decision.reviews?.every(review => review.acceptance === "cancelled"))) {
    options.reject?.("本批须先提交 parallel_review 和原序冻结事件 ID。只有整批明确撤销时才能直接提交 accept。");
    return null;
  }
  if (repairSubtaskIds.length + (decision.subtasks?.length ?? 0) > subtaskMax) {
    options?.reject?.(`repairSubtaskIds 与 subtasks 合计超过单次派发上限 ${subtaskMax}。`);
    return null;
  }
  const reportEventIds = readOptionalReportEventIds(value);
  if (reportEventIds === null) {
    options?.reject?.("reportEventIds 须为数组，元素是按当前提示排列且不重复的非空事件 ID；没有待确认报告时可省略或返回空数组。");
    return null;
  }
  const normalized: LoopPlusDecision = {
    ...decision,
    ...(repairSubtaskIds.length ? { repairSubtaskIds } : {}),
    ...(nextStepPlan ? { nextStepPlan } : {}),
    ...(reportEventIds !== undefined ? { reportEventIds } : {}),
  };
  const repairIssue = loopPlusWaitingRepairDispatchIssue(normalized, options?.waitingRepairs,
    options?.frozenReviewSubtasks ?? [], Boolean(options?.frozenReviewEventIds?.length));
  if (repairIssue) {
    options?.reject?.(repairIssue);
    return null;
  }
  return normalized;
}

/** helper 使用本轮快照，宿主在派发前用最新名额与等待队列复核同一选择。 */
export function loopPlusWaitingRepairDispatchIssue(
  decision: LoopPlusDecision, waiting: LoopPlusWaitingRepairs | undefined,
  reviewSubtasks: readonly { eventId: string; subtaskId: string }[], hasFrozenReview: boolean,
): string | undefined {
  const selected = decision.repairSubtaskIds ?? [];
  for (const control of decision.controls ?? []) {
    if (!selected.includes(control.id) && waiting?.ids.includes(control.id) && (control.action !== "close" || !control.reason?.trim())) {
      return "等待返修的 controls 仅支持 close 并填写非空 reason。";
    }
  }
  if (selected.some(id => !waiting?.ids.includes(id))) return "repairSubtaskIds 只能选择本轮仍处于等待返修的原 ID。";
  if (!waiting || (decision.status !== "dispatch" && decision.status !== "accept")) return;
  const authored = decision.subtasks?.map(task => task.id) ?? [];
  // 旧决策可以在 subtasks 中提供等待返修的完整任务对象。
  const repairs = new Set([...selected, ...waiting.ids.filter(id => authored.includes(id))]);
  if (!repairs.size) return;
  if (decision.status === "dispatch" && hasFrozenReview) return "验收前的 dispatch 窗口只接收独立新任务。请在 accept 或后续 dispatch 中选择 repairSubtaskIds。";
  if (selected.some(id => authored.includes(id)) || decision.controls?.some(item => repairs.has(item.id))
    || decision.reviews?.some(review => review.subtaskIds?.some(id => repairs.has(id)))
    || reviewSubtasks.some(item => repairs.has(item.subtaskId))) {
    return "repairSubtaskIds 须单独选择此前等待返修的 ID。请核对重复派发、控制及本批验收任务。";
  }
  const failedEvents = new Set(decision.reviews?.filter(row => row.acceptance === "failed").map(row => row.reviewEventId));
  const automatic = reviewSubtasks.filter(item => failedEvents.has(item.eventId)).map(item => item.subtaskId);
  if (new Set([...authored, ...selected, ...automatic]).size > waiting.availableSlots) {
    return `repairSubtaskIds 与本轮新任务、本批自动返修共用 ${waiting.availableSlots} 个可用名额。请减少本轮派发数。`;
  }
  return undefined;
}

function normalizeDispatchDecision(
  raw: Record<string, unknown>,
  estimatedRemainingRounds: number | undefined,
  subtaskMax: number,
  options?: LoopPlusDecisionValidationOptions,
): LoopPlusDecision | null {
  if (hasReviewEventConfirmation(raw)) {
    options?.reject?.("dispatch 不确认验收事件；需确认当前验收批次时请用 accept。");
    return null;
  }
  const subtasks = readSubtasks(raw, subtaskMax, "dispatch", options?.reject, options?.requireProgressWeightPercent === true);
  if (!subtasks) return null;
  const controls = readControls(raw, subtaskMax);
  if (!controls || controlsOverlapSubtasks(controls, subtasks)) {
    options?.reject?.("dispatch.controls 格式或任务 ID 冲突；请核对操作字段，避免对同一 ID 同时派发和控制。");
    return null;
  }
  return withEstimatedRemainingRounds({
    status: "dispatch",
    ...(subtasks.length ? { subtasks } : {}),
    ...(controls.length > 0 ? { controls } : {}),
  }, estimatedRemainingRounds);
}

function normalizeAcceptDecision(
  raw: Record<string, unknown>,
  estimatedRemainingRounds: number | undefined,
  subtaskMax: number,
  options?: LoopPlusDecisionValidationOptions,
): LoopPlusDecision | null {
  const reviewEvents = readReviewConfirmation(raw, true);
  if (!reviewEvents) {
    options?.reject?.("accept 必须使用 reviewEventId 或 reviewEventIds 确认当前批次，不能同时填写两者或重复事件。");
    return null;
  }
  const subtasks = readSubtasks(raw, subtaskMax, "accept", options?.reject, options?.requireProgressWeightPercent === true);
  if (!subtasks) return null;
  const controls = readControls(raw, subtaskMax);
  if (!controls || controlsOverlapSubtasks(controls, subtasks)) {
    options?.reject?.("accept.controls 格式或任务 ID 冲突；请核对操作字段，避免对同一 ID 同时派发和控制。");
    return null;
  }
  const eventIds = reviewEvents.reviewEventIds ?? (
    reviewEvents.reviewEventId ? [reviewEvents.reviewEventId] : []
  );
  const requireAcceptanceFeedback = options?.requireAcceptanceFeedback === true;
  const independentSubtaskIds = readAcceptSubtaskIds(raw, "independentSubtaskIds");
  if (!independentSubtaskIds) {
    options?.reject?.("accept.independentSubtaskIds 必须是由非空字符串组成且没有重复 ID 的数组。");
    return null;
  }
  const reviews = readAcceptReviews(
    raw,
    eventIds,
    subtasks,
    independentSubtaskIds,
    requireAcceptanceFeedback,
    options?.acceptancePolicyVersion ?? 1,
    options?.rejectReviewField,
    options?.frozenReviewEventIds,
  );
  if (!reviews) {
    return null;
  }
  const frozenSubtaskByEventId = new Map(
    (options?.frozenReviewSubtasks ?? []).map(({ eventId, subtaskId }) => [eventId, subtaskId]),
  );
  const failedSubtaskIds = new Set(reviews
    .filter((review) => review.acceptance === "failed")
    .map((review) => frozenSubtaskByEventId.get(review.reviewEventId))
    .filter((subtaskId): subtaskId is string => Boolean(subtaskId)));
  if (controls.some((control) => failedSubtaskIds.has(control.id))) {
    options?.reject?.("accept.controls 与失败验收项的自动返工冲突；不要同时控制同一子任务 ID。请保留自动返工，或将已撤销需求标记为 cancelled。");
    return null;
  }
  if (!readEventEvidence(raw, reviews, options)) return null;
  const singleReview = reviews.length === 1 && reviews[0].acceptance !== "cancelled";
  const acceptance = singleReview && hasOwn(raw, "acceptance")
    ? normalizeAcceptance(raw.acceptance, requireAcceptanceFeedback, options?.acceptancePolicyVersion ?? 1)
    : undefined;
  if ((hasOwn(raw, "acceptance") && (!acceptance || reviews.length > 1))
    || (reviews.length > 1 && hasOwn(raw, "acceptancePlanResults"))) {
    options?.reject?.("accept 的基础检查与附加结果应分别填写在本次对应的 reviews 行。");
    return null;
  }
  return withEstimatedRemainingRounds({
    status: "accept",
    ...reviewEvents,
    reviews,
    ...(subtasks.length > 0 ? { subtasks } : {}),
    ...(independentSubtaskIds.length > 0 ? { independentSubtaskIds } : {}),
    ...(controls.length > 0 ? { controls } : {}),
    ...(acceptance ? { acceptance } : {}),
    ...(singleReview && raw.acceptancePlanResults && reviews[0].acceptancePlanResults ? { acceptancePlanResults: reviews[0].acceptancePlanResults } : {}),
  }, estimatedRemainingRounds);
}

function normalizeParallelReviewDecision(
  raw: Record<string, unknown>,
  estimatedRemainingRounds: number | undefined,
  _subtaskMax: number,
  options?: LoopPlusDecisionValidationOptions,
): LoopPlusDecision | null {
  if (!options?.allowParallelReview) {
    options?.reject?.("当前没有可用的并行验收能力；请改用 accept 并由主任务验收。");
    return null;
  }
  const frozenIds = options.frozenReviewEventIds ?? [];
  const confirmation = readReviewConfirmation(raw, true);
  const eventIds = confirmation?.reviewEventIds ?? (confirmation?.reviewEventId ? [confirmation.reviewEventId] : []);
  if (!confirmation || frozenIds.length < 1 || frozenIds.length > CLONE_REVIEW_EVENT_MAX || eventIds.length !== frozenIds.length
    || !eventIds.every((eventId, index) => eventId === frozenIds[index])) {
    options?.reject?.(`parallel_review 必须逐项回填本轮 1 到 ${CLONE_REVIEW_EVENT_MAX} 个冻结事件 ID，顺序和值都须一致。`);
    return null;
  }
  const allowed = new Set(["status", "reviewEventId", "reviewEventIds", "estimatedRemainingRounds", "progressEstimate", "progressPercent"]);
  const extras = Object.keys(raw).filter(key => !allowed.has(key));
  if (extras.length) {
    options?.reject?.(`parallel_review 不接受 ${extras.join("、")}；本次决策只选择冻结事件，不提前作验收或派发。`);
    return null;
  }
  return withEstimatedRemainingRounds({ status: "parallel_review", ...confirmation }, estimatedRemainingRounds);
}

/** Apply the ordinary per-event acceptance contract without granting a reviewer scheduling actions. */
export function readLoopPlusPersonalReview(value: unknown, eventId: string, policyVersion: LoopPlusAcceptancePolicyVersion,
  planKeys: readonly string[], priorAcceptanceFailures = 0): LoopPlusAcceptReview | undefined {
  if (!isRecord(value) || (value.acceptance !== "passed" && value.acceptance !== "failed")
    || value.reviewEventId !== eventId || value.subtaskIds !== undefined
    || (value.acceptancePlanResults !== undefined || planKeys.length > 0)
      && (!Array.isArray(value.acceptancePlanResults) || value.acceptancePlanResults.length !== planKeys.length)) return;
  const raw = { reviews: [value] };
  const reviews = readAcceptReviews(raw, [eventId], [], [], true, policyVersion);
  if (!reviews || !readEventEvidence(raw, reviews, { requireAcceptanceFeedback: true, acceptancePolicyVersion: policyVersion,
    acceptancePlanKeys: planKeys, frozenReviewOutcomes: [{ eventId, outcome: "completed" }] })) return;
  const [report] = reviews;
  if (report.acceptance !== value.acceptance || report.acceptance === "failed" && requiresLoopPlusRepairAnalysis(priorAcceptanceFailures)
    && !report.repairAnalysis) return;
  return report;
}

function readEventEvidence(
  raw: Record<string, unknown>, reviews: LoopPlusAcceptReview[], options?: LoopPlusDecisionValidationOptions,
): boolean {
  const strict = options?.requireAcceptanceFeedback === true;
  if (options?.frozenReviewOutcomes && (options.frozenReviewOutcomes.length !== reviews.length
    || options.frozenReviewOutcomes.some((item, index) => item.eventId !== reviews[index]?.reviewEventId
      || !["completed", "failed", "stopped", "unconfirmed"].includes(item.outcome)))) {
    options?.reject?.("宿主冻结验收结果必须与 reviews 逐项同序且 outcome 有效。");
    return false;
  }
  for (const [index, review] of reviews.entries()) {
    if (review.acceptance === "cancelled") continue;
    const row = Array.isArray(raw.reviews) ? raw.reviews[index] : undefined;
    if (!isRecord(row)) return false;
    const singleLegacy = reviews.length === 1 && !hasOwn(row, "checks") && !hasOwn(row, "acceptancePlanResults");
    const rawChecks = singleLegacy && isRecord(raw.acceptance) ? raw.acceptance.checks : row.checks;
    const rawPlan = singleLegacy ? raw.acceptancePlanResults : row.acceptancePlanResults;
    const policyVersion = options?.acceptancePolicyVersion ?? 1;
    const checks = normalizeAcceptanceChecks(rawChecks, strict, policyVersion);
    const plan = readAcceptancePlanResults(rawPlan, strict, options?.acceptancePlanKeys, policyVersion);
    if ((strict || rawChecks !== undefined || usesLoopPlusAcceptanceCriteria(policyVersion))
      && (!checks || !hasDefaultAcceptanceChecks({ passed: true, checks }, policyVersion))) {
      options?.reject?.(`reviews[${index}].checks 必须单独提供冻结版本默认检查（${getLoopPlusDefaultAcceptanceCheckNames(policyVersion).join(", ")}），${policyVersion >= 3 ? "每条细则填写 passed 和证据 detail" : "每项写本子任务的 passed 和证据 detail"}。`);
      return false;
    }
    if (!matchesAcceptancePlanKeys(plan, options?.acceptancePlanKeys)) {
      options?.reject?.(`reviews[${index}].acceptancePlanResults 必须按 key 覆盖每个已选项：${options?.acceptancePlanKeys?.join(", ")}，填写本子任务的证据或限制。`);
      return false;
    }
    const allHighCriteriaPassed = !(checks?.some(check => !check.passed) || plan?.some(check => !check.passed));
    const evidence = classifyLoopPlusFailedExecutionAcceptance({
      stage: "decision_evidence",
      policyVersion,
      outcome: options?.frozenReviewOutcomes?.[index]?.outcome,
      declaredAcceptance: review.acceptance,
      checksAllPassed: allHighCriteriaPassed,
      repairGuidance: review.repairGuidance,
    });
    if (evidence.effect !== "record") return false;
    if (usesLoopPlusAcceptanceCriteria(policyVersion)) {
      if (evidence.acceptance !== "passed" && evidence.acceptance !== "failed") return false;
      review.acceptance = evidence.acceptance;
      if (evidence.dropRepairGuidance) {
        delete review.repairGuidance;
      } else if (!review.repairGuidance) {
        options?.rejectReviewField?.(
          "失败时请归纳本子任务如何修改、如何复验。",
          reviewRowFieldDiagnostic(index, reviews.map((item) => item.reviewEventId), options?.frozenReviewEventIds,
            "FailedRepairMissing", "repairGuidance"),
        );
        return false;
      }
      if (review.acceptance === "failed" && (review.subtaskIds?.length ?? 0) > 0) {
        options?.reject?.(`reviews[${index}] 的失败验收由宿主自动返工，不能关联新子任务。`);
        return false;
      }
    } else if (review.acceptance === "passed" && !allHighCriteriaPassed) {
      options?.reject?.(`reviews[${index}] 存在未通过的审查项，不能判为 passed。`);
      return false;
    }
    const priorFailures = options?.frozenReviewHistory
      ?.find(item => item.eventId === review.reviewEventId)?.priorAcceptanceFailures ?? 0;
    if (review.acceptance === "failed" && requiresLoopPlusRepairAnalysis(priorFailures) && !review.repairAnalysis) {
      options?.rejectReviewField?.(
        "同一子任务此前已有至少一次正式验收失败；须结合历次审查和实际产物填写 repairAnalysis，并给出可执行修复与复验。",
        reviewRowFieldDiagnostic(index, reviews.map((item) => item.reviewEventId), options?.frozenReviewEventIds,
          "FailedRepairMissing", "repairGuidance"),
      );
      return false;
    }
    const needsSplit = review.acceptance === "failed" && requiresLoopPlusRepairSplit(priorFailures);
    if (needsSplit !== Boolean(review.repairParts)) {
      options?.rejectReviewField?.(needsSplit ? LOOP_PLUS_REPAIR_SPLIT_INSTRUCTION : "只有第五次及以后的正式验收失败可填写 repairParts。",
        reviewRowFieldDiagnostic(index, reviews.map(item => item.reviewEventId), options?.frozenReviewEventIds,
          "InvalidReviewItem", "repairParts"));
      return false;
    }
    if (review.acceptance === "failed" && review.repairAnalysis) {
      const detailedGuidance = formatLoopPlusRepairGuidance(review);
      if (detailedGuidance) review.repairGuidance = detailedGuidance;
    }
    if (checks) review.checks = checks;
    if (plan) review.acceptancePlanResults = plan;
  }
  return true;
}

function normalizeWaitDecision(
  raw: Record<string, unknown>,
  estimatedRemainingRounds: number | undefined,
  subtaskMax: number,
): LoopPlusDecision | null {
  if (hasReviewEventConfirmation(raw) || hasOwn(raw, "controls")) {
    return null;
  }
  const subtasks = readSubtasks(raw, subtaskMax);
  if (!subtasks || subtasks.length > 0) {
    return null;
  }
  return withEstimatedRemainingRounds({ status: "wait" }, estimatedRemainingRounds);
}

function normalizeSteerDecision(
  raw: Record<string, unknown>,
  estimatedRemainingRounds: number | undefined,
  subtaskMax: number,
): LoopPlusDecision | null {
  if (hasReviewEventConfirmation(raw)) {
    return null;
  }
  const subtasks = readSubtasks(raw, subtaskMax);
  if (!subtasks || subtasks.length > 0) {
    return null;
  }
  const controls = readControls(raw, subtaskMax);
  if (!controls || controls.length < 1) {
    return null;
  }
  return withEstimatedRemainingRounds({
    status: "steer",
    controls,
  }, estimatedRemainingRounds);
}


function normalizeClarifyDecision(
  raw: Record<string, unknown>,
  estimatedRemainingRounds: number | undefined,
  subtaskMax: number,
): LoopPlusDecision | null {
  if (hasReviewEventConfirmation(raw) || hasOwn(raw, "controls")) {
    return null;
  }
  const subtasks = readSubtasks(raw, subtaskMax);
  if (!subtasks || subtasks.length > 0) {
    return null;
  }
  const clarification = parseOrchestratorClarification(raw, `loop-plus-clarify-${Date.now()}`);
  if (!clarification) {
    return null;
  }
  const finalSummary = readOptionalText(raw.finalSummary);
  return withEstimatedRemainingRounds({
    status: "clarify",
    clarification,
    ...(finalSummary ? { finalSummary } : {}),
  }, estimatedRemainingRounds);
}

function normalizeBlockedDecision(
  raw: Record<string, unknown>,
  estimatedRemainingRounds: number | undefined,
  subtaskMax: number,
): LoopPlusDecision | null {
  if (hasReviewEventConfirmation(raw) || hasOwn(raw, "controls")) {
    return null;
  }
  const subtasks = readSubtasks(raw, subtaskMax);
  if (!subtasks || subtasks.length > 0) {
    return null;
  }
  return withEstimatedRemainingRounds({
    status: "blocked",
    ...readLoopBlockedDecisionFields(raw, "event_driven"),
  }, estimatedRemainingRounds);
}

function normalizeCompletedDecision(
  raw: Record<string, unknown>,
  estimatedRemainingRounds: number | undefined,
  subtaskMax: number,
  options?: LoopPlusDecisionValidationOptions,
): LoopPlusDecision | null {
  if (hasOwn(raw, "controls") || hasOwn(raw, "reviews")) {
    options?.reject?.("completed 不能携带 controls 或 reviews；有失败或后续工作时应使用 accept 并继续派发。");
    return null;
  }
  const reviewEvents = readReviewConfirmation(raw, false);
  if (!reviewEvents) {
    return null;
  }
  if ((reviewEvents.reviewEventIds?.length ?? 0) > 1) {
    options?.reject?.("冻结子任务须用 accept 逐项验收并生成个人审查报告，再 completed。");
    return null;
  }
  const subtasks = readSubtasks(raw, subtaskMax);
  if (!subtasks || subtasks.length > 0) {
    options?.reject?.("completed 不能包含待派发子任务；请先通过 accept 或 dispatch 派发未完成工作。");
    return null;
  }
  const answerConclusion = readOptionalText(raw.answerConclusion);
  const finalSummary = readOptionalText(raw.finalSummary);
  if (raw.directCompletion === true) {
    if (
      options?.allowDirectCompletion !== true
      || !answerConclusion
      || !finalSummary
      || hasOwn(raw, "reviewEventId")
      || hasOwn(raw, "reviewEventIds")
      || hasOwn(raw, "subtasks")
      || hasOwn(raw, "acceptance")
      || hasOwn(raw, "requirementCoverage")
      || hasOwn(raw, "acceptancePlanResults")
      || (options.acceptancePlanKeys?.length ?? 0) > 0
    ) {
      options?.reject?.("directCompletion 未获当前宿主授权或混入了验收字段；请按当前开放工作和完成门禁返回正常决策。");
      return null;
    }
    return withEstimatedRemainingRounds({
      status: "completed",
      directCompletion: true,
      answerConclusion,
      finalSummary,
    }, estimatedRemainingRounds);
  }
  if (!answerConclusion || !finalSummary) {
    options?.reject?.("completed 需要非空的 answerConclusion 和 finalSummary，说明实际交付和验证结果。");
    return null;
  }
  // A reply confirming the final event is still an acceptance decision for that delivery.
  const confirmingDelivery = hasReviewEventConfirmation(raw) || Boolean(options?.frozenReviewEventIds?.length);
  const requireAcceptanceFeedback = options?.requireAcceptanceFeedback === true;
  const policyVersion = options?.acceptancePolicyVersion ?? 1;
  const acceptance = normalizeAcceptance(raw.acceptance, requireAcceptanceFeedback, policyVersion);
  const requirementCoverage = normalizeAcceptanceChecks(raw.requirementCoverage);
  const acceptancePlanResults = readAcceptancePlanResults(
    raw.acceptancePlanResults, requireAcceptanceFeedback, options?.acceptancePlanKeys, policyVersion,
  );
  if (confirmingDelivery || raw.acceptance !== undefined) {
    if (!acceptance?.passed || !acceptance.checks.length || acceptance.checks.some(check => !check.passed)
      || (requireAcceptanceFeedback && !hasDefaultAcceptanceChecks(acceptance, policyVersion))) {
      options?.reject?.("确认交付或提供 acceptance 时，须提交完整通过的验收证据。");
      return null;
    }
  }
  if ((confirmingDelivery || raw.requirementCoverage !== undefined)
    && (!requirementCoverage?.length || requirementCoverage.some(item => !item.passed))) {
    options?.reject?.("确认交付或提供 requirementCoverage 时，须列出通过的需求覆盖结果。");
    return null;
  }
  if (confirmingDelivery || raw.acceptancePlanResults !== undefined) {
    const invalidResults = raw.acceptancePlanResults !== undefined && !acceptancePlanResults
      && !(Array.isArray(raw.acceptancePlanResults) && (raw.acceptancePlanResults.length === 0
        || (!usesLoopPlusAcceptanceCriteria(policyVersion) && options?.acceptancePlanKeys?.length === 0)));
    if (invalidResults || !matchesAcceptancePlanKeys(acceptancePlanResults, options?.acceptancePlanKeys)
      || acceptancePlanResults?.some(result => !result.passed)) {
      options?.reject?.("确认交付或提供附加验收结果时，须包含全部已选专项的通过证据；附加验收失败时请用 accept 保留真实失败并派发修复。");
      return null;
    }
  }
  return withEstimatedRemainingRounds({
    status: "completed",
    ...reviewEvents,
    answerConclusion,
    finalSummary,
    ...(acceptance ? { acceptance } : {}),
    ...(requirementCoverage ? { requirementCoverage } : {}),
    ...(acceptancePlanResults ? { acceptancePlanResults } : {}),
  }, estimatedRemainingRounds);
}

function hasDefaultAcceptanceChecks(acceptance: LoopAcceptance, policyVersion: LoopPlusAcceptancePolicyVersion): boolean {
  const names = new Set(acceptance.checks.map((check) => check.name));
  const expected = getLoopPlusDefaultAcceptanceCheckNames(policyVersion);
  return acceptance.checks.length === expected.length && expected.every((name) => names.has(name));
}

/** V3 derives group summaries from the actual criterion evidence supplied by the reviewer. */
function readReviewGroupEvidence(
  item: Record<string, unknown>, explanation: unknown, requireReason: boolean,
  policyVersion: LoopPlusAcceptancePolicyVersion, definitions: readonly LoopPlusAcceptanceCriterionDefinition[],
) {
  const criteria = usesLoopPlusAcceptanceCriteria(policyVersion)
    ? normalizeLoopPlusAcceptanceCriterionResults(item.criteria, definitions) : undefined;
  if (usesLoopPlusAcceptanceCriteria(policyVersion) && !criteria) return null;
  if (typeof item.passed !== "boolean" && !(policyVersion >= 3 && item.passed === undefined)) return null;
  const detail = readOptionalText(explanation) ?? (policyVersion >= 3 && criteria
    ? [...new Set(criteria.map(criterion => criterion.detail))].join("；") : undefined);
  if (requireReason && !detail) return null;
  return { passed: criteria ? deriveLoopPlusAcceptanceItemPassed(criteria) : item.passed === true, detail, criteria };
}

function readAcceptancePlanResults(
  value: unknown,
  requireReason: boolean,
  expectedKeys?: readonly string[],
  policyVersion: LoopPlusAcceptancePolicyVersion = 1,
): LoopPlusAcceptancePlanResult[] | null {
  if (!Array.isArray(value) || value.length === 0) {
    return null;
  }
  const results: LoopPlusAcceptancePlanResult[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const key = isRecord(item) ? readOptionalText(item.key) : undefined;
    if (expectedKeys && (!key || !expectedKeys.includes(key))) {
      if (usesLoopPlusAcceptanceCriteria(policyVersion)) return null;
      continue;
    }
    if (!key || !isRecord(item) || seen.has(key)) {
      return null;
    }
    const evidence = readReviewGroupEvidence(item, item.reason, requireReason, policyVersion,
      getLoopPlusAdditionalAcceptanceCriteria(key, policyVersion));
    if (!evidence) return null;
    const { passed, detail: reason, criteria } = evidence;
    seen.add(key);
    results.push({
      key,
      passed,
      ...(reason ? { reason } : {}),
      ...(criteria ? { criteria } : {}),
    });
  }
  return results.length > 0 ? results : null;
}

function matchesAcceptancePlanKeys(
  results: readonly LoopPlusAcceptancePlanResult[] | null,
  expectedKeys?: readonly string[],
): boolean {
  if (!expectedKeys) {
    return true;
  }
  if (expectedKeys.length === 0) {
    return !results || results.length === 0;
  }
  return Boolean(results)
    && results?.length === expectedKeys.length
    && expectedKeys.every((key) => results?.some((result) => result.key === key));
}

function withEstimatedRemainingRounds(
  decision: LoopPlusDecision,
  estimatedRemainingRounds: number | undefined,
): LoopPlusDecision {
  if (estimatedRemainingRounds === undefined) {
    return decision;
  }
  return {
    ...decision,
    estimatedRemainingRounds,
  };
}

function readControls(
  raw: Record<string, unknown>,
  subtaskMax: number,
): LoopPlusControlDecision[] | null {
  if (!hasOwn(raw, "controls")) {
    return [];
  }
  if (!Array.isArray(raw.controls) || raw.controls.length > subtaskMax) {
    return null;
  }
  const controls: LoopPlusControlDecision[] = [];
  const seenIds = new Set<string>();
  for (const item of raw.controls) {
    const control = normalizeControl(item);
    if (!control || seenIds.has(control.id)) {
      return null;
    }
    seenIds.add(control.id);
    controls.push(control);
  }
  return controls;
}

function normalizeControl(value: unknown): LoopPlusControlDecision | null {
  if (!isRecord(value) || (value.action !== "close" && value.action !== "reprompt")) {
    return null;
  }
  const id = readOptionalText(value.id);
  if (!id) {
    return null;
  }
  const title = readOptionalText(value.title);
  // Controls use an explicit empty string to clear an inherited group.
  const conflictGroup = value.conflictGroup === "" ? "" : readOptionalText(value.conflictGroup);
  const writeFiles = normalizeLoopWriteFiles(value.writeFiles);
  const classification = readLoopPlusWorkClassification(value);
  if (classification === null || (hasOwn(value, "requiresAcceptance") && typeof value.requiresAcceptance !== "boolean")) {
    return null;
  }
  const requiresAcceptance = value.requiresAcceptance as boolean | undefined;
  const dependsOn = readLoopPlusDependsOn(value.dependsOn, id);
  if (!dependsOn) {
    return null;
  }
  if (value.action === "close") {
    const reason = readOptionalText(value.reason);
    if (hasOwn(value, "reason") && !reason) return null;
    return {
      id,
      action: "close",
      ...(reason ? { reason } : {}),
      ...(title ? { title } : {}),
      ...(conflictGroup !== undefined ? { conflictGroup } : {}),
      ...(hasOwn(value, "writeFiles") ? { writeFiles } : {}),
      ...classification,
      ...(hasOwn(value, "codingDelivery") ? { codingDelivery: value.codingDelivery as boolean } : {}),
      ...(requiresAcceptance !== undefined ? { requiresAcceptance } : {}),
      ...(Object.prototype.hasOwnProperty.call(value, "dependsOn") ? { dependsOn } : {}),
    };
  }
  const prompt = readOptionalText(value.prompt);
  if (!title || !prompt) {
    return null;
  }
  return {
    id,
    action: "reprompt",
    prompt,
    title,
    ...(value.dependsOn !== undefined ? { dependsOn } : {}),
    ...(conflictGroup !== undefined ? { conflictGroup } : {}),
    ...(hasOwn(value, "writeFiles") ? { writeFiles } : {}),
    ...classification,
    ...(hasOwn(value, "codingDelivery") ? { codingDelivery: value.codingDelivery as boolean } : {}),
    ...(requiresAcceptance !== undefined ? { requiresAcceptance } : {}),
    ...(Object.prototype.hasOwnProperty.call(value, "dependsOn") ? { dependsOn } : {}),
  };
}

function controlsOverlapSubtasks(
  controls: readonly LoopPlusControlDecision[],
  subtasks: readonly LoopSubtaskDecision[],
): boolean {
  const ids = new Set(subtasks.map((subtask) => subtask.id).filter((id): id is string => Boolean(id)));
  return controls.some((control) => ids.has(control.id));
}

function readSubtasks(
  raw: Record<string, unknown>,
  subtaskMax: number,
  status?: LoopPlusDecisionValidationDiagnostic["status"],
  reject?: LoopPlusDecisionValidationOptions["reject"],
  requireProgressWeightPercent = false,
): LoopSubtaskDecision[] | null {
  const listField: SubtaskListField = !hasOwn(raw, "subtasks") && hasOwn(raw, "subtask") ? "subtask" : "subtasks";
  const rejectList = (code: LoopPlusDecisionValidationDiagnostic["code"], hint: string, field?: SubtaskField, index?: number) => {
    if (status && reject) {
      const location = `${status}.${listField}${index === undefined ? "" : `[${index}]`}${field ? `.${field}` : ""}`;
      reject(`${location}（${code}）：${hint}`, { code, status, field: field ?? listField, ...(index === undefined ? {} : { index }) });
    }
    return null;
  };
  let items: unknown[] = [];
  if (hasOwn(raw, "subtasks")) {
    if (!Array.isArray(raw.subtasks)) {
      return rejectList("InvalidSubtaskList", SUBTASK_VALIDATION_HINTS.InvalidSubtaskList);
    }
    items = raw.subtasks;
  } else if (listField === "subtask") {
    if (!isRecord(raw.subtask)) {
      return rejectList("InvalidSubtaskList", "请使用单个子任务对象，或改用 subtasks 数组。");
    }
    items = [raw.subtask];
  }
  if (items.length > subtaskMax) {
    return rejectList("InvalidSubtaskCount", `请将子任务数量限制在 ${subtaskMax} 项以内。`);
  }
  if (status === "dispatch" && items.length === 0 && !(Array.isArray(raw.repairSubtaskIds) && raw.repairSubtaskIds.length)) {
    return rejectList("InvalidSubtaskCount", `请返回 1 至 ${subtaskMax} 个子任务；新任务写入 subtasks，controls 只放针对运行中或排队任务的 close 或 reprompt；无开放验收批次且只需控制任务时请用 steer。`);
  }
  const subtasks: LoopSubtaskDecision[] = [];
  const seenIds = new Set<string>();
  for (const [index, item] of items.entries()) {
    const rejectItem: RejectSubtask = (code, field) => rejectList(
      code, SUBTASK_VALIDATION_HINTS[code], field, listField === "subtasks" ? index : undefined,
    );
    const subtask = normalizeSubtask(item, rejectItem, requireProgressWeightPercent);
    if (!subtask?.id) return null;
    if (seenIds.has(subtask.id)) return rejectItem("DuplicateSubtaskId", "id");
    seenIds.add(subtask.id);
    subtasks.push(subtask);
  }
  return subtasks;
}

function normalizeSubtask(
  value: unknown,
  reject: RejectSubtask,
  requireProgressWeightPercent: boolean,
): LoopSubtaskDecision | null {
  if (!isRecord(value)) {
    return reject("InvalidSubtaskItem");
  }
  const title = readOptionalText(value.title);
  if (!title) return reject("MissingSubtaskTitle", "title");
  const prompt = readOptionalText(value.prompt);
  if (!prompt) return reject("MissingSubtaskPrompt", "prompt");
  const id = readOptionalText(value.id) ?? buildLoopPlusSubtaskId(title);
  const progressWeightPercent = normalizeLoopSubtaskProgressWeightPercent(value.progressWeightPercent);
  if (hasOwn(value, "progressWeightPercent") && progressWeightPercent === undefined) {
    return reject("InvalidSubtaskProgressWeight", "progressWeightPercent");
  }
  if (requireProgressWeightPercent && progressWeightPercent === undefined) {
    return reject("MissingSubtaskProgressWeight", "progressWeightPercent");
  }
  const conflictGroup = readOptionalText(value.conflictGroup);
  const writeFiles = normalizeLoopWriteFiles(value.writeFiles);
  const skillIds = normalizeSkillIds(value.skillIds);
  const continueFromSubtaskId = readLoopContinuationSource(value.continueFromSubtaskId);
  if (continueFromSubtaskId === null) {
    return reject("InvalidSubtaskContinuation", "continueFromSubtaskId");
  }
  const classification = readLoopPlusWorkClassification(value, reject);
  if (classification === null) return null;
  if (hasOwn(value, "requiresAcceptance") && typeof value.requiresAcceptance !== "boolean") {
    return reject("InvalidRequiresAcceptance", "requiresAcceptance");
  }
  const requiresAcceptance = value.requiresAcceptance as boolean | undefined;
  const dependsOn = readLoopPlusDependsOn(value.dependsOn, id);
  if (!dependsOn) {
    return reject("InvalidSubtaskDependencies", "dependsOn");
  }
  return {
    id,
    title,
    prompt,
    ...(progressWeightPercent !== undefined ? { progressWeightPercent } : {}),
    ...(value.dependsOn !== undefined ? { dependsOn } : {}),
    ...(conflictGroup ? { conflictGroup } : {}),
    ...(writeFiles.length > 0 ? { writeFiles } : {}),
    ...classification,
    ...(requiresAcceptance !== undefined ? { requiresAcceptance } : {}),
    ...(Object.prototype.hasOwnProperty.call(value, "dependsOn") ? { dependsOn } : {}),
    ...(continueFromSubtaskId ? { continueFromSubtaskId } : {}),
    ...(skillIds.length > 0 ? { skillIds } : {}),
  };
}

function readOptionalReportEventIds(value: Record<string, unknown>): string[] | undefined | null {
  if (!hasOwn(value, "reportEventIds")) return undefined;
  if (!Array.isArray(value.reportEventIds)) return null;
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of value.reportEventIds) {
    const id = readOptionalText(item);
    if (!id || seen.has(id)) return null;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function readLoopPlusWorkClassification(
  value: Record<string, unknown>,
  reject?: RejectSubtask,
): { taskType?: LoopPlusTaskType; codingDelivery?: boolean } | null {
  const taskType = hasOwn(value, "taskType")
    ? readLoopPlusTaskTypeField(value.taskType)
    : undefined;
  if (taskType === null) {
    return reject?.("InvalidSubtaskType", "taskType") ?? null;
  }
  if (hasOwn(value, "codingDelivery") && typeof value.codingDelivery !== "boolean") {
    return reject?.("InvalidCodingDelivery", "codingDelivery") ?? null;
  }
  const codingDelivery = value.codingDelivery === true;
  const writeFiles = normalizeLoopWriteFiles(value.writeFiles);
  if (taskType === "general" && (writeFiles.length > 0 || hasOwn(value, "codingDelivery"))) {
    return reject?.("SubtaskClassificationConflict", writeFiles.length > 0 ? "writeFiles" : "codingDelivery") ?? null;
  }
  return {
    ...(taskType ? { taskType } : {}),
    ...(codingDelivery ? { codingDelivery } : {}),
  };
}

function normalizeSkillIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeAcceptance(
  value: unknown,
  requireReason = false,
  policyVersion: LoopPlusAcceptancePolicyVersion = 1,
): LoopAcceptance | null {
  if (!isRecord(value)) {
    return null;
  }
  const checks = normalizeAcceptanceChecks(value.checks, requireReason, policyVersion);
  if (!checks) {
    return null;
  }
  const summary = readOptionalText(value.summary);
  return {
    passed: usesLoopPlusAcceptanceCriteria(policyVersion)
      ? checks.every((check) => check.passed)
      : value.passed === true,
    ...(summary ? { summary } : {}),
    checks,
  };
}

function normalizeAcceptanceChecks(
  value: unknown,
  requireReason = false,
  policyVersion: LoopPlusAcceptancePolicyVersion = 1,
): LoopAcceptanceCheck[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const checks: LoopAcceptanceCheck[] = [];
  for (const item of value) {
    if (!isRecord(item)) {
      return null;
    }
    const name = readOptionalText(item.name);
    if (!name) {
      return null;
    }
    const evidence = readReviewGroupEvidence(item, item.detail, requireReason, policyVersion,
      getLoopPlusDefaultAcceptanceCriteria(name, policyVersion));
    if (!evidence) return null;
    const { passed, detail, criteria } = evidence;
    checks.push({
      name,
      passed,
      ...(detail ? { detail } : {}),
      ...(criteria ? { criteria } : {}),
    });
  }
  return checks;
}

function readRequiredReviewEventId(value: unknown): string | null {
  const reviewEventId = readOptionalText(value);
  return reviewEventId ?? null;
}

function hasReviewEventConfirmation(raw: Record<string, unknown>): boolean {
  return hasOwn(raw, "reviewEventId") || hasOwn(raw, "reviewEventIds");
}

function readReviewConfirmation(
  raw: Record<string, unknown>,
  required: boolean,
): Pick<LoopPlusDecision, "reviewEventId" | "reviewEventIds"> | null {
  const hasSingle = hasOwn(raw, "reviewEventId");
  const hasMany = hasOwn(raw, "reviewEventIds");
  if (hasSingle && hasMany) {
    return null;
  }
  if (hasMany) {
    const reviewEventIds = readReviewEventIds(raw.reviewEventIds);
    return reviewEventIds ? { reviewEventIds } : null;
  }
  if (!hasSingle) {
    return required ? null : {};
  }
  const reviewEventId = readRequiredReviewEventId(raw.reviewEventId);
  return reviewEventId ? { reviewEventId } : null;
}

function readAcceptReviews(
  raw: Record<string, unknown>,
  eventIds: readonly string[],
  subtasks: readonly LoopSubtaskDecision[],
  independentSubtaskIds: readonly string[],
  requireReason = false,
  policyVersion: LoopPlusAcceptancePolicyVersion = 1,
  reject?: (reason: string, diagnostic?: LoopPlusReviewFieldDiagnostic) => void,
  frozenEventIds?: readonly string[],
): LoopPlusAcceptReview[] | null {
  if (!hasOwn(raw, "reviews") || !Array.isArray(raw.reviews) || raw.reviews.length !== eventIds.length) {
    reject?.("accept.reviews 必须逐项覆盖确认的整个验收批次，数量和顺序与 reviewEventId/reviewEventIds 一致。");
    return null;
  }
  const reviews: LoopPlusAcceptReview[] = [];
  const linkedIds: string[] = [...independentSubtaskIds];
  const rejectReview = (
    index: number,
    field: LoopPlusReviewDiagnosticField,
    code: LoopPlusReviewFieldDiagnostic["code"],
    message: string,
    includeFieldInLocation: boolean,
  ) => {
    const diagnostic = reviewRowFieldDiagnostic(index, eventIds, frozenEventIds, code, field);
    const mapped = frozenEventIds === undefined
      || (index < frozenEventIds.length && eventIds[index] === frozenEventIds[index]);
    const indexedLocation = includeFieldInLocation ? `reviews[${index}].${field}` : `reviews[${index}]`;
    const location = mapped ? indexedLocation : "accept.reviews";
    reject?.(`${location} ${message}`, diagnostic);
  };
  for (let index = 0; index < raw.reviews.length; index += 1) {
    const item = raw.reviews[index];
    if (!isRecord(item)) {
      return null;
    }
    const reviewEventId = readOptionalText(item.reviewEventId);
    if (!reviewEventId || reviewEventId !== eventIds[index]) {
      rejectReview(index, "reviewEventId", "EventOrderMismatch", "必须与本次确认的同序验收事件一致，不能遗漏或调换顺序。", true);
      return null;
    }
    if (item.acceptance !== "passed" && item.acceptance !== "failed" && item.acceptance !== "cancelled") {
      rejectReview(index, "acceptance", "InvalidReviewItem", "只能是 passed、failed 或 cancelled。", true);
      return null;
    }
    const needsReason = requireReason || item.acceptance === "cancelled";
    const reason = readOptionalText(item.reason);
    if (needsReason && !reason) {
      rejectReview(index, "reason", "InvalidReviewItem", "必须提供非空验收依据。", true);
      return null;
    }
    const subtaskIds = readAcceptSubtaskIds(item);
    if (!subtaskIds) {
      rejectReview(index, "subtaskIds", "InvalidReviewItem", "必须是由非空字符串组成且没有重复 ID 的数组。", true);
      return null;
    }
    if (hasOwn(item, "noRepairReason")) {
      rejectReview(index, "noRepairReason", "InvalidReviewItem", "失败自动返工；需求已撤销请使用 cancelled 并写明理由。", true);
      return null;
    }
    if (item.acceptance === "failed" && subtaskIds.length > 0
      && !usesLoopPlusAcceptanceCriteria(policyVersion)) {
      rejectReview(index, "subtaskIds", "InvalidReviewItem", "失败项由宿主自动续接原会话返工，不要创建修复子任务。", true);
      return null;
    }
    const repairGuidance = readOptionalText(item.repairGuidance);
    const repairParts = readLoopPlusRepairParts(item.repairParts);
    if (item.repairParts !== undefined && (!repairParts || item.acceptance === "cancelled")) {
      rejectReview(index, "repairParts", "InvalidReviewItem", "repairParts 仅用于失败拆分，至少两项，各含不同的 title、不同的 prompt 和非空 verification。", true);
      return null;
    }
    const repairAnalysis = readRepairAnalysis(item.repairAnalysis);
    if (item.repairAnalysis !== undefined && !repairAnalysis) {
      rejectReview(index, "repairGuidance", "InvalidReviewItem", "repairAnalysis 必须分别填写需求差异、此前修复方向及根因、复验方法与预期结果。", true);
      return null;
    }
    const allowsDerivedPriorityVerdict = usesLoopPlusAcceptanceCriteria(policyVersion);
    if ((item.repairGuidance !== undefined && (!repairGuidance
      || item.acceptance === "cancelled"
      || item.acceptance !== "failed" && !allowsDerivedPriorityVerdict))
      || (item.acceptance === "failed" && !repairGuidance && !allowsDerivedPriorityVerdict)) {
      rejectReview(index, "repairGuidance", "FailedRepairMissing", "失败时请归纳本子任务如何修改、如何复验。", true);
      return null;
    }
    linkedIds.push(...subtaskIds);
    reviews.push({
      reviewEventId,
      acceptance: item.acceptance,
      ...(reason ? { reason } : {}),
      ...(repairGuidance ? { repairGuidance } : {}),
      ...(repairAnalysis ? { repairAnalysis } : {}),
      ...(repairParts ? { repairParts } : {}),
      ...(subtaskIds.length > 0 ? { subtaskIds } : {}),
    });
  }
  const subtaskIds = subtasks.map((subtask) => subtask.id).filter((id): id is string => Boolean(id));
  if (!sameIdSet(linkedIds, subtaskIds)) {
    const unlinked = subtaskIds.filter((id) => !linkedIds.includes(id));
    const unknown = linkedIds.filter((id) => !subtaskIds.includes(id));
    const duplicates = [...new Set(linkedIds.filter((id, index) => linkedIds.indexOf(id) !== index))];
    reject?.([
      "accept.subtasks 中的每个任务 ID 必须恰好归属一个 reviews[].subtaskIds 或 independentSubtaskIds，不能重复。",
      ...(unlinked.length ? [`有 ${unlinked.length} 项任务未关联。`] : []),
      ...(unknown.length ? [`有 ${unknown.length} 项关联指向 subtasks 中不存在的任务。`] : []),
      ...(duplicates.length ? [`有 ${duplicates.length} 项任务被重复关联。`] : []),
      "修复和相关后续任务关联真实验收事件；独立的剩余目标任务列入 independentSubtaskIds，不要为补齐关联而伪造失败或继承无关修复会话。",
    ].join(""));
    return null;
  }
  return reviews;
}

function reviewRowFieldDiagnostic(
  index: number,
  replyEventIds: readonly string[],
  frozenEventIds: readonly string[] | undefined,
  code: LoopPlusReviewFieldDiagnostic["code"],
  field: LoopPlusReviewDiagnosticField,
): LoopPlusReviewFieldDiagnostic | undefined {
  const bounds = frozenEventIds === undefined ? replyEventIds.length : frozenEventIds.length;
  const mapsToFrozenRow = frozenEventIds === undefined
    || (index < frozenEventIds.length && replyEventIds[index] === frozenEventIds[index]);
  if (!mapsToFrozenRow) {
    return batchReviewFieldDiagnostic(code, field);
  }
  return hostReviewFieldDiagnostic(index, bounds, code, field);
}

function batchReviewFieldDiagnostic(
  code: LoopPlusReviewFieldDiagnostic["code"],
  field: LoopPlusReviewDiagnosticField,
): LoopPlusReviewFieldDiagnostic | undefined {
  if (!reviewFieldAllowed(code, field)) return undefined;
  return { code, field };
}

function reviewFieldAllowed(
  code: LoopPlusReviewFieldDiagnostic["code"],
  field: LoopPlusReviewDiagnosticField,
): boolean {
  if (code === "EventOrderMismatch" && field !== "reviewEventId") return false;
  if (code === "FailedRepairMissing" && field !== "repairGuidance") return false;
  if (code === "InvalidReviewItem" && field === "reviewEventId") return false;
  return LOOP_PLUS_REVIEW_DIAGNOSTIC_FIELDS.includes(field);
}

function hostReviewFieldDiagnostic(
  index: number,
  batchLength: number,
  code: LoopPlusReviewFieldDiagnostic["code"],
  field: LoopPlusReviewDiagnosticField,
): LoopPlusReviewFieldDiagnostic | undefined {
  if (!reviewFieldAllowed(code, field)) return undefined;
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(batchLength)
    || index < 0 || index >= batchLength || index >= CLONE_REVIEW_EVENT_MAX) {
    return undefined;
  }
  return { code, index, field };
}

function readAcceptSubtaskIds(
  value: Record<string, unknown>,
  key: "subtaskIds" | "independentSubtaskIds" | "repairSubtaskIds" = "subtaskIds",
): string[] | null {
  if (!hasOwn(value, key)) {
    return [];
  }
  const items = value[key];
  if (!Array.isArray(items)) {
    return null;
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const id = readOptionalText(item);
    if (!id || seen.has(id)) {
      return null;
    }
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function sameIdSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  const seen = new Set(left);
  return seen.size === left.length && right.every((id) => seen.has(id));
}

function readReviewEventIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0) {
    return null;
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const id = readOptionalText(item);
    if (!id || seen.has(id)) {
      return null;
    }
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function readOptionalText(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const normalized = value.trim();
  return normalized || undefined;
}

function readRepairAnalysis(value: unknown): LoopPlusRepairAnalysis | undefined {
  if (!isRecord(value)) return undefined;
  const requirementGap = readOptionalText(value.requirementGap);
  const failedApproach = readOptionalText(value.failedApproach);
  const verification = readOptionalText(value.verification);
  return requirementGap && failedApproach && verification
    ? { requirementGap, failedApproach, verification }
    : undefined;
}

function normalizeEstimatedRemainingRounds(value: unknown): number | undefined {
  const numeric = typeof value === "number"
    ? value
    : (typeof value === "string" && value.trim() ? Number(value) : Number.NaN);
  if (!Number.isFinite(numeric)) {
    return undefined;
  }
  return Math.min(Math.max(Math.floor(numeric), 0), ESTIMATED_REMAINING_ROUNDS_MAX);
}

function hasImplicitQueueConfirmation(raw: Record<string, unknown>): boolean {
  return IMPLICIT_QUEUE_CONFIRMATION_KEYS.some((key) => hasOwn(raw, key));
}

function buildLoopPlusSubtaskId(title: string): string {
  return `subtask_${createHash("sha1").update(title).digest("hex").slice(0, 10)}`;
}

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
