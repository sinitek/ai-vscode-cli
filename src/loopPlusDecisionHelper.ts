#!/usr/bin/env node
/**
 * Loop+ 决策填表入口。宿主把只读快照和模型填写的事实交给本进程，
 * 本进程组装协议对象并复用 parseLoopPlusDecisionForFrozenInput。
 * 不读写任务记录、调度状态或提交权。
 *
 * 接入约定：node dist/loopPlusDecisionHelper.js <template|build> --status <status>
 * 宿主可在 build 后附加 --receipt-dir <本轮目录> 以接收已校验的决策正文。
 * 标准输入是一个 UTF-8 JSON 对象，含 context 与 fields。
 */
import * as fs from "fs";
import { writeLoopPlusDecisionReceipt } from "./loopPlusDecisionReceipt";
import { isDeepStrictEqual } from "util";
import { LOOP_PROGRESS_ESTIMATE_INSTRUCTION } from "./loopProgressEstimate";
import { LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES } from "./loopPlusAcceptancePlan";
import { CLONE_REVIEW_EVENT_MAX, CLONE_REVIEW_EVENTS_PER_SESSION, CLONE_REVIEW_SESSION_MAX } from "./loopplusclonereview";
import {
  deriveLoopPlusAcceptanceItemPassed,
  getLoopPlusAdditionalAcceptanceCriteria,
  getLoopPlusDefaultAcceptanceCriteria,
  normalizeLoopPlusAcceptanceCriterionResults,
  usesLoopPlusAcceptanceCriteria,
  isLoopPlusAcceptancePolicyVersion,
  type LoopPlusAcceptancePolicyVersion,
} from "./loopPlusAcceptancePolicy";
import {
  LOOP_PLUS_DECISION_STATUSES,
  LOOP_PLUS_DECISION_SUBTASK_LIMIT,
  LOOP_PLUS_DECISION_SUBTASK_MIN,
  loopPlusFrozenParseOptions,
  parseLoopPlusDecisionForFrozenInput,
  type LoopPlusDecisionOptions,
  type LoopPlusDecisionParseResult,
  type LoopPlusDecisionStatus,
  type LoopPlusFrozenReviewOutcome,
  type LoopPlusWaitingRepairs,
} from "./loopPlusDecision";
import { sameLoopPlusReportIds } from "./extensionHost/loopPlusDecisionStrategies";
import { randomBytes } from "crypto";
import { initLogger, logError, logInfo, scheduleLogRetentionCleanup, setDebugLogging } from "./logger";
import { loopPlusFrozenBatchKey } from "./loopPlusProtocolDiagnostics";
import { DEBUG_LOGGING_DEFAULT, readToolSettings } from "./toolSettings";
import { LOOP_PLUS_TASK_TYPES, type LoopPlusTaskType } from "./loopTaskStore";
import {
  requiresLoopPlusRepairAnalysis,
  requiresLoopPlusRepairSplit,
  LOOP_PLUS_REPAIR_SPLIT_INSTRUCTION,
  validateLoopPlusReviewHistory,
  type LoopPlusReviewHistory,
} from "./loopPlusRepairAnalysis";

export const LOOP_PLUS_DECISION_HELPER_CONTEXT_VERSION = 1;
const MAX_INPUT_BYTES = 256 * 1024;
const MAX_NESTING_DEPTH = 8;
const MAX_COLLECTION_ITEMS = 64;
const EMPTY_REPAIR_ANALYSIS = { requirementGap: "", failedApproach: "", verification: "" };

const COMMANDS = ["template", "build"] as const;
type HelperCommand = (typeof COMMANDS)[number];

const REASON = {
  ok: "decision.authored",
  usage: "input.usage",
  size: "input.too_large",
  json: "input.invalid_json",
  shape: "input.invalid_shape",
  version: "context.version",
  status: "status.not_allowed",
  contradiction: "input.contradiction",
  missing: "fields.missing",
  rejected: "decision.rejected",
  receipt: "decision.receipt_write_failed",
} as const;

type ReasonCode = (typeof REASON)[keyof typeof REASON];

export type LoopPlusDecisionHelperReview = {
  eventId: string;
  subtaskId: string;
  attemptId?: string;
  outcome?: LoopPlusFrozenReviewOutcome["outcome"];
};

export type LoopPlusDecisionHelperContext = {
  v: typeof LOOP_PLUS_DECISION_HELPER_CONTEXT_VERSION;
  statuses: LoopPlusDecisionStatus[];
  reviews: LoopPlusDecisionHelperReview[];
  reviewHistory?: readonly LoopPlusReviewHistory[];
  reportEventIds: string[];
  subtaskMax: number;
  waitingRepairs?: LoopPlusWaitingRepairs;
  acceptancePlanKeys: string[];
  allowDirectCompletion: boolean;
  allowParallelReview?: boolean;
  requireAcceptanceFeedback?: boolean;
  acceptancePolicyVersion?: LoopPlusAcceptancePolicyVersion;
  requireProgressPercent?: boolean;
  requireRemainingGoalAssessment?: boolean;
};

type FieldSpec = {
  path: string;
  required: boolean;
  description: string;
};

const TASK_TYPE_TEXT = "taskType 必须是 backend、frontend 或 general。general 只要出现 writeFiles 或 codingDelivery 就拒绝，包括 [] 和 false。";
const CONTROLS_TEXT = "对开放任务填写 close 或 reprompt。中断时用 reprompt 沿原 ID 续派，或用 close 与本轮新 ID 的接替任务共同提交。有后继依赖原 ID 时优先续派。控制项和本轮新任务使用各自的 ID。";

const STATUS_FIELDS: Record<LoopPlusDecisionStatus, readonly string[]> = {
  dispatch: ["subtasks", "repairSubtaskIds", "nextStepPlan", "controls", "reportEventIds", "estimatedRemainingRounds"],
  accept: ["reviews", "acceptance", "acceptancePlanResults", "independentSubtasks", "subtasks", "independentSubtaskIds", "repairSubtaskIds", "remainingGoalAssessment", "nextStepPlan", "controls", "progressEstimate", "progressPercent", "reportEventIds", "estimatedRemainingRounds"],
  parallel_review: ["reviewEventId", "reviewEventIds", "estimatedRemainingRounds"],
  wait: ["nextStepPlan", "reportEventIds", "estimatedRemainingRounds"],
  steer: ["controls", "nextStepPlan", "reportEventIds", "estimatedRemainingRounds"],
  blocked: ["blocker", "finalSummary", "reportEventIds", "estimatedRemainingRounds"],
  clarify: ["clarification", "finalSummary", "reportEventIds", "estimatedRemainingRounds"],
  completed: ["directCompletion", "answerConclusion", "finalSummary", "acceptance", "requirementCoverage", "acceptancePlanResults", "reportEventIds", "estimatedRemainingRounds"],
};

type Issue = { path: string; message: string; fix: string };

class HelperError extends Error {
  constructor(readonly reason: ReasonCode, readonly issues: Issue[]) {
    super(issues.map((issue) => `${issue.path}：${issue.message} 修正：${issue.fix}`).join("\n"));
  }
}

type RunIo = {
  readInput?: () => Promise<string>;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  argv?: readonly string[];
};

type HelperInputShape = "unused" | "empty" | "whitespace" | "invalid_json" | "non_object" | "too_large" | "object";

