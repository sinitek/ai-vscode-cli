import { buildChatBubbleRetentionRuntimeSource } from "../chatBubbleRetention";
import { CONVERSATION_TAB_PAGER_WIDTH, CONVERSATION_TAB_STRIP_PADDING } from "../viewContentStyles/headerTabs";

// Message rendering and conversation tab helpers.
export const VIEW_CONTENT_SCRIPT_MESSAGE_RENDERING = `      ${buildChatBubbleRetentionRuntimeSource()}

      var thinkingBubbleViewStates = new Map();
      var renderedMessagesById = new Map();
      var renderedInstructionGroupsByKey = new Map();
      var renderedConversationKey = "";
      var renderedMessageCount = 0;
      var renderedConversationViews = new Map();
      const MAX_CACHED_CONVERSATION_VIEWS = 2;
      const MAX_CACHED_CONVERSATION_MESSAGES = 5000;
      const MESSAGE_RENDER_BATCH_SIZE = 48;
      var messageRenderGeneration = 0;
      var messageRenderPending = false;
      var thinkingBubbleResizeObserver = typeof ResizeObserver === "function"
        ? new ResizeObserver((entries) => entries.forEach((entry) => syncThinkingBubbleViewport(entry.target, false)))
        : null;

      function isScrollableThinkingMessage(message, index) {
        if (typeof vibeRequestParts === "function" && vibeRequestParts(message)) return false;
        if (!message || (message.role !== "assistant" && message.role !== "trace")) {
          return false;
        }
        if (message.role === "assistant" && isFinalAssistantSummaryMessage(index)) {
          return false;
        }
        const presentation = getTracePresentation(message.content || "");
        return isThinkingLikeMessage(message, presentation)
          || (message.role === "assistant" && isCodexReasoningStyleMessage(message));
      }

      function rememberThinkingBubbleViewState(bubble) {
        const viewport = bubble.querySelector(".thinking-bubble-viewport");
        if (!viewport) {
          return;
        }
        thinkingBubbleViewStates.set(viewport.dataset.thinkingKey, {
          expanded: viewport.parentElement.classList.contains("is-expanded"),
          content: viewport.thinkingContent,
          scrollTop: viewport.scrollTop,
        });
        if (thinkingBubbleResizeObserver) {
          thinkingBubbleResizeObserver.unobserve(viewport);
        }
      }

      function syncThinkingBubbleViewport(viewport, scrollToBottom) {
        const container = viewport.parentElement;
        const button = container.querySelector(".thinking-bubble-toggle");
        const collapseButton = container.querySelector(".thinking-bubble-collapse");
        const expanded = container.classList.contains("is-expanded");
        const lineHeight = parseFloat(getComputedStyle(viewport).lineHeight);
        const overflowing = viewport.scrollHeight > lineHeight * 5 + 1;
        button.hidden = !overflowing;
        button.title = t(expanded ? "thinkingBubbleCollapse" : "thinkingBubbleExpand");
        button.setAttribute("aria-label", button.title);
        button.setAttribute("aria-expanded", String(expanded));
        if (collapseButton) {
          collapseButton.hidden = !expanded || !overflowing;
          collapseButton.title = t("thinkingBubbleCollapse");
          collapseButton.setAttribute("aria-label", collapseButton.title);
        }
        if (!expanded && scrollToBottom) {
          viewport.scrollTop = viewport.scrollHeight;
        }
      }

      function mountThinkingBubble(bubble, message, index) {
        if (!isScrollableThinkingMessage(message, index)) {
          return;
        }
        const key = String(message.id || "index-" + index);
        const previous = thinkingBubbleViewStates.get(key);
        const container = document.createElement("div");
        container.className = "thinking-bubble";
        container.classList.toggle("is-expanded", Boolean(previous && previous.expanded));
        const viewport = document.createElement("div");
        viewport.className = "thinking-bubble-viewport";
        viewport.id = "thinking-content-" + key;
        viewport.dataset.thinkingKey = key;
        viewport.thinkingContent = message.content;
        if (!bubble.firstChild) {
          viewport.innerHTML = bubble.innerHTML;
        }
        while (bubble.firstChild) {
          viewport.appendChild(bubble.firstChild);
        }
        bubble.innerHTML = "";
        const button = document.createElement("button");
        button.type = "button";
        button.className = "thinking-bubble-toggle";
        button.hidden = true;
        button.setAttribute("aria-controls", viewport.id);
        button.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path class="thinking-expand-icon" d="m8 8 4-4 4 4m-8 8 4 4 4-4"/><path class="thinking-collapse-icon" d="m8 4 4 4 4-4m-8 16 4-4 4 4"/></svg>';
        button.addEventListener("click", () => {
          container.classList.toggle("is-expanded");
          syncThinkingBubbleViewport(viewport, true);
        });
        const collapseButton = document.createElement("button");
        collapseButton.type = "button";
        collapseButton.className = "thinking-bubble-collapse";
        collapseButton.hidden = true;
        collapseButton.setAttribute("aria-controls", viewport.id);
        collapseButton.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m6 14 6-6 6 6"/></svg>';
        collapseButton.addEventListener("click", () => {
          if (!container.classList.contains("is-expanded")) {
            return;
          }
          container.classList.remove("is-expanded");
          syncThinkingBubbleViewport(viewport, true);
          if (typeof container.scrollIntoView === "function") {
            container.scrollIntoView({ block: "nearest", inline: "nearest" });
          }
        });
        container.appendChild(viewport);
        container.appendChild(button);
        container.appendChild(collapseButton);
        bubble.appendChild(container);
        requestAnimationFrame(() => {
          const contentChanged = !previous || previous.content !== message.content;
          syncThinkingBubbleViewport(viewport, contentChanged);
          if (previous && !contentChanged && !previous.expanded) {
            viewport.scrollTop = previous.scrollTop;
          }
          if (thinkingBubbleResizeObserver && viewport.isConnected) {
            thinkingBubbleResizeObserver.observe(viewport);
          }
        });
      }

      function captureOpenTraceCollapsibleKeys() {
        traceCollapsibleOpenKeys.clear();
        const nodes = elements.messages.querySelectorAll("details.trace-collapsible[data-trace-key]");
        nodes.forEach((node) => {
          if (!node.open) {
            return;
          }
          const key = node.getAttribute("data-trace-key");
          if (key) {
            traceCollapsibleOpenKeys.add(key);
          }
        });
      }

      function isThinkingBubbleMessage(message, index) {
        if (typeof vibeRequestParts === "function" && vibeRequestParts(message)) return false;
        if (!message || message.role === "user") {
          return false;
        }
        const kind = typeof message.kind === "string" ? message.kind.trim().toLowerCase() : "";
        if (kind === "thinking") {
          return true;
        }
        if (typeof isScrollableThinkingMessage === "function" && isScrollableThinkingMessage(message, index)) {
          return true;
        }
        const presentation = typeof getTracePresentation === "function"
          ? getTracePresentation(message.content || "")
          : null;
        if (presentation && presentation.type === "thinking") {
          return true;
        }
        if (typeof isThinkingLikeMessage === "function" && isThinkingLikeMessage(message, presentation)) {
          return true;
        }
        if (typeof isCodexReasoningStyleMessage === "function" && isCodexReasoningStyleMessage(message)) {
          return true;
        }
        return false;
      }

      function messageElementIsInsideInstructionGroup(node) {
        let current = node;
        while (current) {
          const className = typeof current.className === "string" ? current.className : "";
          if (className.split(/\\s+/).indexOf("instruction-group") !== -1) {
            return true;
          }
          current = current.parentNode || current.parentElement || null;
        }
        return false;
      }

      function isInstructionBubble(message, index) {
        if (typeof vibeRequestParts === "function" && vibeRequestParts(message)) return false;
        if (!message || message.role === "user" || message.role === "system") {
          return false;
        }
        if (normalizeMessageActions(message).length > 0) {
          return false;
        }
        if (typeof isFinalAssistantSummaryMessage === "function" && isFinalAssistantSummaryMessage(index)) {
          return false;
        }
        if (isThinkingBubbleMessage(message, index)) {
          return false;
        }
        return true;
      }

      function instructionGroupStorageKey(entry) {
        const message = entry && entry.message;
        const id = message && typeof message.id === "string" ? message.id : "";
        if (id) {
          return id;
        }
        const index = entry && typeof entry.index === "number" ? entry.index : 0;
        return "index-" + String(index);
      }

      function instructionBubbleTitle(message) {
        if (!message) {
          return "";
        }
        const content = typeof getAssistantMessageContentForDisplay === "function"
          ? String(getAssistantMessageContentForDisplay(message) || "")
          : (typeof message.content === "string" ? message.content : "");
        if (typeof getTracePresentation === "function") {
          const presentation = getTracePresentation(content);
          const traceTitle = presentation && typeof presentation.title === "string" ? presentation.title.trim() : "";
          if (traceTitle) {
            const summary = typeof getTraceInstructionSummary === "function"
              ? getTraceInstructionSummary(content, presentation)
              : "";
            if (summary) {
              return traceTitle + "： " + summary;
            }
            return traceTitle;
          }
        }
        const normalized = content.replace(/\\s+/g, " ").trim();
        if (!normalized) {
          return "";
        }
        const limit = 32;
        if (normalized.length <= limit) {
          return normalized;
        }
        return normalized.slice(0, limit) + "…";
      }

      function findInstructionGroupElement(node) {
        let current = node;
        while (current) {
          const className = typeof current.className === "string" ? current.className : "";
          if (className.split(/\\s+/).indexOf("instruction-group") !== -1) {
            return current;
          }
          current = current.parentNode || current.parentElement || null;
        }
        return null;
      }

      function instructionGroupLatestTitle(group) {
        const body = group && typeof group.querySelector === "function"
          ? group.querySelector(".instruction-group-body")
          : null;
        const children = body && body.children ? body.children : [];
        const latestNode = children.length ? children[children.length - 1] : null;
        const messageId = latestNode && latestNode.dataset && typeof latestNode.dataset.messageId === "string"
          ? latestNode.dataset.messageId
          : "";
        if (!messageId || !Array.isArray(state.messages)) {
          return "";
        }
        for (let index = state.messages.length - 1; index >= 0; index -= 1) {
          const message = state.messages[index];
          if (message && message.id === messageId) {
            return instructionBubbleTitle(message);
          }
        }
        return "";
      }

      function instructionGroupSummaryText(count, open, title) {
        const safeCount = String(count);
        if (open) {
          return t("instructionGroupExpanded", { count: safeCount });
        }
        const safeTitle = typeof title === "string" ? title.trim() : "";
        return t("instructionGroupCollapsed", {
          title: safeTitle || t("instructionGroupCollapsedUntitled"),
          count: safeCount,
        });
      }

      function syncInstructionGroupSummary(group) {
        if (!group) {
          return;
        }
        const summary = typeof group.querySelector === "function" ? group.querySelector("summary") : null;
        if (!summary) {
          return;
        }
        const rawCount = group.dataset && group.dataset.instructionCount
          ? group.dataset.instructionCount
          : (typeof group.getAttribute === "function" ? group.getAttribute("data-instruction-count") : "0");
        const count = Number(rawCount);
        const summaryText = instructionGroupSummaryText(
          Number.isFinite(count) ? count : 0,
          Boolean(group.open),
          instructionGroupLatestTitle(group)
        );
        if (summary.textContent !== summaryText) {
          summary.textContent = summaryText;
        }
        const collapseButton = group.querySelector(".instruction-group-collapse");
        if (collapseButton) {
          collapseButton.hidden = !group.open;
        }
      }

      function refreshInstructionGroupSummaryForMessage(wrapper) {
        const group = findInstructionGroupElement(wrapper);
        if (!group) {
          return;
        }
        const body = typeof group.querySelector === "function" ? group.querySelector(".instruction-group-body") : null;
        const children = body && body.children ? body.children : [];
        const latest = children.length ? children[children.length - 1] : null;
        if (latest !== wrapper) {
          return;
        }
        syncInstructionGroupSummary(group);
      }

      function captureOpenInstructionGroupKeys() {
        instructionGroupOpenKeys.clear();
        if (!elements.messages || typeof elements.messages.querySelectorAll !== "function") {
          return;
        }
        const nodes = elements.messages.querySelectorAll("details.instruction-group");
        if (!nodes || typeof nodes.forEach !== "function") {
          return;
        }
        nodes.forEach((node) => {
          if (!node || !node.open) {
            return;
          }
          const key = typeof node.getAttribute === "function"
            ? node.getAttribute("data-instruction-group-key")
            : "";
          const resolved = key || (node.dataset && node.dataset.instructionGroupKey) || "";
          if (resolved) {
            instructionGroupOpenKeys.add(resolved);
          }
        });
      }

      function bindInstructionGroupToggle(group) {
        const summary = group.querySelector("summary");
        if (!summary || typeof summary.addEventListener !== "function") {
          return;
        }
        const setOpen = (open) => {
          group.open = open;
          if (group.open) {
            group.setAttribute("open", "");
          } else if (typeof group.removeAttribute === "function") {
            group.removeAttribute("open");
          }
          syncInstructionGroupSummary(group);
        };
        summary.addEventListener("click", (event) => {
          if (event && typeof event.preventDefault === "function") {
            event.preventDefault();
          }
          setOpen(!group.open);
        });
        const collapseButton = group.querySelector(".instruction-group-collapse");
        if (collapseButton) {
          collapseButton.addEventListener("click", () => {
            setOpen(false);
            summary.focus({ preventScroll: true });
          });
        }
      }

      function createInstructionGroupElement(entries, reuseMessages) {
        const key = instructionGroupStorageKey(entries[0]);
        const open = instructionGroupOpenKeys.has(key);
        const group = document.createElement("details");
        group.className = "instruction-group";
        group.open = open;
        group.setAttribute("data-instruction-group-key", key);
        group.setAttribute("data-instruction-count", String(entries.length));
        if (group.dataset) {
          group.dataset.instructionGroupKey = key;
          group.dataset.instructionCount = String(entries.length);
        }
        if (open) {
          group.setAttribute("open", "");
        }
        const summary = document.createElement("summary");
        summary.className = "instruction-group-summary";
        group.appendChild(summary);
        const body = document.createElement("div");
        body.className = "instruction-group-body";
        body.id = "instruction-content-" + key;
        entries.forEach((entry) => {
          body.appendChild(reuseMessages
            ? getOrCreateMessageElement(entry.message, entry.index)
            : createMessageElement(entry.message, entry.index));
        });
        group.appendChild(body);
        const collapseButton = document.createElement("button");
        collapseButton.type = "button";
        collapseButton.className = "instruction-group-collapse";
        collapseButton.title = t("instructionGroupCollapse");
        collapseButton.setAttribute("aria-label", collapseButton.title);
        collapseButton.setAttribute("aria-controls", body.id);
        collapseButton.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m6 14 6-6 6 6"/></svg>';
        group.appendChild(collapseButton);
        syncInstructionGroupSummary(group);
        bindInstructionGroupToggle(group);
        return group;
      }

      function reconcileMessageChildren(parent, children) {
        children.forEach((child, index) => {
          const current = parent.children[index] || null;
          if (current !== child) {
            parent.insertBefore(child, current);
          }
        });
        while (parent.children.length > children.length) {
          parent.removeChild(parent.children[children.length]);
        }
      }

      function appendVisibleMessageEntries(entries, reuseMessages) {
        const previousThinkingViewports = thinkingBubbleResizeObserver
          ? Array.from(elements.messages.querySelectorAll(".thinking-bubble-viewport"))
          : [];
        const children = [];
        const visibleIds = new Set();
        const groupKeys = new Set();
        let instructionRun = [];
        const flushInstructionRun = () => {
          if (!instructionRun.length) {
            return;
          }
          if (instructionRun.length >= 2) {
            const key = instructionRun[0].index;
            let group = reuseMessages ? renderedInstructionGroupsByKey.get(key) : null;
            if (group && group.dataset.instructionGroupKey === instructionGroupStorageKey(instructionRun[0])) {
              const body = group.querySelector(".instruction-group-body");
              const previousLatest = body.children[body.children.length - 1];
              const messageElements = instructionRun.map((entry) => (
                getOrCreateMessageElement(entry.message, entry.index)
              ));
              const count = String(instructionRun.length);
              const countChanged = group.dataset.instructionCount !== count;
              reconcileMessageChildren(body, messageElements);
              if (countChanged) {
                group.setAttribute("data-instruction-count", count);
              }
              if (countChanged || previousLatest !== messageElements[messageElements.length - 1]) {
                syncInstructionGroupSummary(group);
              }
            } else {
              group = createInstructionGroupElement(instructionRun, reuseMessages);
            }
            renderedInstructionGroupsByKey.set(key, group);
            groupKeys.add(key);
            children.push(group);
          } else {
            instructionRun.forEach((entry) => {
              children.push(reuseMessages
                ? getOrCreateMessageElement(entry.message, entry.index)
                : createMessageElement(entry.message, entry.index));
            });
          }
          instructionRun = [];
        };
        entries.forEach((entry) => {
          if (entry.message.id) {
            visibleIds.add(entry.message.id);
          }
          if (isInstructionBubble(entry.message, entry.index)) {
            instructionRun.push(entry);
            return;
          }
          flushInstructionRun();
          children.push(reuseMessages
            ? getOrCreateMessageElement(entry.message, entry.index)
            : createMessageElement(entry.message, entry.index));
        });
        flushInstructionRun();
        reconcileMessageChildren(elements.messages, children);
        previousThinkingViewports.forEach((viewport) => {
          if (!viewport.isConnected) {
            thinkingBubbleResizeObserver.unobserve(viewport);
          }
        });
        renderedMessagesById.forEach((record, messageId) => {
          if (!visibleIds.has(messageId)) {
            const bubble = record.element.querySelector(".bubble");
            if (bubble) {
              rememberThinkingBubbleViewState(bubble);
            }
            renderedMessagesById.delete(messageId);
            thinkingBubbleViewStates.delete(String(messageId));
          }
        });
        renderedInstructionGroupsByKey.forEach((_group, key) => {
          if (!groupKeys.has(key)) {
            renderedInstructionGroupsByKey.delete(key);
          }
        });
      }

      function showConversationMessagesLoading() {
        if (!elements.messages) {
          return;
        }
        elements.messages.setAttribute("aria-busy", "true");
        if (elements.messages.querySelector(".conversation-messages-loading")) return;
        const loading = document.createElement("div");
        loading.className = "conversation-messages-loading";
        loading.setAttribute("role", "status");
        loading.setAttribute("aria-live", "polite");
        const spinner = document.createElement("span");
        spinner.className = "conversation-messages-loading-spinner";
        spinner.setAttribute("aria-hidden", "true");
        const label = document.createElement("span");
        label.textContent = "正在加载对话";
        loading.append(spinner, label);
        elements.messages.replaceChildren(loading);
      }

      function clearConversationMessagesLoading() {
        elements.messages.removeAttribute("aria-busy");
      }

      function forceCollapseToolResultBubbles() {
        const nodes = elements.messages.querySelectorAll("details.trace-collapsible.trace-collapsible-tool-result[open]");
        nodes.forEach((node) => {
          try {
            node.open = false;
            node.removeAttribute("open");
          } catch {
            // ignore
          }
        });
      }

      function isWarningOrErrorMessage(message) {
        if (!message || (message.role !== "trace" && message.role !== "system")) {
          return false;
        }
        const presentation = getTracePresentation(message.content || "");
        return Boolean(
          presentation
          && (presentation.type === "warning" || presentation.type === "error")
        );
      }

      function isErrorMessage(message) {
        if (!message || (message.role !== "trace" && message.role !== "system")) {
          return false;
        }
        return getTracePresentation(message.content || "").type === "error";
      }

      function syncTabErrorFromMessage(tabId, message, source) {
        let runtimeState = getConversationRuntimeState(tabId, { create: false });
        if (isErrorMessage(message)) {
          const running = isConversationTabRunning(getConversationTabSummary(tabId));
          if (runtimeState && runtimeState.lastRunStatus === "end" && !running) {
            return;
          }
          if (running) {
            runtimeState = getConversationRuntimeState(tabId);
            clearConversationErrorHighlight(runtimeState);
            runtimeState.errorBubbleHighlight = { until: Date.now() + 10000, timer: null };
            renderConversationTabs();
          } else {
            setTabErrored(tabId, true, source, message);
          }
          return;
        }
        const highlight = runtimeState && runtimeState.errorBubbleHighlight;
        if (!highlight || !message || !String(message.content || "").trim()
          || isHiddenLoopPlusProtocolPrompt(message.content)
          || shouldHideSystemRunStatusMessage(message)
          || (typeof shouldHideParsedTaskListMessage === "function" && shouldHideParsedTaskListMessage(message))) {
          return;
        }
        const remaining = highlight.until - Date.now();
        if (remaining <= 0) {
          clearConversationErrorHighlight(runtimeState);
          renderConversationTabs();
        } else if (highlight.timer === null) {
          highlight.timer = window.setTimeout(() => {
            clearConversationErrorHighlight(runtimeState);
            renderConversationTabs();
          }, remaining);
        }
      }

      function normalizeDuplicateMessageContent(content) {
        return typeof content === "string"
          ? content.replace(/\\r\\n/g, "\\n").trim()
          : "";
      }

      function hasExistingMessageId(message) {
        const id = message && typeof message.id === "string" ? message.id : "";
        return Boolean(
          id
          && Array.isArray(state.messages)
          && state.messages.some((existing) => existing && existing.id === id)
        );
      }

      function findExistingMessageIndexById(messageId) {
        if (!messageId || !Array.isArray(state.messages)) {
          return -1;
        }
        return state.messages.findIndex((existing) => existing && existing.id === messageId);
      }

      function isNearDuplicateWarningOrErrorMessage(message, last) {
        if (!message || !last) {
          return false;
        }
        if (message.role !== last.role || (message.role !== "trace" && message.role !== "system")) {
          return false;
        }
        if (message.role === "trace" && (message.kind || "normal") !== (last.kind || "normal")) {
          return false;
        }
        if (!isWarningOrErrorMessage(message) || !isWarningOrErrorMessage(last)) {
          return false;
        }
        const content = normalizeDuplicateMessageContent(message.content);
        const lastContent = normalizeDuplicateMessageContent(last.content);
        if (!content || content !== lastContent) {
          return false;
        }
        const createdAt = typeof message.createdAt === "number" ? message.createdAt : Date.now();
        const lastCreatedAt = typeof last.createdAt === "number" ? last.createdAt : 0;
        return lastCreatedAt > 0 && Math.abs(createdAt - lastCreatedAt) <= DUPLICATE_STATUS_TRACE_WINDOW_MS;
      }

      function shouldShowMessageInResultOnlyMode(message, messageIndex) {
        if (!message) {
          return false;
        }
        if (message.role === "user") {
          return true;
        }
        if (isWarningOrErrorMessage(message)) {
          return true;
        }
        return message.role === "assistant" && isFinalAssistantSummaryMessage(messageIndex);
      }

      function hasRenderableMessageContent(message) {
        if (!message) {
          return false;
        }
        if (message.role === "assistant") {
          return Boolean(getAssistantMessageContentForDisplay(message).trim())
            || normalizeMessageActions(message).length > 0;
        }
        if (message.role === "trace") {
          const presentation = getTracePresentation(message.content || "");
          if (isThinkingLikeMessage(message, presentation)) {
            return Boolean(String(presentation.detail || "").trim())
              || presentation.lines.some((line) => String(line || "").trim());
          }
        }
        return true;
      }

      function isChatBubbleRetentionProtectedMessage(message, index) {
        if (message.role !== "assistant") {
          return message.role === "user";
        }
        return isAssistantMarkdownRenderPending(message)
          || (isFinalAssistantSummaryMessage(index)
            && !parseCompleteJsonContainer(getAssistantMessageContentForDisplay(message)));
      }

      function getBaseChatBubbleEntries() {
        if (!Array.isArray(state.messages) || state.messages.length === 0) {
          return [];
        }
        const entries = state.messages
          .map((message, index) => ({ message, index }))
          .filter(({ message }) => {
            if (!hasRenderableMessageContent(message)) {
              return false;
            }
            if (isHiddenLoopPlusProtocolPrompt(message && message.content)) {
              return false;
            }
            if (shouldHideSystemRunStatusMessage(message)) {
              return false;
            }
            if (typeof shouldHideParsedTaskListMessage === "function" && shouldHideParsedTaskListMessage(message)) {
              return false;
            }
            return true;
          })
          .map((entry) => ({
            ...entry,
            protected: isChatBubbleRetentionProtectedMessage(entry.message, entry.index),
          }));
        return entries;
      }

      function retainChatBubbleEntries(entries) {
        const tabId = getActiveConversationTabId();
        const tab = state.conversationTabs?.tabs?.find((item) => item.id === tabId);
        if (!tab || typeof getConversationRuntimeState !== "function") {
          return selectRetainedChatBubbleEntries(entries, state.chatMessageLimit);
        }
        const runtimeState = getConversationRuntimeState(tabId);
        const identity = JSON.stringify([tab.cli, tab.sessionId || null]);
        const checkpoint = JSON.stringify([
          identity, state.chatMessageLimit,
          typeof isConversationTabBusy === "function" && isConversationTabBusy(tabId),
          entries.map((entry) => [entry.message.id, entry.protected]),
        ]);
        const pending = runtimeState.chatBubbleRetentionPending;
        if (pending && pending.identity === identity) {
          return entries.filter((entry) => !pending.deletedIds.has(entry.message.id));
        }
        runtimeState.chatBubbleRetentionPending = null;
        if (runtimeState.chatBubbleRetentionSkipOnce) {
          runtimeState.chatBubbleRetentionSkipOnce = false;
          runtimeState.chatBubbleRetentionCheckpoint = checkpoint;
          return entries;
        }
        if (runtimeState.chatBubbleRetentionCheckpoint === checkpoint) {
          return entries;
        }
        runtimeState.chatBubbleRetentionCheckpoint = checkpoint;
        const retained = selectRetainedChatBubbleEntries(entries, state.chatMessageLimit);
        if (retained.length === entries.length) {
          return entries;
        }
        const retainedIds = new Set(retained.map((entry) => entry.message.id));
        const messages = entries.filter((entry) => !retainedIds.has(entry.message.id))
          .map((entry) => ({ id: entry.message.id, content: entry.message.content }));
        const requestId = createMessageId();
        runtimeState.chatBubbleRetentionPending = {
          requestId, identity, deletedIds: new Set(messages.map((message) => message.id)),
        };
        vscode.postMessage({
          type: "pruneChatMessages", requestId, tabId, cli: tab.cli,
          sessionId: tab.sessionId || null, messages,
        });
        return retained;
      }

      function applyChatBubblePruningResult(data) {
        const runtimeState = getConversationRuntimeState(data.tabId, { create: false });
        const pending = runtimeState && runtimeState.chatBubbleRetentionPending;
        if (!pending || pending.requestId !== data.requestId) {
          return;
        }
        runtimeState.chatBubbleRetentionPending = null;
        const tab = state.conversationTabs?.tabs?.find((item) => item.id === data.tabId);
        if (!tab || JSON.stringify([tab.cli, tab.sessionId || null]) !== pending.identity) {
          return;
        }
        runtimeState.chatBubbleRetentionSkipOnce = true;
        if (Array.isArray(data.messages)) {
          const remainingIds = new Set(data.messages.map((message) => message.id));
          for (const message of runtimeState.messages || []) {
            if (!remainingIds.has(message.id)) {
              clearAssistantDeltaRenderTimer(message.id);
            }
          }
          setMessagesForTab(data.tabId, normalizeMessageOrder(data.messages), { render: false });
        }
        if (data.error) {
          showToast(data.error);
        }
        if (isRuntimeStateForActiveTab(data.tabId)) {
          renderMessages({ incremental: true });
        }
      }

      function getVisibleMessages() {
        return retainChatBubbleEntries(getBaseChatBubbleEntries())
          .filter(({ message, index }) => !state.hideInstructionBubbles || !isInstructionBubble(message, index))
          .filter(({ message, index }) => !state.onlyShowFinalResults
            || shouldShowMessageInResultOnlyMode(message, index));
      }

      function persistWebviewUiState() {
        try {
          vscode.setState({
            onlyShowFinalResults: state.onlyShowFinalResults,
            promptHistoryFavoritesOnly: state.promptHistoryFavoritesOnly,
          });
        } catch {
          // ignore
        }
      }

      var lastAutoInteractiveModeTabKey = "";

      function normalizeInteractiveMode(value) {
        if (value === "loop" || value === "loop_plus") {
          return value;
        }
        return "coding";
      }

      function getMessageTaskRoleLabel() {
        return "";
      }

      function createMessageTaskRoleElement(message) {
        const label = getMessageTaskRoleLabel(message);
        if (!label) {
          return null;
        }
        const badge = document.createElement("div");
        badge.className = "message-task-role message-task-role-" + message.taskRole;
        badge.textContent = label;
        return badge;
      }

      function applyMessageElementClasses(wrapper, message, index) {
        wrapper.className = "message " + message.role;
        const tracePresentation = getTracePresentation(message.content || "");
        const shouldUseTraceWrapper = message.role === "trace" || tracePresentation.type === "tool-result";
        if (shouldUseTraceWrapper) {
          wrapper.classList.add("trace");
          const isThinkingTrace = message.kind === "thinking" || tracePresentation.type === "thinking";
          wrapper.classList.add(isThinkingTrace ? "trace-thinking" : "trace-nonthinking");
          if (tracePresentation.type) {
            wrapper.classList.add("trace-type-" + tracePresentation.type);
          }
          if (tracePresentation.commandTag && tracePresentation.commandTag.type) {
            wrapper.classList.add("trace-command-purpose-" + tracePresentation.commandTag.type);
          }
        }
        if (message.role === "assistant" && isFinalAssistantSummaryMessage(index)) {
          wrapper.classList.add("message-final-summary");
        }
      }

      function normalizeMessageAction(action) {
        if (!action || typeof action !== "object") {
          return null;
        }
        if (action.type === "openLoopGroupChat") {
          const taskId = normalizeLoopTaskId(action.taskId);
          if (!taskId) {
            return null;
          }
          const roundKey = typeof action.roundKey === "string" && action.roundKey.trim()
            ? action.roundKey.trim()
            : "";
          const label = typeof action.label === "string" && action.label.trim()
            ? action.label.trim()
            : t("openLoopGroupChatAction");
          return {
            type: "openLoopGroupChat",
            taskId,
            roundKey,
            label,
          };
        }
        return null;
      }

      function normalizeMessageActions(message) {
        const actions = Array.isArray(message && message.actions) ? message.actions : [];
        return actions.map((action) => normalizeMessageAction(action)).filter(Boolean);
      }

      function handleMessageAction(action) {
        if (!action) {
          return;
        }
        if (action.type === "openLoopGroupChat" && action.taskId) {
          vscode.postMessage({
            type: "openLoopGroupChat",
            taskId: action.taskId,
            roundKey: action.roundKey || undefined,
          });
          return;
        }
      }

      function createMessageActionsElement(message) {
        const actions = normalizeMessageActions(message);
        if (!actions.length) {
          return null;
        }
        const wrapper = document.createElement("div");
        wrapper.className = "message-actions";
        actions.forEach((action) => {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "message-action-link";
          button.textContent = action.label;
          button.title = action.type === "openLoopGroupChat"
            ? t("openLoopGroupChatActionTitle")
            : action.label;
          button.addEventListener("click", () => {
            handleMessageAction(action);
          });
          wrapper.appendChild(button);
        });
        return wrapper;
      }

      function messageRenderState(message, index, streaming) {
        return {
          content: message.content,
          metadata: JSON.stringify({ ...message, content: undefined }),
          context: JSON.stringify([
            getMessageConversationKey(),
            state.onlyShowFinalResults,
            index,
            streaming === true || isAssistantMarkdownRenderPending(message),
            isPreToolAssistantNarration(message, index),
          ]),
        };
      }

      function rememberRenderedMessage(message, index, element, renderState) {
        if (message && message.id) {
          const previous = renderedMessagesById.get(message.id);
          if (!previous || previous.index === index
            || state.messages.findIndex((item) => item && item.id === message.id) === index) {
            renderedMessagesById.set(message.id, {
              element,
              index,
              ...(renderState || messageRenderState(message, index)),
            });
          }
        }
      }

      function getOrCreateMessageElement(message, index) {
        const previous = message.id ? renderedMessagesById.get(message.id) : null;
        const renderState = messageRenderState(message, index);
        if (previous) {
          if (previous.content === renderState.content
            && previous.metadata === renderState.metadata
            && previous.context === renderState.context) {
            return previous.element;
          }
          const bubble = previous.element.querySelector(".bubble");
          if (bubble) {
            rememberThinkingBubbleViewState(bubble);
          }
        }
        return createMessageElement(message, index, renderState);
      }

      function createMessageElement(message, index, renderState) {
        const wrapper = document.createElement("div");
        applyMessageElementClasses(wrapper, message, index);
        if (message && message.id) {
          wrapper.dataset.messageId = message.id;
        }

        const bubble = document.createElement("div");
        bubble.className = "bubble";
        bubble.innerHTML = safelyRenderMessageContent(message, index);
        mountThinkingBubble(bubble, message, index);
        if (typeof mountJsonTreeHosts === "function") {
          mountJsonTreeHosts(bubble);
        }
        const actions = createMessageActionsElement(message);
        if (actions) {
          bubble.appendChild(actions);
        }

        if (message.role === "user" && message.createdAt) {
          const time = document.createElement("div");
          time.className = "message-time";
          time.textContent = formatDateTime(message.createdAt);
          wrapper.appendChild(time);
        }
        const taskRoleBadge = createMessageTaskRoleElement(message);
        if (taskRoleBadge) {
          wrapper.appendChild(taskRoleBadge);
        }
        wrapper.appendChild(bubble);
        rememberRenderedMessage(message, index, wrapper, renderState);
        return wrapper;
      }

      function findRenderedMessageElement(messageId) {
        if (!messageId || !elements.messages) {
          return null;
        }
        const record = renderedMessagesById.get(messageId);
        const element = record ? record.element : null;
        let current = element;
        while (current && current !== elements.messages) {
          current = current.parentNode || current.parentElement;
        }
        return current === elements.messages ? element : null;
      }

      function updateRenderedAssistantMessage(message, index) {
        if (!message || message.role !== "assistant" || !message.id) {
          return false;
        }
        if (
          !hasRenderableMessageContent(message)
          || (typeof shouldHideParsedTaskListMessage === "function" && shouldHideParsedTaskListMessage(message))
        ) {
          renderMessages();
          return true;
        }
        const wrapper = findRenderedMessageElement(message.id);
        if (!wrapper) {
          return false;
        }
        applyMessageElementClasses(wrapper, message, index);
        const oldBadge = wrapper.querySelector(".message-task-role");
        if (oldBadge) {
          oldBadge.remove();
        }
        const bubble = wrapper.querySelector(".bubble");
        if (!bubble) {
          return false;
        }
        const nextBadge = createMessageTaskRoleElement(message);
        if (nextBadge) {
          wrapper.insertBefore(nextBadge, bubble);
        }
        rememberThinkingBubbleViewState(bubble);
        bubble.innerHTML = safelyRenderMessageContent(message, index);
        mountThinkingBubble(bubble, message, index);
        if (typeof mountJsonTreeHosts === "function") {
          mountJsonTreeHosts(bubble);
        }
        if (typeof refreshChatSearchHighlights === "function") {
          refreshChatSearchHighlights();
        }
        refreshInstructionGroupSummaryForMessage(wrapper);
        if (typeof syncVibeCards === "function" && typeof vibeRequestParts === "function" && vibeRequestParts(message)) syncVibeCards();
        rememberRenderedMessage(message, index, wrapper);
        return true;
      }

      function updateRenderedAssistantMessageStreaming(message, index) {
        if (!message || message.role !== "assistant" || !message.id) {
          return false;
        }
        if (
          !hasRenderableMessageContent(message)
          || (typeof shouldHideParsedTaskListMessage === "function" && shouldHideParsedTaskListMessage(message))
        ) {
          renderMessages();
          return true;
        }
        const wrapper = findRenderedMessageElement(message.id);
        if (!wrapper) {
          return false;
        }
        applyMessageElementClasses(wrapper, message, index);
        const oldBadge = wrapper.querySelector(".message-task-role");
        const bubble = wrapper.querySelector(".bubble");
        if (!bubble) {
          return false;
        }
        const nextBadge = createMessageTaskRoleElement(message);
        if (nextBadge) {
          if (
            !oldBadge
            || oldBadge.className !== nextBadge.className
            || oldBadge.textContent !== nextBadge.textContent
          ) {
            if (oldBadge) {
              oldBadge.remove();
            }
            wrapper.insertBefore(nextBadge, bubble);
          }
        } else if (oldBadge) {
          oldBadge.remove();
        }
        const thinkingViewport = bubble.querySelector(".thinking-bubble-viewport");
        if (thinkingViewport && !isScrollableThinkingMessage(message, index)) {
          return false;
        }
        const contentRoot = thinkingViewport || bubble;
        const request = typeof renderVibeRequest === "function" && renderVibeRequest(message);
        if (request) {
          if (contentRoot.innerHTML !== request) contentRoot.innerHTML = request;
          rememberRenderedMessage(message, index, wrapper);
          if (typeof syncVibeCards === "function") syncVibeCards();
          return true;
        }
        let contentNode = contentRoot.querySelector(".assistant-message-content-streaming");
        if (!contentNode) {
          contentRoot.innerHTML = "";
          contentNode = document.createElement("div");
          contentNode.className = "assistant-message-content assistant-message-content-streaming";
          contentRoot.appendChild(contentNode);
        }
        const displayContent = getAssistantMessageContentForDisplay(message);
        const contentChanged = contentNode.textContent !== displayContent;
        if (contentChanged) {
          contentNode.textContent = displayContent;
        }
        if (thinkingViewport) {
          thinkingViewport.thinkingContent = message.content;
          syncThinkingBubbleViewport(thinkingViewport, contentChanged);
        } else {
          mountThinkingBubble(bubble, message, index);
        }
        const existingActions = bubble.querySelector(".message-actions");
        const actions = createMessageActionsElement(message);
        if (actions && !existingActions) {
          bubble.appendChild(actions);
        } else if (!actions && existingActions) {
          existingActions.remove();
        }
        if (
          typeof refreshChatSearchHighlights === "function"
          && typeof isChatSearchAnchored === "function"
          && isChatSearchAnchored()
        ) {
          refreshChatSearchHighlights();
        }
        refreshInstructionGroupSummaryForMessage(wrapper);
        rememberRenderedMessage(message, index, wrapper, messageRenderState(message, index, true));
        return true;
      }

      function getMessageConversationKey() {
        const tabId = getActiveConversationTabId();
        const tab = getConversationTabSummary(tabId);
        return JSON.stringify([tab ? tab.cli : state.currentCli, tabId]);
      }

      function pruneRenderedConversationViews(tabIds) {
        const validTabIds = new Set(tabIds);
        renderedConversationViews.forEach((view, key) => {
          if (!validTabIds.has(view.tabId)) {
            renderedConversationViews.delete(key);
          }
        });
      }

      function activateRenderedConversation(conversationKey) {
        if (renderedConversationKey === conversationKey) {
          return null;
        }
        const previousKey = renderedConversationKey;
        const previousTabId = previousKey ? JSON.parse(previousKey)[1] : null;
        if (!messageRenderPending && previousTabId && getConversationTabSummary(previousTabId)
          && renderedMessageCount <= MAX_CACHED_CONVERSATION_MESSAGES) {
          renderedConversationViews.set(previousKey, {
            tabId: previousTabId,
            children: Array.from(elements.messages.children),
            messagesById: renderedMessagesById,
            instructionGroupsByKey: renderedInstructionGroupsByKey,
            messageCount: renderedMessageCount,
            scrollTop: elements.chatArea ? elements.chatArea.scrollTop : 0,
            nearBottom: isChatNearBottom(),
          });
        }
        if (thinkingBubbleResizeObserver) {
          thinkingBubbleResizeObserver.disconnect();
        }
        const restored = renderedConversationViews.get(conversationKey);
        renderedConversationViews.delete(conversationKey);
        let cachedMessageCount = 0;
        renderedConversationViews.forEach((view) => { cachedMessageCount += view.messageCount; });
        while (renderedConversationViews.size > MAX_CACHED_CONVERSATION_VIEWS
          || cachedMessageCount > MAX_CACHED_CONVERSATION_MESSAGES) {
          const oldestKey = renderedConversationViews.keys().next().value;
          cachedMessageCount -= renderedConversationViews.get(oldestKey).messageCount;
          renderedConversationViews.delete(oldestKey);
        }
        elements.messages.replaceChildren(...(restored ? restored.children : []));
        renderedMessagesById = restored ? restored.messagesById : new Map();
        renderedInstructionGroupsByKey = restored ? restored.instructionGroupsByKey : new Map();
        renderedMessageCount = restored ? restored.messageCount : 0;
        renderedConversationKey = restored ? conversationKey : "";
        if (restored && thinkingBubbleResizeObserver) {
          elements.messages.querySelectorAll(".thinking-bubble-viewport").forEach((viewport) => {
            thinkingBubbleResizeObserver.observe(viewport);
          });
        }
        return restored || { scrollTop: 0, nearBottom: true };
      }

      function captureRetainedChatScrollAnchor(visibleMessages) {
        if (!elements.chatArea || typeof elements.chatArea.getBoundingClientRect !== "function") {
          return null;
        }
        const viewportTop = elements.chatArea.getBoundingClientRect().top;
        for (const entry of visibleMessages) {
          const element = findRenderedMessageElement(entry.message.id);
          if (element && element.getBoundingClientRect().bottom > viewportTop) {
            return { element, top: element.getBoundingClientRect().top };
          }
        }
        return null;
      }

      function renderMessages(options = {}) {
        try {
          const generation = ++messageRenderGeneration;
          const conversationKey = getMessageConversationKey();
          const restoredView = activateRenderedConversation(conversationKey);
          const wasRendering = messageRenderPending;
          messageRenderPending = false;
          const visibleMessages = getVisibleMessages();
          const visibleIds = visibleMessages.map((entry) => entry.message.id).filter(Boolean);
          const reuseMessages = options.incremental === true
            && !wasRendering
            && renderedConversationKey === conversationKey
            && new Set(visibleIds).size === visibleIds.length;
          const chatSearchAnchored = typeof isChatSearchAnchored === "function" && isChatSearchAnchored();
          const previousScrollTop = restoredView ? restoredView.scrollTop : (elements.chatArea ? elements.chatArea.scrollTop : 0);
          const shouldAutoScroll = !chatSearchAnchored && (restoredView ? restoredView.nearBottom : isChatNearBottom());
          const scrollAnchor = !shouldAutoScroll && reuseMessages
            ? captureRetainedChatScrollAnchor(visibleMessages)
            : null;
          captureOpenTraceCollapsibleKeys();
          captureOpenInstructionGroupKeys();
          thinkingBubbleViewStates.clear();
          if (!reuseMessages) {
            elements.messages.querySelectorAll(".bubble").forEach(rememberThinkingBubbleViewState);
            if (thinkingBubbleResizeObserver) {
              thinkingBubbleResizeObserver.disconnect();
            }
            renderedMessagesById.clear();
            renderedInstructionGroupsByKey.clear();
            elements.messages.innerHTML = "";
          }
          if (visibleMessages.length === 0) {
            const runtimeState = getActiveConversationRuntimeState({ create: false });
            if (isCreatingConversationTab(getActiveConversationTabId()) || (runtimeState && runtimeState.messagesLoading)) {
              showConversationMessagesLoading();
              renderedConversationKey = conversationKey;
              renderedMessageCount = 0;
              elements.emptyState.style.display = "none";
              updateRunWait();
              updateTaskList();
              return;
            } else {
              clearConversationMessagesLoading();
              elements.messages.replaceChildren();
            }
          }
          if (visibleMessages.length > MESSAGE_RENDER_BATCH_SIZE
            && (!reuseMessages || visibleMessages.length - renderedMessageCount > MESSAGE_RENDER_BATCH_SIZE)) {
            showConversationMessagesLoading();
            messageRenderPending = true;
            renderedConversationKey = conversationKey;
            renderedMessageCount = 0;
            renderedMessagesById.clear();
            renderedInstructionGroupsByKey.clear();
            const fragment = document.createDocumentFragment();
            let offset = 0;
            let instructionRun = null;
            const finishInstructionRun = () => {
              if (!instructionRun) {
                return;
              }
              const { group, body, key } = instructionRun;
              if (body.children.length === 1) {
                fragment.insertBefore(body.children[0], group);
                fragment.removeChild(group);
                renderedInstructionGroupsByKey.delete(key);
              } else {
                syncInstructionGroupSummary(group);
              }
              instructionRun = null;
            };
            const renderBatch = () => {
              try {
                if (generation !== messageRenderGeneration || getMessageConversationKey() !== conversationKey) {
                  return;
                }
                const end = Math.min(offset + MESSAGE_RENDER_BATCH_SIZE, visibleMessages.length);
                visibleMessages.slice(offset, end).forEach((entry) => {
                  if (!isInstructionBubble(entry.message, entry.index)) {
                    finishInstructionRun();
                    fragment.appendChild(createMessageElement(entry.message, entry.index));
                    return;
                  }
                  if (!instructionRun) {
                    const group = createInstructionGroupElement([entry], false);
                    instructionRun = { group, body: group.querySelector(".instruction-group-body"), key: entry.index };
                    renderedInstructionGroupsByKey.set(entry.index, group);
                    fragment.appendChild(group);
                  } else {
                    instructionRun.body.appendChild(createMessageElement(entry.message, entry.index));
                    instructionRun.group.setAttribute("data-instruction-count", String(instructionRun.body.children.length));
                  }
                });
                offset = end;
                if (offset < visibleMessages.length) {
                  if (instructionRun) {
                    syncInstructionGroupSummary(instructionRun.group);
                  }
                  setTimeout(renderBatch, 0);
                  return;
                }
                finishInstructionRun();
                elements.messages.replaceChildren(fragment);
                messageRenderPending = false;
                clearConversationMessagesLoading();
                renderedConversationKey = conversationKey;
                renderedMessageCount = visibleMessages.length;
                const visibleThinkingKeys = new Set(visibleMessages.map(({ message, index }) => String(message.id || "index-" + index)));
                thinkingBubbleViewStates.forEach((_value, key) => {
                  if (!visibleThinkingKeys.has(key)) {
                    thinkingBubbleViewStates.delete(key);
                  }
                });
                forceCollapseToolResultBubbles();
                elements.emptyState.style.display = "none";
                if (shouldAutoScroll) {
                  stickChatToBottom("auto");
                } else {
                  const scrollAdjustment = scrollAnchor && scrollAnchor.element.isConnected
                    ? scrollAnchor.element.getBoundingClientRect().top - scrollAnchor.top
                    : 0;
                  restoreChatScrollTop(previousScrollTop + scrollAdjustment);
                  updateScrollToBottomButton();
                }
                updateTaskList();
                updateRunWait();
                if (typeof refreshChatSearchHighlights === "function") {
                  refreshChatSearchHighlights();
                }
              } catch (error) {
                handleMessageRenderFailure(error);
              }
            };
            setTimeout(renderBatch, 0);
            elements.emptyState.style.display = "none";
            return;
          }
          clearConversationMessagesLoading();
          renderedConversationKey = conversationKey;
          appendVisibleMessageEntries(visibleMessages, reuseMessages);
          renderedMessageCount = visibleMessages.length;
          const visibleThinkingKeys = new Set(visibleMessages.map(({ message, index }) => String(message.id || "index-" + index)));
          thinkingBubbleViewStates.forEach((_value, key) => {
            if (!visibleThinkingKeys.has(key)) {
              thinkingBubbleViewStates.delete(key);
            }
          });

          forceCollapseToolResultBubbles();
          elements.emptyState.style.display = visibleMessages.length === 0 ? "block" : "none";
          updateRunWait();
          if (shouldAutoScroll) {
            stickChatToBottom("auto");
          } else {
            const scrollAdjustment = scrollAnchor && scrollAnchor.element.isConnected
              ? scrollAnchor.element.getBoundingClientRect().top - scrollAnchor.top
              : 0;
            restoreChatScrollTop(previousScrollTop + scrollAdjustment);
            updateScrollToBottomButton();
          }
          updateTaskList();
          if (typeof refreshChatSearchHighlights === "function") {
            refreshChatSearchHighlights();
          }
        } catch (error) {
          handleMessageRenderFailure(error);
        }
      }

      function handleMessageRenderFailure(error) {
        messageRenderGeneration += 1;
        messageRenderPending = false;
        clearConversationMessagesLoading();
        renderedMessagesById.clear();
        renderedInstructionGroupsByKey.clear();
        renderedConversationKey = "";
        renderedMessageCount = 0;
        if (thinkingBubbleResizeObserver) {
          thinkingBubbleResizeObserver.disconnect();
        }
        reportWebviewFailure("renderMessages-failed", error, {
          activeTabId: getActiveConversationTabId(),
          messageCount: Array.isArray(state.messages) ? state.messages.length : -1,
        });
        elements.messages.innerHTML = '<div class="message system"><div class="bubble"><div class="system-line"><span class="system-text">' + escapeHtml(t("session.loadFailedMessage")) + '</span></div></div></div>';
        elements.emptyState.style.display = "none";
        if (typeof refreshChatSearchHighlights === "function") {
          refreshChatSearchHighlights();
        }
      }

      function normalizeMessageOrder(messages) {
        if (!Array.isArray(messages) || messages.length <= 1) {
          return Array.isArray(messages) ? messages : [];
        }
        const entries = messages.map((message, index) => ({ message, index }));
        const allHaveSequence = entries.every((entry) => typeof entry.message.sequence === "number");
        if (!allHaveSequence) {
          return messages;
        }
        return entries
          .slice()
          .sort((a, b) => (a.message.sequence - b.message.sequence) || (a.index - b.index))
          .map((entry) => entry.message);
      }

      function getActiveConversationTabId() {
        return state.conversationTabs ? state.conversationTabs.activeTabId : null;
      }

      function getConversationTabSummary(tabId) {
        if (!tabId || !state.conversationTabs || !Array.isArray(state.conversationTabs.tabs)) {
          return null;
        }
        return state.conversationTabs.tabs.find((tab) => tab && tab.id === tabId) || null;
      }

      function isActiveConversationTabResetLocked() {
        const activeTabId = getActiveConversationTabId();
        return isConversationTabBusy(activeTabId);
      }

      function normalizeLoopTaskRole(value) {
        return value === "main" || value === "subtask" ? value : "";
      }

      function normalizeLoopTaskId(value) {
        if (typeof value !== "string") {
          return "";
        }
        return value.trim();
      }

      function setLoopMetaForTab(tabId, role, taskId) {
        if (!tabId || typeof tabId !== "string") {
          return false;
        }
        const normalizedRole = normalizeLoopTaskRole(role);
        const normalizedTaskId = normalizeLoopTaskId(taskId);
        const hadMeta = Object.prototype.hasOwnProperty.call(loopMetaByTabId, tabId);
        const previous = hadMeta ? loopMetaByTabId[tabId] : undefined;
        if (!normalizedRole || !normalizedTaskId) {
          if (!hadMeta) {
            return false;
          }
          delete loopMetaByTabId[tabId];
          return true;
        }
        if (
          previous
          && previous !== null
          && previous.taskRole === normalizedRole
          && previous.loopTaskId === normalizedTaskId
        ) {
          return false;
        }
        loopMetaByTabId[tabId] = {
          taskRole: normalizedRole,
          loopTaskId: normalizedTaskId,
        };
        return true;
      }

      function overrideLoopMetaAsCleared(tabId) {
        if (!tabId || typeof tabId !== "string") {
          return false;
        }
        if (Object.prototype.hasOwnProperty.call(loopMetaByTabId, tabId) && loopMetaByTabId[tabId] === null) {
          return false;
        }
        loopMetaByTabId[tabId] = null;
        return true;
      }

      function updateLoopMetaForTabFromSummary(tab) {
        if (!tab || !tab.id) {
          return false;
        }
        if (
          Object.prototype.hasOwnProperty.call(loopMetaByTabId, tab.id)
          && loopMetaByTabId[tab.id] === null
        ) {
          // Keep local explicit clear marker to avoid stale backend state re-adding prefix.
          return false;
        }
        const taskRole = normalizeLoopTaskRole(tab.loopTaskRole);
        const loopTaskId = normalizeLoopTaskId(tab.loopTaskId);
        if (!taskRole || !loopTaskId) {
          return false;
        }
        return setLoopMetaForTab(tab.id, taskRole, loopTaskId);
      }

      function updateLoopMetaForTabFromMessage(tabId, message) {
        if (!tabId || !message || typeof message !== "object") {
          return false;
        }
        if (message.loopAsk === true) {
          return false;
        }
        const taskRole = normalizeLoopTaskRole(message.taskRole);
        const loopTaskId = normalizeLoopTaskId(message.loopTaskId);
        if (!taskRole || !loopTaskId) {
          if (message.role === "user" && String(message.content || "").trim()) {
            return overrideLoopMetaAsCleared(tabId);
          }
          return false;
        }
        return setLoopMetaForTab(tabId, taskRole, loopTaskId);
      }

      function updateLoopMetaForTabFromMessages(tabId, messages) {
        if (!tabId || !Array.isArray(messages)) {
          return false;
        }
        for (let index = messages.length - 1; index >= 0; index -= 1) {
          const message = messages[index];
          if (message && message.loopAsk === true) {
            continue;
          }
          const role = normalizeLoopTaskRole(message && message.taskRole);
          const taskId = normalizeLoopTaskId(message && message.loopTaskId);
          if (!role || !taskId) {
            if (message && message.role === "user" && String(message.content || "").trim()) {
              return overrideLoopMetaAsCleared(tabId);
            }
            continue;
          }
          return setLoopMetaForTab(tabId, role, taskId);
        }
        if (!Object.prototype.hasOwnProperty.call(loopMetaByTabId, tabId)) {
          return false;
        }
        delete loopMetaByTabId[tabId];
        return true;
      }

      function getLoopMetaForTabSummary(tab) {
        const tabId = tab && typeof tab.id === "string" ? tab.id : "";
        if (tabId && Object.prototype.hasOwnProperty.call(loopMetaByTabId, tabId)) {
          const fromRuntime = loopMetaByTabId[tabId];
          if (fromRuntime === null) {
            return null;
          }
          if (fromRuntime && fromRuntime.taskRole && fromRuntime.loopTaskId) {
            return fromRuntime;
          }
        }
        const taskRole = normalizeLoopTaskRole(tab && tab.loopTaskRole);
        const loopTaskId = normalizeLoopTaskId(tab && tab.loopTaskId);
        if (!taskRole || !loopTaskId) {
          return null;
        }
        return {
          taskRole,
          loopTaskId,
        };
      }

      function isLoopMainTabCloseLocked(tab) {
        const meta = getLoopMetaForTabSummary(tab);
        if (!meta || meta.taskRole !== "main" || !meta.loopTaskId) {
          return false;
        }
        if (tab && tab.loopTaskRunning === true) {
          return true;
        }
        if (tab && isTabRunning(tab.id)) {
          return true;
        }
        const tabs = state.conversationTabs && Array.isArray(state.conversationTabs.tabs)
          ? state.conversationTabs.tabs
          : [];
        for (let index = 0; index < tabs.length; index += 1) {
          const candidate = tabs[index];
          if (!candidate || !isTabRunning(candidate.id)) {
            continue;
          }
          const candidateMeta = getLoopMetaForTabSummary(candidate);
          if (candidateMeta && candidateMeta.loopTaskId === meta.loopTaskId) {
            return true;
          }
        }
        return false;
      }

      function isLoopMainTab(tab) {
        const meta = getLoopMetaForTabSummary(tab);
        return Boolean(meta && meta.taskRole === "main");
      }

      function openLoopGroupChatForMainTaskTab(tab) {
        const meta = getLoopMetaForTabSummary(tab);
        if (!meta || meta.taskRole !== "main" || !meta.loopTaskId) {
          return false;
        }
        vscode.postMessage({ type: "openLoopGroupChat", taskId: meta.loopTaskId });
        return true;
      }

      function formatConversationTabCliLabel(cli) {
        if (cli === "opencode") {
          return "OpCode";
        }
        if (cli === "kimi-code") {
          return "Kimi";
        }
        return typeof cli === "string" && cli ? formatCliDisplayName(cli) : "Session";
      }

      function formatConversationTabLabel(tab, baseLabel) {
        if (tab && tab.loopReview === true) return "🏥 " + baseLabel;
        if (tab?.vibeDelegationChild === true) return "⭐️ " + baseLabel;
        const meta = getLoopMetaForTabSummary(tab);
        if (meta) {
          if (meta.taskRole === "main") {
            return "🌛 " + baseLabel;
          }
          if (meta.taskRole === "subtask") {
            return "⭐️ " + baseLabel;
          }
        }
        return baseLabel;
      }

      function resolveAutoInteractiveModeForTab(tab) {
        const selectedMode = getExplicitInteractiveModeForTab(tab);
        if (selectedMode) {
          return selectedMode;
        }
        const meta = getLoopMetaForTabSummary(tab);
        if (meta && meta.taskRole === "main") {
          const schedulingMode = tab && typeof tab.loopSchedulingMode === "string"
            ? tab.loopSchedulingMode.trim()
            : "";
          return schedulingMode === "event_driven" ? "loop_plus" : "loop";
        }
        return "coding";
      }

      function getExplicitInteractiveModeForTab(tab) {
        const runtimeState = tab && getConversationRuntimeState(tab.id, { create: false });
        const selection = runtimeState && runtimeState.interactiveModeSelection;
        return selection && selection.cli === tab.cli ? selection.mode : "";
      }

      function autoInteractiveModeTabKey(tab) {
        if (!tab || typeof tab.id !== "string" || !tab.id) {
          return "";
        }
        const meta = typeof getLoopMetaForTabSummary === "function"
          ? getLoopMetaForTabSummary(tab)
          : null;
        const schedulingMode = tab && typeof tab.loopSchedulingMode === "string"
          ? tab.loopSchedulingMode.trim()
          : "";
        return [
          tab.id,
          meta && meta.taskRole ? meta.taskRole : "",
          meta && meta.loopTaskId ? meta.loopTaskId : "",
          schedulingMode === "event_driven" ? "event_driven" : "classic",
        ].join("|");
      }

      function syncAutoInteractiveModeForActiveTab() {
        const activeTab = typeof getConversationTabSummary === "function"
          ? getConversationTabSummary(typeof getActiveConversationTabId === "function" ? getActiveConversationTabId() : "")
          : null;
        const nextKey = autoInteractiveModeTabKey(activeTab);
        if (nextKey === lastAutoInteractiveModeTabKey) {
          return false;
        }
        lastAutoInteractiveModeTabKey = nextKey;
        if (!nextKey) {
          return false;
        }
        const meta = typeof getLoopMetaForTabSummary === "function"
          ? getLoopMetaForTabSummary(activeTab)
          : null;
        if (!meta || (meta.taskRole !== "main" && meta.taskRole !== "subtask")) {
          return false;
        }
        if (typeof applyAutoInteractiveModeForTab !== "function") {
          return false;
        }
        return applyAutoInteractiveModeForTab(activeTab);
      }

      function applyAutoInteractiveModeForTab(tab, nextMode = resolveAutoInteractiveModeForTab(tab)) {
        if (state.interactiveMode === nextMode) {
          return false;
        }
        state.interactiveMode = nextMode;
        if (elements.interactiveModeSelect) {
          elements.interactiveModeSelect.value = nextMode;
        }
        syncModelSelectorByInteractiveMode();
        return true;
      }

      const CONVERSATION_TAB_RUNNING_FLOW_CHECK_MS = 60000;
      const runningFlowStoppedTabIds = new Set();
      let conversationTabRunningFlowTimer = null;

      function isTabRunning(tabId) {
        if (!tabId || typeof tabId !== "string") {
          return false;
        }
        return typeof runningTabStartedAtById[tabId] === "number";
      }

      function isRunningFlowStopLatched(tabId) {
        return typeof runningFlowStoppedTabIds !== "undefined"
          && Boolean(runningFlowStoppedTabIds)
          && typeof runningFlowStoppedTabIds.has === "function"
          && runningFlowStoppedTabIds.has(tabId);
      }

      function isConversationTabRunning(tab) {
        if (!tab) {
          return false;
        }
        if (tab.loopTaskRole === "main" && tab.loopTaskRunning === true) return true;
        if (
          typeof runningFlowStoppedTabIds !== "undefined"
          && runningFlowStoppedTabIds
          && typeof runningFlowStoppedTabIds.has === "function"
          && runningFlowStoppedTabIds.has(tab.id)
        ) {
          return false;
        }
        return Boolean(
          isTabRunning(tab.id)
          || (tab.loopTaskRole === "subtask" && tab.loopSubtaskRunning === true)
          || (tab.loopTaskRunning === undefined && isLoopMainTab(tab) && tab.loopTaskStatus === "running")
        );
      }

      function isConversationTabRunningFlowWatchTarget(tab) {
        if (!tab || !tab.id) {
          return false;
        }
        if (isRunningFlowStopLatched(tab.id)) {
          return tab.loopTaskRole === "main" && tab.loopTaskRunning === true;
        }
        return tab.loopTaskRole === "main"
          || tab.loopTaskRole === "subtask"
          || (typeof tab.loopTaskId === "string" && tab.loopTaskId.trim().length > 0);
      }

      function hasConversationTabRunningFlowWatchTarget() {
        const tabs = state.conversationTabs && Array.isArray(state.conversationTabs.tabs)
          ? state.conversationTabs.tabs
          : [];
        if (tabs.some((tab) => isConversationTabRunningFlowWatchTarget(tab))) {
          return true;
        }
        return Object.keys(runningTabStartedAtById).some((tabId) => (
          typeof runningTabStartedAtById[tabId] === "number" && !isRunningFlowStopLatched(tabId)
        ));
      }

      function syncConversationTabRunningFlowWatch() {
        if (!hasConversationTabRunningFlowWatchTarget()) {
          if (conversationTabRunningFlowTimer) {
            clearInterval(conversationTabRunningFlowTimer);
            conversationTabRunningFlowTimer = null;
          }
          return;
        }
        if (conversationTabRunningFlowTimer) {
          return;
        }
        conversationTabRunningFlowTimer = setInterval(() => {
          if (!hasConversationTabRunningFlowWatchTarget()) {
            syncConversationTabRunningFlowWatch();
            return;
          }
          vscode.postMessage({ type: "reconcileRunningConversationTabs", requestedAt: Date.now() });
        }, CONVERSATION_TAB_RUNNING_FLOW_CHECK_MS);
      }

      function releaseRunningFlowStopForActiveTasks() {
        const tabs = state.conversationTabs && Array.isArray(state.conversationTabs.tabs)
          ? state.conversationTabs.tabs
          : [];
        tabs.forEach((tab) => {
          if (!tab || typeof tab.id !== "string") {
            return;
          }
          if (tab.loopTaskStatus === "running" || tab.loopTaskStatus === "pending") {
            runningFlowStoppedTabIds.delete(tab.id);
          }
        });
      }

      function applyConversationTabRunningFlows(flows, requestedAt = 0) {
        if (!Array.isArray(flows)) return;
        for (const flow of flows) {
          const tab = getConversationTabSummary(flow.tabId);
          if (!tab || (tab.loopTaskId ?? null) !== flow.loopTaskId || (tab.loopTaskRole ?? null) !== flow.taskRole) continue;
          const startedAt = getTabRunStartedAt(tab.id);
          if (flow.turn === "stop" && requestedAt > 0 && startedAt > requestedAt) continue;
          if (typeof flow.mainTaskRunning === "boolean") tab.loopTaskRunning = flow.mainTaskRunning;
          if (flow.mainTaskRunning || flow.turn === "start") runningFlowStoppedTabIds.delete(tab.id);
          if (flow.turn === "start" && !isTabRunning(tab.id)) {
            runningTabStartedAtById[tab.id] = Date.now();
            const runtimeState = getConversationRuntimeState(tab.id);
            runtimeState.lastRunStatus = "start";
            runtimeState.lastRunStatusMessage = "";
          } else if (flow.turn === "stop") {
            delete runningTabStartedAtById[tab.id];
            if (!flow.mainTaskRunning) runningFlowStoppedTabIds.add(tab.id);
          }
        }
        syncRunningStateForActiveTab();
      }

      function isConversationTabBusy(tabId) {
        const tab = getConversationTabSummary(tabId);
        const runtimeState = getConversationRuntimeState(tabId, { create: false });
        if (runtimeState && runtimeState.promptSubmission) return true;
        return isConversationTabRunning(tab) || isLoopMainTabCloseLocked(tab);
      }

      function isLoopMainConversationTabRunning(tabId) {
        const tab = getConversationTabSummary(tabId);
        if (!isLoopMainTab(tab)) return false;
        if (typeof tab.loopMainRunActive === "boolean"
          && (tab.loopTaskStatus === "error" || tab.loopTaskStatus === "needs-review" || tab.loopTaskStatus === "stopped")) {
          const runtime = getConversationRuntimeState(tabId, { create: false });
          return tab.loopMainRunActive || Boolean(runtime && runtime.promptSubmission);
        }
        return isConversationTabBusy(tabId);
      }

      function isTabErrored(tabId) {
        return Boolean(tabId && typeof tabId === "string" && (
          erroredTabIds.has(tabId) || getConversationRuntimeState(tabId, { create: false })?.errorBubbleHighlight
        ));
      }

      function setTabErrored(tabId, errored, source, message) {
        if (!tabId || typeof tabId !== "string") {
          return;
        }
        const wasErrored = erroredTabIds.has(tabId);
        if (wasErrored === Boolean(errored)) {
          return;
        }
        if (errored) {
          erroredTabIds.add(tabId);
        } else {
          erroredTabIds.delete(tabId);
        }
        renderConversationTabs();
        const text = errored && typeof message?.content === "string" ? message.content.slice(0, 1000) : "";
        const http = /(?:unexpected status|HTTP(?: status)?|status code)\\s*[:=]?\\s*([45]\\d{2})/i.exec(text);
        const code = /\\b(ECONNRESET|ETIMEDOUT|EPIPE|ECONNREFUSED|ENOTFOUND|EAI_AGAIN)\\b/i.exec(text);
        postTabDiagnostic("tab-error-state", tabId, getConversationTabSummary(tabId), {
          source, errored, messageId: message?.id, runStatus: getConversationRuntimeState(tabId, { create: false })?.lastRunStatus,
          httpStatus: http ? Number(http[1]) : undefined, errorCode: code?.[1]?.toUpperCase(),
        });
      }

      function isHiddenRetryQueuedMessage(content) {
        const normalized = String(content || "").trim();
        if (!normalized) {
          return false;
        }
        return /^任务已中断，将在\\s*.+\\s*后开始第\\s*\\d+\\s*\\/\\s*\\d+\\s*次自动重试。?$/.test(normalized)
          || /^task interrupted\\. automatic retry\\s+\\d+\\s*\\/\\s*\\d+\\s+will start in\\s+.+\\.$/i.test(normalized);
      }

      function isHiddenRetryStartedMessage(content) {
        const normalized = String(content || "").trim();
        if (!normalized) {
          return false;
        }
        return /^第\\s*\\d+\\s*\\/\\s*\\d+\\s*次自动重试已开始。?$/.test(normalized)
          || /^automatic retry\\s+\\d+\\s*\\/\\s*\\d+\\s+started\\.$/i.test(normalized);
      }

      function getTabRunStartedAt(tabId) {
        if (!tabId || typeof tabId !== "string") {
          return 0;
        }
        const value = runningTabStartedAtById[tabId];
        return typeof value === "number" ? value : 0;
      }

      function shouldHandleTabScopedEvent(data) {
        const eventTabId = data && typeof data.tabId === "string" ? data.tabId : null;
        if (!eventTabId) {
          return true;
        }
        const activeTabId = getActiveConversationTabId();
        return !activeTabId || eventTabId === activeTabId;
      }

      function syncConversationControlsForActiveTab() {
        const tabId = getActiveConversationTabId();
        const reviewing = getConversationTabSummary(tabId)?.loopReview === true;
        elements.messages?.classList?.toggle("loop-review-messages", reviewing);
        elements.sendPrompt.disabled = reviewing || isCreatingConversationTab(tabId);
        elements.promptInput.disabled = reviewing;
        updateQueueIndicator();
        updateRunPromptButton();
        updateRunStreamButton();
        syncOpenCurrentLoopGroupChatButton();
        syncRunConflictOverlay();
        syncQueueOverlay();
        syncRunPromptOverlay();
        syncRunStreamOverlay();
        syncResetSessionAvailability();
      }

      function syncRunningStateForActiveTab() {
        const activeTabId = getActiveConversationTabId();
        const activeTab = getConversationTabSummary(activeTabId);
        const isRunningOnActiveTab = isConversationTabRunning(activeTab);
        updateRunningState(isRunningOnActiveTab, {
          preserveRunArtifacts: true,
          startedAt: isTabRunning(activeTabId) ? getTabRunStartedAt(activeTabId) : 0,
        });
        syncConversationControlsForActiveTab();
      }

      function getConversationTabPageSize(totalCount) {
        const stripWidth = elements.conversationTabs.clientWidth || window.innerWidth;
        if (!stripWidth) {
          return CONVERSATION_TAB_PAGE_SIZE;
        }
        // Keep room for the close button and a short label before reducing the page size.
        const minTabWidth = 44;
        const contentWidth = stripWidth - ${2 * CONVERSATION_TAB_STRIP_PADDING};
        const unpagedCapacity = Math.floor(contentWidth / minTabWidth);
        if (totalCount <= Math.min(unpagedCapacity, CONVERSATION_TAB_PAGE_SIZE)) {
          return totalCount;
        }
        const pagedCapacity = Math.floor((contentWidth - ${2 * CONVERSATION_TAB_PAGER_WIDTH}) / minTabWidth);
        return Math.max(1, Math.min(pagedCapacity, CONVERSATION_TAB_PAGE_SIZE));
      }

      function shouldShowConversationTabPagerButton(direction, pageIndex, pageCount) {
        if (pageCount <= 1) {
          return false;
        }
        if (direction === "prev") {
          return pageIndex > 0;
        }
        return direction === "next" && pageIndex < pageCount - 1;
      }

      function createConversationTabPagerButton(direction, onClick) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "icon-button conversation-tabs-nav conversation-tabs-nav-" + direction;
        button.textContent = direction === "prev" ? "<" : ">";
        const ariaKey = direction === "prev" ? "conversationTabsPrevPage" : "conversationTabsNextPage";
        const ariaLabel = t(ariaKey);
        button.title = ariaLabel;
        button.setAttribute("aria-label", ariaLabel);
        button.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          const hadFocus = document.activeElement === button;
          onClick();
          if (hadFocus) {
            const root = elements.conversationTabs;
            const replacement = root.querySelector(".conversation-tabs-nav-" + direction);
            const focusTarget = replacement || root.querySelector(".conversation-tabs-nav");
            focusTarget?.focus({ preventScroll: true });
          }
        });
        return button;
      }

      var conversationTabSummaryTooltipController = null;
      var conversationTabRenderedPageSize = 0;

      function createConversationTabSummaryTooltipController(root) {
        const tooltipId = "conversationTabSummaryTooltip";
        const dwellMs = 300;
        let tooltip = null;
        let timer = null;
        let generation = 0;
        let current = null;
        let entries = new Map();
        let rebuilding = false;
        let restoreFocus = null;
        let pointer = null;

        const findTab = (target) => {
          const tab = target && typeof target.closest === "function"
            ? target.closest(".conversation-tab") : null;
          return tab && root.contains(tab) ? tab : null;
        };
        const describe = (anchor, visible) => {
          const ids = (anchor.getAttribute("aria-describedby") || "").split(/\\s+/)
            .filter((id) => id && id !== tooltipId);
          if (visible) {
            ids.push(tooltipId);
          }
          if (ids.length) {
            anchor.setAttribute("aria-describedby", ids.join(" "));
          } else {
            anchor.removeAttribute("aria-describedby");
          }
        };
        const hide = () => {
          generation += 1;
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
          if (current) {
            describe(current.anchor, false);
          }
          current = null;
          if (tooltip) {
            tooltip.hidden = true;
          }
        };
        const validAnchor = (anchor) => {
          if (!anchor.isConnected || !root.contains(anchor) || document.hidden) {
            return false;
          }
          const rect = anchor.getBoundingClientRect();
          return window.innerWidth > 16 && window.innerHeight > 16
            && rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0
            && rect.top < window.innerHeight && rect.left < window.innerWidth;
        };
        const show = () => {
          timer = null;
          if (!current || !validAnchor(current.anchor)) {
            hide();
            return;
          }
          if (!tooltip) {
            tooltip = document.createElement("div");
            tooltip.id = tooltipId;
            tooltip.className = "header-hover-tooltip conversation-tab-summary-tooltip";
            tooltip.setAttribute("role", "tooltip");
            document.body.appendChild(tooltip);
          }
          tooltip.textContent = current.text;
          tooltip.style.maxWidth = Math.min(280, window.innerWidth - 16) + "px";
          tooltip.style.maxHeight = (window.innerHeight - 16) + "px";
          tooltip.hidden = false;
          const anchorRect = current.anchor.getBoundingClientRect();
          const tooltipRect = tooltip.getBoundingClientRect();
          const left = Math.max(8, Math.min(anchorRect.left + (anchorRect.width - tooltipRect.width) / 2,
            window.innerWidth - tooltipRect.width - 8));
          const preferredTop = anchorRect.bottom + 8;
          const top = preferredTop + tooltipRect.height <= window.innerHeight - 8
            ? preferredTop : anchorRect.top - tooltipRect.height - 8;
          tooltip.style.left = left + "px";
          tooltip.style.top = Math.max(8, Math.min(top, window.innerHeight - tooltipRect.height - 8)) + "px";
          describe(current.anchor, true);
        };
        const enter = (anchor, source) => {
          const id = anchor && anchor.dataset.conversationTabId;
          const entry = entries.get(id);
          if (!entry || !entry.text || !validAnchor(anchor)) {
            hide();
            return;
          }
          if (current && current.id === id) {
            return;
          }
          hide();
          current = { id, anchor, text: entry.text, source, bounds: anchor.getBoundingClientRect() };
          const token = generation;
          timer = setTimeout(() => {
            if (token === generation) {
              show();
            }
          }, dwellMs);
        };
        root.addEventListener("mouseover", (event) => {
          const anchor = findTab(event.target);
          pointer = { x: event.clientX, y: event.clientY };
          if (anchor && findTab(event.relatedTarget) !== anchor) {
            enter(anchor, "pointer");
          }
        });
        root.addEventListener("mousemove", (event) => {
          pointer = { x: event.clientX, y: event.clientY };
        });
        root.addEventListener("mouseout", (event) => {
          if (!rebuilding && findTab(event.target) !== findTab(event.relatedTarget)) {
            hide();
          }
        });
        root.addEventListener("focusin", (event) => {
          if (!rebuilding) {
            enter(findTab(event.target), "focus");
          }
        });
        root.addEventListener("focusout", (event) => {
          if (!rebuilding && findTab(event.target) !== findTab(event.relatedTarget)) {
            hide();
          }
        });
        root.addEventListener("click", hide, true);
        root.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            hide();
          }
        }, true);
        document.addEventListener("keydown", (event) => {
          if (event.key === "Escape") {
            hide();
          }
        });
        document.addEventListener("visibilitychange", hide);
        window.addEventListener("resize", () => {
          hide();
          if (root.classList.contains("visible")) {
            renderConversationTabs();
          }
        });
        window.addEventListener("scroll", () => {
          if (!current || rebuilding) {
            return;
          }
          const bounds = current.anchor.getBoundingClientRect();
          if (!validAnchor(current.anchor) || ["left", "top", "right", "bottom"]
            .some((edge) => bounds[edge] !== current.bounds[edge])) {
            hide();
          }
        }, true);
        window.addEventListener("blur", hide);
        window.addEventListener("pagehide", hide);

        return {
          beginRender() {
            rebuilding = true;
            const focused = findTab(document.activeElement);
            restoreFocus = focused ? {
              id: focused.dataset.conversationTabId,
              close: document.activeElement !== focused,
            } : null;
            entries = new Map();
          },
          register(anchor, tab) {
            anchor.dataset.conversationTabId = tab.id;
            entries.set(tab.id, {
              anchor,
              text: typeof tab.taskSummary === "string" ? tab.taskSummary.trim() : "",
            });
          },
          endRender() {
            if (restoreFocus) {
              const entry = entries.get(restoreFocus.id);
              if (entry) {
                const focusTarget = restoreFocus.close
                  ? entry.anchor.querySelector(".conversation-tab-close") : entry.anchor;
                if (focusTarget && !focusTarget.disabled) {
                  focusTarget.focus({ preventScroll: true });
                }
              }
            }
            rebuilding = false;
            if (!current) {
              return;
            }
            const entry = entries.get(current.id);
            const stillHovered = current.source !== "pointer" || (pointer
              && findTab(document.elementFromPoint(pointer.x, pointer.y)) === (entry && entry.anchor));
            const stillFocused = current.source !== "focus"
              || (entry && findTab(document.activeElement) === entry.anchor);
            if (!entry || !entry.text || !validAnchor(entry.anchor) || !stillHovered || !stillFocused) {
              hide();
              return;
            }
            describe(current.anchor, false);
            current.anchor = entry.anchor;
            current.text = entry.text;
            current.bounds = entry.anchor.getBoundingClientRect();
            if (tooltip && !tooltip.hidden) {
              show();
            }
          },
        };
      }

      let pendingConversationCreate = null;
      const requestedConversationTabCloses = new Map();
      let latestConversationTabSelectionRevision = Number.isSafeInteger(state.conversationTabs?.selectionRevision)
        ? state.conversationTabs.selectionRevision
        : 0;

      function nextConversationTabSelectionRevision() {
        latestConversationTabSelectionRevision += 1;
        if (state.conversationTabs) {
          state.conversationTabs.selectionRevision = latestConversationTabSelectionRevision;
        }
        return latestConversationTabSelectionRevision;
      }

      function isCreatingConversationTab(tabId) {
        return Boolean(pendingConversationCreate && pendingConversationCreate.tab.id === tabId);
      }

      function getConversationTabRuntimeIds() {
        const tabIds = (state.conversationTabs?.tabs || []).map((tab) => tab.id);
        for (const [tabId, request] of requestedConversationTabCloses) {
          if (!request.closed) tabIds.push(tabId);
        }
        return tabIds;
      }

      function reconcileConversationTabMutations(snapshot, previousActiveTabId) {
        const snapshotRevision = Number.isSafeInteger(snapshot.selectionRevision) ? snapshot.selectionRevision : 0;
        const preserveNewerLocalSelection = snapshotRevision < latestConversationTabSelectionRevision;
        if (!preserveNewerLocalSelection) {
          latestConversationTabSelectionRevision = snapshotRevision;
        }
        if (!preserveNewerLocalSelection && !pendingConversationCreate && !requestedConversationTabCloses.size) return snapshot;
        const incomingIds = new Set(snapshot.tabs.map((tab) => tab.id));
        for (const [tabId, request] of requestedConversationTabCloses) {
          if (request.closed && !incomingIds.has(tabId)) requestedConversationTabCloses.delete(tabId);
        }
        const creatingTab = pendingConversationCreate?.tab;
        const tabs = snapshot.tabs.filter((tab) => {
          const request = requestedConversationTabCloses.get(tab.id);
          if (!request) return true;
          // Keep the host's latest summary for rejection while the row stays hidden.
          if (!request.closed) request.tab = tab;
          return false;
        });
        if (creatingTab && !incomingIds.has(creatingTab.id) && !requestedConversationTabCloses.has(creatingTab.id)) {
          tabs.push(creatingTab);
        }
        const preferLocalSelection = preserveNewerLocalSelection || creatingTab || requestedConversationTabCloses.has(snapshot.activeTabId);
        const activeTabId = preferLocalSelection && tabs.some((tab) => tab.id === previousActiveTabId)
          ? previousActiveTabId
          : tabs.some((tab) => tab.id === snapshot.activeTabId) ? snapshot.activeTabId : (tabs[0]?.id ?? null);
        return { ...snapshot, tabs, activeTabId };
      }

      function showConversationTabSelection(tab) {
        applyAutoInteractiveModeForTab(tab, isCreatingConversationTab(tab?.id) ? state.newTaskInteractiveMode : undefined);
        syncActiveMessagesFromRuntime();
        syncRunningStateForActiveTab();
        updateContextTokenUsage();
        armPromptContextForConversationStart();
      }

      function requestNewConversationTab() {
        if (pendingConversationCreate) return;
        const previousActiveTabId = getActiveConversationTabId();
        const tab = {
          id: "ui-tab-" + Date.now() + "-" + Math.random().toString(36).slice(2, 13).padEnd(11, "0"),
          cli: getConversationTabSummary(previousActiveTabId)?.cli || state.currentCli,
          sessionId: null,
        };
        const previousTabs = state.conversationTabs || { tabs: [] };
        pendingConversationCreate = { tab, previousActiveTabId };
        state.conversationTabs = { ...previousTabs, tabs: [...previousTabs.tabs, tab], activeTabId: tab.id };
        const runtimeState = getConversationRuntimeState(tab.id);
        runtimeState.interactiveModeSelection = { cli: tab.cli, mode: state.newTaskInteractiveMode };
        vscode.postMessage({ type: "newSession", tabId: tab.id });
        showConversationTabSelection(tab);
      }

      function settleNewConversationTab(data) {
        if (!isCreatingConversationTab(data.tabId)) return;
        const { tab, previousActiveTabId } = pendingConversationCreate;
        const createdTab = getConversationTabSummary(tab.id);
        pendingConversationCreate = null;
        if (!data.ready) {
          if (createdTab === tab) {
            applyConversationTabClosed({ tabId: tab.id, activeTabId: previousActiveTabId }, { allowEmpty: true });
          }
          showToast(t("conversationTabCreateFailed"));
          vscode.postMessage({ type: "requestState" });
        }
        if (getActiveConversationTabId() === tab.id) {
          syncActiveMessagesFromRuntime();
          syncRunningStateForActiveTab();
        }
        renderConversationTabs();
      }

      function requestConversationTabClose(tab) {
        const tabs = state.conversationTabs.tabs;
        const index = tabs.findIndex((entry) => entry.id === tab.id);
        if (index < 0 || tabs.length < 2 || isConversationTabBusy(tab.id)) return;
        const fallback = tabs[index > 0 ? index - 1 : 1];
        requestedConversationTabCloses.set(tab.id, { tab, index, closed: false });
        vscode.postMessage({ type: "closeConversationTab", tabId: tab.id, cli: tab.cli });
        applyConversationTabClosed({ tabId: tab.id, activeTabId: fallback.id }, { optimistic: true });
      }

      function rejectConversationTabClose(data) {
        const request = requestedConversationTabCloses.get(data.tabId);
        if (!request || request.closed) return;
        requestedConversationTabCloses.delete(data.tabId);
        const tabs = state.conversationTabs.tabs.slice();
        if (!tabs.some((tab) => tab.id === data.tabId)) tabs.splice(request.index, 0, request.tab);
        state.conversationTabs = { ...state.conversationTabs, tabs };
        renderConversationTabs();
        if (typeof syncVibeCards === "function") syncVibeCards();
        showToast(t("conversationTabCloseRejected"));
      }

      function applyConversationTabClosed(data, options = {}) {
        const tabs = state.conversationTabs && state.conversationTabs.tabs;
        const closingTab = Array.isArray(tabs) && tabs.find((tab) => tab.id === data.tabId);
        const report = (reason, present) => {
          if (!options.optimistic && typeof data.tabId === "string") {
            postTabDiagnostic("tab-close-applied", data.tabId, closingTab, { reason, present });
          }
        };
        if (!Array.isArray(tabs)) {
          report("no-tab-state", false);
          return;
        }
        const request = requestedConversationTabCloses.get(data.tabId);
        const confirmed = request && !options.optimistic && !request.closed;
        if (confirmed) {
          request.closed = true;
          if (isCreatingConversationTab(data.tabId)) pendingConversationCreate = null;
        }
        const remaining = tabs.filter((tab) => tab.id !== data.tabId);
        if ((!options.allowEmpty && remaining.length === 0) || remaining.length === tabs.length) {
          if (confirmed) {
            pruneConversationRuntimeStates(getConversationTabRuntimeIds());
            renderConversationTabs();
          }
          report(closingTab ? "last-tab-retained" : "already-absent", Boolean(closingTab));
          return;
        }
        const previousActiveTabId = getActiveConversationTabId();
        const activeTab = remaining.find((tab) => tab.id === previousActiveTabId)
          || remaining.find((tab) => tab.id === data.activeTabId)
          || remaining[0];
        state.conversationTabs = { ...state.conversationTabs, tabs: remaining, activeTabId: activeTab?.id ?? null };
        if (!options.optimistic) pruneConversationRuntimeStates(getConversationTabRuntimeIds());
        if (state.conversationTabs.activeTabId !== previousActiveTabId) {
          showConversationTabSelection(activeTab);
        }
        renderConversationTabs();
        if (typeof syncVibeCards === "function") syncVibeCards();
        report("removed", false);
      }

      function renderConversationTabs() {
        syncConversationTabRunningFlowWatch();
        syncAutoInteractiveModeForActiveTab();
        const allTabs = state.conversationTabs && Array.isArray(state.conversationTabs.tabs)
          ? state.conversationTabs.tabs
          : [];
        const tabs = allTabs.filter((tab) => isCliChoiceEnabled(tab && tab.cli));
        if (elements.runningTabCount) {
          elements.runningTabCount.textContent = t("runningTabCount", {
            count: String(tabs.filter(isConversationTabRunning).length),
          });
        }
        if (!elements.conversationTabs) {
          return;
        }
        if (!conversationTabSummaryTooltipController) {
          conversationTabSummaryTooltipController = createConversationTabSummaryTooltipController(elements.conversationTabs);
        }
        conversationTabSummaryTooltipController.beginRender();
        const activeTabId = state.conversationTabs ? state.conversationTabs.activeTabId : null;
        if (elements.newSession) {
          elements.newSession.setAttribute("aria-disabled", String(Boolean(pendingConversationCreate)));
          elements.newSession.tabIndex = pendingConversationCreate ? -1 : 0;
        }
        elements.conversationTabs.innerHTML = "";
        const showTabs = tabs.length > 0;
        elements.conversationTabs.classList.toggle("visible", showTabs);
        if (!showTabs) {
          conversationTabPageIndex = 0;
          conversationTabPageAnchorTabId = activeTabId;
          conversationTabSummaryTooltipController.endRender();
          return;
        }
        const activeTabIndex = tabs.findIndex((tab) => tab && tab.id === activeTabId);
        const activeTabChanged = activeTabId !== conversationTabPageAnchorTabId;
        const pageSize = getConversationTabPageSize(tabs.length);
        const pageCount = Math.ceil(tabs.length / pageSize);
        if (activeTabChanged || pageSize !== conversationTabRenderedPageSize) {
          conversationTabPageIndex = Math.max(0, Math.floor(activeTabIndex / pageSize));
        }
        conversationTabPageIndex = Math.min(conversationTabPageIndex, pageCount - 1);
        conversationTabRenderedPageSize = pageSize;
        conversationTabPageAnchorTabId = activeTabId;
        const pageStartIndex = conversationTabPageIndex * pageSize;
        const pageEndIndex = pageStartIndex + pageSize;

        if (shouldShowConversationTabPagerButton("prev", conversationTabPageIndex, pageCount)) {
          const prevButton = createConversationTabPagerButton(
            "prev",
            () => {
              conversationTabPageIndex -= 1;
              renderConversationTabs();
            },
          );
          elements.conversationTabs.appendChild(prevButton);
        }

        const tabTrack = document.createElement("div");
        tabTrack.className = "conversation-tabs-track";
        const groupIndexes = Object.create(null);

        tabs.forEach((tab, index) => {
          const cliLabel = formatConversationTabCliLabel(tab && tab.cli);
          const groupIndex = (groupIndexes[cliLabel] || 0) + 1;
          groupIndexes[cliLabel] = groupIndex;
          if (index < pageStartIndex || index >= pageEndIndex) {
            return;
          }
          const tabItem = document.createElement("div");
          tabItem.className = "conversation-tab";
          const isActive = tab.id === activeTabId;
          if (isActive) {
            tabItem.classList.add("active");
          }
          const mainTaskStatus = tab.loopTaskRole === "main" ? tab.loopTaskStatus : undefined;
          const runtimeState = getConversationRuntimeState(tab.id, { create: false });
          if (runtimeState?.errorBubbleHighlight) {
            tabItem.classList.add("errored");
          } else if (isConversationTabRunning(tab)) {
            tabItem.classList.add(runtimeState?.runStreamStalled && !isLoopMainTab(tab) ? "replay-stalled" : "running");
          } else if (mainTaskStatus === "completed") {
            tabItem.classList.add("completed");
            tabItem.setAttribute("aria-description", t("conversationTabTaskCompleted"));
          } else if (getConversationRuntimeState(tab.id, { create: false })?.vibeTaskCompleted === true) {
            tabItem.classList.add("completed");
            tabItem.setAttribute("aria-description", t("conversationTabTaskCompleted"));
          } else if (mainTaskStatus === "needs-review") {
            tabItem.classList.add("errored");
            tabItem.setAttribute("aria-description", t("conversationTabTaskBlocked"));
          } else if (isTabErrored(tab.id)) {
            tabItem.classList.add("errored");
          }
          tabItem.setAttribute("data-conversation-tab-id", tab.id);
          tabItem.setAttribute("role", "tab");
          tabItem.setAttribute("aria-selected", String(isActive));
          tabItem.setAttribute("tabindex", isActive ? "0" : "-1");
          tabItem.setAttribute("aria-disabled", "false");
          if (isCreatingConversationTab(tab.id)) tabItem.setAttribute("aria-busy", "true");
          conversationTabSummaryTooltipController.register(tabItem, tab);

          const tabBaseLabel = groupIndex > 1 ? (cliLabel + String(groupIndex)) : cliLabel;
          const labelText = formatConversationTabLabel(tab, tabBaseLabel);
          tabItem.setAttribute("aria-label", labelText);
          const label = document.createElement("span");
          label.className = "conversation-tab-label";
          const labelTextElement = document.createElement("span");
          labelTextElement.className = "conversation-tab-label-text";
          labelTextElement.textContent = labelText;
          const widthReference = document.createElement("span");
          widthReference.className = "conversation-tab-label-width";
          widthReference.setAttribute("aria-hidden", "true");
          widthReference.textContent = formatConversationTabCliLabel("codex");
          label.appendChild(labelTextElement);
          label.appendChild(widthReference);
          tabItem.appendChild(label);

          if (tabs.length > 1) {
            const closeButton = document.createElement("button");
            closeButton.type = "button";
            closeButton.className = "conversation-tab-close";
            closeButton.textContent = "×";
            closeButton.title = t("conversationTabCloseAria", { label: labelText });
            closeButton.setAttribute("aria-label", t("conversationTabCloseAria", { label: labelText }));
            closeButton.disabled = isConversationTabBusy(tab.id);
            closeButton.addEventListener("click", (event) => {
              event.preventDefault();
              event.stopPropagation();
              requestConversationTabClose(tab);
            });
            tabItem.appendChild(closeButton);
          }

          const selectTab = () => {
            if (tabItem.classList.contains("errored")) {
              postTabDiagnostic("tab-error-state", tab.id, tab, { source: "select-errored-tab", errored: true, groupIndex });
            }
            const opensGroupChat = openLoopGroupChatForMainTaskTab(tab);
            if (tab.id !== activeTabId) {
              const selectionRevision = nextConversationTabSelectionRevision();
              applyAutoInteractiveModeForTab(tab);
              if (state.conversationTabs) {
                state.conversationTabs.activeTabId = tab.id;
              }
              syncActiveMessagesFromRuntime({ render: !opensGroupChat });
              renderConversationTabs();
              syncRunningStateForActiveTab();
              if (typeof updateContextTokenUsage === "function") {
                updateContextTokenUsage();
              }
              armPromptContextForConversationStart();
              vscode.postMessage({ type: "selectConversationTab", tabId: tab.id, cli: tab.cli, selectionRevision });
            }
          };

          tabItem.addEventListener("click", () => {
            selectTab();
          });
          tabItem.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              selectTab();
            }
          });

          tabTrack.appendChild(tabItem);
        });
        elements.conversationTabs.appendChild(tabTrack);
        if (shouldShowConversationTabPagerButton("next", conversationTabPageIndex, pageCount)) {
          const nextButton = createConversationTabPagerButton(
            "next",
            () => {
              conversationTabPageIndex += 1;
              renderConversationTabs();
            },
          );
          elements.conversationTabs.appendChild(nextButton);
        }
        conversationTabSummaryTooltipController.endRender();
      }

`;
