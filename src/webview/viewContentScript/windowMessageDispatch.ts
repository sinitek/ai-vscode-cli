// Window message dispatch and startup requestState call.
export const VIEW_CONTENT_SCRIPT_WINDOW_MESSAGE_DISPATCH = `      window.addEventListener("message", (event) => {
        try {
          const data = event.data;
          if (typeof applyVibeDelegationMessage === "function" && applyVibeDelegationMessage(data)) return;
          if (data.type === "restoreConfigFocus") {
            elements.openConfig.focus({ preventScroll: true });
          }
          if (data.type === "promptAppendResult") {
            applyPromptAppendResult(data);
          }
          if (data.type === "promptPauseReady") {
            const runtimeState = getConversationRuntimeState(data.tabId, { create: false });
            const submission = runtimeState && runtimeState.promptSubmission;
            if (submission && submission.pausing && submission.requestId === data.requestId) {
              submission.pausing = false;
              submission.pauseReady = true;
              if (isRuntimeStateForActiveTab(data.tabId)) {
                syncPromptSubmissionWait();
                clearSubmittedPromptDraft(submission.draft);
              }
            }
          }
          if (data.type === "promptSubmissionSettled" && typeof data.requestId === "string" && data.requestId) {
            settlePromptSubmission(data.tabId, data.requestId);
          }
          if (data.type === "notificationAuthorization") {
            applyNotificationAuthorization(data);
          }
          if (data.type === "chatImageResolved") {
            applyChatImageSource(data);
          }
          if (data.type === "state") {
            applyState(data.payload);
            if (typeof syncVibeDelegation === "function") syncVibeDelegation();
          }
          if (data.type === "conversationTabClosed") {
            applyConversationTabClosed(data);
          }
          if (data.type === "conversationTabCloseRejected") {
            rejectConversationTabClose(data);
          }
          if (data.type === "conversationTabCreateSettled") {
            settleNewConversationTab(data);
          }
          if (data.type === "humanInteractionHistory") {
            applyHumanInteractionHistory(data.items);
          }
          if (data.type === "codexLongConnectionCount") {
            applyCodexLongConnectionCount(data);
          }
          if (data.type === "editorContext") {
            applyEditorContext(data.payload);
          }
          if (data.type === "setMessages") {
            const eventTabId = typeof data.tabId === "string" ? data.tabId : getActiveConversationTabId();
            const incoming = Array.isArray(data.messages) ? data.messages : [];
            setMessagesForTab(eventTabId, normalizeMessageOrder(incoming), { render: false });
            if (!shouldHandleTabScopedEvent(data)) {
              return;
            }
            traceCollapsibleOpenKeys.clear();
            if (typeof instructionGroupOpenKeys !== "undefined") {
              instructionGroupOpenKeys.clear();
            }
            syncConversationControlsForActiveTab();
            renderMessages({ incremental: true });
          }
          if (data.type === "chatMessagesPruned") {
            applyChatBubblePruningResult(data);
          }
          if (data.type === "sessionLoadError") {
            console.error("[sinitek-webview] sessionLoadError", {
              title: data.title,
              detail: data.detail,
              tabId: data.tabId || null,
              sessionId: data.sessionId || null,
              cli: data.cli || null,
            });
          }
          if (data.type === "appendMessage") {
            const eventTabId = typeof data.tabId === "string" ? data.tabId : getActiveConversationTabId();
            const runtimeState = getConversationRuntimeState(eventTabId, {
              create: Boolean(data.message && data.message.vibeTaskCompleted === true),
            });
            const vibeCompletionCleared = Boolean(runtimeState && data.message && data.message.role === "user"
              && runtimeState.vibeTaskCompleted);
            if (runtimeState && data.message && data.message.role === "user") {
              runtimeState.lastRunStatus = "";
              runtimeState.lastRunStatusMessage = "";
              runtimeState.vibeTaskCompleted = false;
            }
            syncTabErrorFromMessage(eventTabId, data.message, data.type);
            const loopMetaChanged = updateLoopMetaForTabFromMessage(eventTabId, data.message);
            let statusSummaryUpdated = false;
            if (runtimeState && data.message && data.message.role === "system") {
              if (data.message.vibeTaskCompleted === true) {
                runtimeState.vibeTaskCompleted = true;
              }
              const content = String(data.message.content || "").trim();
              if (isHiddenRetryQueuedMessage(content) && runtimeState.lastRunStatus !== "end") {
                setTabErrored(eventTabId, true, "retry-queued", data.message);
              }
              if (isHiddenRetryStartedMessage(content)) {
                setTabErrored(eventTabId, false, "retry-started", data.message);
              }
              if (isRunStatusSummaryText(content)) {
                runtimeState.lastRunStatusMessage = content;
                statusSummaryUpdated = true;
              }
            }
            if (loopMetaChanged || vibeCompletionCleared || data.message?.vibeTaskCompleted === true) {
              renderConversationTabs();
            }
            if (data.message && (data.message.role === "assistant" || data.message.role === "trace")
              && String(data.message.content || "").trim()) {
              settlePromptSubmission(eventTabId, null, true);
            }
            if (data.message && data.message.role === "assistant" && String(data.message.content || "").trim()) {
              setTabErrored(eventTabId, false, "assistant-message", data.message);
            }
            if (!shouldHandleTabScopedEvent(data)) {
              return;
            }
            appendMessage(data.message);
            if (statusSummaryUpdated) {
              syncConversationControlsForActiveTab();
            }
          }
          if (data.type === "replaceMessage") {
            const eventTabId = typeof data.tabId === "string" ? data.tabId : getActiveConversationTabId();
            syncTabErrorFromMessage(eventTabId, data.message, data.type);
            const runtimeState = getConversationRuntimeState(eventTabId, { create: false });
            const replacement = data.message;
            if (runtimeState && replacement && typeof replacement.id === "string") {
              let replaced = false;
              const nextMessages = ensureRuntimeStateMessages(runtimeState).map((message) => {
                if (message.id !== replacement.id) {
                  return message;
                }
                replaced = true;
                return replacement;
              });
              if (replaced) {
                setMessagesForTab(eventTabId, nextMessages);
                if (isRuntimeStateForActiveTab(eventTabId)) {
                  updateRunPromptButton();
                  syncRunPromptOverlay();
                }
              }
            }
          }
          if (data.type === "assistantDelta") {
            const eventTabId = typeof data.tabId === "string" ? data.tabId : getActiveConversationTabId();
            syncTabErrorFromMessage(eventTabId, { role: "assistant", id: data.id, content: data.content }, data.type);
            if (String(data.content || "").trim()) {
              settlePromptSubmission(eventTabId, null, true);
              setTabErrored(eventTabId, false, data.type, data);
            }
            if (!shouldHandleTabScopedEvent(data)) {
              return;
            }
            appendAssistantDelta(data.id, data.content, data.kind, {
              codexFinalAnswer: data.codexFinalAnswer === true,
            });
          }
          if (data.type === "runActivity") {
            const eventTabId = typeof data.tabId === "string" ? data.tabId : null;
            if (eventTabId) {
              const runtimeState = getConversationRuntimeState(eventTabId);
              if (runtimeState) {
                runtimeState.runStreamActivityAt = Date.now();
                clearRunStreamStall(runtimeState);
                if (isRuntimeStateForActiveTab(eventTabId)) {
                  updateRunStreamButton();
                }
              }
            }
          }
          if (data.type === "rawStreamDelta") {
            const eventTabId = typeof data.tabId === "string" ? data.tabId : null;
            if (eventTabId && String(data.content || "").trim()) {
              // Hidden-retry may set a tab to errored; once fresh stream output arrives, recover to running/normal state.
              setTabErrored(eventTabId, false, data.type);
            }
            appendRunRawStream(data.content, data.stream, eventTabId || getActiveConversationTabId());
            if (!shouldHandleTabScopedEvent(data)) {
              return;
            }
          }
          if (data.type === "traceSegment") {
            const eventTabId = typeof data.tabId === "string" ? data.tabId : getActiveConversationTabId();
            if (String(data.content || "").trim()) {
              settlePromptSubmission(eventTabId, null, true);
            }
            syncTabErrorFromMessage(eventTabId, { role: "trace", id: data.id, content: data.content }, data.type);
            if (!shouldHandleTabScopedEvent(data)) {
              return;
            }
            applyTraceSegment(data);
          }
          if (data.type === "runningConversationTabsReconciled") {
            applyConversationTabRunningFlows(data.tabs, data.requestedAt);
          }
          if (data.type === "promptAppendAvailability") {
            applyPromptAppendAvailability(data);
          }
          if (data.type === "runStatus") {
            const eventTabId = typeof data.tabId === "string" ? data.tabId : null;
            const targetTabId = eventTabId || getActiveConversationTabId();
            const runtimeState = getConversationRuntimeState(targetTabId);
            const startsNewTask = data.status === "start" && normalizeRunActivity(data.activity) !== "contextCompaction";
            const vibeCompletionCleared = Boolean(runtimeState?.vibeTaskCompleted && startsNewTask);
            if (runtimeState) {
              runtimeState.lastRunStatus = data.status;
            }
            const shouldHandleActiveTabEvent = shouldHandleTabScopedEvent(data);
            let queuePausedNotice = "";
            if (data.status === "start") {
              if (runtimeState) runtimeState.promptAppendAvailable = false;
              if (runtimeState && runtimeState.promptSubmission) {
                runtimeState.promptSubmission.started = true;
              }
              if (
                typeof runningFlowStoppedTabIds !== "undefined"
                && runningFlowStoppedTabIds
                && typeof runningFlowStoppedTabIds.delete === "function"
                && targetTabId
              ) {
                runningFlowStoppedTabIds.delete(targetTabId);
              }
              runningTabStartedAtById[targetTabId] = typeof data.startedAt === "number" ? data.startedAt : Date.now();
              setTabErrored(targetTabId, false, "run-" + data.status);
              resetRunRawStream(targetTabId, { syncOverlay: false });
              updateCurrentRunPrompt(data.prompt, targetTabId);
              if (runtimeState) {
                runtimeState.lastRunStatusMessage = "";
                if (startsNewTask) runtimeState.vibeTaskCompleted = false;
                runtimeState.activeRunActivity = normalizeRunActivity(data.activity);
                if (runtimeState.activeRunActivity !== "contextCompaction") {
                  runtimeState.tokensInContextWindow = null;
                  runtimeState.modelContextWindow = null;
                  runtimeState.contextWindowSource = null;
                }
              }
              resetTaskListForRunStart(targetTabId);
            } else {
              if (runtimeState) runtimeState.promptAppendAvailable = false;
              settlePromptSubmission(targetTabId, null, true);
              if (data.status === "error") {
                setTabErrored(targetTabId, true, "run-error", { content: data.message });
              } else {
                setTabErrored(targetTabId, false, "run-" + data.status);
              }
              if (runtimeState && typeof data.message === "string" && isRunStatusSummaryText(data.message)) {
                runtimeState.lastRunStatusMessage = data.message.trim();
              }
              if (runtimeState) {
                runtimeState.activeRunActivity = "";
                runtimeState.runStreamStalled = false;
              }
              if (eventTabId) {
                delete runningTabStartedAtById[eventTabId];
              } else {
                const fallbackTabId = getActiveConversationTabId();
                if (fallbackTabId) {
                  delete runningTabStartedAtById[fallbackTabId];
                }
              }
              const hasPendingQueue = Boolean(runtimeState && runtimeState.pendingPromptQueue.length > 0);
              const shouldPauseQueueNotice = data.status !== "end"
                && hasPendingQueue
                && !(runtimeState && runtimeState.suppressQueueFlushOnce);
              if (shouldPauseQueueNotice && runtimeState) {
                queuePausedNotice = t("toastQueuePaused", { count: String(runtimeState.pendingPromptQueue.length) });
                runtimeState.lastRunStatusMessage = buildQueuePausedStatusText(
                  runtimeState.lastRunStatusMessage || data.message || "",
                  runtimeState.pendingPromptQueue.length,
                );
              }
              closeTaskListForRunCompletion(targetTabId);
            }

            if (typeof syncConversationTabRunningFlowWatch === "function") {
              syncConversationTabRunningFlowWatch();
            }
            if (!shouldHandleActiveTabEvent) {
              renderConversationTabs();
              if (data.status !== "start") {
                if (runtimeState && runtimeState.suppressQueueFlushOnce) {
                  runtimeState.suppressQueueFlushOnce = false;
                } else if (data.status === "end") {
                  flushPendingPromptQueue(targetTabId);
                }
              }
              return;
            }

            const activeTabId = getActiveConversationTabId();
            syncRunningStateForActiveTab();
            if (data.status !== "start" && !isTabRunning(activeTabId) && typeof flushAssistantDeltaMarkdownRenders === "function") {
              flushAssistantDeltaMarkdownRenders();
            }
            if (data.status === "start") {
              Object.keys(assistantRedirects).forEach((key) => {
                delete assistantRedirects[key];
              });
            }
            if (data.message) {
              if (!isDuplicateSystemStatusMessage(data.message)) {
                appendMessage({ id: createMessageId(), role: "system", content: data.message });
              }
            }
            if (queuePausedNotice) {
              showToast(queuePausedNotice);
            }
            if (data.status !== "start") {
              if (runtimeState && runtimeState.suppressQueueFlushOnce) {
                runtimeState.suppressQueueFlushOnce = false;
              } else if (data.status === "end") {
                flushPendingPromptQueue(targetTabId);
              }
            }
            syncConversationControlsForActiveTab();
            if (vibeCompletionCleared) {
              renderConversationTabs();
            }
            if (typeof syncConversationTabRunningFlowWatch === "function") {
              syncConversationTabRunningFlowWatch();
            }
          }
          if (data.type === "contextTokenUsage") {
            const eventTabId = typeof data.tabId === "string" ? data.tabId : null;
            const targetTabId = eventTabId || getActiveConversationTabId();
            const runtimeState = getConversationRuntimeState(targetTabId);
            const tokens = typeof data.tokensInContextWindow === "number" && Number.isFinite(data.tokensInContextWindow) && data.tokensInContextWindow >= 0
              ? data.tokensInContextWindow
              : null;
            const windowSize = typeof data.modelContextWindow === "number" && Number.isFinite(data.modelContextWindow)
              ? data.modelContextWindow
              : null;
            if (runtimeState) {
              runtimeState.tokensInContextWindow = tokens;
              runtimeState.modelContextWindow = windowSize && windowSize > 0 ? windowSize : null;
              runtimeState.contextWindowSource = runtimeState.modelContextWindow === null
                ? null
                : data.contextWindowSource === "adapter-fallback"
                ? "adapter-fallback"
                : data.contextWindowSource === "kimi-config-window"
                ? "kimi-config-window"
                : data.contextWindowSource === "zcode-projection"
                ? "zcode-projection"
                : data.contextWindowSource === "claude-model-window"
                ? "claude-model-window"
                : data.contextWindowSource === "opencode-model-window"
                ? "opencode-model-window"
                : null;
            }
            if (!shouldHandleTabScopedEvent(data)) {
              return;
            }
            if (typeof updateContextTokenUsage === "function") {
              updateContextTokenUsage(runtimeState);
            }
          }
          if (data.type === "piSessionOptions") {
            const binding = getPiSessionBinding();
            if (!matchesPiSessionBinding(binding, data)) return;
            const previous = getCurrentPiSessionOptions();
            const selectedThinking = previous?.requestedThinking || previous?.currentThinking;
            const nativeThinking = selectedThinking === "ultra" ? "max" : selectedThinking;
            state.piSessionOptions = {
              ...binding,
              source: data.source,
              error: data.error,
              models: Array.isArray(data.models) ? data.models : [],
              thinkingLevels: Array.isArray(data.thinkingLevels) ? data.thinkingLevels : [],
              currentModel: data.currentModel,
              currentThinking: nativeThinking === data.currentThinking ? selectedThinking : data.currentThinking,
            };
            if (typeof updateModelSelectOptions === "function") updateModelSelectOptions();
            if (typeof syncThinkingOptions === "function") syncThinkingOptions();
          }
          if (data.type === "kimiCompactionUpdate") {
            const eventTabId = typeof data.tabId === "string" ? data.tabId : null;
            const targetTabId = eventTabId || getActiveConversationTabId();
            const runtimeState = getConversationRuntimeState(targetTabId);
            if (runtimeState) {
              runtimeState.activeRunActivity = data.status === "started" ? "contextCompaction" : "";
            }
            if (!shouldHandleTabScopedEvent(data)) {
              return;
            }
            updateRunWait();
          }
          if (data.type === "zcodeThinkingOptions") {
            if (!shouldHandleTabScopedEvent(data) || state.currentCli !== "zcode") {
              return;
            }
            state.zcodeThinkingOptions = Array.isArray(data.options)
              ? data.options.filter((option) => ["low", "medium", "high", "xhigh", "max"].includes(option))
              : [];
            if (!state.zcodeThinkingOptions.includes(state.thinkingMode)
              && state.zcodeThinkingOptions.includes(data.currentValue)) {
              state.thinkingMode = data.currentValue;
            }
            if (typeof syncThinkingOptions === "function") {
              syncThinkingOptions();
            }
          }
          if (data.type === "dshReasoningOptions") {
            if (!shouldHandleTabScopedEvent(data)) {
              return;
            }
            state.dshReasoningOptions = Array.isArray(data.options)
              ? data.options.filter((option) => typeof option === "string" && option.trim())
              : [];
            if (typeof data.currentValue === "string" && state.dshReasoningOptions.includes(data.currentValue)) {
              state.thinkingMode = data.currentValue;
            }
            if (typeof syncThinkingOptions === "function") {
              syncThinkingOptions();
            }
          }
          if (data.type === "kimiThinkingOptions") {
            if (!shouldHandleTabScopedEvent(data)) {
              return;
            }
            // ACP 公布 off/low/.../max；off 由 resolveKimiThinkingValue 映射成配置里的档位，
            // 选择框只保留五档真实 effort，避免把 off 当成真实档位下发。
            const advertisedKimiThinking = Array.isArray(data.options)
              ? data.options.filter((option) =>
                typeof option === "string"
                && ["low", "medium", "high", "xhigh", "max"].includes(option.trim()),
              )
              : [];
            state.kimiThinkingOptions = advertisedKimiThinking;
            // 记录“ACP 确实公布过”，用于区分「还没收到广告」和「广告里没有五档努力值」。
            state.kimiThinkingOptionsAdvertised = Array.isArray(data.options) && data.options.length > 0;
            const confirmedKimiThinking = typeof data.currentValue === "string"
              ? data.currentValue.trim()
              : "";
            if (confirmedKimiThinking && advertisedKimiThinking.includes(confirmedKimiThinking)) {
              state.thinkingMode = confirmedKimiThinking;
            } else if (confirmedKimiThinking === "ultra" && advertisedKimiThinking.includes("max")) {
              state.thinkingMode = "max";
            }
            if (typeof syncThinkingOptions === "function") {
              syncThinkingOptions();
            }
          }
          if (data.type === "kimiModeUpdate") {
            if (!shouldHandleTabScopedEvent(data)) {
              return;
            }
            const modeTabId = typeof data.tabId === "string" && data.tabId
              ? data.tabId
              : getActiveConversationTabId();
            const modeRuntimeState = getConversationRuntimeState(modeTabId, { create: false });
            if (modeRuntimeState) {
              modeRuntimeState.kimiAcpModeId = typeof data.modeId === "string" && data.modeId.trim()
                ? data.modeId.trim()
                : null;
            }
          }
          if (data.type === "removeMessage") {
            if (!shouldHandleTabScopedEvent(data)) {
              return;
            }
            if (data.id) {
              const nextMessages = state.messages.filter((message) => message.id !== data.id);
              setMessagesForTab(getActiveConversationTabId(), nextMessages);
            }
          }
          if (data.type === "uploadResult") {
            const insertText = buildInsertText(data.paths);
            if (insertText) {
              insertPromptText(insertText);
            }
            if (data.error) {
              appendMessage({ id: createMessageId(), role: "system", content: data.error });
            }
          }
          if (data.type === "scheduledTaskSaved") {
            if (elements.saveScheduledTask) {
              elements.saveScheduledTask.disabled = false;
            }
            if (data.error) {
              setScheduledTaskError(String(data.error));
            } else {
              showToast(t("scheduledTaskSaved"));
              if (elements.promptInput && elements.scheduledTaskPrompt && elements.promptInput.value === elements.scheduledTaskPrompt.value) {
                elements.promptInput.value = "";
              }
              if (elements.scheduledTaskPrompt) {
                elements.scheduledTaskPrompt.value = "";
              }
              if (elements.scheduledTaskTime) {
                elements.scheduledTaskTime.value = getDefaultScheduledTaskTime();
              }
              syncScheduledTaskModeSelect();
              scheduledTaskFiles = [];
              if (elements.scheduledTaskAttachmentInput) {
                elements.scheduledTaskAttachmentInput.value = "";
              }
              renderScheduledTaskAttachments();
              setScheduledTaskError("");
            }
          }
          if (data.type === "loopPlusAcceptancePlanSaved") {
            handleAcceptancePlanSavedMessage(data);
          }
          if (data.type === "loopPlusAcceptancePlanSelected") {
            handleAcceptancePlanSelectedMessage(data);
          }
          if (data.type === "insertPromptPaths" || data.type === "dropPathsResult") {
            const insertText = buildInsertText(data.paths);
            if (insertText) {
              insertPromptText(insertText);
            }
            if (data.error) {
              appendMessage({ id: createMessageId(), role: "system", content: data.error });
            }
          }
          if (data.type === "pickWorkspacePathResult") {
            const insertText = buildInsertText(data.paths);
            if (insertText) {
              insertPromptText(insertText);
            } else if (data.canceled || data.error) {
              insertPromptText("@");
            }
            if (data.error) {
              appendMessage({ id: createMessageId(), role: "system", content: data.error });
            }
          }
          if (data.type === "runStreamExportResult") {
            handleRunStreamExportResult(data);
          }
          if (data.type === "historySessionMessages") {
            handleHistorySessionMessages(data);
          }
          if (data.type === "historySessionExportResult") {
            handleHistorySessionExportResult(data);
          }
          if (data.type === "configApplyApplied") {
            if (
              typeof data.configId === "string"
              && data.configId
              && state.pendingConfigApply
              && state.pendingConfigApply.cli === data.cli
              && state.pendingConfigApply.configId === data.configId
            ) {
              state.pendingConfigApply = null;
            }
          }
          if (data.type === "configApplyError") {
            if (
              typeof data.configId === "string"
              && data.configId
              && state.pendingConfigApply
              && state.pendingConfigApply.cli === data.cli
              && state.pendingConfigApply.configId === data.configId
            ) {
              state.pendingConfigApply = null;
              if (data.cli === state.currentCli) {
                const activeConfigId = state.configState && typeof state.configState.activeConfigId === "string"
                  ? state.configState.activeConfigId
                  : "";
                state.selectedConfigId = activeConfigId;
                renderConfigOptions();
              }
            }
            openConfigApplyErrorOverlay(data.error);
          }
          if (data.type === "taskListUpdate") {
            applyExternalTaskListUpdate(data.items, data.tabId);
          }
          if (data.type === "humanInteractionRequest") {
            openHumanInteractionDialog(data.request);
          }
          if (data.type === "humanInteractionCancel") {
            cancelHumanInteractionDialog(typeof data.tabId === "string" ? data.tabId : "");
            if (data.statusText) {
              showToast(String(data.statusText));
            }
          }
          if (data.type === "rulesContent") {
            if (data.error) {
              setRulesHint(data.error);
              return;
            }
            elements.rulesInput.value = typeof data.content === "string" ? data.content : "";
            const scopeLabel = data.scope === "project"
              ? t("rulesScopeProject")
              : t("rulesScopeGlobal");
            const cliLabel = formatRuleTargetLabel(data.scope, data.cli);
            setRulesHint(t("rulesHintLoaded", { scope: scopeLabel, cli: cliLabel }));
          }
          if (data.type === "cliRepairIssues") {
            renderCliRepairIssues(data.issues);
          }
          if (data.type === "cliRepairResult") {
            if (data.error) {
              showToast(String(data.error));
            } else if (data.message) {
              showToast(String(data.message));
            }
            requestCliRepairs();
          }
          if (data.type === "rulesSaved") {
            if (data.error) {
              setRulesHint(data.error);
              return;
            }
            const scopeLabel = data.scope === "project"
              ? t("rulesScopeProject")
              : t("rulesScopeGlobal");
            setRulesHint(
              t("rulesHintSaved", {
                scope: scopeLabel,
                targets: Array.isArray(data.targets)
                  ? data.targets.map((target) => formatRuleTargetLabel(data.scope, target)).join(", ")
                  : "",
              })
            );
          }
        } catch (error) {
          reportWebviewFailure("window-message-handler-failed", error, {
            eventType: event && event.data && event.data.type ? event.data.type : null,
          });
        }
      });

      updateAppHeight();
      window.addEventListener("resize", scheduleAppHeightUpdate);
      vscode.postMessage({ type: "requestState" });
`;