type HelperObservation = {
  inputShape: HelperInputShape;
  charCount: number;
  batchKey?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isEmptyList(value: unknown): boolean {
  return Array.isArray(value) && value.length === 0;
}

function depthOf(value: unknown, depth = 0): number {
  if (!value || typeof value !== "object") return depth;
  const children = Array.isArray(value) ? value : Object.values(value);
  return children.reduce((max, child) => Math.max(max, depthOf(child, depth + 1)), depth);
}

function collectionTooLarge(value: unknown, waitingIds: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const children = Array.isArray(value) ? value : Object.values(value);
  // 等待队列可以跨批累计。仅这份只读 ID 清单受总字节上限约束，派发字段仍受集合上限约束。
  if (value === waitingIds && Array.isArray(value) && value.every(id => typeof id === "string")) return false;
  return children.length > MAX_COLLECTION_ITEMS || children.some(child => collectionTooLarge(child, waitingIds));
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function issue(path: string, message: string, fix: string): Issue {
  return { path, message, fix };
}

function fail(reason: ReasonCode, items: Issue[]): never {
  throw new HelperError(reason, items);
}

function readStringList(value: unknown, path: string, options: { allowEmpty: boolean; unique: boolean }): string[] {
  if (!Array.isArray(value)) {
    fail(REASON.shape, [issue(path, "必须是字符串数组。", "改为 JSON 字符串数组，元素使用宿主给出的原值。")]);
  }
  if (!options.allowEmpty && value.length === 0) {
    fail(REASON.shape, [issue(path, "不能为空。", "至少放入一项非空字符串，或在协议允许时省略该数组。")]);
  }
  const seen = new Set<string>();
  return value.map((item, index) => {
    const normalized = text(item);
    if (!normalized) {
      fail(REASON.shape, [issue(`${path}[${index}]`, "必须是非空字符串。", "去掉空白项，改填宿主快照中的原 ID。")]);
    }
    if (options.unique && seen.has(normalized)) {
      fail(REASON.shape, [issue(`${path}[${index}]`, "出现重复值。", "每个 ID 只保留一次，并保持宿主给出的顺序。")]);
    }
    seen.add(normalized);
    return normalized;
  });
}

function parseContext(value: unknown): LoopPlusDecisionHelperContext {
  if (!isRecord(value)) {
    fail(REASON.shape, [issue("context", "必须是对象。", "传入 context 对象，版本固定为 v=1。")]);
  }
  if (value.v !== LOOP_PLUS_DECISION_HELPER_CONTEXT_VERSION) {
    fail(REASON.version, [issue("context.v", "上下文版本不受支持。", "将 context.v 设为 1，并按该版本填写其余字段。")]);
  }
  const statuses = readStringList(value.statuses, "context.statuses", { allowEmpty: false, unique: true });
  const unknown = statuses.filter((status) => !LOOP_PLUS_DECISION_STATUSES.includes(status as LoopPlusDecisionStatus));
  if (unknown.length > 0) {
    fail(REASON.shape, [issue("context.statuses", `包含不受支持的状态 ${unknown.join("、")}。`, `只使用 ${LOOP_PLUS_DECISION_STATUSES.join("、")}。`)]);
  }
  if (!Array.isArray(value.reviews)) {
    fail(REASON.shape, [issue("context.reviews", "必须是按冻结顺序排列的数组。", "每项填写 eventId 和 subtaskId；没有验收批次时用空数组。")]);
  }
  const reviews = value.reviews.map((item, index) => {
    if (!isRecord(item)) {
      fail(REASON.shape, [issue(`context.reviews[${index}]`, "必须是对象。", "填写 { eventId, subtaskId }。")]);
    }
    const eventId = text(item.eventId);
    const subtaskId = text(item.subtaskId);
    const outcome = item.outcome;
    if (!eventId || !subtaskId) {
      fail(REASON.shape, [issue(`context.reviews[${index}]`, "缺少 eventId 或 subtaskId。", "两项都使用宿主冻结批次中的非空原值。")]);
    }
    if (outcome !== undefined && !["completed", "failed", "stopped", "unconfirmed"].includes(String(outcome))) {
      fail(REASON.shape, [issue(`context.reviews[${index}].outcome`, "执行结果无效。", "使用 completed、failed、stopped 或 unconfirmed。")]);
    }
    const attemptId = text(item.attemptId);
    return { eventId, subtaskId, ...(attemptId ? { attemptId } : {}),
      ...(outcome === undefined ? {} : { outcome: outcome as LoopPlusDecisionHelperReview["outcome"] }) };
  });
  if (new Set(reviews.map((item) => item.eventId)).size !== reviews.length) {
    fail(REASON.contradiction, [issue("context.reviews", "冻结验收事件 ID 重复。", "按宿主顺序每个事件只保留一次。")]);
  }
  const reviewHistory = validateLoopPlusReviewHistory(value.reviewHistory);
  if (value.reviewHistory !== undefined && !reviewHistory) {
    fail(REASON.shape, [issue("context.reviewHistory", "反复验收失败记录无效。", "只传递本批冻结事件的既往正式失败次数和最近失败摘要。")]);
  }
  for (const history of reviewHistory ?? []) {
    const review = reviews.find(item => item.eventId === history.eventId);
    if (!review || review.subtaskId !== history.subtaskId
      || review.attemptId !== undefined && review.attemptId !== history.attemptId) {
      fail(REASON.contradiction, [issue("context.reviewHistory", "失败记录与本轮冻结事件身份不一致。", "保留宿主提供的 eventId、subtaskId 和 attemptId。")]);
    }
  }
  const reportEventIds = readStringList(value.reportEventIds, "context.reportEventIds", { allowEmpty: true, unique: true });
  if (typeof value.subtaskMax !== "number" || !Number.isInteger(value.subtaskMax)
    || value.subtaskMax < LOOP_PLUS_DECISION_SUBTASK_MIN
    || value.subtaskMax > LOOP_PLUS_DECISION_SUBTASK_LIMIT) {
    fail(REASON.shape, [issue("context.subtaskMax", "超出单次派发数量范围。", `填写 ${LOOP_PLUS_DECISION_SUBTASK_MIN} 到 ${LOOP_PLUS_DECISION_SUBTASK_LIMIT} 的整数。`)]);
  }
  let waitingRepairs: LoopPlusWaitingRepairs | undefined;
  if (value.waitingRepairs !== undefined) {
    const offer = value.waitingRepairs;
    if (!isRecord(offer) || typeof offer.availableSlots !== "number" || !Number.isInteger(offer.availableSlots)
      || offer.availableSlots < 0 || offer.availableSlots > value.subtaskMax) {
      fail(REASON.shape, [issue("context.waitingRepairs.availableSlots", "返修可用名额无效。", "使用宿主提供的 0 到 subtaskMax 之间的整数。")]);
    }
    waitingRepairs = { ids: readStringList(offer.ids, "context.waitingRepairs.ids", { allowEmpty: true, unique: true }),
      availableSlots: offer.availableSlots };
  }
  const acceptancePlanKeys = readStringList(value.acceptancePlanKeys, "context.acceptancePlanKeys", { allowEmpty: true, unique: true });
  if (typeof value.allowDirectCompletion !== "boolean") {
    fail(REASON.shape, [issue("context.allowDirectCompletion", "必须是布尔值。", "按宿主是否开放直接完成填写 true 或 false。")]);
  }
  const requireAcceptanceFeedback = readOptionalBoolean(value.requireAcceptanceFeedback, "context.requireAcceptanceFeedback");
  const acceptancePolicyVersion = value.acceptancePolicyVersion === undefined ? undefined
    : isLoopPlusAcceptancePolicyVersion(value.acceptancePolicyVersion) ? value.acceptancePolicyVersion
      : fail(REASON.shape, [issue("context.acceptancePolicyVersion", "验收策略版本无效。", "填写 1、2 或 3。")]);
  if (usesLoopPlusAcceptanceCriteria(acceptancePolicyVersion) && reviews.some((review) => review.outcome === undefined)) {
    fail(REASON.shape, [issue("context.reviews", `V${acceptancePolicyVersion} 冻结验收缺少执行结果。`, "每个事件都填写宿主冻结的 completed、failed、stopped 或 unconfirmed outcome。")]);
  }
  const requireProgressPercent = readOptionalBoolean(value.requireProgressPercent, "context.requireProgressPercent");
  const requireRemainingGoalAssessment = readOptionalBoolean(value.requireRemainingGoalAssessment, "context.requireRemainingGoalAssessment");
  const allowParallelReview = readOptionalBoolean(value.allowParallelReview, "context.allowParallelReview");
  return {
    v: 1,
    statuses: statuses as LoopPlusDecisionStatus[],
    reviews,
    ...(reviewHistory === undefined ? {} : { reviewHistory }),
    reportEventIds,
    subtaskMax: value.subtaskMax,
    ...(waitingRepairs ? { waitingRepairs } : {}),
    acceptancePlanKeys,
    allowDirectCompletion: value.allowDirectCompletion,
    ...(requireAcceptanceFeedback === undefined ? {} : { requireAcceptanceFeedback }),
    ...(acceptancePolicyVersion === undefined ? {} : { acceptancePolicyVersion }),
    ...(requireProgressPercent === undefined ? {} : { requireProgressPercent }),
    ...(requireRemainingGoalAssessment === undefined ? {} : { requireRemainingGoalAssessment }),
    ...(allowParallelReview === undefined ? {} : { allowParallelReview }),
  };
}

function readOptionalBoolean(value: unknown, path: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    fail(REASON.shape, [issue(path, "必须是布尔值或省略。", "按宿主选项填写 true 或 false；省略表示不启用。")]);
  }
  return value;
}

export function loopPlusHelperParserOptions(context: LoopPlusDecisionHelperContext): LoopPlusDecisionOptions {
  return loopPlusFrozenParseOptions({
    subtaskMax: context.subtaskMax,
    waitingRepairs: context.waitingRepairs,
    allowDirectCompletion: context.allowDirectCompletion,
    acceptancePlanKeys: context.acceptancePlanKeys,
    requireAcceptanceFeedback: context.requireAcceptanceFeedback,
    ...(context.acceptancePolicyVersion === undefined ? {} : { acceptancePolicyVersion: context.acceptancePolicyVersion }),
    frozenReviewOutcomes: context.reviews.every((review) => review.outcome !== undefined)
      ? context.reviews.map(({ eventId, outcome }) => ({ eventId, outcome: outcome! }))
      : undefined,
    requireProgressPercent: context.requireProgressPercent,
    requireRemainingGoalAssessment: context.requireRemainingGoalAssessment,
    allowParallelReview: context.allowParallelReview,
    frozenReviewEventIds: context.reviews.map((review) => review.eventId),
    frozenReviewSubtasks: context.reviews.map(({ eventId, subtaskId }) => ({ eventId, subtaskId })),
    frozenReviewHistory: context.reviewHistory,
  });
}

function assertAllowed(context: LoopPlusDecisionHelperContext, status: string): asserts status is LoopPlusDecisionStatus {
  if (!context.statuses.includes(status as LoopPlusDecisionStatus)) {
    fail(REASON.status, [issue("--status", `当前快照不允许 ${status || "(空)"}。`, `改用 context.statuses 中的一项：${context.statuses.join("、")}。`)]);
  }
}

function reportFields(context: LoopPlusDecisionHelperContext, status: LoopPlusDecisionStatus): FieldSpec[] {
  if (context.reportEventIds.length === 0) return [];
  return [{
    path: "reportEventIds",
    required: true,
    description: status === "clarify"
      ? "按冻结顺序原样回填 context.reportEventIds。clarify 不消费报告，恢复调度后这些报告仍待确认。"
      : "按冻结 FIFO 前缀原样确认 context.reportEventIds，不能增删或调序。",
  }];
}

function templateFields(context: LoopPlusDecisionHelperContext, status: LoopPlusDecisionStatus): FieldSpec[] {
  const reports = reportFields(context, status);
  const offer = context.waitingRepairs;
  const repairFields: FieldSpec[] = offer?.ids.length && offer.availableSlots > 0
    && (status === "accept" || (status === "dispatch" && !context.reviews.length)) ? [{
    path: "repairSubtaskIds", required: false,
    description: `从 context.waitingRepairs.ids 选择要返修的原 ID 数组。只填 ID。与本轮新任务和本批失败的自动返修共用 ${offer.availableSlots} 个名额。宿主恢复原任务和个人报告。`,
  }] : [];
  if (status === "accept") {
    const priorityPolicy = usesLoopPlusAcceptanceCriteria(context.acceptancePolicyVersion);
    return [
      { path: "progressEstimate", required: context.requireProgressPercent === true, description: LOOP_PROGRESS_ESTIMATE_INSTRUCTION },
      ...context.reviews.flatMap((review, index) => [
        { path: `reviews[${index}].acceptance`, required: true, description: priorityPolicy
          ? `事件 ${review.eventId} 的建议 verdict 只能填 passed、failed 或 cancelled；最终 verdict 由冻结 outcome=${review.outcome} 和全部 high 条件决定，medium/low 失败只作建议。`
          : `事件 ${review.eventId} 只能填 passed、failed 或 cancelled。` },
        { path: `reviews[${index}].reason`, required: context.requireAcceptanceFeedback === true, description: "填写该事件的验收依据；cancelled 始终必填。" },
        { path: `reviews[${index}].repairGuidance`, required: false, description: priorityPolicy
          ? "仅最终 verdict 为 failed 时必填：按冻结 outcome 和 high 条件给出失败项、修改方式、可复用证据和复验方法；宿主按本事件派发返修。"
          : "仅 failed 时必填：精简总结失败项、修改方式、可复用证据和复验方法；宿主按本事件派发返修。" },
        ...(requiresLoopPlusRepairSplit(context.reviewHistory?.find(item => item.eventId === review.eventId)?.priorAcceptanceFailures)
          ? [{ path: `reviews[${index}].repairParts`, required: false, description: LOOP_PLUS_REPAIR_SPLIT_INSTRUCTION }] : []),
        ...(requiresLoopPlusRepairAnalysis(context.reviewHistory?.find(item => item.eventId === review.eventId)?.priorAcceptanceFailures)
          ? [{ path: `reviews[${index}].repairAnalysis`, required: false,
            description: "若最终验收为 failed 则必填对象，含 requirementGap（需求与实际差异及证据）、failedApproach（此前修复方向与失败根因）、verification（具体复验命令或操作及预期结果）。" }]
          : []),
        ...LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES.map(name => ({ path: `reviews[${index}].checks.${name}`, required: true,
          description: priorityPolicy
            ? `填写 criteria 数组，固定 id/priority 不可变，每条含 passed 与实际证据 detail。仅 high 决定 passed；${getLoopPlusDefaultAcceptanceCriteria(name, context.acceptancePolicyVersion).map(item => `${item.id}[${item.priority}] ${item.guidance}`).join("、")}`
            : "填写本子任务自己的 passed 和证据 detail，不得复用其它子任务的结论。" })),
        ...context.acceptancePlanKeys.map(key => ({ path: `reviews[${index}].acceptancePlanResults.${key}`, required: true,
          description: priorityPolicy
            ? `填写 criteria 数组，固定 id/priority 不可变，每条含 passed 与实际证据 detail。仅 high 决定 passed；${getLoopPlusAdditionalAcceptanceCriteria(key, context.acceptancePolicyVersion).map(item => `${item.id}[${item.priority}] ${item.guidance}`).join("、")}`
            : "填写本子任务自己的 passed 和证据 reason。" })),
        { path: `reviews[${index}].followUps`, required: false, description: priorityPolicy
          ? `仅当事件 ${review.eventId} 的最终 verdict 为 passed 时填写相关后续任务数组；由冻结 outcome 和全部 high 条件计算，不能只看建议 verdict。每项使用新的 id、title、prompt 和 taskType。${TASK_TYPE_TEXT} 这些任务写入该事件的 subtaskIds 和顶层 subtasks，不要放入 independentSubtasks。`
          : `仅当事件 ${review.eventId} 为 passed 时填写相关后续任务数组。每项使用新的 id、title、prompt 和 taskType。${TASK_TYPE_TEXT} 这些任务写入该事件的 subtaskIds 和顶层 subtasks，不要放入 independentSubtasks。` },
      ]),
      { path: "independentSubtasks", required: false, description: `只放与本批事件和 followUps 都无关的新任务，每项含 id、title、prompt 和 taskType。${TASK_TYPE_TEXT}` },
      ...repairFields,
      { path: "remainingGoalAssessment", required: context.requireRemainingGoalAssessment === true, description: "逐项评估本批及其返工之外的未完成原始和补充需求。每项填 requirement、disposition、reason。dispatch 用 subtaskIds 引用并覆盖全部 independentSubtasks。covered 填写实际覆盖该需求的有效任务 ID，也可以引用本批通过项的 followUps。blocked 说明具体阻碍并省略 subtaskIds。没有额外未完成需求时填写空 requirements 和非空 noRemainingReason。有空槽且有可执行需求时本轮派发。" },
      { path: "controls", required: false, description: CONTROLS_TEXT },
      { path: "nextStepPlan", required: false, description: "可选，含 objective 和非空 acceptanceCriteria 数组。" },
      compatibilityField(),
      ...reports,
    ];
  }
  if (status === "parallel_review") {
    const eventIds = context.reviews.map(review => review.eventId);
    return [{ path: eventIds.length === 1 ? "reviewEventId" : "reviewEventIds", required: true,
      description: `仅选择本轮冻结的并行验收事件，不作验收结论。必须原序原样回填 ${JSON.stringify(eventIds)}。每个 reviewer 最多处理 ${CLONE_REVIEW_EVENTS_PER_SESSION} 项，最多创建 ${CLONE_REVIEW_SESSION_MAX} 个 reviewer。创建失败后主任务自动执行普通验收。` }, ...reports];
  }
  if (status === "dispatch") {
    return [
      { path: "subtasks", required: repairFields.length === 0, description: `填写 1 到 ${context.subtaskMax} 个新任务，每项含 id、title、prompt 和 taskType。${TASK_TYPE_TEXT}${repairFields.length ? "只派等待返修时省略 subtasks，填写 repairSubtaskIds。" : ""}` },
      ...repairFields,
      { path: "controls", required: false, description: CONTROLS_TEXT },
      { path: "nextStepPlan", required: false, description: "可选，含 objective。" },
      compatibilityField(),
      ...reports,
    ];
  }
  if (status === "completed" && context.allowDirectCompletion && context.reviews.length === 0 && context.acceptancePlanKeys.length === 0) {
    return [
      { path: "directCompletion", required: false, description: "只有选择直接完成时填 true，并且不要同时填写验收、覆盖或子任务字段。" },
      { path: "answerConclusion", required: true, description: "填写实际结果。" },
      { path: "finalSummary", required: true, description: "填写实际操作与结果。" },
      compatibilityField(),
      ...reports,
    ];
  }
  if (status === "completed") {
    return [
      { path: "answerConclusion", required: true, description: "填写实际结果。" },
      { path: "finalSummary", required: true, description: "填写完成说明。" },
      ...LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES.map(name => ({ path: `acceptance.checks.${name}`, required: true, description: "每项必须 passed=true，并填写证据 detail。" })),
      { path: "requirementCoverage", required: true, description: "每项含 name、passed=true 和 detail。" },
      ...context.acceptancePlanKeys.map(key => ({ path: `acceptancePlanResults.${key}`, required: true, description: "每项必须 passed=true，并填写证据 reason。" })),
      compatibilityField(),
      ...reports,
    ];
  }
  if (status === "clarify") {
    return [
      { path: "clarification.formFields", required: true, description: "填写 1 到 8 个用户字段。" },
      { path: "finalSummary", required: false, description: "可选，填写向用户展示的澄清说明。" },
      compatibilityField(),
      ...reports,
    ];
  }
  if (status === "blocked") {
    return [
      { path: "blocker", required: true, description: "填写 kind、cause、constraintSource（用户要求、项目规则、实际拒绝或技术事实）、affectedRequirements、evidence、attempts、nextSteps，以及恢复条件或替代方案。能自行处理的直接执行或派发；只有必须由 Loop+ 管理员介入才用 admin_required，写明管理员操作和 resumeCondition。" },
      { path: "finalSummary", required: true, description: "填写非空熔断说明，并与 blocker 一并提交。" },
      compatibilityField(),
      ...reports,
    ];
  }
  if (status === "steer") {
    return [
      { path: "controls", required: true, description: CONTROLS_TEXT },
      { path: "nextStepPlan", required: false, description: "可选，含 objective。" },
      compatibilityField(),
      ...reports,
    ];
  }
  return [
    { path: "nextStepPlan", required: false, description: "可选，含 objective。" },
    compatibilityField(),
    ...reports,
  ];
}

function acceptFieldsDraft(context: LoopPlusDecisionHelperContext): Record<string, unknown> {
  const criteriaDraft = (definitions: ReturnType<typeof getLoopPlusDefaultAcceptanceCriteria>) =>
    usesLoopPlusAcceptanceCriteria(context.acceptancePolicyVersion) ? {
      criteria: definitions.map(({ id, priority }) => ({ id, priority, passed: null, detail: "" })),
    } : {};
  return {
    ...(context.requireProgressPercent ? { progressEstimate: { delivered: null, implementation: null, verification: null, rework: null } } : {}),
    ...(context.waitingRepairs?.ids.length && context.waitingRepairs.availableSlots > 0 ? { repairSubtaskIds: [] } : {}),
    reviews: context.reviews.map((review) => ({
      reviewEventId: review.eventId,
      acceptance: null,
      reason: "",
      ...(requiresLoopPlusRepairSplit(context.reviewHistory?.find(item => item.eventId === review.eventId)?.priorAcceptanceFailures)
        ? { repairParts: [] } : {}),
      ...(requiresLoopPlusRepairAnalysis(context.reviewHistory?.find(item => item.eventId === review.eventId)?.priorAcceptanceFailures)
        ? { repairAnalysis: { ...EMPTY_REPAIR_ANALYSIS } }
        : {}),
      checks: LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES.map(name => ({
        name, ...(context.acceptancePolicyVersion === 3 ? {} : { passed: null, detail: "" }), ...criteriaDraft(getLoopPlusDefaultAcceptanceCriteria(name, context.acceptancePolicyVersion)),
      })),
      ...(context.acceptancePlanKeys.length ? {
        acceptancePlanResults: context.acceptancePlanKeys.map(key => ({
          key, ...(context.acceptancePolicyVersion === 3 ? {} : { passed: null, reason: "" }), ...criteriaDraft(getLoopPlusAdditionalAcceptanceCriteria(key, context.acceptancePolicyVersion)),
        })),
      } : {}),
    })),
    ...(context.requireRemainingGoalAssessment ? { remainingGoalAssessment: { requirements: [], noRemainingReason: "" } } : {}),
    ...(context.reportEventIds.length ? { reportEventIds: context.reportEventIds } : {}),
  };
}

function compatibilityField(): FieldSpec {
  return {
    path: "estimatedRemainingRounds",
    required: false,
    description: "可选兼容字段，填写 0 到 100 的整数；省略不影响调度。",
  };
}

function applyReports(context: LoopPlusDecisionHelperContext, _status: LoopPlusDecisionStatus, fields: Record<string, unknown>, decision: Record<string, unknown>): void {
  if (context.reportEventIds.length === 0) {
    if (fields.reportEventIds !== undefined && !isEmptyList(fields.reportEventIds)) {
      fail(REASON.contradiction, [issue("fields.reportEventIds", "当前没有待确认报告。", "省略 reportEventIds。")]);
    }
    return;
  }
  const supplied = readStringList(fields.reportEventIds, "fields.reportEventIds", { allowEmpty: false, unique: true });
  if (!sameLoopPlusReportIds(supplied, context.reportEventIds)) {
    fail(REASON.contradiction, [issue("fields.reportEventIds", "与冻结 FIFO 前缀不一致。", `按原序原样填写 ${JSON.stringify(context.reportEventIds)}。`)]);
  }
  decision.reportEventIds = supplied;
}

function assertSupportedFields(status: LoopPlusDecisionStatus, fields: Record<string, unknown>): void {
  const allowed = new Set<string>(STATUS_FIELDS[status]);
  const extras = Object.keys(fields).filter((key) => !allowed.has(key));
  if (extras.length === 0) return;
  fail(REASON.contradiction, extras.map((key) => issue(
    `fields.${key}`,
    `${status} 不支持该字段。`,
    `删除 fields.${key}。${status} 只使用 ${STATUS_FIELDS[status].join("、")}。`,
  )));
}

function checkEcho(value: unknown, expected: unknown, path: string): void {
  if (value !== undefined && !isDeepStrictEqual(value, expected)) {
    fail(REASON.contradiction, [issue(path, "与本轮指定值不一致。", "核对命令、冻结批次顺序和已填写的对应字段。")]);
  }
}

function readBuildFields(context: LoopPlusDecisionHelperContext, status: LoopPlusDecisionStatus, fields: Record<string, unknown>): Record<string, unknown> {
  const { status: suppliedStatus, ...facts } = fields;
  checkEcho(suppliedStatus, status, "fields.status");
  if (status === "accept" || (status === "completed" && facts.directCompletion !== true && context.reviews.length > 0)) {
    const eventIds = context.reviews.map(item => item.eventId);
    checkEcho(facts.reviewEventId, eventIds.length === 1 ? eventIds[0] : undefined, "fields.reviewEventId");
    checkEcho(facts.reviewEventIds, eventIds, "fields.reviewEventIds");
    delete facts.reviewEventId;
    delete facts.reviewEventIds;
  }
  if (status === "parallel_review") {
    const eventIds = context.reviews.map(review => review.eventId);
    checkEcho(facts.reviewEventId, eventIds.length === 1 ? eventIds[0] : undefined, "fields.reviewEventId");
    checkEcho(facts.reviewEventIds, eventIds.length > 1 ? eventIds : undefined, "fields.reviewEventIds");
  }
  assertSupportedFields(status, facts);
  return facts;
}

function keyedEvidence(value: unknown, identity: "name" | "key", expected: readonly string[], path: string): unknown {
  if (!isRecord(value)) return value;
  return Object.keys(value).sort((a, b) => expected.indexOf(a) - expected.indexOf(b)).map(key => {
    const result = value[key];
    if (!expected.includes(key) || !isRecord(result)) {
      fail(REASON.shape, [issue(path, "检查名称或证据对象无效。", "按 template 中的固定名称填写各项证据。")]);
    }
    checkEcho(result[identity], key, `${path}.${key}.${identity}`);
    return { ...result, [identity]: key };
  });
}

function remainingGoalFields(value: unknown, followUpIds: ReadonlySet<string>, independentIds: ReadonlySet<string>): unknown {
  if (!isRecord(value) || !Array.isArray(value.requirements) || value.requirements.length === 0) return value;
  const assessment = { ...value };
  if (typeof assessment.noRemainingReason === "string" && !assessment.noRemainingReason.trim()) {
    delete assessment.noRemainingReason;
  }
  const missingReferences: Issue[] = [];
  assessment.requirements = value.requirements.map((item, index) => {
    if (!isRecord(item)) return item;
    // 同轮派发的定义和归属已确定，按显式引用对齐评估标记，保留原任务、理由和顺序。
    if (Array.isArray(item.subtaskIds) && item.subtaskIds.length > 0) {
      if (item.disposition === "dispatch" && item.subtaskIds.every(id => followUpIds.has(id))) {
        return { ...item, disposition: "covered" };
      }
      if (item.disposition === "covered" && item.subtaskIds.every(id => independentIds.has(id))) {
        return { ...item, disposition: "dispatch" };
      }
    }
    if (item.disposition === "blocked" && isEmptyList(item.subtaskIds)) {
      const { subtaskIds, ...blocked } = item;
      return blocked;
    }
    if (item.disposition === "covered" && (item.subtaskIds === undefined || isEmptyList(item.subtaskIds))) {
      missingReferences.push(issue(`fields.remainingGoalAssessment.requirements[${index}].subtaskIds`,
        "covered 缺少实际覆盖此需求的任务 ID。", "核对本轮仍有效的任务后填写引用，或重新评估该需求。"));
    }
    return item;
  });
  if (missingReferences.length) fail(REASON.missing, missingReferences);
  return assessment;
}

function assertAuthorTaskType(task: Record<string, unknown>, path: string): void {
  const raw = task.taskType;
  const taskType = typeof raw === "string" ? raw.trim() : "";
  if (!taskType || !LOOP_PLUS_TASK_TYPES.includes(taskType as LoopPlusTaskType)) {
    fail(REASON.missing, [issue(
      `${path}.taskType`,
      "必须是非空的 backend、frontend 或 general。",
      "填写这三项之一。general 不能声明 writeFiles 或 codingDelivery。",
    )]);
  }
  if (taskType !== "general") return;
  const declaresWriteFiles = Object.prototype.hasOwnProperty.call(task, "writeFiles");
  const declaresCodingDelivery = Object.prototype.hasOwnProperty.call(task, "codingDelivery");
  if (!declaresWriteFiles && !declaresCodingDelivery) return;
  fail(REASON.contradiction, [issue(
    declaresWriteFiles ? `${path}.writeFiles` : `${path}.codingDelivery`,
    "general 任务不能声明 writeFiles 或 codingDelivery。",
    "删除这两个字段，空数组和 false 也算声明；或把 taskType 改为 backend 或 frontend。",
  )]);
}

function assertDispatchTasks(fields: Record<string, unknown>): void {
  if (!Array.isArray(fields.subtasks)) return;
  fields.subtasks.forEach((item, index) => {
    if (!isRecord(item) || !text(item.id) || !text(item.title) || !text(item.prompt)) return;
    assertAuthorTaskType(item, `fields.subtasks[${index}]`);
  });
}

function readEstimatedRemainingRounds(fields: Record<string, unknown>): number | undefined {
  if (!Object.prototype.hasOwnProperty.call(fields, "estimatedRemainingRounds")) return undefined;
  const value = fields.estimatedRemainingRounds;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 100) {
    fail(REASON.shape, [issue(
      "fields.estimatedRemainingRounds",
      "必须是 0 到 100 的整数。",
      "改正为该范围内的整数，或省略这个可选兼容字段。",
    )]);
  }
  return value;
}

