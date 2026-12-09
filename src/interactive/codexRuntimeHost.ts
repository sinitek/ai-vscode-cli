// Extension Host adapter only. Node consumers import the Core modules directly.
import { getMacTaskShell } from "../cli/config";
import { logInfo, logError, logPromptAppendDiagnostic } from "../logger";
import { readToolSettings, resolveLoopPlusCloneReviewEnabled } from "../toolSettings";
import { freezeCodexRuntimePorts, type CodexRuntimePorts } from "./codexRuntimePorts";

export function captureCodexHostRuntime(): CodexRuntimePorts {
  return freezeCodexRuntimePorts({
    macTaskShell: getMacTaskShell(),
    logInfo,
    logError,
    logPromptAppendDiagnostic,
    isLoopPlusCloneReviewEnabled: () => resolveLoopPlusCloneReviewEnabled(readToolSettings().loopPlusCloneReviewEnabled),
  });
}
