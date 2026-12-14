import type { LoopProgressEstimate } from "../loopProgressEstimate";
import type { LoopPlusDecision, LoopPlusDecisionStatus } from "../loopPlusDecision";
import { buildLoopBlockerSummary, LOOP_PLUS_BLOCKER_EXAMPLE } from "../loopBlocker";
import type { LoopPlusAcceptancePlanResult } from "../loopPlusDecision";
import {
  deriveLoopPlusAcceptanceItemPassed,
  getLoopPlusDefaultAcceptanceCriteria,
  usesLoopPlusAcceptanceCriteria,
} from "../loopPlusAcceptancePolicy";
import { getLoopPlusDefaultAcceptanceCheckNames, loopPlusExecutionFailureCheck } from "../loopPlusSchedulerRules";
import type { LoopSubtaskDecision } from "../loopTaskStore";
import type { LoopPlusExecutionRecord, LoopPlusReviewItem } from "../loopPlusScheduler";

export const LOOP_PLUS_EXAMPLE_SUBTASK_PROMPT = [
  "Implement this independent change; preserve the agreed contract.",
  "Suggested scope: src/example-backend.ts, not a hard limit; explain necessary edits elsewhere.",
  "Review the diff against the contract and report changes and gaps.",
].join(" ");

export const LOOP_PLUS_ACCEPTANCE_REASON_EXAMPLES: Record<string, string> = {
  "dispatched work": "交付结果覆盖本任务的派发要求",
  contracts: "该历史任务的调用方仍符合原约定",
  tests: "报告记录导出用例通过",
  artifacts: "启动记录显示服务已就绪",
  "unauthorized changes": "历史交付没有超出授权范围",
  "omissions and regressions": "历史任务适用场景验证通过",
};

export type LoopPlusProtocolExampleInput = {
  statuses: readonly LoopPlusDecisionStatus[];
  eventIds: readonly string[];
  reportEventIds: readonly string[];
  reportOnly: boolean;
  allowParallelReview: boolean;
  acceptancePolicyVersion?: import("../loopPlusAcceptancePolicy").LoopPlusAcceptancePolicyVersion;
  acceptancePlanResults: readonly LoopPlusAcceptancePlanResult[];
  dispatchCount: number;
  executionFailedEventIds: ReadonlySet<string>;
  interruptedSubtaskId?: string;
  controlTarget?: string;
  running: readonly Pick<LoopPlusExecutionRecord, "subtaskId" | "dependsOn">[];
};

type ExampleDecision = LoopPlusDecision & { progressEstimate?: LoopProgressEstimate };
type StatusFactory = (input: LoopPlusProtocolExampleInput) => ExampleDecision;

export function createLoopPlusExampleCriteria(
  definitions: ReturnType<typeof getLoopPlusDefaultAcceptanceCriteria>,
  failHigh = false,
) {
  let failedHigh = false;
  return definitions.map((criterion) => {
    const passed = criterion.priority === "high" && !(failHigh && !failedHigh);
    if (criterion.priority === "high" && !passed) failedHigh = true;
    return {
      id: criterion.id,
      priority: criterion.priority,
      passed,
      detail: `示例证据：${criterion.label}${criterion.priority === "high" ? "" : "（未通过仅作建议）"}`,
    };
  });
}

function acceptanceChecks(input: LoopPlusProtocolExampleInput, executionFailed = false) {
  const priorityPolicy = usesLoopPlusAcceptanceCriteria(input.acceptancePolicyVersion);
  return getLoopPlusDefaultAcceptanceCheckNames(input.acceptancePolicyVersion ?? 1).map((name) => {
    const failed = executionFailed && name === loopPlusExecutionFailureCheck(input.acceptancePolicyVersion);
    const criteria = priorityPolicy
      ? createLoopPlusExampleCriteria(getLoopPlusDefaultAcceptanceCriteria(name, input.acceptancePolicyVersion), failed)
      : undefined;
    return {
      name,
      passed: criteria ? deriveLoopPlusAcceptanceItemPassed(criteria) : !failed,
      detail: failed ? (name === "tests" ? "导出用例断言失败" : "执行未完成，缺少导出功能")
        : LOOP_PLUS_ACCEPTANCE_REASON_EXAMPLES[name] ?? "该项符合冻结验收策略的历史结论",
      ...(criteria ? { criteria } : {}),
    };
  });
}

