import type { ContextCompactionPreparedRun, ContextCompactionRunnerManager } from "./types";

export async function withActiveCompactionRunner<TResult>(
  manager: ContextCompactionRunnerManager,
  { cli, sessionId }: Pick<ContextCompactionPreparedRun, "cli" | "sessionId">,
  operation: () => Promise<TResult>
): Promise<TResult> {
  manager.beginActiveRun(cli, sessionId);
  try {
    return await operation();
  } finally {
    manager.endActiveRun(cli, sessionId);
  }
}
