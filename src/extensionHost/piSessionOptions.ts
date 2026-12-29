import type { PiInteractiveRunner } from "../interactive/piRunner";
import { PI_THINKING_LEVELS, type PiThinkingLevel } from "../config/piConfig";
export { resolvePiProfileOptions } from "../config/piConfig";

export type PiSessionBinding = {
  tabId: string;
  sessionId: string | null;
  configId: string | null;
};

export type PiSessionOptionsChange = { model: string } | { level: string };
export type PiLaunchSelection = { model?: string; thinking?: import("../config/piConfig").PiThinkingPreference };
export type PiPendingSelection = PiLaunchSelection & { applied: () => void };

type RunnerSession = {
  configId: string | null;
  pending: Promise<unknown>;
};

const sessions = new WeakMap<PiInteractiveRunner, RunnerSession>();

export function bindPiSessionOptions(runner: PiInteractiveRunner, configId: string | null): void {
  if (sessions.get(runner)?.configId !== configId) {
    sessions.set(runner, { configId, pending: Promise.resolve() });
  }
}

export function hasPiSessionOptions(runner: PiInteractiveRunner, configId: string | null): boolean {
  return runner.status.kind === "ready" && sessions.get(runner)?.configId === configId;
}

function modelRef(model: { provider: string; id: string }): string {
  return model.provider + "/" + model.id;
}

async function selectPiModel(runner: PiInteractiveRunner, model: string, assertCurrent: () => void): Promise<void> {
  const selected = (await runner.getAvailableModels()).find((candidate) => modelRef(candidate) === model);
  if (!selected) throw new Error("Pi 当前会话未公告所选模型，请检查档案和认证。");
  assertCurrent();
  await runner.setModel(selected);
}

export async function applyPiPendingSelection(
  runner: PiInteractiveRunner,
  selection: PiPendingSelection,
  isCurrent: () => boolean,
): Promise<void> {
  const assertCurrent = () => {
    if (!isCurrent()) throw new Error("Pi 会话已变化，请在当前会话重试。");
  };
  if (selection.model) await selectPiModel(runner, selection.model, assertCurrent);
  if (selection.thinking) {
    assertCurrent();
    // Pi applies its own model-specific clamping to a requested launch level.
    await runner.setThinkingLevel(selection.thinking);
  }
  assertCurrent();
  selection.applied();
}

export function syncPiSessionOptions(
  runner: PiInteractiveRunner,
  binding: PiSessionBinding,
  isCurrent: () => boolean,
  publish: (message: Record<string, unknown>) => void,
  change?: PiSessionOptionsChange,
  rememberThinking?: (model: string, level: string) => void,
): Promise<void> {
  const session = sessions.get(runner);
  if (!session || session.configId !== binding.configId) return Promise.resolve();
  const assertCurrent = (): void => {
    if (!isCurrent()) throw new Error("Pi 会话已变化，请在当前会话重试。");
  };
  const snapshot = async (): Promise<void> => {
    const state = await runner.getState();
    const models = await runner.getAvailableModels();
    const currentModel = state.model ? modelRef(state.model) : null;
    const available = models.some((model) => modelRef(model) === currentModel);
    // Pi versions differ in whether they implement the discovery RPC. Keep the
    // extension's stable native levels instead of making the model panel depend
    // on get_available_thinking_levels completing.
    const thinkingLevels = available ? [...PI_THINKING_LEVELS] : [];
    if (!isCurrent()) return;
    publish({
      type: "piSessionOptions", ...binding,
      models: models.map((model) => ({ value: modelRef(model), provider: model.provider, id: model.id, label: model.name || model.id })),
      currentModel: available ? currentModel : null,
      thinkingLevels, currentThinking: state.thinkingLevel,
    });
  };
  const pending = session.pending.then(async () => {
    if (!change) {
      if (isCurrent()) await snapshot();
      return;
    }
    assertCurrent();
    try {
      if ("model" in change) {
        await selectPiModel(runner, change.model, assertCurrent);
      } else {
        if (!PI_THINKING_LEVELS.includes(change.level as PiThinkingLevel)) {
          throw new Error("Pi 当前模型未公告所选思考力度。");
        }
        assertCurrent();
        await runner.setThinkingLevel(change.level);
        const selectedModel = await runner.getState();
        assertCurrent();
        if (selectedModel.model) rememberThinking?.(modelRef(selectedModel.model), change.level);
      }
    } catch (error) {
      if (isCurrent()) await snapshot().catch(() => undefined);
      throw error;
    }
    if (isCurrent()) await snapshot();
  });
  session.pending = pending.catch(() => undefined);
  return pending;
}