function requireBlockedFinalSummary(fields: Record<string, unknown>): string {
  if (typeof fields.finalSummary !== "string" || !fields.finalSummary.trim()) {
    fail(REASON.missing, [issue(
      "fields.finalSummary",
      "必须是非空字符串。",
      "与 blocker 一起填写熔断说明，不能只留空白。",
    )]);
  }
  return fields.finalSummary;
}

function readTask(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value) || !text(value.id) || !text(value.title) || !text(value.prompt)) {
    fail(REASON.missing, [issue(path, "任务事实不完整。", "填写非空 id、title、prompt 和 taskType。")]);
  }
  assertAuthorTaskType(value, path);
  return value;
}

function readPassedFollowUps(value: unknown, path: string, frozenIds: ReadonlySet<string>): Record<string, unknown>[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    fail(REASON.shape, [issue(path, "必须是任务数组。", "每个相关后续任务填写新的 id、title、prompt 和 taskType；没有则省略 followUps。")]);
  }
  return value.map((item, index) => {
    const taskPath = `${path}[${index}]`;
    const task = readTask(item, taskPath);
    if (frozenIds.has(text(task.id)!)) {
      fail(REASON.contradiction, [issue(
        `${taskPath}.id`,
        "相关后续任务使用了本批验收的原子 ID。",
        "改为新 ID。失败项返工由宿主自动创建，不要生成修复任务。",
      )]);
    }
    return task;
  });
}

