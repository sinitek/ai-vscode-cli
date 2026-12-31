import assert = require("node:assert/strict");
import test = require("node:test");

import { installVscodeMock } from "../vscodeMock";
import type { KimiStreamHandlers } from "../../interactive/kimiRunner";
import type { InteractiveTurnAttemptPort } from "../../extensionHost/interactiveTurnStrategy";

installVscodeMock();

const { createKimiCodeInteractiveTurnStrategy } = require("../../extensionHost/interactiveTurnKimi") as typeof import("../../extensionHost/interactiveTurnKimi");
const { KimiInteractiveRunner } = require("../../interactive/kimiRunner") as typeof import("../../interactive/kimiRunner");

test("Kimi native delegation rejects before session/prompt without a verifiable read-only boundary", async (context) => {
  const sessionId = "session_kimi_delegation";
  const snapshot = {
    model: "kimi-model",
    thinking: "high",
    modeId: "yolo",
    modelOptions: ["kimi-model"],
    thinkingOptions: ["off", "high"],
    modeOptions: ["default", "plan", "auto", "yolo"],
  };
  let promptCalls = 0;
  let verifyCalls = 0;
  let currentSessionId: string | null = null;
  const tab = { cli: "kimi-code" as const, sessionId: null as string | null };
  context.mock.method(KimiInteractiveRunner.prototype, "start", async () => ({
    acpSessionId: sessionId, resumed: false, retainedLocalSessionId: null,
  }));
  context.mock.method(KimiInteractiveRunner.prototype, "setModel", async () => snapshot);
  context.mock.method(KimiInteractiveRunner.prototype, "setThinkingMode", async () => snapshot);
  context.mock.method(KimiInteractiveRunner.prototype, "getConfigSnapshot", () => snapshot);
  context.mock.method(KimiInteractiveRunner.prototype, "getThinkingAdvertisement", () => "ready" as const);
  context.mock.method(KimiInteractiveRunner.prototype, "getSessionInfo", () => ({
    acpSessionId: sessionId, resumed: false, retainedLocalSessionId: null,
  }));
  context.mock.method(KimiInteractiveRunner.prototype, "isReusable", () => true);
  context.mock.method(KimiInteractiveRunner.prototype, "prompt", async (_text: string, _handlers?: KimiStreamHandlers) => {
    promptCalls += 1;
    return { stopReason: "end_turn" };
  });
  context.mock.method(KimiInteractiveRunner.prototype, "dispose", () => undefined);
  const interactiveRunnerManager = {
    getOrCreateKimiCodeRunner: () => new KimiInteractiveRunner({ cwd: "/authorized/workspace", command: "kimi", env: {} }),
    hasKimiCodeRunner: () => true,
    setRunner: () => undefined,
    detachRunner: () => undefined,
  };
  const port = {
    kimiLaunch: { agentArgs: [], env: {}, modeId: "yolo", modelAlias: "kimi-model", thinkingValue: "high" },
    kimiModelWire: "kimi-model",
    cwd: "/authorized/workspace",
    commandForRunner: "kimi",
    configFingerprint: "kimi-profile-revision",
    thinkingMode: "high",
    interactiveMode: "coding",
    originalSessionId: null,
    uiSessionId: null,
    tabId: "kimi-child-tab",
    runId: "kimi-child-run",
    attemptPrompt: "read the authorized workspace",
    stopFn: () => undefined,
    interactiveRunsByTabId: new Map(),
    interactiveRunnerManager,
    vibeNativeTurn: {
      profile: { cli: "kimi-code" as const, workspaceKey: "workspace", configId: "kimi-profile", profileRevision: "revision-1" },
      isCurrent: () => true,
      readSelection: async () => ({ ready: true, configId: "kimi-profile", revision: "revision-1" }),
      child: {
        model: "kimi-model",
        thinkingMode: "high",
        verifyBeforeSend: async () => {
          verifyCalls += 1;
        },
      },
    },
    getConversationTabById: () => tab,
    updateSessionForNewRun: (newId: string) => {
      currentSessionId = newId;
      tab.sessionId = newId;
      (port as { uiSessionId: string | null }).uiSessionId = newId;
    },
    setStopCurrentTurn: () => undefined,
    syncInteractiveRunEntry: () => undefined,
    isCurrentRunActive: () => true,
    sendPanelMessage: () => undefined,
    appendAssistantChunkForTab: () => undefined,
    appendTraceMessageForTab: () => undefined,
    appendTraceLog: () => undefined,
    appendDebugStdout: () => undefined,
    appendDebugEvent: () => undefined,
    appendSystemMessageForTab: () => undefined,
    updateProcessTitle: () => undefined,
    updateSubagentProgress: () => undefined,
    settleInteractiveAttempt: async () => "return" as const,
    resolveInteractiveMappedId: () => null,
    upsertInteractiveMapping: () => undefined,
    createMessageId: () => "message",
    logInfo: () => undefined,
    t: (key: string) => key,
  } as unknown as InteractiveTurnAttemptPort & { uiSessionId: string | null };

  await assert.rejects(
    createKimiCodeInteractiveTurnStrategy().runAttempt(port),
    (error: unknown) => (error as { code?: string }).code === "PERMISSION_UNAVAILABLE",
  );
  assert.equal(currentSessionId, sessionId);
  assert.equal(promptCalls, 0);
  assert.equal(verifyCalls, 0);
});
