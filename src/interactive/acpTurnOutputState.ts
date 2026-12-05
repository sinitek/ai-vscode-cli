import { acceptAcpIncrementalText } from "./acpSessionProtocol";

/** Output deduplication state scoped to ACP turns; process/turn control stays with each runner. */
export class AcpTurnOutputState<TToolState> {
  private readonly text = new Map<string, string>();
  private readonly tools = new Map<string, TToolState>();
  private readonly retiredMessages = new Set<string>();
  private readonly retiredTools = new Set<string>();
  private taskListSignature = "";

  public beginTurn(): void {
    for (const id of this.text.keys()) this.retiredMessages.add(id);
    for (const id of this.tools.keys()) this.retiredTools.add(id);
    this.text.clear();
    this.tools.clear();
    this.taskListSignature = "";
  }

  public acceptText(key: string, value: string): string | null {
    if (this.retiredMessages.has(key)) return null;
    return acceptAcpIncrementalText(this.text, key, value);
  }

  public projectTool<TUpdate extends { toolCallId: string }, TTrace>(
    update: TUpdate,
    project: (previous: TToolState | undefined, update: TUpdate) => { state: TToolState; trace: TTrace | null },
  ): TTrace | null {
    if (this.retiredTools.has(update.toolCallId)) return null;
    const projected = project(this.tools.get(update.toolCallId), update);
    this.tools.set(update.toolCallId, projected.state);
    return projected.trace;
  }

  public shouldEmitTaskList(items: unknown): boolean {
    const signature = JSON.stringify(items);
    if (signature === this.taskListSignature) return false;
    this.taskListSignature = signature;
    return true;
  }
}