function linkedTasks(authored: unknown, references: unknown, tasks: ReadonlyMap<string, Record<string, unknown>>, path: string): unknown {
  if (references === undefined) return isEmptyList(authored) ? undefined : authored;
  const ids = readStringList(references, path, { allowEmpty: true, unique: true });
  if (authored !== undefined) {
    const authoredIds = Array.isArray(authored) ? authored.map(item => isRecord(item) ? text(item.id) : undefined) : undefined;
    checkEcho(ids, authoredIds, path);
    return ids.length ? authored : undefined;
  }
  if (ids.length === 0) return undefined;
  return ids.map((id, index) => tasks.get(id) ?? fail(REASON.contradiction, [
    issue(`${path}[${index}]`, "缺少对应的任务定义。", "核对 fields.subtasks 中的 ID，或在所属事件或独立派发项填写完整任务。"),
  ]));
}

function derivePriorityReviewAcceptance(
  context: LoopPlusDecisionHelperContext,
  index: number,
  review: Record<string, unknown>,
): "passed" | "failed" | "cancelled" | undefined {
  if (review.acceptance === "cancelled") return "cancelled";
  const checks = review.checks;
  if (!Array.isArray(checks) || checks.length !== LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES.length) return undefined;
  const normalizedChecks = LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES.map((name) => {
    const matching = checks.filter((item) => isRecord(item) && item.name === name);
    if (matching.length !== 1) return null;
    const criteria = normalizeLoopPlusAcceptanceCriterionResults(
      matching[0].criteria,
      getLoopPlusDefaultAcceptanceCriteria(name, context.acceptancePolicyVersion),
    );
    return criteria ? deriveLoopPlusAcceptanceItemPassed(criteria) : null;
  });
  if (normalizedChecks.some((passed) => passed === null)) return undefined;

  const planResults = review.acceptancePlanResults;
  if (context.acceptancePlanKeys.length > 0 && !Array.isArray(planResults)) return undefined;
  const normalizedPlan = context.acceptancePlanKeys.map((key) => {
    const matching = Array.isArray(planResults)
      ? planResults.filter((item) => isRecord(item) && item.key === key)
      : [];
    if (matching.length !== 1) return null;
    const criteria = normalizeLoopPlusAcceptanceCriterionResults(
      matching[0].criteria,
      getLoopPlusAdditionalAcceptanceCriteria(key, context.acceptancePolicyVersion),
    );
    return criteria ? deriveLoopPlusAcceptanceItemPassed(criteria) : null;
  });
  if (normalizedPlan.some((passed) => passed === null)) return undefined;

  const outcome = context.reviews[index]?.outcome;
  return normalizedChecks.every(Boolean) && normalizedPlan.every(Boolean)
    && outcome !== "failed" && outcome !== "stopped" ? "passed" : "failed";
}

