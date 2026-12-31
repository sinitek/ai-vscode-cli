import type { PiInteractiveRunner, PiState } from "../interactive/piRunner";
import { PI_THINKING_LEVELS, type PiThinkingLevel } from "../config/piConfig";
import type { VibeNativeOptions } from "./vibeDelegationNativeOptions";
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
  captureNative: boolean;
  nativeOptions: VibeNativeOptions | null;
};

const sessions = new WeakMap<PiInteractiveRunner, RunnerSession>();

export function bindPiSessionOptions(runner: PiInteractiveRunner, configId: string | null, captureNative = false): void {
  const session = sessions.get(runner);
  if (!session || session.configId !== configId) {
    sessions.set(runner, { configId, pending: Promise.resolve(), captureNative, nativeOptions: null });
  } else if (captureNative) {
    session.captureNative = true;
  }
}

export function readPiNativeOptions(runner: PiInteractiveRunner, configId: string | null): VibeNativeOptions | null {
  const session = sessions.get(runner);
  return session?.configId === configId && runner.status.kind === "ready" ? session.nativeOptions : null;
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

export async function applyVibePiSessionSelection(
  runner: PiInteractiveRunner,
  initial: PiState,
  model: string | null,
  thinking: string | null,
  isCurrent: () => boolean,
): Promise<void> {
  const assertCurrent = () => {
    if (!isCurrent()) throw Object.assign(new Error("Pi 委派的目标会话已变化。"), { code: "STALE_OPTIONS" });
  };
  assertCurrent();
  if (model !== null && (!initial.model || modelRef(initial.model) !== model)) {
    const candidate = (await runner.getAvailableModels()).find((value) => modelRef(value) === model);
    assertCurrent();
    if (!candidate) throw Object.assign(new Error("Pi 原生会话未公告所选模型。"), { code: "INVALID_OPTION" });
    await runner.setModel(candidate);
  }
  const state = await runner.getState();
  assertCurrent();
  if (state.sessionId !== initial.sessionId) {
    throw Object.assign(new Error("Pi 委派的原生会话已变化。"), { code: "STALE_OPTIONS" });
  }
  if (thinking !== null) {
    const values = await runner.getAvailableThinkingLevels().catch(() => null);
    assertCurrent();
    if (!values?.includes(thinking)) {
      throw Object.assign(new Error("Pi 原生会话未公告所选思考力度。"), { code: "INVALID_OPTION" });
    }
    if (state.thinkingLevel !== thinking) await runner.setThinkingLevel(thinking);
  }
  assertCurrent();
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
    session.nativeOptions = null;
    const state = await runner.getState();
    const models = await runner.getAvailableModels();
    const currentModel = state.model ? modelRef(state.model) : null;
    const available = models.some((model) => modelRef(model) === currentModel);
    const modelOptions = models.map((model) => ({ value: modelRef(model), provider: model.provider, id: model.id, label: model.name || model.id }));
    const nativeLevels = session.captureNative && currentModel
      ? await runner.getAvailableThinkingLevels().catch(() => null) : null;
    // Pi versions differ in whether they implement the discovery RPC. Keep the
    // extension's stable native levels instead of making the model panel depend
    // on get_available_thinking_levels completing.
    const thinkingLevels = available ? [...PI_THINKING_LEVELS] : [];
    if (!isCurrent() || sessions.get(runner) !== session
      || (typeof state.sessionId === "string" && state.sessionId !== binding.sessionId)) return;
    if (session.captureNative && state.sessionId === binding.sessionId) {
      session.nativeOptions = {
        model: currentModel, modelOptions, thinkingMode: state.thinkingLevel || null,
        thinkingLevels: nativeLevels ?? [],
        thinkingStatus: nativeLevels !== null ? "ready" : state.model?.reasoning === false ? "unsupported" : "unknown",
      };
    }
    publish({
      type: "piSessionOptions", ...binding,
      models: modelOptions,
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
    session.nativeOptions = null;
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
