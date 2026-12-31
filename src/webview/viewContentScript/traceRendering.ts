// Assistant, trace, markdown, and diff rendering helpers.
import { joinGrokThinkingSoftBreaks } from "../../interactive/grokThinkingText";
import { stripCodexThinkingPlaceholderText } from "../../codexReasoningContent";
import { getTraceInstructionSummary } from "../instructionGroupSummary";
import { MAX_VIBE_CALLS } from "../../vibeDelegationProtocol";
import { splitVibeRequestDisplay } from "../vibeRequestDisplay";
import { CHAT_MARKDOWN_SCRIPT } from "../chatMarkdown";

export const VIEW_CONTENT_SCRIPT_TRACE_RENDERING = `        }
        return "";
      }

      const joinGrokThinkingSoftBreaks = ${joinGrokThinkingSoftBreaks.toString()};
      const stripCodexThinkingPlaceholderText = ${stripCodexThinkingPlaceholderText.toString()};

      ${getTraceInstructionSummary.toString()}

      function getMessageCollapseThreshold() {
        return 50;
      }

      function normalizeCollapsePreviewText(content) {
        const normalized = String(content || "")
          .replace(/\\s+/g, " ")
          .trim();
        return normalized;
      }

      function shouldCollapseByContentLength(content) {
        return normalizeCollapsePreviewText(content).length >= getMessageCollapseThreshold();
      }

      function buildBubbleCollapseSummaryText(content) {
        const normalized = normalizeCollapsePreviewText(content);
        if (!normalized) {
          return "";
        }
        const limit = getMessageCollapseThreshold();
        if (normalized.length <= limit) {
          return normalized;
        }
        return normalized.slice(0, limit) + "…";
      }

      function renderCollapsibleBubbleContent(summaryText, bodyHtml, traceKey, options = {}) {
        const keyAttr = traceKey ? ' data-trace-key="' + escapeHtml(traceKey) + '"' : "";
        const extraClass = options.extraClass ? ' ' + options.extraClass : "";
        const allowRestoreOpen = options.allowRestoreOpen !== false;
        const openAttr = allowRestoreOpen && traceKey && traceCollapsibleOpenKeys.has(traceKey) ? " open" : "";
        return '<details class="trace-collapsible' + extraClass + '"' + keyAttr + openAttr + '><summary>' + escapeHtml(summaryText) + '</summary>' + bodyHtml + '</details>';
      }

      function resolveRenderedMessageIndex(message, index) {
        if (typeof index === "number" && index >= 0) {
          return index;
        }
        if (!message || !Array.isArray(state.messages)) {
          return -1;
        }
        if (message.id) {
          for (let cursor = state.messages.length - 1; cursor >= 0; cursor -= 1) {
            const item = state.messages[cursor];
            if (item && item.id === message.id) {
              return cursor;
            }
          }
        }
        return state.messages.indexOf(message);
      }

      function isToolActivityMessage(message) {
        if (!message || message.role === "user" || message.role === "system") {
          return false;
        }
        const kind = typeof message.kind === "string" ? message.kind.trim().toLowerCase() : "";
        if (kind === "thinking") {
          return false;
        }
        if (kind === "tool-use" || kind === "tool-result" || kind === "tool") {
          return true;
        }
        const content = typeof message.content === "string" ? message.content : "";
        if (typeof getTracePresentation !== "function") {
          return false;
        }
        const presentation = getTracePresentation(content);
        const type = presentation && presentation.type ? String(presentation.type) : "";
        return type === "tool-result"
          || type.indexOf("tool-use") === 0
          || type === "exec"
          || type === "apply-patch"
          || type === "file-update"
          || type === "git-update"
          || type === "web-search";
      }

      function isPreToolAssistantNarration(message, index) {
        if (!message || message.role !== "assistant" || message.kind === "thinking") {
          return false;
        }
        if (isToolActivityMessage(message)) {
          return false;
        }
        const resolved = resolveRenderedMessageIndex(message, index);
        if (resolved < 0 || !Array.isArray(state.messages)) {
          return false;
        }
        if (typeof isFinalAssistantSummaryMessage === "function" && isFinalAssistantSummaryMessage(resolved)) {
          return false;
        }
        return isToolActivityMessage(state.messages[resolved + 1]);
      }

      function isThinkingLikeMessage(message, presentation) {
        if (!message) {
          return false;
        }
        if (message.kind === "thinking" || (presentation && presentation.type === "thinking")) {
          return true;
        }
        return isPreToolAssistantNarration(message);
      }

      function isCodexReasoningStyleMessage(message) {
        const content = String(message && message.content ? message.content : "");
        if (!content) {
          return false;
        }
        const trimmed = content.trimStart();
        if (!trimmed.startsWith("**")) {
          return false;
        }
        const titleEndIndex = trimmed.indexOf("**", 2);
        if (titleEndIndex <= 2) {
          return false;
        }
        const title = trimmed.slice(2, titleEndIndex).trim();
        if (!title || !/[A-Za-z]/.test(title)) {
          return false;
        }
        const firstWord = title.split(/\\s+/)[0] || "";
        if (!/ing$/i.test(firstWord)) {
          return false;
        }
        const rest = trimmed.slice(titleEndIndex + 2);
        return /\\S/.test(rest);
      }

      function isTransparentBubbleMessage(message, presentation, messageIndex) {
        if (!message) {
          return false;
        }
        if (message.role === "assistant") {
          // Assistant bubbles use the transparent style in current UI.
          return true;
        }
        if (message.role === "trace") {
          return isThinkingLikeMessage(message, presentation);
        }
        if (message.role === "system") {
          return true;
        }
        return false;
      }

      function isFileUpdateMessage(message) {
        if (!message) {
          return false;
        }
        const firstLine = getFirstNonEmptyLine(message.content || "");
        return firstLine.startsWith("file update");
      }

      function normalizeAssistantKind(kind) {
        return kind === "thinking" ? "thinking" : "normal";
      }

      function isSameAssistantKind(left, right) {
        const leftKind = left && typeof left === "object" ? left.kind : left;
        const rightKind = right && typeof right === "object" ? right.kind : right;
        return normalizeAssistantKind(leftKind) === normalizeAssistantKind(rightKind);
      }

      function appendMessage(message) {
        if (!message) {
          return;
        }
        if ((message.role === "user" || message.role === "system" || message.role === "trace") && !message.createdAt) {
          message.createdAt = Date.now();
        }
        if (hasExistingMessageId(message)) {
          return;
        }
        const last = state.messages[state.messages.length - 1];
        if (isNearDuplicateWarningOrErrorMessage(message, last)) {
          return;
        }
        const isFileUpdate = isFileUpdateMessage(message);
        const lastIsFileUpdate = last && isFileUpdateMessage(last);
        if (message.role === "assistant") {
          const canMergeAssistant = last
            && last.role === "assistant"
            && message.merge !== false
            && last.merge !== false
            && message.loopAnswerConclusion !== true
            && last.loopAnswerConclusion !== true
            && message.loopFinalSummary !== true
            && last.loopFinalSummary !== true
            && message.codexFinalAnswer !== true
            && last.codexFinalAnswer !== true
            && isSameAssistantKind(last, message)
            && last.taskRole === message.taskRole
            && !isFileUpdate
            && !lastIsFileUpdate;
          if (canMergeAssistant) {
            assistantRedirects[message.id] = last.id;
            if (message.kind === "thinking") {
              last.kind = "thinking";
            }
            if (message.content) {
              const prefix = last.content ? "\\n" : "";
              last.content = last.content + prefix + message.content;
            }
            renderMessages({ incremental: true });
            return;
          }
          state.messages.push(message);
          assistantRedirects[message.id] = message.id;
          renderMessages({ incremental: true });
          return;
        }
        const sameRole = last && last.role === message.role;
        const sameTraceKind = message.role !== "trace" || (last && last.kind === message.kind);
        const isToolUseTrace = message.role === "trace" && message.kind === "tool-use";
        const allowMerge = message.merge !== false && (!last || last.merge !== false) && !isToolUseTrace;
        if (sameRole && sameTraceKind && allowMerge) {
          const prefix = last.content ? "\\n" : "";
          last.content = last.content + prefix + (message.content || "");
          renderMessages({ incremental: true });
          return;
        }
        state.messages.push(message);
        renderMessages({ incremental: true });
      }

      function isDuplicateSystemStatusMessage(content) {
        const normalized = typeof content === "string" ? content.trim() : "";
        if (!normalized) {
          return false;
        }
        const last = state.messages[state.messages.length - 1];
        return Boolean(
          last
          && last.role === "system"
          && typeof last.content === "string"
          && last.content.trim() === normalized
        );
      }

      function clearAssistantDeltaRenderTimer(messageId) {
        if (!messageId) {
          return;
        }
        if (assistantDeltaRenderTimers[messageId]) {
          clearTimeout(assistantDeltaRenderTimers[messageId]);
          delete assistantDeltaRenderTimers[messageId];
        }
        delete assistantStreamingMarkdownPending[messageId];
      }

      function isAssistantMarkdownRenderPending(message) {
        return Boolean(
          message
          && message.id
          && typeof assistantStreamingMarkdownPending !== "undefined"
          && assistantStreamingMarkdownPending[message.id]
        );
      }

      function shouldDeferAssistantMarkdownWhileStreaming(message, messageIndex) {
        if (!message || message.role !== "assistant") {
          return false;
        }
        if (vibeRequestParts(message) || isFinalAssistantSummaryMessage(messageIndex)) {
          return true;
        }
        return isThinkingLikeMessage(message, getTracePresentation(message.content || ""));
      }

      function assistantMarkdownIdleDelay(messageIndex) {
        const message = Array.isArray(state.messages) ? state.messages[messageIndex] : null;
        return shouldDeferAssistantMarkdownWhileStreaming(message, messageIndex)
          ? ASSISTANT_FINAL_MARKDOWN_IDLE_MS
          : ASSISTANT_DELTA_MARKDOWN_IDLE_MS;
      }

      function scheduleAssistantDeltaMarkdownRender(messageId) {
        if (!messageId) {
          return;
        }
        const messageIndex = state.messages.findIndex((item) => item && item.id === messageId);
        if (messageIndex === -1) {
          return;
        }
        const deferMarkdown = shouldDeferAssistantMarkdownWhileStreaming(state.messages[messageIndex], messageIndex);
        if (!deferMarkdown && assistantDeltaRenderTimers[messageId]) {
          return;
        }
        clearAssistantDeltaRenderTimer(messageId);
        const delay = assistantMarkdownIdleDelay(messageIndex);
        if (deferMarkdown) {
          assistantStreamingMarkdownPending[messageId] = true;
        }
        assistantDeltaRenderTimers[messageId] = setTimeout(() => {
          delete assistantDeltaRenderTimers[messageId];
          delete assistantStreamingRenderFrames[messageId];
          const renderedIndex = state.messages.findIndex((item) => item && item.id === messageId);
          if (renderedIndex === -1) {
            delete assistantStreamingMarkdownPending[messageId];
            return;
          }
          const message = state.messages[renderedIndex];
          if (!message || message.role !== "assistant") {
            delete assistantStreamingMarkdownPending[messageId];
            return;
          }
          const wasPending = isAssistantMarkdownRenderPending(message);
          delete assistantStreamingMarkdownPending[messageId];
          const chatSearchAnchored = typeof isChatSearchAnchored === "function" && isChatSearchAnchored();
          const shouldAutoScroll = !chatSearchAnchored && isChatNearBottom();
          if (wasPending && !isChatBubbleRetentionProtectedMessage(message, renderedIndex)) {
            renderMessages({ incremental: true });
            return;
          }
          if (!updateRenderedAssistantMessage(message, renderedIndex)) {
            renderMessages({ incremental: true });
            return;
          }
          updateTaskList();
          if (shouldAutoScroll) {
            scrollChatToBottom("auto");
          }
          updateScrollToBottomButton();
        }, delay);
      }

      function flushAssistantDeltaMarkdownRenders() {
        const messageIds = new Set([
          ...Object.keys(assistantDeltaRenderTimers),
          ...Object.keys(assistantStreamingMarkdownPending),
          ...Object.keys(assistantStreamingRenderFrames),
        ]);
        messageIds.forEach((messageId) => {
          clearAssistantDeltaRenderTimer(messageId);
          delete assistantStreamingRenderFrames[messageId];
        });
        if (messageIds.size > 0) {
          renderMessages({ incremental: true });
        }
      }

      function scheduleAssistantStreamingRender(messageId) {
        if (!messageId || assistantStreamingRenderFrames[messageId]) {
          return;
        }
        const renderToken = {};
        assistantStreamingRenderFrames[messageId] = renderToken;
        const renderFrame = () => {
          if (assistantStreamingRenderFrames[messageId] !== renderToken) {
            return;
          }
          delete assistantStreamingRenderFrames[messageId];
          const renderedIndex = state.messages.findIndex((item) => item && item.id === messageId);
          if (renderedIndex === -1) {
            return;
          }
          const message = state.messages[renderedIndex];
          if (!message || message.role !== "assistant") {
            return;
          }
          const chatSearchAnchored = typeof isChatSearchAnchored === "function" && isChatSearchAnchored();
          const shouldAutoScroll = !chatSearchAnchored && isChatNearBottom();
          if (!updateRenderedAssistantMessageStreaming(message, renderedIndex)) {
            scheduleAssistantDeltaMarkdownRender(message.id);
            renderMessages({ incremental: true });
            return;
          }
          elements.emptyState.style.display = state.messages.length === 0 ? "block" : "none";
          updateRunWait();
          updateTaskList();
          if (shouldAutoScroll) {
            scrollChatToBottom("auto");
          }
          updateScrollToBottomButton();
        };
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(renderFrame);
        } else {
          renderFrame();
        }
      }

      function appendAssistantDelta(id, content, kind, options) {
        const resolvedId = assistantRedirects[id] || id;
        let targetIndex = state.messages.findIndex((item) => item.id === resolvedId);
        const last = state.messages[state.messages.length - 1];
        const marksCodexFinalAnswer = Boolean(options && options.codexFinalAnswer === true);
        const hasContent = Boolean(content);
        const isLastAssistant = last
          && last.role === "assistant"
          && last.id === resolvedId
          && isSameAssistantKind(last, kind);
        const existingTarget = targetIndex === -1 ? null : state.messages[targetIndex];
        const canUpdateDetachedSubagent = Boolean(
          existingTarget
          && existingTarget.role === "assistant"
          && existingTarget.subagentId
        );
        const canContinueThinking = Boolean(
          kind === "thinking"
          && existingTarget
          && existingTarget.role === "assistant"
          && isSameAssistantKind(existingTarget, "thinking")
        );
        let requiresFullRender = false;
        if (targetIndex !== -1 && !hasContent && marksCodexFinalAnswer) {
          const target = state.messages[targetIndex];
          target.codexFinalAnswer = true;
          scheduleAssistantDeltaMarkdownRender(target.id);
          renderMessages({ incremental: true });
          return;
        }
        if (targetIndex === -1 && !hasContent && marksCodexFinalAnswer) {
          return;
        }
        if (targetIndex === -1 || (!isLastAssistant && !canUpdateDetachedSubagent && !canContinueThinking)) {
          const newId = createMessageId();
          assistantRedirects[id] = newId;
          state.messages.push({
            id: newId,
            role: "assistant",
            content: "",
            ...(kind === "thinking" ? { kind: "thinking" } : {}),
            ...(marksCodexFinalAnswer ? { codexFinalAnswer: true } : {}),
          });
          targetIndex = state.messages.length - 1;
          requiresFullRender = true;
        }
        const target = state.messages[targetIndex];
        if (marksCodexFinalAnswer) {
          target.codexFinalAnswer = true;
        }
        if (kind === "thinking") {
          target.kind = "thinking";
        }
        target.content += content || "";
        requiresFullRender = requiresFullRender
          || (marksCodexFinalAnswer && state.onlyShowFinalResults);
        if (
          !hasRenderableMessageContent(target)
          || (typeof shouldHideParsedTaskListMessage === "function" && shouldHideParsedTaskListMessage(target))
        ) {
          clearAssistantDeltaRenderTimer(target.id);
          renderMessages({ incremental: true });
          return;
        }
        const renderedTarget = findRenderedMessageElement(target.id);
        const regroup = renderedTarget
          && typeof messageElementIsInsideInstructionGroup === "function"
          && messageElementIsInsideInstructionGroup(renderedTarget)
          && ((typeof isThinkingBubbleMessage === "function" && isThinkingBubbleMessage(target, targetIndex))
            || (typeof vibeRequestParts === "function" && vibeRequestParts(target)));
        if (requiresFullRender || !renderedTarget || regroup) {
          scheduleAssistantDeltaMarkdownRender(target.id);
          renderMessages({ incremental: true });
          return;
        }
        if (shouldDeferAssistantMarkdownWhileStreaming(target, targetIndex) && !isToolResultLikeMessage(target)) {
          scheduleAssistantStreamingRender(target.id);
        }
        scheduleAssistantDeltaMarkdownRender(target.id);
        updateTaskList();
      }

      function applyTraceSegment(data) {
        if (Array.isArray(data.taskListItems)) {
          applyExternalTaskListUpdate(data.taskListItems, data.tabId);
        }
        const messageId = typeof data.id === "string" && data.id ? data.id : "";
        const existingIndex = findExistingMessageIndexById(messageId);
        if (existingIndex !== -1) {
          const existing = state.messages[existingIndex];
          if (!existing || existing.role !== "trace") {
            return;
          }
          let changed = false;
          if (typeof data.content === "string" && existing.content !== data.content) {
            existing.content = data.content;
            changed = true;
          }
          if (typeof data.createdAt === "number" && existing.createdAt !== data.createdAt) {
            existing.createdAt = data.createdAt;
            changed = true;
          }
          if (typeof data.sequence === "number" && existing.sequence !== data.sequence) {
            existing.sequence = data.sequence;
            changed = true;
          }
          if (existing.kind !== data.kind) {
            existing.kind = data.kind;
            changed = true;
          }
          if (existing.merge !== data.merge) {
            existing.merge = data.merge;
            changed = true;
          }
          if (changed) {
            renderMessages({ incremental: true });
          }
          return;
        }
        appendMessage({
          id: messageId || createMessageId(),
          role: "trace",
          content: data.content,
          ...(typeof data.createdAt === "number" ? { createdAt: data.createdAt } : {}),
          ...(typeof data.sequence === "number" ? { sequence: data.sequence } : {}),
          kind: data.kind,
          merge: data.merge,
        });
      }

      function renderUserMessageContent(message) {
        const content = escapeHtml(message.content || "");
        const tags = Array.isArray(message.contextTags)
          ? message.contextTags.filter((tag) => typeof tag === "string" && tag.trim())
          : [];
        if (!tags.length) {
          return content;
        }
        const tagsHtml = tags
          .map((tag) => '<span class="user-context-tag" title="' + escapeHtml(tag) + '">' + escapeHtml(tag) + '</span>')
          .join("");
        return '<div class="user-message-content">' + content + '</div>' +
          '<div class="user-context-tags">' + tagsHtml + '</div>';
      }

      function getAssistantMessageContentForDisplay(message) {
        let content = String(message && message.content ? message.content : "");
        if (!message || message.role !== "assistant") {
          return content;
        }
        if (message.kind === "thinking") {
          const activeTab = state.conversationTabs?.tabs?.find((tab) => tab.id === state.conversationTabs.activeTabId);
          const currentCli = activeTab ? activeTab.cli : state.currentCli;
          if (currentCli === "grok") {
            content = joinGrokThinkingSoftBreaks(content);
          }
          if (currentCli === "codex") {
            content = stripCodexThinkingPlaceholderText(content);
          }
        }
        const marker = "\${FINAL_ANSWER_TEXT_MARKER}";
        if (marker) {
          const trimmedStart = content.trimStart();
          if (trimmedStart.startsWith(marker)) {
            content = trimmedStart.slice(marker.length).replace(/^\\s+/, "");
          }
        }
        if (typeof stripParsedTaskListContentFromText === "function") {
          return stripParsedTaskListContentFromText(content);
        }
        return content;
      }

      function isToolResultLikeMessage(message) {
        if (!message || message.role === "user") {
          return false;
        }
        const presentation = getTracePresentation(message.content || "");
        return presentation.type === "tool-result";
      }

      function shouldShowBubbleTimestamp(message) {
        if (!message || !message.createdAt) {
          return false;
        }
        const content = typeof message.content === "string" ? message.content : "";
        const presentation = typeof getTracePresentation === "function"
          ? getTracePresentation(content)
          : null;
        return isThinkingLikeMessage(message, presentation);
      }

      function appendBubbleTimestamp(message, content) {
        if (!shouldShowBubbleTimestamp(message)) {
          return content;
        }
        const time = formatDateTimeWithMs(message.createdAt);
        if (!time) {
          return content;
        }
        return content + '<div class="trace-time">' + escapeHtml(time) + "</div>";
      }

      function renderToolResultLikeMessage(message) {
        const displayMessage = message && message.role === "assistant"
          ? { ...message, content: getAssistantMessageContentForDisplay(message) }
          : message;
        return appendBubbleTimestamp(message, renderTraceContent(displayMessage));
      }

      function renderAssistantStreamingPlainText(content) {
        return '<div class="assistant-message-content assistant-message-content-streaming">' + escapeHtml(content) + '</div>';
      }

      ${splitVibeRequestDisplay.toString()}

      // Several classification and rendering passes visit the same message.
      // A streaming update mutates its content without changing its identity.
      const vibeDisplayCache = new WeakMap();
      function vibeRequestParts(message) {
        if (!message || message.role !== "assistant" || message.kind === "thinking" || message.loopTaskId) return null;
        const text = String(message.content || "");
        if (!text.includes("[vibe_") && !text.includes('"vibe_')) return null;
        const pending = isAssistantMarkdownRenderPending(message);
        const cached = vibeDisplayCache.get(message);
        if (cached && cached.text === text && cached.pending === pending) return cached.parts;
        const parsed = splitVibeRequestDisplay(getAssistantMessageContentForDisplay(message), pending, ${MAX_VIBE_CALLS});
        const parts = parsed.length ? parsed : null;
        vibeDisplayCache.set(message, { text, pending, parts });
        return parts;
      }

      function renderVibeRequest(message) {
        const parts = vibeRequestParts(message);
        if (!parts) return "";
        const pending = isAssistantMarkdownRenderPending(message);
        return parts.map(part => {
          if (part.text) return pending ? renderAssistantStreamingPlainText(part.text)
            : '<div class="assistant-message-content">' + renderMarkdown(part.text) + '</div>';
          if (part.pending) return '<div class="vibe-request-note" role="status">正在接收委派请求…</div>';
          return renderVibeRequestCard(part.calls);
        }).join("");
      }

      function renderVibeRequestCard(calls) {
        const fallback = '<div class="vibe-request-note is-invalid">委派请求格式不完整</div>';
        if (!calls) return fallback;
        const rows = [];
        const prompts = new Map();
        for (const call of calls) {
          if (!call || !call.input || typeof call.input !== "object" || Array.isArray(call.input)) return fallback;
          let label;
          let target = "";
          switch (call.tool) {
            case "vibe_list_clis": label = "查看可用 CLI"; break;
            case "vibe_get_options": label = "查询模型与思考力度"; break;
            case "vibe_run": label = "发起子任务"; break;
            case "vibe_wait": label = "等待子任务结果"; break;
            case "vibe_cancel": label = "取消子任务"; break;
            case "vibe_control":
              if (call.input.action === "reprompt") label = "补充提示词";
              else if (call.input.action === "stop") label = "中止子任务";
              else if (call.input.action === "close") label = "关闭子任务";
              else return fallback;
              break;
            default: return fallback;
          }
          if (call.tool === "vibe_get_options" || call.tool === "vibe_run") {
            if (!CLI_NAMES.includes(call.input.cli)) return fallback;
            target = '<span class="vibe-request-target">' + escapeHtml(formatCliDisplayName(call.input.cli)) + '</span>';
          }
          const input = call.input;
          const fields = [];
          if (target && typeof input.model === "string" && input.model) fields.push(input.model);
          if (call.tool === "vibe_run" && typeof input.thinkingMode === "string") fields.push("思考力度 " + input.thinkingMode);
          if (call.tool === "vibe_wait" && Number.isInteger(input.timeoutMs) && input.timeoutMs >= 0) {
            fields.push(input.timeoutMs === 0 ? "仅查询状态" : "最多 " + (input.timeoutMs / 1000) + " 秒");
          }
          const detail = fields.length ? '<span class="vibe-request-model">' + escapeHtml(fields.join(" · ")) + '</span>' : "";
          rows.push('<li>' + target + '<span>' + label + '</span>' + detail + '</li>');
          if ((call.tool === "vibe_run" || (call.tool === "vibe_control" && input.action === "reprompt"))
            && typeof input.prompt === "string" && input.prompt.trim()) {
            const names = prompts.get(input.prompt) || [];
            names.push(target ? formatCliDisplayName(input.cli) : "第 " + rows.length + " 项");
            prompts.set(input.prompt, names);
          }
        }
        const details = Array.from(prompts, ([prompt, names]) => {
          const label = names.length > 1 ? "共用提示词 · " + names.length + " 项"
            : rows.length > 1 ? names[0] + " 提示词" : "查看提示词";
          return '<details class="vibe-request-prompt"><summary>' + escapeHtml(label)
            + '</summary><div>' + escapeHtml(prompt) + '</div></details>';
        }).join("");
        const kind = calls.some(c => c.tool === "vibe_run") ? "run"
          : calls.some(c => c.tool === "vibe_list_clis" || c.tool === "vibe_get_options") ? "query" : "control";
        return '<section class="vibe-request" data-vibe-request="' + kind + '"><div class="vibe-request-heading">' +
          '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">' +
          '<path d="M2 8h3q2 0 2-2V5q0-2 2-2h5m-3-2 3 2-3 2M5 8q2 0 2 2v1q0 2 2 2h5m-3-2 3 2-3 2"/></svg>' +
          '委派请求<span>' + rows.length + ' 项</span></div><ul>' + rows.join("") + '</ul>' + details + '</section>';
      }

      function renderAssistantMessageContent(message, messageIndex) {
        const request = renderVibeRequest(message);
        if (request) return request;
        const content = getAssistantMessageContentForDisplay(message);
        const presentation = getTracePresentation(content);
        if (isAssistantMarkdownRenderPending(message)) {
          return renderAssistantStreamingPlainText(content);
        }
        if (isFinalAssistantSummaryMessage(messageIndex)) {
          return '<div class="assistant-message-content assistant-message-content-final">' + renderMarkdown(content) + '</div>';
        }
        if (
          isTransparentBubbleMessage(message, presentation, messageIndex)
          || isThinkingLikeMessage(message, presentation)
          || isCodexReasoningStyleMessage(message)
        ) {
          return renderMarkdown(content);
        }
        const bodyHtml = '<div class="assistant-message-content">' + renderMarkdown(content) + '</div>';
        if (parseCompleteJsonContainer(content) || !shouldCollapseByContentLength(content)) {
          return bodyHtml;
        }
        return renderCollapsibleBubbleContent(
          buildBubbleCollapseSummaryText(content),
          bodyHtml,
          message && message.id ? message.id : "",
          { extraClass: "message-collapsible-generic" }
        );
      }

      function renderTraceMessageContent(message) {
        return appendBubbleTimestamp(message, renderTraceContent(message));
      }

      function renderMessageContent(message, messageIndex) {
        if (isToolResultLikeMessage(message)) {
          return renderToolResultLikeMessage(message);
        }
        if (message.role === "system") {
          const content = escapeHtml(message.content || "");
          const time = message.createdAt ? formatDateTime(message.createdAt) : "";
          if (time) {
            return (
              '<div class="system-line">' +
              '<span class="system-text">' +
              content +
              '</span>' +
              '<span class="system-time">' +
              time +
              "</span>" +
              "</div>"
            );
          }
          return content;
        }
        if (message.role === "user") {
          return renderUserMessageContent(message);
        }
        if (message.role === "trace") {
          return renderTraceMessageContent(message);
        }
        return renderAssistantMessageContent(message, messageIndex);
      }

      function safelyRenderMessageContent(message, messageIndex) {
        try {
          return renderMessageContent(message, messageIndex);
        } catch (error) {
          const reason = error && error.message ? String(error.message) : String(error);
          reportWebviewFailure("render-message-failed", error, {
            role: message && message.role ? message.role : null,
            id: message && message.id ? message.id : null,
            kind: message && message.kind ? message.kind : null,
            preview: message && typeof message.content === "string" ? message.content.slice(0, 300) : null,
          });
          return '<pre class="trace-content">render-message-failed: ' + escapeHtml(reason) + '</pre>';
        }
      }

      function getTraceExpandedLines(content, presentation) {
        const lines = Array.isArray(presentation && presentation.lines)
          ? presentation.lines.filter((line) => String(line || "").trim().length > 0)
          : [];
        if (lines.length > 0) {
          return lines;
        }
        if (presentation && typeof presentation.detail === "string" && presentation.detail.trim()) {
          return [presentation.detail];
        }
        return String(content || "")
          .split(/\\r?\\n/)
          .filter((line) => String(line || "").trim().length > 0);
      }

      function renderTraceContent(message) {
        const content = message && typeof message.content === "string" ? message.content : "";
        if (!content) {
          return "";
        }
        const traceKey = message && typeof message.id === "string" ? message.id : "";
        const presentation = getTracePresentation(content);
        const expandedLines = getTraceExpandedLines(content, presentation);
        const shouldCollapse = shouldCollapseTraceContent(message, presentation);
        const detailText = presentation && typeof presentation.detail === "string" ? presentation.detail : "";
        const detailDuplicatesBody = traceDetailDuplicatesExpandedBody(content, presentation);
        const collapsedLines = shouldCollapse && detailText && !detailDuplicatesBody && shouldCollapseByContentLength(detailText)
          ? [detailText].concat(expandedLines)
          : expandedLines;
        const bodyHtml = renderTraceBodyLines(collapsedLines);
        const title = presentation.title || Array.from(normalizeCollapsePreviewText(content)).slice(0, 20).join("");
        const header = title
          ? '<div class="trace-header">' +
            '<div class="trace-tag-row">' +
            '<span class="trace-title">' +
            escapeHtml(title) +
            "</span>" +
            (presentation.commandTag
              ? '<span class="trace-command-tag cmd-purpose-' +
                escapeHtml(presentation.commandTag.type) +
                '">' +
                escapeHtml(presentation.commandTag.label) +
                "</span>"
              : "") +
            "</div>" +
            "</div>"
          : "";
        if (shouldCollapse) {
          const isToolResult = presentation.type === "tool-result";
          return header + renderCollapsibleBubbleContent(
            getTraceCollapseSummaryText(message, presentation),
            bodyHtml,
            traceKey,
            {
              extraClass: isToolResult ? "trace-collapsible-tool-result" : "message-collapsible-generic",
              allowRestoreOpen: !isToolResult,
            }
          );
        }
        return header + bodyHtml;
      }
      function renderTraceBodyLines(lines) {
        const htmlLines = lines.map((line) => {
          const cleanLine = stripAnsi(line);
          const trimmed = cleanLine.trimStart();
          const kind = getDiffLineKind(trimmed);
          const prefixed = kind ? ensureDiffPrefix(cleanLine, trimmed, kind) : cleanLine;
          const safeText = escapeHtml(prefixed || "");
          const isLineNumbered = isLineNumberedLine(trimmed);
          const className = (kind ? "trace-line diff-" + kind : "trace-line") + (isLineNumbered ? " line-numbered" : "");
          return '<div class="' + className + '">' + (safeText || "&nbsp;") + "</div>";
        });
        return '<div class="trace-content">' + htmlLines.join("") + "</div>";
      }

      function shouldCollapseTraceContent(message, presentation) {
        if (!presentation) {
          return false;
        }
        if (isTransparentBubbleMessage(message, presentation, -1)) {
          return false;
        }
        if (isThinkingLikeMessage(message, presentation)) {
          return false;
        }
        const sourceContent = message && typeof message.content === "string"
          ? message.content
          : (Array.isArray(presentation.lines) ? presentation.lines.join("\\n") : "");
        return shouldCollapseByContentLength(sourceContent);
      }

      function traceDetailDuplicatesExpandedBody(sourceContent, presentation) {
        const detailText = normalizeCollapsePreviewText(presentation && presentation.detail ? presentation.detail : "");
        if (!detailText) {
          return false;
        }
        const expandedLines = getTraceExpandedLines(sourceContent, presentation);
        const expandedText = normalizeCollapsePreviewText(expandedLines.join("\\n"));
        return expandedText === detailText;
      }

      function getTraceCollapseSummaryText(message, presentation) {
        if (presentation && presentation.type === "file-update") {
          return t("traceExpandChanges");
        }
        if (presentation && presentation.type === "thinking") {
          return t("traceExpandThinking");
        }
        if (presentation && presentation.type === "exec") {
          const command = presentation.detail && String(presentation.detail).trim()
            ? presentation.detail
            : (message && message.content ? message.content : "");
          return buildBubbleCollapseSummaryText(command);
        }
        if (presentation && presentation.type === "tool-result") {
          return getToolResultCollapseSummaryText(presentation);
        }
        const isToolTrace = presentation
          && String(presentation.type || "").startsWith("tool-use-");
        if (isToolTrace) {
          return buildBubbleCollapseSummaryText(message && message.content ? message.content : presentation.lines.join("\\n"));
        }
        return buildBubbleCollapseSummaryText(message && message.content ? message.content : presentation.lines.join("\\n"));
      }

      function getToolResultCollapseSummaryText(presentation) {
        const tool = String(presentation && presentation.detail ? presentation.detail : "").trim()
          || t("traceToolResult");
        return t("traceExpandToolResult", { tool });
      }

      function hasDiffLikeLines(lines) {
        return lines.some((line) => {
          const value = String(line || "").trim();
          return value.startsWith("diff --git")
            || value.startsWith("@@")
            || (value.startsWith("+") && !value.startsWith("+++"))
            || (value.startsWith("-") && !value.startsWith("---"));
        });
      }

      function getTracePresentation(content) {
        const expanded = expandFileChangeTraceContent(String(content || ""));
        const lines = expanded.split(/\\r?\\n/);
        const normalizedLines = lines.slice();
        const firstIndex = normalizedLines.findIndex((line) => line.trim());
        if (firstIndex === -1) {
          return { type: "", title: "", detail: "", lines: normalizedLines, commandTag: null };
        }
        const firstLine = normalizedLines[firstIndex].trim();
        const followingText = normalizedLines.slice(firstIndex + 1).join("\\n");
        const definition = getTraceTypeDefinition(firstLine, followingText);
        if (!definition) {
          return { type: "", title: "", detail: "", lines: normalizedLines, commandTag: null };
        }
        const detail = definition.detail ? definition.detail(firstLine) : "";
        const bodyLines = normalizedLines.slice(0, firstIndex).concat(normalizedLines.slice(firstIndex + 1));
        return {
          type: definition.type,
          title: definition.title,
          detail,
          lines: stripLeadingEmptyLines(bodyLines),
          commandTag: definition.type === "exec" ? classifyCommandPurposeTag(detail) : null,
        };
      }

      function stripLeadingEmptyLines(lines) {
        const next = lines.slice();
        while (next.length && !next[0].trim()) {
          next.shift();
        }
        return next;
      }

      function classifyCommandPurposeTag(rawCommand) {
        const command = unwrapShellCommand(rawCommand);
        const normalized = normalizeCommandForMatching(command);
        if (!normalized) {
          return null;
        }

        const has = (pattern) => pattern.test(normalized);

        if (has(/(?:^|[;&|()\\s])(npm|pnpm|yarn|bun)\\s+(run\\s+)?test\\b/) || has(/(?:^|[;&|()\\s])node\\s+--test\\b/) || has(/(?:^|[;&|()\\s])(vitest|jest|ava|mocha|pytest|go\\s+test|cargo\\s+test)\\b/) || has(/(?:^|[;&|()\\s])mvn\\b[^\\n]*\\btest\\b/) || has(/(?:^|[;&|()\\s])gradle\\b[^\\n]*\\btest\\b/)) {
          return { type: "test", label: t("traceExecTagTest") };
        }

        if (has(/(?:^|[;&|()\\s])(npm|pnpm|yarn|bun)\\s+(run\\s+)?build\\b/) || has(/(?:^|[;&|()\\s])tsc\\b/) || has(/(?:^|[;&|()\\s])mvn\\b[^\\n]*\\bcompile\\b/) || has(/(?:^|[;&|()\\s])gradle\\b[^\\n]*\\bbuild\\b/) || has(/(?:^|[;&|()\\s])(go\\s+build|cargo\\s+build)\\b/)) {
          return { type: "build", label: t("traceExecTagBuild") };
        }

        if (has(/(?:^|[;&|()\\s])(npm|pnpm|yarn|bun)\\s+run\\s+typecheck\\b/) || has(/(?:^|[;&|()\\s])(typecheck|tsc\\s+--noemit|mypy|pyright)\\b/)) {
          return { type: "typecheck", label: t("traceExecTagTypeCheck") };
        }

        if (has(/(?:^|[;&|()\\s])(npm|pnpm|yarn|bun)\\s+run\\s+lint\\b/) || has(/(?:^|[;&|()\\s])(eslint|stylelint|biome\\s+check|ruff|golangci-lint)\\b/)) {
          return { type: "lint", label: t("traceExecTagLint") };
        }

        if (has(/(?:^|[;&|()\\s])(npm|pnpm|yarn|bun|pip|pip3|poetry|brew|apt|apt-get|yum|dnf|pacman)\\s+(install|add)\\b/) || has(/(?:^|[;&|()\\s])mvn\\s+dependency:/)) {
          return { type: "install", label: t("traceExecTagInstall") };
        }

        if (has(/(?:^|[;&|()\\s])git\\b/)) {
          if (has(/(?:^|[;&|()\\s])git\\s+(add|commit|push|pull|merge|rebase|cherry-pick|reset|checkout|switch|restore|stash|revert|tag)\\b/)) {
            return { type: "git-write", label: t("traceExecTagGitWrite") };
          }
          return { type: "git-read", label: t("traceExecTagGitRead") };
        }

        if (has(/(?:^|[;&|()\\s])(rg|grep|find|ack|ag)\\b/)) {
          return { type: "search", label: t("traceExecTagSearch") };
        }

        if (has(/(?:^|[;&|()\\s])(cat|sed|head|tail|less|more|ls|tree|wc|nl|stat)\\b/)) {
          return { type: "file-read", label: t("traceExecTagFileRead") };
        }
        if (has(/(?:^|[;&|()\\s])(cp|mv|rm|mkdir|touch|chmod|chown|tee|truncate)\\b/) || has(/>\\s*[^&]/)) {
          return { type: "file-write", label: t("traceExecTagFileWrite") };
        }

        if (has(/(?:^|[;&|()\\s'"])python(?:3|2)?\\b/) || has(/(?:^|[;&|()\\s'"])(uv\\s+run\\s+python|poetry\\s+run\\s+python)\\b/)) {
          return { type: "python", label: t("traceExecTagPython") };
        }

        if (has(/(?:^|[;&|()\\s])(npm|pnpm|yarn|bun)\\s+(run\\s+)?(dev|start|serve)\\b/) || has(/(?:^|[;&|()\\s])(node|java|go\\s+run|cargo\\s+run|docker)\\b/)) {
          return { type: "run", label: t("traceExecTagRun") };
        }

        return { type: "other", label: t("traceExecTagOther") };
      }

      function unwrapShellCommand(rawCommand) {
        if (!rawCommand) {
          return "";
        }
        let command = String(rawCommand || "").trim();
        const shellMatch = command.match(/^(bash|zsh|sh)\\s+-lc\\s+([\\s\\S]+)$/i);
        if (!shellMatch) {
          return command;
        }
        const script = shellMatch[2] ? shellMatch[2].trim() : "";
        return stripWrappedQuotes(script);
      }

      function stripWrappedQuotes(value) {
        if (!value || value.length < 2) {
          return value;
        }
        const first = value[0];
        const last = value[value.length - 1];
        if ((first === "'" && last === "'") || (first === '"' && last === '"')) {
          return value.slice(1, -1);
        }
        return value;
      }

      function normalizeCommandForMatching(command) {
        return String(command || "")
          .replace(/\\r?\\n/g, " ")
          .replace(/\\s+/g, " ")
          .trim()
          .toLowerCase();
      }

      function getToolStyleBucket(name) {
        if (!name) {
          return 0;
        }
        let hash = 0;
        for (let i = 0; i < name.length; i += 1) {
          hash = (hash + name.charCodeAt(i) * (i + 1)) % 1024;
        }
        return hash % 4;
      }

      function getLocalizedToolTitle(toolName) {
        const rawName = String(toolName || "").trim();
        if (!rawName) {
          return t("traceToolFallback");
        }
        const normalizedName = rawName.toLowerCase().replace(/[^a-z0-9]+/g, "");
        const titleKeys = {
          read: "traceToolReadFile",
          glob: "traceToolFindFiles",
          grep: "traceToolSearchText",
          search: "traceToolSearchText",
          bash: "traceExec",
          shell: "traceExec",
          applypatch: "traceApplyPatch",
          todowrite: "traceToolUpdateTaskList",
          webfetch: "traceToolFetchWebPage",
          websearch: "traceWebSearch",
          write: "traceToolWriteFile",
          edit: "traceToolEditFile",
          multiedit: "traceToolEditFile",
          task: "traceToolRunTask",
          taskcreate: "traceToolCreateTask",
          taskupdate: "traceToolUpdateTask",
          tasklist: "traceToolTaskList",
          taskget: "traceToolViewTask",
          taskstop: "traceToolStopTask",
        };
        const titleKey = titleKeys[normalizedName];
        return titleKey ? t(titleKey) : rawName;
      }

      function getTraceTypeDefinition(line, followingText) {
        function isUuidText(value) {
          const parts = String(value || "").split("-");
          if (parts.length !== 5) {
            return false;
          }
          const lengths = [8, 4, 4, 4, 12];
          for (let index = 0; index < lengths.length; index += 1) {
            const part = parts[index];
            if (!part || part.length !== lengths[index] || !/^[0-9a-f]+$/i.test(part)) {
              return false;
            }
          }
          return true;
        }

        function isOpaqueToolResultName(value) {
          const text = String(value || "").trim();
          if (!text || text.toLowerCase() === "tool") {
            return true;
          }
          if (text.toLowerCase().indexOf("call-") === 0) {
            return true;
          }
          return isUuidText(text);
        }

        function isToolTypeIdentifier(value) {
          const text = String(value || "").trim();
          if (!text || isOpaqueToolResultName(text)) {
            return false;
          }
          const blocked = {
            text: true,
            image: true,
            audio: true,
            resource: true,
            json: true,
          };
          if (blocked[text.toLowerCase()]) {
            return false;
          }
          return /^[A-Za-z_][A-Za-z0-9_]*$/.test(text);
        }

        function readToolTypeFromTraceBody(body) {
          const source = String(body || "");
          const pattern = /"type"\\s*:\\s*"([^"]*)"/g;
          let match = pattern.exec(source);
          while (match) {
            const value = match[1] ? String(match[1]).trim() : "";
            if (isToolTypeIdentifier(value)) {
              return value;
            }
            match = pattern.exec(source);
          }
          return "";
        }

        function resolveToolResultDisplayName(rawName, body) {
          const name = String(rawName || "").trim();
          if (!isOpaqueToolResultName(name)) {
            return name;
          }
          const found = readToolTypeFromTraceBody(body);
          if (found) {
            return found;
          }
          return name && name.toLowerCase() === "tool" ? name : "tool";
        }

        const trimmed = String(line || "").trim();
        const toolResultMatch = trimmed.match(/^(?:tool\\s*result\\b|工具结果(?=$|[\\s:：]))[:：]?\\s*(.*)$/i);
        if (toolResultMatch) {
          const rawName = toolResultMatch[1] ? toolResultMatch[1].trim() : "";
          const resolvedName = resolveToolResultDisplayName(rawName, followingText);
          const title = getLocalizedToolTitle(resolvedName);
          return {
            type: "tool-result",
            title: title,
            match: /^(?:tool\\s*result\\b|工具结果(?=$|[\\s:：]))/i,
            detail: (value) => value.replace(/^(?:tool\\s*result\\b|工具结果(?=$|[\\s:：]))[:：]?\\s*/i, "").trim(),
          };
        }
        const toolMatch = trimmed.match(/^(?:tool|调用工具)[:：]?\\s*(.+)?$/i);
        if (toolMatch) {
          const toolName = toolMatch[1] ? toolMatch[1].trim() : "";
          const bucket = getToolStyleBucket(toolName);
          return {
            type: "tool-use-" + bucket,
            title: getLocalizedToolTitle(toolName),
            match: /^(?:tool|调用工具)[:：]?\\s*(.+)?$/i,
            detail: () => "",
          };
        }
        const definitions = [
          {
            type: "git-update",
            title: t("traceGitUpdate"),
            match: /^git\\s+update\\b/i,
            detail: (value) => value.replace(/^git\\s+update\\b[:：]?\\s*/i, "").trim(),
          },
          {
            type: "exec",
            title: t("traceExec"),
            match: /^(?:exec\\b|【执行命令】)/i,
            detail: (value) => value.replace(/^(?:exec\\b|【执行命令】)[:：]?\\s*/i, "").trim(),
          },
          {
            type: "file-update",
            title: t("traceFileUpdate"),
            match: /^file\\s+update\\b/i,
            detail: (value) => value.replace(/^file\\s+update\\b[:：]?\\s*/i, "").trim(),
          },
          {
            type: "apply-patch",
            title: t("traceApplyPatch"),
            match: /^apply_patch\\b/i,
            detail: (value) => value.replace(/^apply_patch\\b[:：]?\\s*/i, "").trim(),
          },
          {
            type: "warning",
            title: t("traceWarning"),
            match: /^(?:warning|警告)\\b/i,
            detail: (value) => value.replace(/^(?:warning|警告)\\b[:：]?\\s*/i, "").trim(),
          },
          {
            type: "error",
            title: t("traceError"),
            match: /^(?:error|错误)\\b/i,
            detail: (value) => value.replace(/^(?:error|错误)\\b[:：]?\\s*/i, "").trim(),
          },
          {
            type: "thinking",
            title: t("traceThinking"),
            match: /^(?:thinking|思考)\\b/i,
            detail: (value) => value.replace(/^(?:thinking|思考)\\b[:：]?\\s*/i, "").trim(),
          },
          {
            type: "web-search",
            title: t("traceWebSearch"),
            match: /^(?:web\\s*search\\b|【网络查询】)/i,
            detail: (value) => value.replace(/^(?:web\\s*search\\b|【网络查询】)[:：]?\\s*/i, "").trim(),
          },
        ];
        return definitions.find((definition) => definition.match.test(trimmed)) || null;
      }

      function expandFileChangeTraceContent(content) {
        const toolMatch = content.match(/^(?:tool|调用工具)[:：]\\s*(\\S+)/i);
        if (!toolMatch) {
          return content;
        }
        const toolName = toolMatch[1];
        const inputMarker = traceMarkers.input.find((label) =>
          content.includes("\\n" + label + ":\\n")
        );
        if (!inputMarker) {
          return content;
        }
        const inputIndex = content.indexOf("\\n" + inputMarker + ":\\n");
        const rawJson = content.slice(inputIndex + ("\\n" + inputMarker + ":\\n").length).trim();
        if (!rawJson) {
          return content;
        }
        let input;
        try {
          input = JSON.parse(rawJson);
        } catch {
          return content;
        }
        const diffLines = buildToolInputDiffLines(toolName, input);
        if (!diffLines.length) {
          return content;
        }
        return content + "\\n\\n" + t("traceFileChangesLabel") + ":\\n" + diffLines.join("\\n");
      }

      function buildToolInputDiffLines(toolName, input) {
        const maxLines = 200;
        if (!input || typeof input !== "object") {
          return [];
        }
        const tool = String(toolName || "").toLowerCase();
        if (tool === "write" && typeof input.content === "string") {
          return formatDiffLines(input.content, "added", maxLines);
        }
        if (tool === "edit") {
          const oldText = typeof input.old_string === "string" ? input.old_string : "";
          const newText = typeof input.new_string === "string" ? input.new_string : "";
          return [
            ...formatDiffLines(oldText, "removed", maxLines),
            ...formatDiffLines(newText, "added", maxLines),
          ].filter((line) => line);
        }
        if (tool === "multiedit" && Array.isArray(input.edits)) {
          const lines = [];
          input.edits.forEach((edit) => {
            if (!edit || typeof edit !== "object") {
              return;
            }
            const oldText = typeof edit.old_string === "string" ? edit.old_string : "";
            const newText = typeof edit.new_string === "string" ? edit.new_string : "";
            lines.push(...formatDiffLines(oldText, "removed", maxLines));
            lines.push(...formatDiffLines(newText, "added", maxLines));
          });
          return lines.filter((line) => line);
        }
        return [];
      }

      function formatDiffLines(text, kind, maxLines) {
        if (!text) {
          return [];
        }
        const prefix = kind === "removed" ? "-" : "+";
        const lines = String(text).split(/\\r?\\n/);
        const limited = lines.slice(0, maxLines);
        const formatted = limited.map((line) => {
          const trimmed = line.trimStart();
          if (trimmed.startsWith("+") || trimmed.startsWith("-")) {
            return line;
          }
          return prefix + " " + line;
        });
        if (lines.length > maxLines) {
          formatted.push(prefix + " ...");
        }
        return formatted;
      }

      function stripAnsi(value) {
        if (!value) {
          return "";
        }
        return String(value).replace(/\\u001b\\[[0-9;]*m/g, "");
      }

      function getDiffLineKind(trimmed) {
        if (!trimmed) {
          return "";
        }
        if (trimmed.startsWith("+++") || trimmed.startsWith("---")) {
          return "";
        }
        if (trimmed.startsWith("+")) {
          return "added";
        }
        if (trimmed.startsWith("-")) {
          return "removed";
        }
        if (new RegExp("^(?:added|add|新增|添加)\\\\b[:：]?\\\\s+", "i").test(trimmed)) {
          return "added";
        }
        if (new RegExp("^(?:removed|remove|deleted|delete|删除|移除)\\\\b[:：]?\\\\s+", "i").test(trimmed)) {
          return "removed";
        }
        return "";
      }

      function ensureDiffPrefix(line, trimmed, kind) {
        if (!trimmed) {
          return line;
        }
        const prefix = kind === "added" ? "+" : "-";
        if (trimmed.startsWith(prefix)) {
          return line;
        }
        return prefix + " " + line;
      }

      ${CHAT_MARKDOWN_SCRIPT}

`;