function buildAccept(context: LoopPlusDecisionHelperContext, fields: Record<string, unknown>): Record<string, unknown> {
  if (context.reviews.length === 0) {
    fail(REASON.status, [issue("--status", "当前没有可确认的冻结验收批次。", "改用 context.statuses 里不依赖验收批次的状态。")]);
  }
  const reviewInputs = fields.reviews;
  if (!Array.isArray(reviewInputs) || reviewInputs.length !== context.reviews.length) {
    fail(REASON.missing, [issue("fields.reviews", "必须逐项覆盖冻结批次。", `按顺序提供 ${context.reviews.length} 项结论。`)]);
  }
  if (fields.subtasks !== undefined && !Array.isArray(fields.subtasks)) {
    fail(REASON.shape, [issue("fields.subtasks", "必须是任务数组。", "填写任务数组，并明确每个任务的归属。")]);
  }
  const suppliedTasks = fields.subtasks?.map((item, index) => readTask(item, `fields.subtasks[${index}]`));
  const tasksById = new Map(suppliedTasks?.map(task => [text(task.id)!, task]));
  if (suppliedTasks && tasksById.size !== suppliedTasks.length) {
    fail(REASON.contradiction, [issue("fields.subtasks", "任务 ID 重复。", "每个新任务只提交一个定义。")]);
  }
  const acceptance = isRecord(fields.acceptance)
    ? { ...fields.acceptance, checks: keyedEvidence(fields.acceptance.checks, "name", LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES, "fields.acceptance.checks") }
    : fields.acceptance;
  const planResults = keyedEvidence(fields.acceptancePlanResults, "key", context.acceptancePlanKeys, "fields.acceptancePlanResults");
  if (reviewInputs.length > 1 && (acceptance !== undefined || planResults !== undefined)) {
    fail(REASON.contradiction, [issue("fields.reviews", "多事件验收无法共用整批证据。", "在对应的每一行分别填写 checks 和 acceptancePlanResults。")]);
  }
  const subtasks: Record<string, unknown>[] = [];
  const seenIds = new Map<string, string>();
  const frozenIds = new Set(context.reviews.map((review) => review.subtaskId));
  const claimTask = (id: string, path: string) => {
    const previous = seenIds.get(id);
    if (previous) {
      fail(REASON.contradiction, [issue(path, `任务 ID ${id} 已经写在 ${previous}。`, "失败项由宿主自动返工；任务只归属一个 passed 事件的 followUps 或 independentSubtasks。")]);
    }
    if (seenIds.size >= context.subtaskMax) {
      fail(REASON.contradiction, [issue(path, `新任务超过单次上限 ${context.subtaskMax}。`, "减少 followUps 和 independentSubtasks，使总数不超过 context.subtaskMax。失败项由宿主自动返工。")]);
    }
    seenIds.set(id, path);
  };
  const reviews = context.reviews.map((frozen, index) => {
    const row = reviewInputs[index];
    const path = `fields.reviews[${index}]`;
    if (!isRecord(row) || !text(row.acceptance)) {
      fail(REASON.missing, [issue(`${path}.acceptance`, "缺少明确验收结论。", "填写 passed、failed 或 cancelled。")]);
    }
    checkEcho(row.reviewEventId, frozen.eventId, `${path}.reviewEventId`);
    checkEcho(row.eventId, frozen.eventId, `${path}.eventId`);
    checkEcho(row.subtaskId, frozen.subtaskId, `${path}.subtaskId`);
    checkEcho(row.attemptId, frozen.attemptId, `${path}.attemptId`);
    const checks = keyedEvidence(row.checks, "name", LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES, `${path}.checks`);
    const rowPlan = keyedEvidence(row.acceptancePlanResults, "key", context.acceptancePlanKeys, `${path}.acceptancePlanResults`);
    const sharedChecks = isRecord(acceptance) ? acceptance.checks : undefined;
    if (checks !== undefined && sharedChecks !== undefined) checkEcho(checks, sharedChecks, `${path}.checks`);
    if (rowPlan !== undefined && planResults !== undefined) checkEcho(rowPlan, planResults, `${path}.acceptancePlanResults`);
    const raw: Record<string, unknown> = {
      ...row,
      checks: checks === undefined ? sharedChecks : checks,
      acceptancePlanResults: rowPlan === undefined ? planResults : rowPlan,
      followUps: linkedTasks(row.followUps, row.subtaskIds, tasksById, `${path}.subtaskIds`),
    };
    if (raw.acceptance !== "passed" && raw.acceptance !== "failed" && raw.acceptance !== "cancelled") {
      fail(REASON.shape, [issue(`${path}.acceptance`, "结论无效。", "只能填写 passed、failed 或 cancelled。")]);
    }
    const review: Record<string, unknown> = {
      reviewEventId: frozen.eventId,
      acceptance: raw.acceptance,
      ...(text(raw.reason) ? { reason: text(raw.reason) } : {}),
    };
    if (raw.repairAnalysis !== undefined && !isDeepStrictEqual(raw.repairAnalysis, EMPTY_REPAIR_ANALYSIS)) {
      review.repairAnalysis = raw.repairAnalysis;
    }
    if (raw.repairParts !== undefined && !(Array.isArray(raw.repairParts) && !raw.repairParts.length)) review.repairParts = raw.repairParts;
    if (raw.checks !== undefined) review.checks = raw.checks;
    if (raw.acceptancePlanResults !== undefined) review.acceptancePlanResults = raw.acceptancePlanResults;
    const priorityPolicy = usesLoopPlusAcceptanceCriteria(context.acceptancePolicyVersion);
    const derivedAcceptance = priorityPolicy ? derivePriorityReviewAcceptance(context, index, raw) : raw.acceptance;
    if (raw.repair !== undefined || raw.noRepairReason !== undefined) {
      fail(REASON.contradiction, [issue(path, "失败验收由宿主自动续接原会话返工。", "删除 repair 和 noRepairReason；按最终 verdict 提供 repairGuidance 或 followUps。")]);
    }
    const guidance = text(raw.repairGuidance);
    if (raw.repairGuidance !== undefined && !guidance) {
      fail(REASON.shape, [issue(`${path}.repairGuidance`, "返工指导必须是非空文本。", "删除空字段，或填写精简修改方式和复验方法。")]);
    }
    if (raw.acceptance === "cancelled") {
      if (guidance) {
        fail(REASON.contradiction, [issue(`${path}.repairGuidance`, "cancelled 事件不能填写返工指导。", "删除 repairGuidance；cancelled 必须说明交付不再需要的原因。")]);
      }
      if (raw.followUps !== undefined) {
        fail(REASON.contradiction, [issue(`${path}.followUps`, "cancelled 事件不能填写相关后续任务。", "删除 followUps；相关后续任务只放在最终通过事件。")]);
      }
    } else {
      if (guidance && (!priorityPolicy && derivedAcceptance !== "failed")) {
        fail(REASON.contradiction, [issue(path, "只有失败项才能携带返工或无须返工原因。", "删除 repairGuidance；V1 仅 failed 可填写返工指导。")]);
      }
      if (derivedAcceptance === "failed" && !guidance) {
        fail(REASON.missing, [issue(`${path}.repairGuidance`, "缺少可执行的返工摘要。", "简要说明修改步骤和复验方式。")]);
      }
      if (guidance) review.repairGuidance = guidance;
      if (raw.followUps !== undefined && derivedAcceptance !== "passed") {
        fail(REASON.contradiction, [issue(`${path}.followUps`, "失败项不能填写相关后续任务。", "删除 followUps；宿主会根据 repairGuidance 自动返工。")]);
      }
      if (raw.followUps !== undefined) {
        const followUps = readPassedFollowUps(raw.followUps, `${path}.followUps`, frozenIds);
        followUps.forEach((task, followIndex) => claimTask(text(task.id)!, `${path}.followUps[${followIndex}].id`));
        if (followUps.length > 0) {
          subtasks.push(...followUps);
          review.subtaskIds = followUps.map((task) => text(task.id)!);
        }
      }
    }
    return review;
  });
  const independentInput = linkedTasks(fields.independentSubtasks, fields.independentSubtaskIds, tasksById, "fields.independentSubtaskIds");
  const independent = independentInput === undefined ? [] : independentInput;
  if (!Array.isArray(independent)) {
    fail(REASON.shape, [issue("fields.independentSubtasks", "必须是任务数组。", "每个独立任务填写 id、title、prompt 和 taskType；没有则省略该字段。")]);
  }
  const independentIds = independent.map((item, index) => {
    const task = readTask(item, `fields.independentSubtasks[${index}]`);
    const id = text(task.id)!;
    if (frozenIds.has(id)) {
      fail(REASON.contradiction, [issue(
        `fields.independentSubtasks[${index}].id`,
        "独立任务使用了本批验收的原子 ID。",
        "独立派发使用新 ID。宿主按失败项的 repairGuidance 返工，相关后续任务放在 passed 事件的 followUps。",
      )]);
    }
    claimTask(id, `fields.independentSubtasks[${index}].id`);
    return id;
  });
  const authoredTasks = [...subtasks, ...independent];
  if (suppliedTasks && (suppliedTasks.length !== authoredTasks.length
    || authoredTasks.some(task => !isDeepStrictEqual(tasksById.get(text(task.id)!), task)))) {
    fail(REASON.contradiction, [issue("fields.subtasks", "任务定义与逐项归属不一致。", "每项完整任务须唯一关联到通过事件或独立派发，重复填写的任务内容须一致。")]);
  }
  const orderedTasks = suppliedTasks ?? authoredTasks;
  const remainingGoalAssessment = remainingGoalFields(fields.remainingGoalAssessment,
    new Set(subtasks.map(task => text(task.id)!)), new Set(independentIds));
  const decision: Record<string, unknown> = {
    status: "accept",
    ...(context.reviews.length === 1
      ? { reviewEventId: context.reviews[0]?.eventId }
      : { reviewEventIds: context.reviews.map((review) => review.eventId) }),
    reviews,
    ...(fields.progressEstimate !== undefined ? { progressEstimate: fields.progressEstimate } : {}),
    ...(fields.progressPercent !== undefined ? { progressPercent: fields.progressPercent } : {}),
    ...(orderedTasks.length > 0 ? { subtasks: orderedTasks } : {}),
    ...(acceptance !== undefined ? { acceptance } : {}),
    ...(planResults !== undefined ? { acceptancePlanResults: planResults } : {}),
    ...(independentIds.length > 0 ? { independentSubtaskIds: independentIds } : {}),
    ...(remainingGoalAssessment !== undefined ? { remainingGoalAssessment } : {}),
    ...(fields.controls !== undefined ? { controls: fields.controls } : {}),
    ...(fields.nextStepPlan !== undefined ? { nextStepPlan: fields.nextStepPlan } : {}),
  };
  return decision;
}

