import { randomUUID } from "node:crypto";
import { relative } from "node:path";
import { applyPiPendingSelection, applyVibePiSessionSelection, bindPiSessionOptions, readPiNativeOptions, syncPiSessionOptions } from "./piSessionOptions";
import { createPiReplayStream, projectPiToolCompletion, projectPiToolInstruction } from "../interactive/piReplay";
import type { InteractiveTurnAttemptPort, InteractiveTurnStrategy } from "./interactiveTurnStrategy";
import { piCompletedAssistantText, recordPiReviewBinding } from "./loopPlusPiReviewTransport";
import { logPiPromptLifecycle } from "../logger";
import { assertVibeNativeTargetCurrent, publishVibeDelegationNativeOptions, requestedVibeNativeThinking, verifyVibeDelegationNativeSend } from "./vibeDelegationNativeOptions";

export function createPiInteractiveTurnStrategy(): InteractiveTurnStrategy {
  return {
    async runAttempt(port: InteractiveTurnAttemptPort) {
      const profile = port.piProfile;
      if (!profile) throw new Error("Pi profile was not prepared for this run.");
      const uiSessionIdAtStart = port.uiSessionId;
      const session = port.piSession;
      const nativeTurn = port.vibeNativeTurn;
      const peer = nativeTurn || port.loopPlusMain || port.loopPlusReviewBinding ? undefined : port.loopPeerPi;
      const sessionPath = session?.fork ? null : session?.sessionPath ?? null;
      assertVibeNativeTargetCurrent(nativeTurn, !port.originalSessionId && !uiSessionIdAtStart && !sessionPath && !session?.fork);
      const args = [...port.args];
      if (session?.fork && session.sessionPath) args.push("--fork", session.sessionPath);
      const manager = port.interactiveRunnerManager;
      // Reopen the original session file in a fresh process for every pipe binding.
      const configFingerprint = JSON.stringify([port.configFingerprint, profile.globalRulesFingerprint, ...(peer ? [randomUUID()] : [])]);
      const cwd = port.cwd ?? process.cwd();
      const env = { ...process.env, ...(port.piEnvOverrides ?? {}) };
      await manager.waitForPendingDisposal("pi", uiSessionIdAtStart ?? port.runId);
      const runner = manager.getOrCreatePiRunner({
        sessionId: uiSessionIdAtStart ?? port.runId,
        configFingerprint,
        command: port.commandForRunner,
        args,
        cwd,
        thinkingMode: port.thinkingMode,
        interactiveMode: port.interactiveMode,
        model: port.selectedModel,
        sessionPath,
        vibeReadOnlyWorkspaceRoot: nativeTurn?.child ? cwd : undefined,
        loopPeerPi: peer,
        env,
      });
      await manager.waitForPendingDisposal("pi", uiSessionIdAtStart ?? port.runId);

      let started = false;
      let acceptingChildAppend = false;
      let sawAssistantText = false;
      let completedAssistantText = false;
      let lastActivityAt = 0;
      let assistantMessageSequence = 0;
      const thinkingContentByIndex = new Map<string, string>();
      const toolInstructions = new Map<string, string>();
      const isCurrent = (): boolean => {
        const tab = port.getConversationTabById(port.tabId);
        const entry = port.interactiveRunsByTabId.get(port.tabId);
        return port.isCurrentRunActive() && entry?.runId === port.runId
          && tab?.cli === "pi" && tab.sessionId === port.uiSessionId
          && (!port.uiSessionId || manager.hasPiRunner(port.uiSessionId, runner));
      };
      let usageRequestSequence = 0;
      const sendUsage = async (): Promise<void> => {
        const sequence = ++usageRequestSequence;
        const usage = await runner.getContextUsage().catch(() => null);
        if (sequence !== usageRequestSequence || !isCurrent()) return;
        port.sendPanelMessage({
          type: "contextTokenUsage", tabId: port.tabId,
          tokensInContextWindow: usage?.tokens ?? null,
          modelContextWindow: usage && usage.contextWindow > 0 ? usage.contextWindow : null,
          contextWindowSource: "pi-native",
        });
      };

      port.setStopCurrentTurn(() => { void runner.abort().catch(() => undefined); });
      port.setPromptAppender?.(async (prompt, imagePaths, onAccepted, verifyBeforeSend) => {
        if (!isCurrent() || !started) throw new Error("Pi stream is not ready for appended input. Your text is still available to resend.");
        if (imagePaths.length) throw new Error("Pi append currently supports text only. Your text is still available to resend.");
        const state = await runner.getState();
        if (!isCurrent()) throw new Error("Pi session or tab changed before the append was sent. Your text is still available to resend.");
        verifyBeforeSend?.();
        // A peer reminder belongs to the currently streaming turn only.
        if (!verifyBeforeSend && state.pendingMessageCount > 0) await runner.followUp(prompt);
        else if (state.isStreaming) await runner.steer(prompt);
        else throw new Error("Pi is no longer accepting appended input. Your text is still available to resend.");
        onAccepted();
      });
      port.syncInteractiveRunEntry(port.stopFn);

      const wasReady = runner.status.kind === "ready";
      assertVibeNativeTargetCurrent(nativeTurn, !wasReady && port.isCurrentRunActive());
      const state = wasReady ? await runner.getState() : await runner.start();
      assertVibeNativeTargetCurrent(nativeTurn, port.isCurrentRunActive());
      const continuationPath = port.piContinuationSessionPath;
      const assertContinuationCurrent = () => {
        if (!continuationPath) return;
        const mapped = uiSessionIdAtStart && port.resolveInteractiveMappedId("pi", uiSessionIdAtStart);
        if (!isCurrent() || !mapped || relative(mapped, continuationPath) !== ""
          || !state.sessionFile || relative(state.sessionFile, continuationPath) !== "") {
          throw new Error("原 Pi 会话或映射已变化，委派回传已停止。");
        }
      };
      assertContinuationCurrent();
      if (state.sessionId !== uiSessionIdAtStart) {
        port.updateSessionForNewRun(state.sessionId);
      }
      const activeSessionId = port.uiSessionId ?? state.sessionId;
      const managerSessionId = uiSessionIdAtStart ?? port.runId;
      if (managerSessionId !== activeSessionId) manager.detachRunner("pi", managerSessionId, runner);
      const bindSession = (file: string | null) => {
        // The live process has already consumed the one-time --fork argument.
        manager.setRunner("pi", activeSessionId, runner, port.thinkingMode, port.interactiveMode, port.selectedModel, {
          configFingerprint,
          command: port.commandForRunner,
          args: port.args,
          cwd,
          localSessionId: file,
          env,
        });
        if (port.uiSessionId && file && !continuationPath) port.upsertInteractiveMapping("pi", port.uiSessionId, file);
      };
      const nativeSessionPath = state.sessionFile || null;
      bindSession(nativeSessionPath);
      if (nativeTurn?.child) {
        await applyVibePiSessionSelection(runner, state, nativeTurn.child.model, requestedVibeNativeThinking(nativeTurn),
          () => isCurrent() && nativeTurn.isCurrent());
      } else if (port.piSelection) await applyPiPendingSelection(runner, port.piSelection, isCurrent);
      bindPiSessionOptions(runner, port.activeConfigId, Boolean(nativeTurn));
      const binding = {
        tabId: port.tabId, sessionId: activeSessionId, configId: port.activeConfigId,
      };
      await syncPiSessionOptions(runner, binding, isCurrent, port.sendPanelMessage);
      await runner.setAutoCompaction(!nativeTurn?.child && port.autoCompactionEnabled);
      await sendUsage();

      const replay = createPiReplayStream((event) => {
        if (!isCurrent()) return;
        const diagnostic = JSON.stringify(event, (key, value: unknown) => {
          if (/^(?:authorization|headers|baseUrl|endpoint|apiKey|token|secret|errorMessage|finalError)$/i.test(key)) return undefined;
          return value;
        });
        port.sendPanelMessage({ type: "rawStreamDelta", content: diagnostic + "\n", stream: "event", tabId: port.tabId });
        port.appendDebugEvent(diagnostic);
      });
      const unsubscribe = runner.onEvent((event) => {
        if (!isCurrent()) return;
        replay.push(event);
        if (event.type === "agent_start") {
          started = true;
          acceptingChildAppend = true;
          thinkingContentByIndex.clear();
          toolInstructions.clear();
          port.setPromptAppenderReady?.(true);
        }
        if (event.type === "agent_end") {
          acceptingChildAppend = false;
          port.setPromptAppenderReady?.(false);
          thinkingContentByIndex.clear();
          toolInstructions.clear();
        }
        if (event.type === "message_end") {
          const message = event.message as Record<string, unknown> | undefined;
          if (message?.role === "assistant") {
            completedAssistantText = !!piCompletedAssistantText(message).trim();
            if (message.stopReason !== "aborted" && message.stopReason !== "error") void sendUsage();
          }
        }
        if (event.type === "compaction_end" && event.result && event.aborted !== true && !event.errorMessage) {
          void sendUsage();
        }
        if (event.type === "message_start" && (event.message as Record<string, unknown> | undefined)?.role === "assistant") {
          assistantMessageSequence += 1;
          thinkingContentByIndex.clear();
        }
        const assistantMessageEvent = event.assistantMessageEvent as Record<string, unknown> | undefined;
        if (event.type === "message_update" && assistantMessageEvent?.type === "text_delta"
          && typeof assistantMessageEvent.delta === "string" && assistantMessageEvent.delta) {
          const text = assistantMessageEvent.delta;
          sawAssistantText = true;
          if (text.trim()) port.attemptHadNormalReply = true;
          port.appendAssistantChunkForTab(text);
          port.appendDebugStdout(text);
        } else if (event.type === "message_update" && assistantMessageEvent?.type === "thinking_delta"
          && typeof assistantMessageEvent.delta === "string" && assistantMessageEvent.delta) {
          const contentIndex = String(assistantMessageEvent.contentIndex ?? "unknown");
          thinkingContentByIndex.set(contentIndex, `${thinkingContentByIndex.get(contentIndex) ?? ""}${assistantMessageEvent.delta}`);
          port.appendAssistantChunkForTab(assistantMessageEvent.delta, "thinking", {
            reasoningItemId: `pi:${assistantMessageSequence}:${contentIndex}`,
          });
        } else if (event.type === "message_update" && assistantMessageEvent?.type === "thinking_end"
          && typeof assistantMessageEvent.content === "string") {
          const contentIndex = String(assistantMessageEvent.contentIndex ?? "unknown");
          const emitted = thinkingContentByIndex.get(contentIndex) ?? "";
          if (emitted !== assistantMessageEvent.content && (emitted || assistantMessageEvent.content)) {
            port.appendAssistantChunkForTab(assistantMessageEvent.content, "thinking", {
              reasoningItemId: `pi:${assistantMessageSequence}:${contentIndex}`,
              assistantItemSnapshot: true,
            });
          }
          thinkingContentByIndex.delete(contentIndex);
        }
        const instruction = projectPiToolInstruction(event);
        if (instruction) {
          const traceId = `pi-tool:${instruction.toolCallId}`;
          const isNewInstruction = !toolInstructions.has(instruction.toolCallId);
          toolInstructions.set(instruction.toolCallId, instruction.content);
          if (isNewInstruction) {
            port.appendTraceMessageForTab(instruction.content, undefined, { id: traceId, merge: false });
            port.appendTraceLog(instruction.content);
          }
        }
        const toolCallId = typeof event.toolCallId === "string" ? event.toolCallId : "";
        const toolInstruction = toolInstructions.get(toolCallId);
        if (toolInstruction) {
          const completion = projectPiToolCompletion(event, toolInstruction);
          if (completion) {
            port.appendTraceMessageForTab(completion.content, undefined, {
              id: `pi-tool:${completion.toolCallId}`, merge: false,
            });
            port.appendTraceLog(completion.content);
            toolInstructions.delete(toolCallId);
          }
        }
        if (event.type === "agent_start" || event.type === "message_update"
          || event.type === "tool_execution_start" || event.type === "tool_execution_update") {
          const now = Date.now();
          if (now - lastActivityAt >= 1000) {
            lastActivityAt = now;
            port.sendPanelMessage({ type: "runActivity", tabId: port.tabId });
          }
        }
      });
      let nativeFinal = false;
      let mappedSessionPath = nativeSessionPath;
      try {
        if (nativeTurn) {
          const sessionIdentity = {
            tabId: port.tabId, sessionId: state.sessionId,
            freshSession: !wasReady && !uiSessionIdAtStart && !sessionPath && !session?.fork,
          };
          const tab = port.getConversationTabById(port.tabId);
          const isLive = () => Boolean(tab && port.getConversationTabById(port.tabId) === tab && tab.cli === "pi"
            && tab.sessionId === activeSessionId && manager.hasPiRunner(activeSessionId, runner));
          const readOptions = () => readPiNativeOptions(runner, port.activeConfigId);
          if (nativeTurn.child) {
            const actualBoundary = await runner.getVibeDelegationReadOnlyBoundary(state);
            await verifyVibeDelegationNativeSend(nativeTurn, sessionIdentity,
              () => isLive() && isCurrent() ? readOptions() : null, actualBoundary);
            nativeTurn.child.registerAppend?.(async (prompt, verify) => {
              if (!acceptingChildAppend || !isCurrent() || !isLive()) return false;
              const live = await runner.getState();
              if (!live.isStreaming && live.pendingMessageCount === 0) return false;
              const boundary = await runner.getVibeDelegationReadOnlyBoundary(live);
              const profile = nativeTurn.profile;
              const shared = await nativeTurn.readSelection();
              const options = readOptions();
              const liveModel = live.model ? `${live.model.provider}/${live.model.id}` : null;
              if (!nativeTurn.isCurrent() || !isLive() || !isCurrent() || live.sessionId !== sessionIdentity.sessionId
                || !shared?.ready || shared.configId !== profile.configId || shared.revision !== profile.profileRevision || !options
                || options.model !== liveModel || options.thinkingMode !== (live.thinkingLevel || null)) {
                throw Object.assign(new Error("Pi 已切换档案或委派会话，补充指令未发送。"), { code: "STALE_OPTIONS" });
              }
              if (!boundary) throw Object.assign(new Error("Pi 未能核验只读限制。"), { code: "PERMISSION_UNAVAILABLE" });
              const snapshot = JSON.stringify(options);
              await verify({
                ...profile, ...options, boundary, sessionVerified: true, nativeSessionId: live.sessionId,
              });
              if (!acceptingChildAppend) return false;
              if (!nativeTurn.isCurrent() || !isLive() || !isCurrent() || JSON.stringify(readOptions()) !== snapshot) {
                throw Object.assign(new Error("Pi 委派会话或原生选项已变化，补充指令未发送。"), { code: "STALE_OPTIONS" });
              }
              if (live.pendingMessageCount > 0) await runner.followUp(prompt);
              else await runner.steer(prompt);
              return true;
            });
          } else if (isCurrent()) {
            publishVibeDelegationNativeOptions(nativeTurn, sessionIdentity, runner, isLive, readOptions);
          }
        }
        assertContinuationCurrent();
        const prompt = peer && !runner.beginLoopPeerTurn(state.sessionId, isCurrent)
          ? `${port.attemptPrompt}\n\n当前回合无法使用成员通信和静默业务进度。`
          : port.attemptPrompt;
        const result = await runner.prompt(prompt, logPiPromptLifecycle).finally(() => {
          if (peer) runner.endLoopPeerTurn();
        });
        nativeFinal = result?.disposition === "started" && completedAssistantText;
        if (!nativeSessionPath && isCurrent()) {
          const completed = await runner.getState();
          if (isCurrent() && completed.sessionId === state.sessionId && completed.sessionFile) {
            mappedSessionPath = completed.sessionFile;
            bindSession(mappedSessionPath);
          }
        }
      } finally {
        acceptingChildAppend = false;
        nativeTurn?.child?.registerAppend?.();
        unsubscribe();
        port.setPromptAppender?.();
        port.setPromptAppenderReady?.(false);
        if (isCurrent()) {
          replay.flush();
          await sendUsage();
        }
      }
      if (port.loopPlusReviewBinding && nativeFinal && isCurrent()) {
        await recordPiReviewBinding(runner, {
          command: port.commandForRunner, cwd, agentDir: profile.agentDir,
          configId: port.activeConfigId, selectedModel: port.selectedModel, thinkingMode: port.thinkingMode,
        }, { uiSessionId: activeSessionId, nativeSessionId: state.sessionId, sessionFile: mappedSessionPath }, isCurrent);
      }
      if (sawAssistantText && (!port.loopPlusReviewBinding || nativeFinal) && isCurrent()) port.observedPiFinalAnswer = true;
      if (isCurrent()) port.capturePiCompactionRunner?.(runner);
      port.setStopCurrentTurn(() => undefined);
      return port.settleInteractiveAttempt("pi");
    },
  };
}