function exampleSubtask(): LoopSubtaskDecision {
  return {
    id: "example-subtask",
    title: "Example backend coding subtask",
    prompt: LOOP_PLUS_EXAMPLE_SUBTASK_PROMPT,
    progressWeightPercent: 10,
    taskType: "backend",
    requiresAcceptance: true,
    dependsOn: [],
    conflictGroup: "example-backend-scope",
    writeFiles: ["src/example-backend.ts"],
  };
}

function parallelFrontendSubtask(): LoopSubtaskDecision {
  return {
    id: "example-frontend-subtask",
    title: "Example independent frontend coding subtask",
    prompt: [
      "Implement this independent frontend change; preserve the UI contract and avoid the backend scope.",
      "Suggested scope: src/example-frontend.ts, not a hard limit; explain necessary edits elsewhere and report check results.",
    ].join(" "),
    progressWeightPercent: 10,
    taskType: "frontend",
    requiresAcceptance: true,
    conflictGroup: "example-frontend-scope",
    writeFiles: ["src/example-frontend.ts"],
  };
}

function parallelSupportSubtasks(): LoopSubtaskDecision[] {
  return [
    {
    id: "example-local-log-subtask",
    title: "Example low-risk local log edit",
    prompt: "Add the fixed, non-sensitive message with the existing logger in src/example-worker.ts; don't log payloads or change control flow. Check the diff and report verification.",
    progressWeightPercent: 10,
    taskType: "backend",
    requiresAcceptance: false,
    conflictGroup: "example-worker-scope",
    writeFiles: ["src/example-worker.ts"],
    },
    {
    id: "example-verification-report-subtask",
    title: "Example bounded verification report",
    prompt: "Run the named check only; don't edit files. Report the command, scope, result, and gaps.",
    progressWeightPercent: 10,
    taskType: "general",
    requiresAcceptance: false,
    conflictGroup: "example-report-scope",
    writeFiles: [],
    },
  ];
}

function dispatchExample(input: LoopPlusProtocolExampleInput): ExampleDecision {
  const task = exampleSubtask();
  const replacement = input.eventIds.length === 0 && input.dispatchCount === 0
    ? input.running.find((record) => record.subtaskId === input.interruptedSubtaskId)
    : undefined;
  return {
    status: "dispatch",
    subtasks: replacement
      ? [{ ...task, id: `${replacement.subtaskId}-replacement`, dependsOn: [...(replacement.dependsOn ?? [])] }]
      : [task, parallelFrontendSubtask(), ...parallelSupportSubtasks()].slice(0, input.dispatchCount),
    ...(replacement ? { controls: [{ id: replacement.subtaskId, action: "close", reason: "已核对后继依赖，本轮新任务接替剩余交付。" }] } : {}),
  };
}

function acceptExample(input: LoopPlusProtocolExampleInput): ExampleDecision {
  const eventIds = input.eventIds.slice();
  const confirmation = eventIds.length > 1 ? { reviewEventIds: eventIds } : { reviewEventId: eventIds[0] };
  if (input.allowParallelReview) {
    return {
      status: "accept",
      ...confirmation,
      reviews: eventIds.map((reviewEventId) => ({
        reviewEventId,
        acceptance: "cancelled",
        reason: "用户已明确撤销本批全部交付。",
      })),
    };
  }

  const acceptSubtasks = [parallelFrontendSubtask(), ...parallelSupportSubtasks()].slice(0, Math.min(2, input.dispatchCount));
  const reviews = eventIds.map((reviewEventId) => {
    const executionFailed = input.executionFailedEventIds.has(reviewEventId);
    return {
      reviewEventId,
      acceptance: executionFailed ? "failed" as const : "passed" as const,
      reason: executionFailed ? "执行未完成，需按失败检查修复" : "实现与派单要求一致，已核对交付物",
      ...(executionFailed ? { repairGuidance: "读取本事件报告，修复失败检查指出的问题并执行对应复验。" } : {}),
      checks: acceptanceChecks(input, executionFailed),
      ...(input.acceptancePlanResults.length > 0 ? { acceptancePlanResults: [...input.acceptancePlanResults] } : {}),
    };
  });
  return {
    status: "accept",
    progressEstimate: { delivered: 3, implementation: 4, verification: 2, rework: 1 },
    ...confirmation,
    reviews,
    subtasks: acceptSubtasks,
    ...(acceptSubtasks.length > 0 ? { independentSubtaskIds: acceptSubtasks.map((item) => item.id!) } : {}),
  };
}