function buildFromFields(context: LoopPlusDecisionHelperContext, status: LoopPlusDecisionStatus, fields: Record<string, unknown>): Record<string, unknown> {
  let decision: Record<string, unknown>;
  if (status === "accept") decision = buildAccept(context, fields);
  else if (status === "parallel_review") {
    if (!context.allowParallelReview || context.reviews.length < 1 || context.reviews.length > CLONE_REVIEW_EVENT_MAX) {
      fail(REASON.status, [issue("--status", "当前快照未提供可用的并行验收批次。", "改用 accept 并由主任务验收。")]);
    }
    const eventIds = context.reviews.map(review => review.eventId);
    checkEcho(fields.reviewEventId, eventIds.length === 1 ? eventIds[0] : undefined, "fields.reviewEventId");
    checkEcho(fields.reviewEventIds, eventIds.length > 1 ? eventIds : undefined, "fields.reviewEventIds");
    if (eventIds.length === 1 ? fields.reviewEventId !== eventIds[0]
      : !Array.isArray(fields.reviewEventIds) || !isDeepStrictEqual(fields.reviewEventIds, eventIds)) {
      fail(REASON.missing, [issue("fields.reviewEventIds", "必须回填本轮冻结事件 ID。", `按原序填写 ${JSON.stringify(eventIds)}。`)]);
    }
    decision = { status, ...(context.reviews.length === 1
      ? { reviewEventId: context.reviews[0].eventId }
      : { reviewEventIds: context.reviews.map(review => review.eventId) }) };
  }
  else if (status === "dispatch") {
    assertDispatchTasks(fields);
    decision = {
      status,
      subtasks: fields.subtasks,
      ...(fields.controls !== undefined ? { controls: fields.controls } : {}),
      ...(fields.nextStepPlan !== undefined ? { nextStepPlan: fields.nextStepPlan } : {}),
    };
  } else if (status === "completed" && fields.directCompletion === true) {
    if (!context.allowDirectCompletion) {
      fail(REASON.status, [issue("fields.directCompletion", "宿主没有开放直接完成。", "删除 directCompletion，改为填写正常完成证据。")]);
    }
    if (context.reviews.length > 0 || context.acceptancePlanKeys.length > 0) {
      fail(REASON.contradiction, [issue("fields.directCompletion", "当前快照仍有冻结验收或附加审查。", "删除 directCompletion，改为确认验收批次并填写正常完成证据。")]);
    }
    const mixed = ["acceptance", "requirementCoverage", "acceptancePlanResults", "subtasks", "reviews", "controls", "reviewEventId", "reviewEventIds"]
      .filter((key) => fields[key] !== undefined);
    if (mixed.length > 0) {
      fail(REASON.contradiction, [issue("fields.directCompletion", "直接完成不能混入验收或派发字段。", `删除 ${mixed.join("、")}，只保留结论和总结。`)]);
    }
    decision = { status, directCompletion: true, answerConclusion: fields.answerConclusion, finalSummary: fields.finalSummary };
  } else if (status === "completed") {
    if (fields.directCompletion !== undefined) {
      fail(REASON.shape, [issue("fields.directCompletion", "只能为 true 或省略。", "选择直接完成时填 true；否则删除该字段并填写验收证据。")]);
    }
    decision = {
      status,
      ...(context.reviews.length === 1 ? { reviewEventId: context.reviews[0]?.eventId } : {}),
      ...(context.reviews.length > 1 ? { reviewEventIds: context.reviews.map((review) => review.eventId) } : {}),
      answerConclusion: fields.answerConclusion,
      finalSummary: fields.finalSummary,
      acceptance: fields.acceptance,
      requirementCoverage: fields.requirementCoverage,
      ...(fields.acceptancePlanResults !== undefined ? { acceptancePlanResults: fields.acceptancePlanResults } : {}),
    };
  } else if (status === "clarify") {
    decision = { status, clarification: fields.clarification, ...(fields.finalSummary !== undefined ? { finalSummary: fields.finalSummary } : {}) };
  } else if (status === "blocked") {
    // 非空 finalSummary 进入候选 JSON。有效 blocker 时，共用解析器改写成诊断摘要。
    decision = { status, blocker: fields.blocker, finalSummary: requireBlockedFinalSummary(fields) };
  } else if (status === "steer") {
    decision = { status, controls: fields.controls, ...(fields.nextStepPlan !== undefined ? { nextStepPlan: fields.nextStepPlan } : {}) };
  } else {
    decision = { status, ...(fields.nextStepPlan !== undefined ? { nextStepPlan: fields.nextStepPlan } : {}) };
  }
  if (fields.repairSubtaskIds !== undefined) decision.repairSubtaskIds = fields.repairSubtaskIds;
  applyReports(context, status, fields, decision);
  const estimatedRemainingRounds = readEstimatedRemainingRounds(fields);
  if (estimatedRemainingRounds !== undefined) decision.estimatedRemainingRounds = estimatedRemainingRounds;
  return decision;
}

