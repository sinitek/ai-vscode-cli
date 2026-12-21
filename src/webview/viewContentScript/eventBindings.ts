// Primary UI event bindings and conversation reset controls.
export const VIEW_CONTENT_SCRIPT_EVENT_BINDINGS = `      if (elements.messages) {
        elements.messages.addEventListener("click", handleChatImageClick);
        elements.messages.addEventListener("click", handleChatLinkClick);
      }

      [
          elements.helpButton,
          elements.toolSettingsButton,
          elements.rulesButton,
          elements.newSession,
          elements.resetSession,
          elements.commonCommandButton,
          elements.pathPickerButton,
          elements.attachmentButton,
          elements.scheduleTaskButton,
          elements.historyButton,
          elements.humanInteractionHistoryButton,
          elements.chatSearchButton,
        ].filter(Boolean).forEach((element) => {
          element.addEventListener("keydown", (event) => {
            if (event.key !== "Enter" && event.key !== " ") {
              return;
            }
            if (element.getAttribute("aria-disabled") === "true") {
              return;
            }
            event.preventDefault();
            if (typeof element.click === "function") {
              element.click();
            } else {
              element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
            }
          });
        });

      elements.currentCli.addEventListener("change", (event) => {
        armPromptContextForConversationStart();
        state.pendingOpenCodeRoleSelection = null;
        const nextCli = event.target.value;
        clearOpenCodeModelOptions();
        handleCurrentCliSelectionChange(nextCli);
        vscode.postMessage({ type: "selectCli", cli: nextCli });
      });

      elements.configSelect.addEventListener("change", (event) => {
        state.selectedConfigId = event.target.value || "";
        state.pendingConfigApply = state.selectedConfigId
          ? { cli: state.currentCli, configId: state.selectedConfigId }
          : null;
        state.pendingOpenCodeRoleSelection = null;
        state.selectedModel = "";
        if (state.selectedModelsByCli) {
          state.selectedModelsByCli[state.currentCli] = "";
        }
        if (state.selectedLoopModelsByCli) {
          state.selectedLoopModelsByCli[state.currentCli] = { main: "", subtask: "" };
        }
        if (state.selectedLoopThinkingByCli) {
          state.selectedLoopThinkingByCli[state.currentCli] = { main: "", subtask: "" };
        }
        if (state.modelsByCli) {
          state.modelsByCli[state.currentCli] = [];
        }
        if (state.loopModelsByCli) {
          state.loopModelsByCli[state.currentCli] = { main: [], subtask: [] };
        }
        if (state.managedModelsByCli) {
          state.managedModelsByCli[state.currentCli] = [];
        }
        if (elements.modelSelect) {
          updateModelSelectOptions();
        }
        updateCodexLoopModelSelectOptions();
        if (typeof updateCodexLoopThinkingSelectOptions === "function") {
          updateCodexLoopThinkingSelectOptions();
        }
        clearOpenCodeModelOptions();
        if (elements.addModelOverlay && elements.addModelOverlay.classList.contains("visible")) {
          renderModelManagerList();
        }
        if (!state.selectedConfigId) {
          return;
        }
        vscode.postMessage({
          type: "applyConfig",
          cli: state.currentCli,
          configId: state.selectedConfigId,
        });
      });

      function syncResetSessionAvailability() {
        const resetLocked = isActiveConversationTabResetLocked();
        if (elements.resetSession) {
          elements.resetSession.disabled = resetLocked;
          elements.resetSession.setAttribute("aria-disabled", String(resetLocked));
          elements.resetSession.tabIndex = resetLocked ? -1 : 0;
        }
        if (elements.clearAllHistory) {
          elements.clearAllHistory.disabled = state.historyTab === "sessions" && resetLocked;
        }
      }

      function requestResetConversationTabSession() {
        if (isActiveConversationTabResetLocked()) {
          return;
        }
        state.pendingConversationReset = { cli: state.currentCli, tabId: getActiveConversationTabId() };
        armPromptContextForConversationStart();
        vscode.postMessage({ type: "resetConversationTabSession" });
      }

      elements.newSession.addEventListener("click", requestNewConversationTab);

      let applyCodexLongConnectionCount = function applyCodexLongConnectionCount() {};

      function createCodexLongConnectionTooltipController(options) {
        const delayMs = 3000;
        const button = options.button;
        const tooltip = options.tooltip;
        const postMessage = options.postMessage;
        const translate = options.translate;
        const schedule = options.schedule;
        const cancel = options.cancel;
        let hoverToken = 0;
        let pendingToken = null;
        let hoverTimer = null;
        const defaultTitle = button.getAttribute("title") || translate("headerNewSession");

        function normalizeCount(count) {
          const numeric = Number(count);
          if (!Number.isFinite(numeric) || numeric <= 0) {
            return 0;
          }
          return Math.floor(numeric);
        }

        function hideTooltip() {
          hoverToken += 1;
          pendingToken = null;
          if (hoverTimer !== null) {
            cancel(hoverTimer);
            hoverTimer = null;
          }
          tooltip.hidden = true;
          tooltip.textContent = "";
          button.removeAttribute("aria-describedby");
          button.setAttribute("title", defaultTitle);
        }

        function showTooltip(count) {
          tooltip.textContent = translate("headerNewSessionConnectionCount", {
            count: normalizeCount(count),
          });
          tooltip.hidden = false;
          button.setAttribute("aria-describedby", tooltip.id || "newSessionConnectionTooltip");
          button.removeAttribute("title");
        }

        function onEnter() {
          hoverToken += 1;
          const token = hoverToken;
          pendingToken = null;
          if (hoverTimer !== null) {
            cancel(hoverTimer);
          }
          hoverTimer = schedule(() => {
            hoverTimer = null;
            if (token !== hoverToken) {
              return;
            }
            pendingToken = token;
            postMessage({ type: "queryCodexLongConnectionCount", token });
          }, delayMs);
        }

        function applyCount(data) {
          const token = Number(data && data.token);
          if (!Number.isInteger(token) || token <= 0 || token !== pendingToken) {
            return;
          }
          pendingToken = null;
          showTooltip(data ? data.count : 0);
        }

        button.addEventListener("pointerenter", onEnter);
        button.addEventListener("pointerleave", hideTooltip);
        button.addEventListener("pointercancel", hideTooltip);
        return { applyCount, hideTooltip };
      }

      if (elements.newSession && elements.newSessionConnectionTooltip) {
        const codexLongConnectionTooltipController = createCodexLongConnectionTooltipController({
          button: elements.newSession,
          tooltip: elements.newSessionConnectionTooltip,
          postMessage: (payload) => vscode.postMessage(payload),
          translate: (key, params) => t(key, params),
          schedule: (callback, delay) => setTimeout(callback, delay),
          cancel: (timer) => clearTimeout(timer),
        });
        applyCodexLongConnectionCount = (data) => {
          codexLongConnectionTooltipController.applyCount(data);
        };
      }

      if (elements.resetSession) {
        elements.resetSession.addEventListener("click", () => {
          requestResetConversationTabSession();
        });
      }

      if (elements.taskListDetails) {
        elements.taskListDetails.addEventListener("toggle", () => {
          const taskListState = getActiveTaskListState({ create: false });
          const hasItems = Boolean(taskListState && Array.isArray(taskListState.items) && taskListState.items.length);
          if (taskListState) {
            taskListState.open = hasItems ? elements.taskListDetails.open : false;
          }
        });
      }

      if (elements.resultOnlyToggle) {
        elements.resultOnlyToggle.addEventListener("change", (event) => {
          state.onlyShowFinalResults = Boolean(event.target.checked);
          persistWebviewUiState();
          renderMessages();
        });
      }

      function getOpenCodeCompatModelRole(role) {
        return role === "subtask" ? "small" : "primary";
      }

      function handleOpenCodeThinkingModeChange(role, rawValue) {
        const thinkingState = role === "subtask" ? state.openCodeSmallThinking : state.openCodeThinking;
        const selectedVariant = typeof rawValue === "string" ? rawValue.trim() : "";
        const value = selectedVariant === "low"
          || selectedVariant === "medium"
          || selectedVariant === "high"
          || selectedVariant === "xhigh"
          || selectedVariant === "max"
          || selectedVariant === "ultra"
          ? selectedVariant
          : null;
        if (thinkingState) {
          thinkingState.selectedVariant = value;
        }
        vscode.postMessage({
          type: "updateOpenCodeVariant",
          role: getOpenCodeCompatModelRole(role),
          modelRole: role,
          value,
        });
      }

      function handleThinkingModeChange(rawValue) {
        if (state.currentCli === "opencode") {
          handleOpenCodeThinkingModeChange("main", rawValue);
          return;
        }
        if (state.currentCli === "pi") {
          const options = getCurrentPiSessionOptions();
          const choice = Array.from(elements.thinkingMode.options).find((option) => option.value === rawValue);
          const nativeLevel = rawValue === "ultra" ? "max" : rawValue;
          if (!choice || choice.disabled || !options?.thinkingLevels.includes(nativeLevel)) return;
          options.requestedThinking = rawValue;
          syncGenericThinkingOptions();
          const { tabId, sessionId, configId } = options;
          vscode.postMessage({ type: "setPiThinkingLevel", tabId, sessionId, configId, level: nativeLevel });
          return;
        }
        const nextMode = rawValue || "off";
        state.thinkingMode = nextMode;
        vscode.postMessage({
          type: "updateSetting",
          key: "thinkingMode",
          value: nextMode,
          tabId: getActiveConversationTabId(),
        });
      }

      elements.thinkingMode.addEventListener("change", (event) => {
        handleThinkingModeChange(event.target.value);
      });
      if (elements.openCodePrimaryThinkingMode) {
        elements.openCodePrimaryThinkingMode.addEventListener("change", (event) => {
          handleOpenCodeThinkingModeChange("main", event.target.value);
        });
      }
      if (elements.openCodeSmallThinkingMode) {
        elements.openCodeSmallThinkingMode.addEventListener("change", (event) => {
          const route = typeof getLoopSubtaskRoute === "function" ? getLoopSubtaskRoute() : null;
          if (route && route.subtaskCli !== "opencode" && typeof handleLoopSubtaskThinkingChange === "function") {
            handleLoopSubtaskThinkingChange(event.target.value);
            return;
          }
          handleOpenCodeThinkingModeChange("subtask", event.target.value);
        });
      }

      function handleOpenCodeRoleModelChange(role, rawValue) {
        const selectedRef = typeof rawValue === "string" && rawValue.trim() ? rawValue.trim() : null;
        const configRef = state.openCodeModels
          ? (role === "subtask" ? state.openCodeModels.configSubtaskRef : state.openCodeModels.configMainRef)
          : null;
        const value = selectedRef && selectedRef === configRef ? null : selectedRef;
        const effectiveRef = value || configRef || null;
        state.pendingOpenCodeRoleSelection = {
          configId: typeof state.selectedConfigId === "string" && state.selectedConfigId.trim()
            ? state.selectedConfigId.trim()
            : null,
          role: role === "subtask" ? "subtask" : "main",
          value: effectiveRef,
        };
        if (state.openCodeModels) {
          if (role === "subtask") {
            state.openCodeModels.selectedSubtaskRef = effectiveRef;
            state.openCodeModels.selectedSmallRef = effectiveRef;
            state.openCodeSmallThinking = {
              selectedVariant: null,
              configuredDefaultVariant: null,
              options: [],
              disabled: false,
            };
          } else {
            state.openCodeModels.selectedMainRef = effectiveRef;
            state.openCodeModels.selectedPrimaryRef = effectiveRef;
            state.openCodeThinking = {
              selectedVariant: null,
              configuredDefaultVariant: null,
              options: [],
              disabled: false,
            };
          }
          syncThinkingOptions();
        }
        vscode.postMessage({
          type: "updateOpenCodeRoleModel",
          role: getOpenCodeCompatModelRole(role),
          modelRole: role,
          value,
          configId: typeof state.selectedConfigId === "string" && state.selectedConfigId.trim()
            ? state.selectedConfigId.trim()
            : null,
        });
      }

      if (elements.openCodePrimaryModelSelect) {
        elements.openCodePrimaryModelSelect.addEventListener("change", (event) => {
          handleOpenCodeRoleModelChange("main", event.target.value);
        });
      }

      if (elements.openCodeSmallModelSelect) {
        elements.openCodeSmallModelSelect.addEventListener("change", (event) => {
          const route = typeof getLoopSubtaskRoute === "function" ? getLoopSubtaskRoute() : null;
          if (route && (route.crossCli || route.subtaskCli !== "opencode") && typeof handleLoopSubtaskModelChange === "function") {
            handleLoopSubtaskModelChange(event.target.value, event.target);
            return;
          }
          handleOpenCodeRoleModelChange("subtask", event.target.value);
        });
      }

      function hideLoopRoleHelpTooltip() {
        const tooltip = document.getElementById("loopRoleHelpTooltip");
        if (!tooltip) {
          return;
        }
        tooltip.hidden = true;
        tooltip.textContent = "";
        document.querySelectorAll(".loop-role-help[aria-describedby]").forEach((button) => {
          button.removeAttribute("aria-describedby");
        });
      }

      function showLoopRoleHelpTooltip(button) {
        const tooltip = document.getElementById("loopRoleHelpTooltip");
        if (!tooltip || !button || button.offsetParent === null) {
          hideLoopRoleHelpTooltip();
          return;
        }
        const text = button.getAttribute("data-help") || "";
        tooltip.textContent = text;
        tooltip.hidden = false;
        tooltip.style.left = "0px";
        tooltip.style.top = "0px";
        const rect = button.getBoundingClientRect();
        const tipRect = tooltip.getBoundingClientRect();
        const margin = 8;
        let left = rect.right + 6;
        let top = rect.top - tipRect.height - 6;
        if (left + tipRect.width > window.innerWidth - margin) {
          left = Math.max(margin, window.innerWidth - margin - tipRect.width);
        }
        if (top < margin) {
          top = Math.min(window.innerHeight - margin - tipRect.height, rect.bottom + 6);
        }
        tooltip.style.left = left + "px";
        tooltip.style.top = top + "px";
        button.setAttribute("aria-describedby", "loopRoleHelpTooltip");
      }

      document.querySelectorAll(".loop-role-help").forEach((button) => {
        button.addEventListener("pointerenter", () => showLoopRoleHelpTooltip(button));
        button.addEventListener("pointerleave", hideLoopRoleHelpTooltip);
        button.addEventListener("focus", () => showLoopRoleHelpTooltip(button));
        button.addEventListener("blur", hideLoopRoleHelpTooltip);
        button.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
        });
      });
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          hideLoopRoleHelpTooltip();
        }
      });
      window.addEventListener("scroll", hideLoopRoleHelpTooltip, true);
      window.addEventListener("resize", hideLoopRoleHelpTooltip);

      const worktreeAnchor = document.getElementById("worktreeToggleAnchor");
      const worktreeTooltip = document.getElementById("worktreeTooltip");
      const worktreeCheckbox = elements.worktreeEnabled;
      if (worktreeAnchor && worktreeTooltip && worktreeCheckbox) {
        function positionWorktreeTooltip() {
          if (worktreeTooltip.hidden) return;
          const anchor = worktreeAnchor.getBoundingClientRect();
          const width = worktreeTooltip.offsetWidth;
          const margin = 8;
          const centered = anchor.left + (anchor.width - width) / 2;
          const left = Math.max(margin, Math.min(centered, window.innerWidth - margin - width));
          worktreeTooltip.style.left = (left - anchor.left) + "px";
        }

        function showWorktreeTooltip() {
          worktreeTooltip.hidden = false;
          positionWorktreeTooltip();
        }

        worktreeAnchor.addEventListener("pointerenter", showWorktreeTooltip);
        worktreeAnchor.addEventListener("pointerleave", () => {
          if (!worktreeCheckbox.matches(":focus-visible")) worktreeTooltip.hidden = true;
        });
        worktreeCheckbox.addEventListener("focus", () => {
          if (worktreeCheckbox.matches(":focus-visible")) showWorktreeTooltip();
        });
        worktreeCheckbox.addEventListener("blur", () => {
          if (!worktreeAnchor.matches(":hover")) worktreeTooltip.hidden = true;
        });
        document.addEventListener("keydown", (event) => {
          if (event.key === "Escape") worktreeTooltip.hidden = true;
        });
        window.addEventListener("resize", positionWorktreeTooltip);
      }

      // Model selection management
      const MODEL_MANAGE_OPTION_VALUE = "__manage__";
      let editingModelName = "";

`;