function completedExample(input: LoopPlusProtocolExampleInput): ExampleDecision {
  return {
    status: "completed",
    answerConclusion: "The main decision and any required work meet the original request.",
    finalSummary: "Describe the actual regression checks, coverage and results for the complete delivery.",
    ...(input.eventIds.length === 1 ? {
      reviewEventId: input.eventIds[0],
      acceptance: {
        passed: true,
        summary: "All acceptance checks passed.",
        checks: acceptanceChecks(input),
      },
      requirementCoverage: [{
        name: "root request",
        passed: true,
        detail: "Each original requirement is covered with passing evidence.",
      }],
      ...(input.acceptancePlanResults.length > 0 ? { acceptancePlanResults: [...input.acceptancePlanResults] } : {}),
    } : {}),
  };
}

const STATUS_FACTORIES: Record<LoopPlusDecisionStatus, StatusFactory> = {
  dispatch: dispatchExample,
  accept: acceptExample,
  parallel_review: (input) => ({
    status: "parallel_review",
    ...(input.eventIds.length === 1 ? { reviewEventId: input.eventIds[0] } : { reviewEventIds: [...input.eventIds] }),
  }),
  wait: () => ({ status: "wait" }),
  steer: (input) => ({
    status: "steer",
    controls: [{
      ...(input.controlTarget === undefined ? {} : { id: input.controlTarget }),
      action: "reprompt",
      title: "接续未完成的工作并验证",
      prompt: input.interruptedSubtaskId
        ? "核对上次 attempt 的报告和已有产物，从最后确认的进度继续剩余交付。核对改动，在沟通文件记录产物和验收证据。"
        : "Fix the failed branch without changing the public contract; review the diff and report the result.",
    } as NonNullable<LoopPlusDecision["controls"]>[number]],
  }),
  blocked: () => ({
    status: "blocked",
    blocker: LOOP_PLUS_BLOCKER_EXAMPLE,
    finalSummary: buildLoopBlockerSummary(LOOP_PLUS_BLOCKER_EXAMPLE, "event_driven"),
  }),
  clarify: () => ({
    status: "clarify",
    finalSummary: "The root request is ambiguous, so the user must choose the scope before dispatch.",
    clarification: {
      interactionId: "example-scope-clarification",
      title: "Confirm the scope",
      instruction: "This choice changes the plan. Submit the form and the main task will continue.",
      submitLabel: "Submit",
      cancelLabel: "Reject",
      formFields: [{
        id: "scope",
        label: "Scope",
        type: "radio",
        required: true,
        options: [{ label: "API only", value: "api" }, { label: "API and callers", value: "api-and-callers" }],
      }],
    },
  }),
  completed: completedExample,
};

const DEFAULT_PROGRESS_ESTIMATE: LoopProgressEstimate = { delivered: 3, implementation: 4, verification: 2, rework: 1 };

export function createLoopPlusProtocolExamples(input: LoopPlusProtocolExampleInput): LoopPlusDecision[] {
  return input.statuses.map((status) => {
    const example = STATUS_FACTORIES[status](input);
    return {
      ...example,
      progressEstimate: example.progressEstimate ?? { ...DEFAULT_PROGRESS_ESTIMATE },
      ...(status !== "parallel_review" && (input.reportEventIds.length > 0 || input.reportOnly)
        ? { reportEventIds: [...input.reportEventIds] }
        : {}),
    };
  });
}