function rejectionField(status: LoopPlusDecisionStatus, parsed: LoopPlusDecisionParseResult, fields: Record<string, unknown>): string {
  if (parsed.decision?.blockerIssue) return "fields.blocker";
  const diagnostic = parsed.validationDiagnostic;
  if (diagnostic) {
    if (diagnostic.field === "subtasks" || diagnostic.field === "subtask") return `fields.${diagnostic.field}`;
    const index = diagnostic.index === undefined ? "" : `[${diagnostic.index}]`;
    return `fields.subtasks${index}.${diagnostic.field}`;
  }
  const review = parsed.reviewFieldDiagnostic;
  if (review) {
    const field = parsed.rejectionReason?.includes("repairAnalysis") ? "repairAnalysis" : review.field;
    return review.index === undefined ? `fields.reviews.${field}` : `fields.reviews[${review.index}].${field}`;
  }
  const reason = parsed.rejectionReason ?? "";
  if (reason.includes("repairSubtaskIds")) return "fields.repairSubtaskIds";
  const evidencePath = /^(reviews\[\d+\]\.(?:checks|acceptancePlanResults))\s/u.exec(reason);
  if (evidencePath) return `fields.${evidencePath[1]}`;
  if (reason.includes("controls") || (status === "steer" && reason.includes("协议校验失败"))) return "fields.controls";
  if (reason.includes("nextStepPlan")) return "fields.nextStepPlan";
  if (reason.includes("progressEstimate") || reason.includes("progressPercent")) {
    return fields.progressEstimate !== undefined ? "fields.progressEstimate" : "fields.progressPercent";
  }
  if (reason.includes("remainingGoalAssessment")) return "fields.remainingGoalAssessment";
  if (reason.includes("finalSummary")) return "fields.finalSummary";
  if (reason.includes("directCompletion")) return "fields.directCompletion";
  if (reason.includes("reportEventIds")) return "fields.reportEventIds";
  if (reason.includes("clarification")) return "fields.clarification";
  return "fields.decision";
}

