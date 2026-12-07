import type { LoopPlusControlDecision } from "../loopPlusDecision";
import type { LoopSubtaskDecision } from "../loopTaskStore";

/** Shared inheritance policy for the replaceable fields of a controlled subtask. */
export type LoopPlusControlledFields = Pick<LoopSubtaskDecision,
  "dependsOn" | "conflictGroup" | "writeFiles" | "taskType" | "codingDelivery" | "requiresAcceptance">;

/**
 * Resolve only the shared field policy. Projections intentionally decide their own
 * legacy fallback, defaults, and optional-property shape.
 */
export function resolveLoopPlusControlledFields(
  control: Pick<LoopPlusControlDecision, "dependsOn" | "conflictGroup" | "writeFiles" | "taskType" | "codingDelivery" | "requiresAcceptance">,
  previous?: Pick<LoopSubtaskDecision, "dependsOn" | "conflictGroup" | "writeFiles" | "taskType" | "codingDelivery" | "requiresAcceptance">,
  legacyDependsOn?: readonly string[],
): LoopPlusControlledFields {
  const taskType = control.taskType ?? previous?.taskType;
  return {
    dependsOn: [...(control.dependsOn ?? previous?.dependsOn ?? legacyDependsOn ?? [])],
    conflictGroup: control.conflictGroup ?? previous?.conflictGroup,
    writeFiles: control.writeFiles ?? previous?.writeFiles,
    taskType,
    // An explicit classification starts a fresh delivery declaration. Without a
    // new classification, an omitted flag inherits the existing declaration.
    codingDelivery: control.taskType
      ? control.codingDelivery
      : control.codingDelivery ?? previous?.codingDelivery,
    // A new reprompt is a fresh acceptance decision; omission stays undefined.
    requiresAcceptance: control.requiresAcceptance,
  };
}