function parseEnvelope(raw: string, observation: HelperObservation): { context: LoopPlusDecisionHelperContext; fields: Record<string, unknown> } {
  observation.charCount = raw.length;
  if (!raw.trim()) {
    observation.inputShape = raw.length === 0 ? "empty" : "whitespace";
    fail(REASON.json, [issue("stdin", "不是 UTF-8 JSON 对象。", "标准输入只放一个 JSON 对象，包含 context 和 fields。")]);
  }
  if (Buffer.byteLength(raw, "utf8") > MAX_INPUT_BYTES) {
    observation.inputShape = "too_large";
    fail(REASON.size, [issue("stdin", `输入超过 ${MAX_INPUT_BYTES} 字节。`, "只提交当前 context 和 fields，不要粘贴报告正文或会话内容。")]);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    observation.inputShape = "invalid_json";
    fail(REASON.json, [issue("stdin", "不是 UTF-8 JSON 对象。", "标准输入只放一个 JSON 对象，包含 context 和 fields。")]);
  }
  if (!isRecord(parsed)) {
    observation.inputShape = "non_object";
    fail(REASON.shape, [issue("stdin", "顶层必须是对象。", "不要使用数组或字符串包裹。")]);
  }
  if (isRecord(parsed.fields) && Object.keys(parsed.fields).length === 1 && isRecord(parsed.fields.decision)) {
    // 单层表单包装与 fields 本身等价，按解包后的实际字段计算嵌套上限。
    parsed.fields = parsed.fields.decision;
  }
  const waitingOffers = isRecord(parsed.context) ? parsed.context.waitingRepairs : undefined;
  const waitingIds = isRecord(waitingOffers) ? waitingOffers.ids : undefined;
  if (depthOf(parsed) > MAX_NESTING_DEPTH || collectionTooLarge(parsed, waitingIds)) {
    observation.inputShape = "too_large";
    fail(REASON.size, [issue("stdin", "对象嵌套或集合过大。", `嵌套不超过 ${MAX_NESTING_DEPTH} 层，每层集合不超过 ${MAX_COLLECTION_ITEMS} 项。`)]);
  }
  observation.inputShape = "object";
  const context = parseContext(parsed.context);
  observation.batchKey = loopPlusFrozenBatchKey(context.reviews.map((review) => review.eventId), context.reportEventIds);
  if (!isRecord(parsed.fields)) {
    fail(REASON.shape, [issue("fields", "必须是对象。", "模型填写的结论放在 fields；template 可传空对象。")]);
  }
  return { context, fields: parsed.fields };
}

function loggedStatus(status: string): string {
  if (!status) return "";
  return LOOP_PLUS_DECISION_STATUSES.includes(status as LoopPlusDecisionStatus) ? status : "invalid";
}

async function record(entry: {
  operation: string;
  status: string;
  outcome: "ok" | "error";
  reason: ReasonCode;
  inputShape: HelperInputShape;
  charCount: number;
  elapsedMs: number;
  callKey: string;
  batchKey?: string;
}): Promise<void> {
  const payload = {
    phase: "helper_script",
    operation: entry.operation,
    status: loggedStatus(entry.status),
    outcome: entry.outcome,
    reason: entry.reason,
    inputShape: entry.inputShape,
    charCount: entry.charCount,
    elapsedMs: entry.elapsedMs,
    callKey: entry.callKey,
    ...(entry.batchKey ? { batchKey: entry.batchKey } : {}),
  };
  try {
    setDebugLogging(readToolSettings().debug ?? DEBUG_LOGGING_DEFAULT);
    await initLogger();
    if (entry.outcome === "ok") await logInfo("loop-plus-decision-helper", payload);
    else await logError("loop-plus-decision-helper", payload);
    await scheduleLogRetentionCleanup();
  } catch {
    // 日志失败不能改变生成结果或退出码。
  }
}

export async function runLoopPlusDecisionHelper(io: RunIo = {}): Promise<number> {
  const argv = io.argv ?? process.argv.slice(2);
  const stdout = io.stdout ?? ((text) => { process.stdout.write(text); });
  const stderr = io.stderr ?? ((text) => { process.stderr.write(text); });
  const readInput = io.readInput ?? (() => Promise.resolve(fs.readFileSync(0, "utf8")));
  const callKey = randomBytes(6).toString("hex");
  const started = Date.now();
  const observation: HelperObservation = { inputShape: "unused", charCount: 0 };
  const finish = (operation: string, status: string, outcome: "ok" | "error", reason: ReasonCode) => record({
    operation,
    status,
    outcome,
    reason,
    inputShape: observation.inputShape,
    charCount: observation.charCount,
    elapsedMs: Math.max(0, Date.now() - started),
    callKey,
    ...(observation.batchKey ? { batchKey: observation.batchKey } : {}),
  });
  const [command, statusFlag, status = "", receiptFlag, receiptDirectory] = argv;
  const withReceipt = command === "build" && argv.length === 5 && receiptFlag === "--receipt-dir" && !!receiptDirectory;
  if (!COMMANDS.includes(command as HelperCommand) || statusFlag !== "--status" || (argv.length !== 3 && !withReceipt)) {
    const failure = new HelperError(REASON.usage, [issue("argv", "命令无效。", "使用 template --status <status> 或 build --status <status>，并从标准输入读取 JSON。")]);
    stderr(`${failure.message}\n`);
    await finish("usage", "", "error", failure.reason);
    return 2;
  }
  try {
    const input = parseEnvelope(await readInput(), observation);
    assertAllowed(input.context, status);
    if (command === "template") {
      stdout(`${JSON.stringify({
        status, fields: templateFields(input.context, status),
        ...(status === "accept" ? { fieldsDraft: acceptFieldsDraft(input.context) } : {}),
      }, null, 2)}\n`);
      await finish(command, status, "ok", REASON.ok);
      return 0;
    }
    const fields = readBuildFields(input.context, status, input.fields);
    const candidate = buildFromFields(input.context, status, fields);
    const parsed = parseLoopPlusDecisionForFrozenInput(JSON.stringify(candidate), loopPlusHelperParserOptions(input.context));
    if (!parsed.decision || (parsed.decision.status === "blocked" && !parsed.decision.blocker)) {
      const reason = parsed.decision?.blockerIssue ?? parsed.rejectionReason ?? "协议校验失败。";
      fail(REASON.rejected, [issue(rejectionField(status, parsed, fields), reason, "按原因中的字段修正 fields 后重新调用 build。")]);
    }
    if (parsed.decision.status === "blocked" && !parsed.decision.blocker?.constraintSource) {
      fail(REASON.rejected, [issue("fields.blocker.constraintSource", "缺少阻塞依据。", "引用适用要求、项目规则、权限拒绝或实际技术限制。若能自行推进，请改用继续型决策。")]);
    }
    // 宿主读取时会把分析三项编入返工指导。线上协议只传原始步骤，避免再次展开。
    if (parsed.decision.status === "accept" && Array.isArray(candidate.reviews)) {
      for (const [index, review] of (parsed.decision.reviews ?? []).entries()) {
        if (review.acceptance === "failed" && review.repairAnalysis) {
          review.repairGuidance = candidate.reviews[index].repairGuidance;
        }
      }
    }
    let output = JSON.stringify(parsed.decision);
    if (withReceipt) {
      try {
        output = writeLoopPlusDecisionReceipt(receiptDirectory, output);
      } catch {
        fail(REASON.receipt, [issue("--receipt-dir", "无法保存本轮决策。", "核对宿主本次给出的目录参数。若工具无写入权限，去掉该参数重新 build，并提交完整 stdout。")]);
      }
    }
    stdout(`${output}\n`);
    await finish(command, status, "ok", REASON.ok);
    return 0;
  } catch (error) {
    const failure = error instanceof HelperError
      ? error
      : new HelperError(REASON.shape, [issue("helper", "生成过程出现内部错误。", "检查 JSON 字段类型后重试；不要改为手写最终协议。")]);
    stderr(`${failure.message}\n`);
    await finish(command, status, "error", failure.reason);
    return 1;
  }
}

if (require.main === module) {
  runLoopPlusDecisionHelper().then((code) => {
    process.exitCode = code;
  }).catch(() => {
    process.exitCode = 1;
  });
}
