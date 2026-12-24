// Task list, toast, clipboard, running state, and dispatch helpers.
export const VIEW_CONTENT_SCRIPT_TASK_LIST_AND_UI = `      function updateTaskList(options = {}) {
        const activeTabId = getActiveConversationTabId();
        if (!shouldDisplayTaskListForTab(activeTabId)) {
          clearScheduledTaskListUpdate();
          closeTaskListForRunCompletion(activeTabId);
          return;
        }
        const taskListState = getActiveTaskListState({ create: true });
        if (!taskListState) {
          renderTaskList();
          return;
        }
        if (taskListState.source === "external") {
          clearScheduledTaskListUpdate();
          renderTaskList(taskListState);
          return;
        }
        if (state.isRunning === true && !(options && options.force === true)) {
          scheduleTaskListUpdate();
          return;
        }
        clearScheduledTaskListUpdate();
        const items = extractTaskListFromMessages(state.messages, taskListState.startIndex);
        const changed = setTaskListItems(taskListState, items);
        if (changed || (options && options.force === true)) {
          renderTaskList(taskListState);
        }
      }

      function clearScheduledTaskListUpdate() {
        if (!taskListTextUpdateTimer) {
          return;
        }
        clearTimeout(taskListTextUpdateTimer);
        taskListTextUpdateTimer = null;
      }

      function scheduleTaskListUpdate() {
        clearScheduledTaskListUpdate();
        taskListTextUpdateTimer = setTimeout(() => {
          taskListTextUpdateTimer = null;
          updateTaskList({ force: true });
        }, TASK_LIST_TEXT_UPDATE_IDLE_MS);
      }

      function areTaskListItemsEqual(currentItems, nextItems) {
        if (!Array.isArray(currentItems) || !Array.isArray(nextItems)) {
          return false;
        }
        if (currentItems.length !== nextItems.length) {
          return false;
        }
        for (let index = 0; index < currentItems.length; index += 1) {
          const current = currentItems[index] || {};
          const next = nextItems[index] || {};
          if (current.text !== next.text || Boolean(current.done) !== Boolean(next.done)) {
            return false;
          }
        }
        return true;
      }

      function setTaskListItems(taskListState, items) {
        if (!taskListState) {
          return false;
        }
        const nextItems = Array.isArray(items) ? items : [];
        const currentItems = Array.isArray(taskListState.items) ? taskListState.items : [];
        const hadItems = currentItems.length > 0;
        const wasOpen = Boolean(taskListState.open);
        if (!shouldDisplayTaskListItems(nextItems)) {
          const changed = currentItems.length > 0 || wasOpen;
          taskListState.items = [];
          taskListState.open = false;
          return changed;
        }
        const nextOpen = hadItems ? wasOpen : true;
        const changed = !areTaskListItemsEqual(currentItems, nextItems) || wasOpen !== nextOpen;
        taskListState.items = nextItems;
        taskListState.open = nextOpen;
        return changed;
      }

      function shouldDisplayTaskListItems(items) {
        return Array.isArray(items) && items.length > 0;
      }

      function readConversationTabLoopTaskRole(tab) {
        if (!tab) {
          return "";
        }
        if (typeof normalizeLoopTaskRole === "function") {
          return normalizeLoopTaskRole(tab.loopTaskRole) || "";
        }
        return typeof tab.loopTaskRole === "string" ? tab.loopTaskRole : "";
      }

      function isLoopMainTaskListTab(tabId) {
        if (!tabId || typeof getConversationTabSummary !== "function") {
          return false;
        }
        const tab = getConversationTabSummary(tabId);
        if (!tab) {
          return false;
        }
        if (readConversationTabLoopTaskRole(tab) === "main") {
          return true;
        }
        return typeof isLoopMainTab === "function" && isLoopMainTab(tab);
      }

      function shouldDisplayTaskListForTab(tabId) {
        const targetTabId = typeof tabId === "string" && tabId ? tabId : getActiveConversationTabId();
        if (typeof isLoopMainTaskListTab === "function" && isLoopMainTaskListTab(targetTabId)) {
          return false;
        }
        const hasRunStateHelper = typeof isTabRunning === "function" || typeof isConversationTabBusy === "function";
        if (!hasRunStateHelper) {
          return true;
        }
        if (!targetTabId) {
          return state.isRunning === true;
        }
        if (typeof isTabRunning === "function" && isTabRunning(targetTabId)) {
          return true;
        }
        return typeof isConversationTabBusy === "function" && isConversationTabBusy(targetTabId);
      }

      function formatTaskListProgress(items) {
        const total = Array.isArray(items) ? items.length : 0;
        const completed = Array.isArray(items)
          ? items.reduce((count, item) => count + (item && item.done ? 1 : 0), 0)
          : 0;
        return completed + "/" + total;
      }

      function renderTaskList(taskListState) {
        if (!elements.taskListPanel || !elements.taskListDetails || !elements.taskListBody) {
          return;
        }
        const activeTaskListState = taskListState || getActiveTaskListState({ create: false });
        const items = activeTaskListState && Array.isArray(activeTaskListState.items)
          ? activeTaskListState.items
          : [];
        if (!items.length) {
          elements.taskListPanel.style.display = "none";
          elements.taskListDetails.open = false;
          if (elements.taskListCount) {
            elements.taskListCount.textContent = "";
          }
          elements.taskListBody.innerHTML = "";
          return;
        }
        elements.taskListPanel.style.display = "block";
        elements.taskListDetails.open = activeTaskListState ? activeTaskListState.open : true;
        if (elements.taskListCount) {
          elements.taskListCount.textContent = formatTaskListProgress(items);
        }
        let list = elements.taskListBody.children[0];
        if (!list || list.taskListState !== activeTaskListState) {
          list = document.createElement("ul");
          list.className = "tasklist-items";
          list.taskListState = activeTaskListState;
        }
        items.forEach((item, index) => {
          let row = list.children[index];
          if (!row) {
            row = document.createElement("li");
            row.className = "tasklist-item";
            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.className = "tasklist-checkbox";
            checkbox.disabled = true;
            row.appendChild(checkbox);
            row.appendChild(document.createElement("span"));
            list.appendChild(row);
          }
          row.children[0].checked = item.done;
          if (row.children[1].textContent !== item.text) {
            row.children[1].textContent = item.text;
          }
        });
        while (list.children.length > items.length) {
          list.removeChild(list.children[list.children.length - 1]);
        }
        if (elements.taskListBody.children[0] !== list) {
          elements.taskListBody.innerHTML = "";
          elements.taskListBody.appendChild(list);
        }
      }

      function extractTaskListFromMessages(messages, startIndex = 0) {
        let lastItems = [];
        if (!Array.isArray(messages)) {
          return lastItems;
        }
        const start = Number.isInteger(startIndex) ? Math.max(0, startIndex) : 0;
        for (let i = start; i < messages.length; i += 1) {
          const message = messages[i];
          if (!message || message.role !== "assistant") {
            continue;
          }
          const items = parseTaskListFromText(message.content || "");
          if (items.length) {
            lastItems = items;
          }
        }
        return lastItems;
      }

      function normalizeTaskListStatus(value) {
        return String(value || "")
          .trim()
          .toLowerCase()
          .replace(/[\\s-]+/g, "_");
      }

      function readTaskListDoneFromStatus(value) {
        const status = normalizeTaskListStatus(value);
        if (!status) {
          return null;
        }
        if (["x", "done", "completed", "complete", "finished", "success", "succeeded"].includes(status)) {
          return true;
        }
        if (["完成", "已完成"].includes(status)) {
          return true;
        }
        if (["pending", "in_progress", "inprogress", "todo", "to_do", "not_started", "notstarted", "open", "running"].includes(status)) {
          return false;
        }
        if (["待办", "进行中", "处理中", "未开始", "未完成"].includes(status)) {
          return false;
        }
        return null;
      }

      function normalizeParsedTaskListText(value) {
        return String(value || "")
          .replace(/。[\\s\\S]*$/, "")
          .replace(/^[\\s;；。,.，、:：-]+/, "")
          .replace(/[\\s;；。,.，、]+$/, "")
          .trim();
      }

      function readTaskListDoneFromPlainText(value) {
        const text = normalizeParsedTaskListText(value);
        if (!text) {
          return null;
        }
        if (/(?:未完成|尚未完成|待(?:办|执行|确认|完成|跑|更新)|还没|进行中|正在|接下来|下一步|随后|最后|现在|开始|当前进入|进入.*阶段|接近完成)/.test(text)) {
          return false;
        }
        if (/\\b(?:pending|todo|to[_ -]?do|not[_ -]?started|open|running|in[_ -]?progress)\\b/i.test(text)) {
          return false;
        }
        if (/\\b(?:completed|complete|done|finished|success|succeeded)\\b/i.test(text)) {
          return true;
        }
        if (/^已(?:完成|读|确认|定位|补齐|落地|通过|写入|更新|修复|创建|运行|同步|复核)/.test(text)) {
          return true;
        }
        if (/(?:均|都)?已(?:完成|读|确认|定位|补齐|落地|通过|写入|更新|修复|创建|运行|同步|复核)$/.test(text)) {
          return true;
        }
        if (/(?:完成|通过|落地)$/.test(text)) {
          return true;
        }
        return null;
      }

      function stripPlainTaskListStatusText(value) {
        return normalizeParsedTaskListText(value)
          .replace(/^\\s*(?:completed|complete|done|finished|success|succeeded|pending|todo|to[_ -]?do|not[_ -]?started|open|running|in[_ -]?progress)\\s*[:：-]?\\s*/i, "")
          .replace(/\\s*[:：-]?\\s*(?:completed|complete|done|finished|success|succeeded|pending|todo|to[_ -]?do|not[_ -]?started|open|running|in[_ -]?progress)\\s*$/i, "")
          .replace(/^(?:正在|接下来(?:会)?|下一步|随后(?:会|只做)?|最后|现在(?:我会)?|开始|当前进入|进入)/, "")
          .replace(/^已(?:完成|读|确认|定位|补齐|落地|通过|写入|更新|修复|创建|运行|同步|复核)/, "")
          .replace(/(?:均|都)?已(?:完成|读|确认|定位|补齐|落地|通过|写入|更新|修复|创建|运行|同步|复核)$/, "")
          .replace(/(?:完成|通过|落地|进行中|待(?:办|执行|确认|完成|跑|更新)|开始)$/, "")
          .trim();
      }

      function parsePlainTaskListItemFromText(value) {
        const rawText = normalizeParsedTaskListText(value);
        if (!rawText) {
          return null;
        }
        const inferredDone = readTaskListDoneFromPlainText(rawText);
        const text = normalizeParsedTaskListText(stripPlainTaskListStatusText(rawText));
        return text ? { done: inferredDone === null ? false : inferredDone, inferredDone, text } : null;
      }

      function toTaskListItem(parsedItem) {
        return parsedItem ? { done: parsedItem.done, text: parsedItem.text } : null;
      }

      function parsePlainTaskListItemsFromNumberedFragment(source) {
        const markers = [];
        const numberedRegex = /(?:^|[\\s;；。])\\d+[.)、]\\s*/g;
        let match;
        while ((match = numberedRegex.exec(source)) !== null) {
          markers.push({
            markerStart: match.index,
            textStart: numberedRegex.lastIndex,
          });
        }
        if (!markers.length) {
          return [];
        }
        return markers
          .map((marker, index) => {
            const nextMarker = markers[index + 1];
            const textEnd = nextMarker ? nextMarker.markerStart : source.length;
            return toTaskListItem(parsePlainTaskListItemFromText(source.slice(marker.textStart, textEnd)));
          })
          .filter(Boolean);
      }

      function parsePlainTaskListItemsFromFragment(fragment) {
        const source = String(fragment || "").trim();
        if (!source) {
          return [];
        }

        const numberedItems = parsePlainTaskListItemsFromNumberedFragment(source);
        if (numberedItems.length) {
          return numberedItems;
        }

        const bulletMatch = source.match(/^\\s*[-*]\\s+(.*)$/);
        if (bulletMatch) {
          const item = toTaskListItem(parsePlainTaskListItemFromText(bulletMatch[1]));
          return item ? [item] : [];
        }

        const splitParts = source.split(/[;；、，]|,(?=\\s+\\S)/);
        if (splitParts.length <= 1) {
          return [];
        }
        const parsedParts = splitParts
          .map((part) => parsePlainTaskListItemFromText(part.replace(/^\\d+[.)、]\\s*/, "").replace(/^[-*]\\s+/, "")))
          .filter(Boolean);
        const hasInferredStatus = parsedParts.some((item) => item.inferredDone !== null);
        return parsedParts
          .filter((item) => !hasInferredStatus || item.inferredDone !== null)
          .map(toTaskListItem)
          .filter(Boolean);
      }

      function parseTaskListItemsFromFragment(fragment) {
        const source = String(fragment || "");
        const markerRegex = /(?:^|[\\s;；。])(?:[-*]|\\d+[.)])?\\s*\`?\\[([^\\]\\r\\n]*)\\]\`?\\s*/gi;
        const markers = [];
        let match;
        while ((match = markerRegex.exec(source)) !== null) {
          const rawStatus = match[1] || "";
          const done = rawStatus.trim() === "" ? false : readTaskListDoneFromStatus(rawStatus);
          if (done === null) {
            continue;
          }
          markers.push({
            markerStart: match.index,
            textStart: markerRegex.lastIndex,
            done,
          });
        }
        if (!markers.length) {
          return parsePlainTaskListItemsFromFragment(source);
        }
        return markers
          .map((marker, index) => {
            const nextMarker = markers[index + 1];
            const textEnd = nextMarker ? nextMarker.markerStart : source.length;
            const text = normalizeParsedTaskListText(source.slice(marker.textStart, textEnd));
            return text ? { done: marker.done, text } : null;
          })
          .filter(Boolean);
      }

      function collectTaskListSectionsFromText(text) {
        if (!text) {
          return [];
        }
        const lines = String(text).split(/\\r?\\n/);
        const taskListHeaderKeywordRegex = /(?:task\\s*list|tasklist|todo\\s*list|todolist|任务列表|待办列表|任务清单)/i;
        const headerRegex = /(?:^|[\\s;；。])(?:task\\s*list|tasklist|todo\\s*list|todolist|任务列表|待办列表|任务清单)(?:\\s*(?:update|更新|状态|当前|继续|最终修正(?:为[^:：]*)?))?\\s*[:：]\\s*(.*)$/i;
        const sections = [];
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i];
          const headerMatch = line.match(headerRegex);
          if (!headerMatch) {
            continue;
          }
          const sectionItems = [];
          let endLine = i;
          const headerStart = headerMatch.index || 0;
          const keywordMatch = String(headerMatch[0] || "").match(taskListHeaderKeywordRegex);
          const stripStartColumn = keywordMatch ? headerStart + keywordMatch.index : headerStart;
          const hideStartLine = !line.slice(0, stripStartColumn).trim();
          const inlinePart = (headerMatch[1] || "").trim();
          if (inlinePart) {
            sectionItems.push(...parseTaskListItemsFromFragment(inlinePart));
          }
          for (let j = i + 1; j < lines.length; j += 1) {
            const nextLine = lines[j];
            if (!nextLine.trim()) {
              endLine = j;
              if (sectionItems.length) {
                break;
              }
              continue;
            }
            const items = parseTaskListItemsFromFragment(nextLine);
            if (!items.length) {
              break;
            }
            sectionItems.push(...items);
            endLine = j;
          }
          if (sectionItems.length) {
            sections.push({ startLine: i, endLine, hideStartLine, stripStartColumn, items: sectionItems });
            i = endLine;
          }
        }
        return sections;
      }

      function parseTaskListFromText(text) {
        const sections = collectTaskListSectionsFromText(text);
        if (!sections.length) {
          return [];
        }
        return sections[sections.length - 1].items;
      }

      function stripParsedTaskListContentFromText(text) {
        const content = String(text || "");
        const sections = collectTaskListSectionsFromText(content);
        if (!sections.length) {
          return content;
        }
        const lines = content.split(/\\r?\\n/);
        sections.forEach((section) => {
          if (section.hideStartLine) {
            for (let lineIndex = section.startLine; lineIndex <= section.endLine; lineIndex += 1) {
              lines[lineIndex] = "";
            }
            return;
          }
          lines[section.startLine] = String(lines[section.startLine] || "")
            .slice(0, section.stripStartColumn)
            .replace(/[ \\t]+$/, "");
          for (let lineIndex = section.startLine + 1; lineIndex <= section.endLine; lineIndex += 1) {
            lines[lineIndex] = "";
          }
        });
        return lines.join("\\n").replace(/(?:[ \\t]*\\n){3,}/g, "\\n\\n").trim();
      }

      function shouldHideParsedTaskListMessage(message) {
        if (!message || message.role !== "assistant") {
          return false;
        }
        const content = typeof message.content === "string" ? message.content : "";
        const sections = collectTaskListSectionsFromText(content);
        if (!sections.length) {
          return false;
        }
        return stripParsedTaskListContentFromText(content).trim() === "";
      }

      function normalizeTaskListItems(items) {
        if (!Array.isArray(items)) {
          return [];
        }
        return items
          .map((item) => {
            if (!item || typeof item !== "object") {
              return null;
            }
            const record = item;
            const text =
              typeof record.text === "string"
                ? record.text
                : typeof record.content === "string"
                  ? record.content
                  : typeof record.step === "string"
                    ? record.step
                    : "";
            if (!text.trim()) {
              return null;
            }
            const doneFromStatus = readTaskListDoneFromStatus(record.status);
            const done =
              typeof record.done === "boolean"
                ? record.done
                : typeof record.completed === "boolean"
                  ? record.completed
                  : doneFromStatus === null
                    ? false
                    : doneFromStatus;
            return { text: text.trim(), done: Boolean(done) };
          })
          .filter(Boolean);
      }

      function applyExternalTaskListUpdate(items, tabId) {
        const targetTabId = typeof tabId === "string" && tabId ? tabId : getActiveConversationTabId();
        const taskListState = getTaskListState(targetTabId);
        if (!taskListState) {
          return [];
        }
        clearScheduledTaskListUpdate();
        const normalized = normalizeTaskListItems(items);
        let changed = false;
        if (normalized.length) {
          if (!shouldDisplayTaskListForTab(targetTabId)) {
            const runtimeState = getConversationRuntimeState(targetTabId, { create: false });
            const startIndex = runtimeState ? ensureRuntimeStateMessages(runtimeState).length : 0;
            resetTaskListState(taskListState, startIndex);
            if (isRuntimeStateForActiveTab(targetTabId)) {
              renderTaskList(taskListState);
            }
            return normalized;
          }
          const previousSource = taskListState.source;
          changed = setTaskListItems(taskListState, normalized);
          taskListState.source = "external";
          changed = changed || previousSource !== "external";
        } else {
          const runtimeState = getConversationRuntimeState(targetTabId, { create: false });
          const startIndex = runtimeState ? ensureRuntimeStateMessages(runtimeState).length : 0;
          changed = taskListState.source !== "auto"
            || (Array.isArray(taskListState.items) && taskListState.items.length > 0)
            || Boolean(taskListState.open);
          resetTaskListState(taskListState, startIndex);
        }
        if (changed && isRuntimeStateForActiveTab(targetTabId)) {
          renderTaskList(taskListState);
        }
        return normalized;
      }

      function escapeHtml(value) {
        let text = "";
        if (typeof value === "string") {
          text = value;
        } else if (value && typeof value === "object" && "text" in value) {
          const tokenText = value.text;
          text = typeof tokenText === "string" ? tokenText : tokenText == null ? "" : String(tokenText);
        } else {
          text = value == null ? "" : String(value);
        }
        return text
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;");
      }

      function showToast(message) {
        if (!elements.toast) {
          return;
        }
        elements.toast.textContent = message;
        elements.toast.classList.add("visible");
        if (toastTimer) {
          clearTimeout(toastTimer);
        }
        toastTimer = setTimeout(() => {
          elements.toast.classList.remove("visible");
        }, 1600);
      }

      function copyTextToClipboard(value, successMessage = t("toastCopied")) {
        if (!value) {
          return;
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(value).then(
            () => showToast(successMessage),
            () => fallbackCopyText(value, successMessage)
          );
          return;
        }
        fallbackCopyText(value, successMessage);
      }

      function fallbackCopyText(value, successMessage = t("toastCopied")) {
        const textarea = document.createElement("textarea");
        textarea.value = value;
        textarea.setAttribute("readonly", "true");
        textarea.style.position = "absolute";
        textarea.style.left = "-9999px";
        document.body.appendChild(textarea);
        textarea.select();
        try {
          document.execCommand("copy");
          showToast(successMessage);
        } catch (error) {
          showToast(t("toastCopyFailed"));
        } finally {
          document.body.removeChild(textarea);
        }
      }

      function syncLongTermMemoryWorkspaceControl() {
        const installed = Boolean(state.workspaceHarnessInstalled);
        if (elements.longTermMemoryEnabled) {
          elements.longTermMemoryEnabled.checked = installed;
          elements.longTermMemoryEnabled.disabled = installed;
        }
        if (elements.longTermMemoryNote) {
          elements.longTermMemoryNote.textContent = installed
            ? i18n.toolSettingsLongTermMemoryInstalledHint
            : i18n.toolSettingsLongTermMemoryHint;
        }
      }

      function syncCodeGraphWorkspaceControl() {
        const installed = Boolean(state.codeGraphInstalled);
        const installing = Boolean(state.codeGraphInstalling);
        if (elements.codeGraphEnabled) {
          elements.codeGraphEnabled.checked = installed;
          elements.codeGraphEnabled.disabled = installed || installing;
        }
        if (elements.codeGraphNote) {
          elements.codeGraphNote.textContent = installed
            ? i18n.toolSettingsInstallCodeGraphInstalledHint
            : (installing
              ? i18n.toolSettingsInstallCodeGraphInstallingHint
              : i18n.toolSettingsInstallCodeGraphHint);
        }
      }

      function updateRunningState(isRunning, options = {}) {
        const wasRunning = state.isRunning;
        const preserveRunArtifacts = Boolean(options.preserveRunArtifacts);
        const startedAt = typeof options.startedAt === "number" ? options.startedAt : 0;
        const shouldResyncRunningClock = isRunning && startedAt > 0 && runWaitStartAt > 0 && runWaitStartAt !== startedAt;
        state.isRunning = isRunning;
        syncResetSessionAvailability();
        renderConversationTabs();
        elements.stopRun.disabled = !isRunning;
        if (state.currentCli !== "pi") elements.thinkingMode.disabled = false;
        if (elements.openCodePrimaryThinkingMode) {
          elements.openCodePrimaryThinkingMode.disabled = false;
        }
        if (elements.openCodeSmallThinkingMode) {
          elements.openCodeSmallThinkingMode.disabled = false;
        }
        if (elements.debugMode) {
          elements.debugMode.disabled = isRunning;
        }
        syncLongTermMemoryWorkspaceControl();
        syncCodeGraphWorkspaceControl();
        syncInteractiveOptions();
        elements.sendPrompt.style.display = "inline-flex";
        elements.stopRun.style.display = isRunning ? "inline-flex" : "none";
        elements.historyButton.disabled = false;
        if (isRunning && !wasRunning) {
          if (!preserveRunArtifacts) {
            resetRunRawStream();
          }
          startRunWaitTimer(startedAt || Date.now());
        } else if (!isRunning && wasRunning) {
          stopRunWaitTimer();
          closeRunPromptOverlay();
          closeRunStreamOverlay();
        } else if (shouldResyncRunningClock) {
          // When switching between two running tabs, keep the timer bound to the active tab run.
          runWaitStartAt = startedAt;
          updateRunWaitTime(Date.now() - runWaitStartAt);
        }
        updateRunWait();
        updateRunPromptButton();
        updateRunStreamButton();
      }

      function syncPromptSubmissionWait() {
        const node = elements.promptSubmissionWait;
        if (!node) {
          return;
        }
        const runtimeState = getActiveConversationRuntimeState({ create: false });
        const submission = runtimeState && runtimeState.promptSubmission;
        if (submission && !submission.accepted && runtimeState.messages.some((message) => message.id === submission.requestId)) {
          submission.accepted = true;
        }
        if (elements.promptSubmissionPreview) {
          elements.promptSubmissionPreview.hidden = !submission || submission.accepted === true;
          elements.promptSubmissionPreviewText.textContent = submission ? submission.prompt : "";
        }
        const renderedPrompt = submission && submission.accepted && findRenderedMessageElement(submission.requestId);
        const bubble = submission && (submission.accepted
          ? renderedPrompt && renderedPrompt.querySelector(".bubble")
          : elements.promptSubmissionPreviewBubble);
        const spinnerParent = bubble || elements.promptSubmissionPreviewBubble;
        if (node.parentNode !== spinnerParent) {
          spinnerParent.appendChild(node);
        }
        node.hidden = !bubble;
        let status = "";
        if (submission) {
          status = submission.pausing
            ? "正在等待原任务完全暂停"
            : submission.started
            ? "等待模型响应"
            : submission.pauseReady
            ? "正在发送补充任务"
            : submission.interactiveMode === "loop_plus"
            ? "正在准备 Loop+ 任务"
            : submission.interactiveMode === "loop"
            ? "正在准备 Loop 任务"
            : "正在准备 Vibe 任务";
          elements.emptyState.style.display = "none";
        }
        if (elements.promptSubmissionWaitText.textContent !== status) {
          elements.promptSubmissionWaitText.textContent = status;
          node.title = status;
        }
      }

      function settlePromptSubmission(tabId, requestId, fromRun = false) {
        const runtimeState = getConversationRuntimeState(tabId, { create: false });
        if (!runtimeState || !runtimeState.promptSubmission
          || (fromRun && (!runtimeState.promptSubmission.started || runtimeState.promptSubmission.pausing))
          || (requestId && runtimeState.promptSubmission.requestId !== requestId)) {
          return;
        }
        runtimeState.promptSubmission = null;
        if (isRuntimeStateForActiveTab(tabId)) {
          renderMessages({ incremental: true });
        }
      }

      function updateRunWait() {
        syncPromptSubmissionWait();
        if (!elements.runWait) {
          return;
        }
        const runtimeState = getActiveConversationRuntimeState({ create: false });
        const hasPrompt = Boolean(runtimeState && String(runtimeState.currentRunPrompt || "").trim().length > 0);
        const hasStreamRecords = Boolean(runtimeState && runtimeState.runStreamRecords.length > 0);
        const hasQueuedPrompts = Boolean(runtimeState && runtimeState.pendingPromptQueue.length > 0);
        const hasRunStatusSummary = Boolean(runtimeState && String(runtimeState.lastRunStatusMessage || "").trim().length > 0);
        const hasCurrentLoopGroupChat = typeof getActiveLoopMainTaskId === "function" && Boolean(getActiveLoopMainTaskId());
        const shouldShowRunRow = state.isRunning || hasPrompt || hasStreamRecords || hasQueuedPrompts || hasRunStatusSummary || hasCurrentLoopGroupChat;

        elements.runWait.style.display = shouldShowRunRow ? "flex" : "none";

        const typingNode = elements.runWait.querySelector(".typing");
        if (typingNode) {
          typingNode.style.display = state.isRunning ? "inline-flex" : "none";
        }
        if (elements.runWaitTime) {
          elements.runWaitTime.style.display = state.isRunning ? "inline" : "none";
        }
        if (elements.runStatusText) {
          const isCompacting = Boolean(
            runtimeState
            && runtimeState.activeRunActivity === "contextCompaction"
          );
          const summary = isCompacting
            ? t("runStatusCompacting")
            : !state.isRunning && runtimeState
            ? String(runtimeState.lastRunStatusMessage || "").trim()
            : "";
          elements.runStatusText.textContent = summary;
          elements.runStatusText.classList.toggle("compacting", isCompacting);
          if (summary) {
            elements.runStatusText.setAttribute("aria-label", summary);
          } else {
            elements.runStatusText.removeAttribute("aria-label");
          }
          elements.runStatusText.style.display = summary ? (isCompacting ? "inline-flex" : "inline") : "none";
        }
        if (typeof updateContextTokenUsage === "function") {
          updateContextTokenUsage(runtimeState);
        }
      }

      function formatTokensInContextWindowK(tokens) {
        if (!Number.isFinite(tokens) || tokens < 0) {
          return "";
        }
        const k = tokens / 1000;
        if (k < 10) {
          const scaled = Math.round(k * 10);
          if (scaled % 10 === 0) {
            return (scaled / 10) + "k";
          }
          return (scaled / 10).toFixed(1) + "k";
        }
        return Math.round(k) + "k";
      }

      function getActiveConversationCli() {
        const activeTab = typeof getConversationTabSummary === "function"
          ? getConversationTabSummary(getActiveConversationTabId())
          : null;
        return activeTab && activeTab.cli ? activeTab.cli : state.currentCli;
      }

      function hideContextTokenUsage() {
        if (!elements.runContextTokens) {
          return;
        }
        elements.runContextTokens.textContent = "";
        elements.runContextTokens.removeAttribute("title");
        elements.runContextTokens.removeAttribute("aria-label");
        elements.runContextTokens.style.display = "none";
      }

      function updateContextTokenUsage(runtimeState) {
        if (!elements.runContextTokens) {
          return;
        }
        const activeRuntime = runtimeState || getActiveConversationRuntimeState({ create: false });
        const isCompacting = Boolean(
          activeRuntime
          && activeRuntime.activeRunActivity === "contextCompaction"
        );
        if (isCompacting) {
          hideContextTokenUsage();
          return;
        }
        const tokens = activeRuntime && Number.isFinite(activeRuntime.tokensInContextWindow)
          ? activeRuntime.tokensInContextWindow
          : null;
        const cli = getActiveConversationCli();
        const hasValue = tokens !== null && tokens >= 0
          && (!["claude", "opencode", "kimi-code", "zcode", "pi"].includes(cli) || tokens > 0);
        const pending = Boolean(state.isRunning && ["codex", "grok"].includes(cli) && !hasValue);
        if (!hasValue && !pending) {
          hideContextTokenUsage();
          return;
        }
        if (pending) {
          const title = t("runContextTokensPendingTitle");
          const aria = t("runContextTokensPendingAria");
          elements.runContextTokens.textContent = t("runContextTokensLabel", { value: "—" });
          elements.runContextTokens.title = title;
          elements.runContextTokens.setAttribute("title", title);
          elements.runContextTokens.setAttribute("aria-label", aria);
          elements.runContextTokens.style.display = "inline-flex";
          return;
        }
        const used = String(Math.round(tokens));
        // Pi may report a real count too small to round to a nonzero value in k.
        const value = cli === "pi" && tokens < 50 ? used : formatTokensInContextWindowK(tokens);
        const windowSize = activeRuntime && Number.isFinite(activeRuntime.modelContextWindow) && activeRuntime.modelContextWindow > 0
          ? String(Math.round(activeRuntime.modelContextWindow))
          : "";
        const windowSource = activeRuntime && activeRuntime.contextWindowSource;
        const title = windowSize
          ? (windowSource === "adapter-fallback"
            ? t("runContextTokensTitleWithAdapterWindow", { used, window: windowSize })
            : windowSource === "kimi-config-window"
            ? t("runContextTokensTitleWithConfigWindow", { used, window: windowSize })
            : windowSource === "zcode-projection"
            ? t("runContextTokensTitleWithZcodeWindow", { used, window: windowSize })
            : windowSource === "claude-model-window"
            ? t("runContextTokensTitleWithClaudeWindow", { used, window: windowSize })
            : windowSource === "opencode-model-window"
            ? t("runContextTokensTitleWithOpenCodeWindow", { used, window: windowSize })
            : t("runContextTokensTitleWithWindow", { used, window: windowSize }))
          : t("runContextTokensTitle", { used });
        const aria = t("runContextTokensAria", { value }) + "；" + title;
        elements.runContextTokens.textContent = t("runContextTokensLabel", { value });
        elements.runContextTokens.title = title;
        elements.runContextTokens.setAttribute("title", title);
        elements.runContextTokens.setAttribute("aria-label", aria);
        elements.runContextTokens.style.display = "inline-flex";
      }

      function startRunWaitTimer(startAt = Date.now()) {
        if (!elements.runWaitTime) {
          return;
        }
        stopRunWaitTimer();
        runWaitStartAt = startAt;
        updateRunWaitTime(Date.now() - runWaitStartAt);
        runWaitTimer = window.setInterval(() => {
          updateRunWaitTime(Date.now() - runWaitStartAt);
        }, 1000);
      }

      function stopRunWaitTimer() {
        if (runWaitTimer) {
          clearInterval(runWaitTimer);
          runWaitTimer = null;
        }
        runWaitStartAt = 0;
        updateRunWaitTime(0);
      }

      function updateRunWaitTime(elapsedMs) {
        if (!elements.runWaitTime) {
          return;
        }
        elements.runWaitTime.textContent = formatElapsedTime(elapsedMs);
      }

      function formatElapsedTime(elapsedMs) {
        const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
        const minutes = Math.floor(totalSeconds / 60);
        const seconds = totalSeconds % 60;
        return String(minutes).padStart(2, "0") + ":" + String(seconds).padStart(2, "0");
      }

      function resetTaskListForRunStart(tabId) {
        clearScheduledTaskListUpdate();
        const targetTabId = typeof tabId === "string" && tabId ? tabId : getActiveConversationTabId();
        const runtimeState = getConversationRuntimeState(targetTabId, { create: false });
        const startIndex = runtimeState
          ? ensureRuntimeStateMessages(runtimeState).length
          : isRuntimeStateForActiveTab(targetTabId)
            ? state.messages.length
            : 0;
        const taskListState = getTaskListState(targetTabId);
        resetTaskListState(taskListState, startIndex);
        if (isRuntimeStateForActiveTab(targetTabId)) {
          renderTaskList(taskListState);
        }
      }

      function closeTaskListForRunCompletion(tabId) {
        clearScheduledTaskListUpdate();
        const targetTabId = typeof tabId === "string" && tabId ? tabId : getActiveConversationTabId();
        const runtimeState = getConversationRuntimeState(targetTabId, { create: false });
        const startIndex = runtimeState
          ? ensureRuntimeStateMessages(runtimeState).length
          : isRuntimeStateForActiveTab(targetTabId)
            ? state.messages.length
            : 0;
        const taskListState = getTaskListState(targetTabId);
        resetTaskListState(taskListState, startIndex);
        if (isRuntimeStateForActiveTab(targetTabId)) {
          renderTaskList(taskListState);
        }
      }

      function normalizePromptPayloadWithModelFields(payload) {
        return normalizePromptPayload(payload);
      }

      function shouldIncludeCodexLoopRoleModels(targetCli, targetInteractiveMode, targetTab) {
        if (targetCli !== "codex" && targetCli !== "grok" && targetCli !== "dsh" && targetCli !== "kimi-code" && targetCli !== "zcode" && targetCli !== "pi") {
          return false;
        }
        if (
          targetInteractiveMode === "loop"

          || targetInteractiveMode === "loop_plus"
        ) {
          return true;
        }
        return Boolean(targetTab && targetTab.loopTaskRole === "subtask");
      }

      function resolvePromptLoopRoleModel(normalizedPayload, targetCli, role) {
        const payloadValue = role === "subtask"
          ? normalizeModelSelection(normalizedPayload.loopSubtaskModel)
          : normalizeModelSelection(normalizedPayload.loopMainModel);
        if (payloadValue) {
          return payloadValue;
        }
        if (role === "subtask" && typeof getLoopSubtaskRoute === "function") {
          const route = getLoopSubtaskRoute();
          if (route && route.crossCli) {
            return typeof readLoopSubtaskModelSelection === "function"
              ? readLoopSubtaskModelSelection(route)
              : "";
          }
        }
        return getSelectedLoopRoleModelForCli(targetCli, role);
      }

      function applyCodexLoopRoleModelsToPromptPayload(normalizedPayload, targetCli, targetInteractiveMode, targetTab) {
        function finishLoopPlusPromptPayload(payload, targetInteractiveMode) {
        if (!payload || targetInteractiveMode !== "loop_plus") {
          return payload;
        }
        const mode = typeof getLoopSubtaskMode === "function" ? getLoopSubtaskMode() : "fullstack";
        const next = { ...payload, loopSubtaskMode: mode };
        if (typeof getLoopNamedRoute !== "function") {
          return next;
        }
        ["fullstack", "frontend"].forEach((role) => {
          const route = getLoopNamedRoute(role);
          if (!route || !route.subtaskCli || route.unavailableReason) {
            return;
          }
          const prefix = role === "fullstack" ? "loopSubtaskFullstack" : "loopSubtaskFrontend";
          next[prefix + "Cli"] = route.subtaskCli;
          if (route.subtaskConfigId) {
            next[prefix + "ConfigId"] = route.subtaskConfigId;
          }
          const explicit = typeof readExplicitRoleModel === "function"
            ? readExplicitRoleModel(route.subtaskConfigId || route.mainConfigId, role)
            : null;
          const model = route.subtaskCli === "pi"
            ? readLoopNamedModelSelection(route, role)
            : explicit ?? (typeof readLoopSubtaskModelSelection === "function" ? readLoopSubtaskModelSelection(route) : "");
          if (model) {
            next[prefix + "Model"] = model;
          }
          const thinkingMap = role === "fullstack" ? state.selectedLoopFullstackThinkingByConfigId : state.selectedLoopFrontendThinkingByConfigId;
          const configId = route.subtaskConfigId || route.mainConfigId;
          const thinking = thinkingMap && configId && thinkingMap[configId]
            ? thinkingMap[configId][(route.subtaskCli === "pi" ? model : explicit) || "__default__"]
            : "";
          if (thinking && (route.subtaskCli !== "pi" || getPiLoopThinkingOptions(model).includes(thinking))) {
            next[prefix + "ThinkingMode"] = thinking;
          }
        });
        return next;
      }

        if (!normalizedPayload) {
          return normalizedPayload;
        }
        const includeRoleModels = shouldIncludeCodexLoopRoleModels(targetCli, targetInteractiveMode, targetTab);
        const includeSubtaskRoute = includeRoleModels
          || targetInteractiveMode === "loop"

          || targetInteractiveMode === "loop_plus"
          || Boolean(targetTab && targetTab.loopTaskRole === "subtask");
        let nextPayload = normalizedPayload;
        if (!includeRoleModels) {
          const { loopMainModel, loopSubtaskModel, loopMainThinkingMode, loopSubtaskThinkingMode, ...payloadWithoutRoleModels } = normalizedPayload;
          nextPayload = payloadWithoutRoleModels;
        } else if (typeof getSelectedLoopRoleModelForCli === "function") {
          const loopMainModel = resolvePromptLoopRoleModel(normalizedPayload, targetCli, "main");
          const loopSubtaskModel = resolvePromptLoopRoleModel(normalizedPayload, targetCli, "subtask");
          const loopMainThinkingMode = normalizeThinkingModeSelection(normalizedPayload.loopMainThinkingMode)
            || getSelectedLoopRoleThinkingModeForCli(targetCli, "main");
          const loopSubtaskThinkingMode = normalizeThinkingModeSelection(normalizedPayload.loopSubtaskThinkingMode)
            || (typeof getLoopSubtaskRoute === "function" && getLoopSubtaskRoute() && getLoopSubtaskRoute().crossCli
              ? ""
              : getSelectedLoopRoleThinkingModeForCli(targetCli, "subtask"));
          nextPayload = {
            ...normalizedPayload,
            ...(loopMainModel ? { loopMainModel } : {}),
            ...(loopSubtaskModel ? { loopSubtaskModel } : {}),
            ...(loopMainThinkingMode ? { loopMainThinkingMode } : {}),
            ...(loopSubtaskThinkingMode ? { loopSubtaskThinkingMode } : {}),
          };
        }
        if (!includeSubtaskRoute) {
          const { loopSubtaskCli, loopSubtaskConfigId, loopSubtaskRouteBlocked, ...withoutRoute } = nextPayload;
          return withoutRoute;
        }
        if (normalizedPayload.loopSubtaskCli || normalizedPayload.loopSubtaskConfigId) {
          return finishLoopPlusPromptPayload({
            ...nextPayload,
            ...(normalizedPayload.loopSubtaskCli ? { loopSubtaskCli: normalizedPayload.loopSubtaskCli } : {}),
            ...(normalizedPayload.loopSubtaskConfigId ? { loopSubtaskConfigId: normalizedPayload.loopSubtaskConfigId } : {}),
            ...(normalizedPayload.loopSubtaskModel ? { loopSubtaskModel: normalizedPayload.loopSubtaskModel } : {}),
            ...(normalizedPayload.loopSubtaskThinkingMode ? { loopSubtaskThinkingMode: normalizedPayload.loopSubtaskThinkingMode } : {}),
          }, targetInteractiveMode);
        }
        if (typeof getLoopSubtaskRoute !== "function") {
          return finishLoopPlusPromptPayload(nextPayload, targetInteractiveMode);
        }
        const route = getLoopSubtaskRoute();
        if (!route || !route.crossCli) {
          if (targetCli === "claude" && typeof readLoopSubtaskThinkingSelection === "function") {
            const thinking = readLoopSubtaskThinkingSelection({ subtaskCli: "claude", crossCli: false });
            return finishLoopPlusPromptPayload(thinking ? { ...nextPayload, loopSubtaskThinkingMode: thinking } : nextPayload, targetInteractiveMode);
          }
          if ((targetCli === "grok" || targetCli === "opencode" || targetCli === "kimi-code" || targetCli === "zcode") && typeof readLoopSubtaskModelSelection === "function") {
            const model = readLoopSubtaskModelSelection({ subtaskCli: targetCli, crossCli: false });
            const thinking = (targetCli === "grok" || targetCli === "kimi-code" || targetCli === "zcode") && typeof readLoopSubtaskThinkingSelection === "function"
              ? readLoopSubtaskThinkingSelection({ subtaskCli: targetCli, crossCli: false })
              : "";
            return finishLoopPlusPromptPayload({
              ...nextPayload,
              ...(model ? { loopSubtaskModel: model } : {}),
              ...(thinking ? { loopSubtaskThinkingMode: thinking } : {}),
            }, targetInteractiveMode);
          }
          return finishLoopPlusPromptPayload(nextPayload, targetInteractiveMode);
        }
        if ((route.unavailableReason && !route.configPending) || (!route.subtaskConfigId && !route.configPending)) {
          return finishLoopPlusPromptPayload({
            ...nextPayload,
            loopSubtaskRouteBlocked: route.unavailableReason || (typeof t === "function" ? t("loopSubtaskRouteMissingConfig") : "目标 CLI 没有可用配置，不能派发子任务。"),
          }, targetInteractiveMode);
        }
        const model = typeof readLoopSubtaskModelSelection === "function" ? readLoopSubtaskModelSelection(route) : "";
        const thinking = route.subtaskCli !== "opencode" && typeof readLoopSubtaskThinkingSelection === "function"
          ? readLoopSubtaskThinkingSelection(route)
          : "";
        const routed = {
          ...nextPayload,
          loopSubtaskCli: route.subtaskCli,
          ...(route.subtaskConfigId ? { loopSubtaskConfigId: route.subtaskConfigId } : {}),
        };
        if (model) {
          routed.loopSubtaskModel = model;
        } else {
          delete routed.loopSubtaskModel;
        }
        if (thinking) {
          routed.loopSubtaskThinkingMode = thinking;
        } else {
          delete routed.loopSubtaskThinkingMode;
        }
        const withFrontend = typeof attachLoopPlusFrontendRoute === "function"
          ? attachLoopPlusFrontendRoute(routed, targetInteractiveMode)
          : routed;
        return finishLoopPlusPromptPayload(withFrontend, targetInteractiveMode);
      }

      function attachLoopPlusFrontendRoute(payload, targetInteractiveMode) {
        if (!payload || targetInteractiveMode !== "loop_plus" || typeof getLoopFrontendRoute !== "function") {
          return payload;
        }
        const route = getLoopFrontendRoute();
        if (!route) {
          return payload;
        }
        if ((route.unavailableReason && !route.configPending) || (route.crossCli && !route.subtaskConfigId && !route.configPending)) {
          return {
            ...payload,
            loopSubtaskRouteBlocked: route.unavailableReason || (typeof t === "function" ? t("loopSubtaskRouteMissingConfig") : "目标 CLI 没有可用配置，不能派发子任务。"),
          };
        }
        const model = typeof readLoopSubtaskModelSelection === "function" ? readLoopSubtaskModelSelection(route) : "";
        const thinking = route.subtaskCli !== "opencode" && typeof readLoopSubtaskThinkingSelection === "function"
          ? readLoopSubtaskThinkingSelection(route)
          : "";
        const next = { ...payload };
        if (route.crossCli) {
          next.loopSubtaskFrontendCli = route.subtaskCli;
          if (route.subtaskConfigId) {
            next.loopSubtaskFrontendConfigId = route.subtaskConfigId;
          }
        } else if (model) {
          next.loopSubtaskFrontendModel = model;
        }
        if (route.crossCli && model) {
          next.loopSubtaskFrontendModel = model;
        }
        if (thinking) {
          next.loopSubtaskFrontendThinkingMode = thinking;
        }
        return next;
      }

      function snapshotPromptPayloadForQueue(payload) {
        const normalizedPayload = normalizePromptPayloadWithModelFields(payload);
        if (!normalizedPayload) {
          return null;
        }
        const interactiveMode = normalizedPayload.interactiveMode
          ? normalizeInteractiveMode(normalizedPayload.interactiveMode)
          : normalizeInteractiveMode(state.interactiveMode);
        const capturedPayload = {
          ...normalizedPayload,
          interactiveMode,
        };
        if (normalizedPayload.interactiveMode) {
          return capturedPayload;
        }
        return applyCodexLoopRoleModelsToPromptPayload(
          capturedPayload,
          state.currentCli,
          interactiveMode,
          getConversationTabSummary(getActiveConversationTabId())
        );
      }

      function isConfigApplyPendingForCli(cli) {
        return Boolean(
          state.pendingConfigApply
          && state.pendingConfigApply.cli === cli
          && state.pendingConfigApply.configId
        );
      }

      function dispatchPrompt(payload, options = {}) {
        const basePayload = normalizePromptPayloadWithModelFields(payload);
        if (!basePayload) {
          return false;
        }
        const prompt = basePayload.prompt;
        const targetTabId = typeof options.tabId === "string" && options.tabId
          ? options.tabId
          : getActiveConversationTabId();
        const activeTabId = getActiveConversationTabId();
        const targetTab = getConversationTabSummary(targetTabId);
        if (targetTab?.loopReview === true) return false;
        const targetCli = targetTab && targetTab.cli ? targetTab.cli : state.currentCli;
        const isBackgroundDispatch = Boolean(targetTabId && activeTabId && targetTabId !== activeTabId);
        const targetInteractiveMode = resolveDispatchInteractiveMode(
          basePayload.interactiveMode,
          targetTab,
          isBackgroundDispatch,
        );
        const normalizedPayload = applyCodexLoopRoleModelsToPromptPayload(
          basePayload,
          targetCli,
          targetInteractiveMode,
          targetTab
        );
        if (normalizedPayload && normalizedPayload.loopSubtaskRouteBlocked) {
          if (typeof elements !== "undefined" && elements && elements.loopSubtaskRouteIssue) {
            elements.loopSubtaskRouteIssue.textContent = normalizedPayload.loopSubtaskRouteBlocked;
            elements.loopSubtaskRouteIssue.style.display = "inline";
          }
          appendMessage({
            id: createMessageId(),
            role: "system",
            content: normalizedPayload.loopSubtaskRouteBlocked,
            createdAt: Date.now(),
          });
          return false;
        }
        const targetRuntimeState = getConversationRuntimeState(targetTabId, { create: false });
        if (options.pauseBeforeSend && targetRuntimeState && targetRuntimeState.promptSubmission) {
          return false;
        }
        if (targetRuntimeState?.promptSubmission?.accepted !== true
          && targetRuntimeState?.promptSubmission?.prompt === prompt) {
          return false;
        }
        const shouldSuppressFlush = isTabRunning(targetTabId);
        if (isConfigApplyPendingForCli(targetCli)) {
          showToast(t("toastConfigApplyPending"));
          return false;
        }
        const hasConfig = isBackgroundDispatch ? true : state.selectedConfigId || state.configState.activeConfigId;
        if (!hasConfig) {
          appendMessage({
            id: createMessageId(),
            role: "system",
            content: t("toastNoActiveConfig"),
            createdAt: Date.now(),
          });
          return false;
        }
        if (shouldSuppressFlush && targetRuntimeState) {
          targetRuntimeState.suppressQueueFlushOnce = true;
        }
        resetTaskListForRunStart(targetTabId);
        const targetModel = targetCli && cliSupportsModelSelection(targetCli) && state.selectedModelsByCli
          ? state.selectedModelsByCli[targetCli] || ""
          : "";
        const sendPromptMessage = {
          type: "sendPrompt",
          ...(options.pauseBeforeSend ? { pauseBeforeSend: true } : {}),
          prompt,
          interactiveMode: targetInteractiveMode,
          contextOptions: normalizedPayload.contextOptions,
          tabId: targetTabId || undefined,
          cli: targetCli,
          model: normalizedPayload.loopMainModel || targetModel || undefined,
          preserveActiveTab: Boolean(options.preserveActiveTab && isBackgroundDispatch),
          ...(targetCli === "codex" && normalizeThinkingModeSelection(state.thinkingMode)
            ? { thinkingModeOverride: normalizeThinkingModeSelection(state.thinkingMode) }
            : {}),
        };
        if (normalizedPayload.loopMainModel) {
          sendPromptMessage.loopMainModel = normalizedPayload.loopMainModel;
        }
        if (normalizedPayload.loopSubtaskModel) {
          sendPromptMessage.loopSubtaskModel = normalizedPayload.loopSubtaskModel;
        }
        if (normalizedPayload.loopMainThinkingMode) {
          sendPromptMessage.loopMainThinkingMode = normalizedPayload.loopMainThinkingMode;
        }
        if (normalizedPayload.loopSubtaskThinkingMode) {
          sendPromptMessage.loopSubtaskThinkingMode = normalizedPayload.loopSubtaskThinkingMode;
        }
        if (normalizedPayload.loopSubtaskCli) {
          sendPromptMessage.loopSubtaskCli = normalizedPayload.loopSubtaskCli;
        }
        if (normalizedPayload.loopSubtaskConfigId) {
          sendPromptMessage.loopSubtaskConfigId = normalizedPayload.loopSubtaskConfigId;
        }
        if (normalizedPayload.loopSubtaskFrontendCli) {
          sendPromptMessage.loopSubtaskFrontendCli = normalizedPayload.loopSubtaskFrontendCli;
        }
        if (normalizedPayload.loopSubtaskFrontendConfigId) {
          sendPromptMessage.loopSubtaskFrontendConfigId = normalizedPayload.loopSubtaskFrontendConfigId;
        }
        if (normalizedPayload.loopSubtaskFrontendModel) {
          sendPromptMessage.loopSubtaskFrontendModel = normalizedPayload.loopSubtaskFrontendModel;
        }
        if (normalizedPayload.loopSubtaskFrontendThinkingMode) {
          sendPromptMessage.loopSubtaskFrontendThinkingMode = normalizedPayload.loopSubtaskFrontendThinkingMode;
        }
        if (normalizedPayload.loopSubtaskMode) {
          sendPromptMessage.loopSubtaskMode = normalizedPayload.loopSubtaskMode;
        }
        if (normalizedPayload.loopSubtaskFullstackCli) {
          sendPromptMessage.loopSubtaskFullstackCli = normalizedPayload.loopSubtaskFullstackCli;
        }
        if (normalizedPayload.loopSubtaskFullstackConfigId) {
          sendPromptMessage.loopSubtaskFullstackConfigId = normalizedPayload.loopSubtaskFullstackConfigId;
        }
        if (normalizedPayload.loopSubtaskFullstackModel) {
          sendPromptMessage.loopSubtaskFullstackModel = normalizedPayload.loopSubtaskFullstackModel;
        }
        if (normalizedPayload.loopSubtaskFullstackThinkingMode) {
          sendPromptMessage.loopSubtaskFullstackThinkingMode = normalizedPayload.loopSubtaskFullstackThinkingMode;
        }
        if (normalizedPayload.skipPromptHistory === true) {
          sendPromptMessage.skipPromptHistory = true;
        }
        if (normalizedPayload.loopPlusAcceptancePlan) {
          sendPromptMessage.loopPlusAcceptancePlan = normalizedPayload.loopPlusAcceptancePlan;
        }
        {
          const runtimeState = getConversationRuntimeState(targetTabId);
          const requestId = createMessageId();
          runtimeState.promptSubmission = {
            requestId, prompt, interactiveMode: targetInteractiveMode,
            started: false, pausing: options.pauseBeforeSend === true,
            draft: options.pauseBeforeSend ? options.draft : null,
          };
          sendPromptMessage.requestId = requestId;
          if (isRuntimeStateForActiveTab(targetTabId)) {
            syncPromptSubmissionWait();
            stickChatToBottom("auto");
          }
        }
        try {
          vscode.postMessage(sendPromptMessage);
        } catch (error) {
          settlePromptSubmission(targetTabId, sendPromptMessage.requestId);
          throw error;
        }
        return true;
      }

      function resolveDispatchInteractiveMode(explicitInteractiveMode, targetTab, isBackgroundDispatch) {
        if (explicitInteractiveMode) {
          return explicitInteractiveMode;
        }
        if (!isBackgroundDispatch) {
          return state.interactiveMode;
        }
        const autoMode = typeof resolveAutoInteractiveModeForTab === "function"
          ? resolveAutoInteractiveModeForTab(targetTab)
          : "";
        return isBackgroundDispatch ? undefined : state.interactiveMode;
      }

      function syncRunConflictOverlay() {
        if (!elements.runConflictOverlay) {
          return;
        }
        const runtimeState = getActiveConversationRuntimeState({ create: false });
        const payload = runtimeState ? normalizePromptPayload(runtimeState.pendingRunPrompt) : null;
        const visible = Boolean(runtimeState && runtimeState.overlays.runConflict && payload);
        if (elements.runConflictPrompt) {
          elements.runConflictPrompt.textContent = visible && payload ? payload.prompt : "";
        }
        if (elements.queuePrompt) {
          const appending = Boolean(runtimeState && runtimeState.promptAppendRequest);
          elements.queuePrompt.disabled = appending || !canQueuePrompt(runtimeState && runtimeState.pendingRunPrompt);
          elements.queuePrompt.title = appending ? t("runConflictAppending")
            : elements.queuePrompt.disabled ? t("toastLoopQueueUnsupported") : "";
        }
        if (elements.appendPrompt) {
          const tab = getConversationTabSummary(getActiveConversationTabId());
          const supported = Boolean(tab && (tab.cli === "codex" || tab.cli === "pi") && !tab.loopReview && canQueuePrompt(payload));
          const pending = Boolean(runtimeState && runtimeState.promptAppendRequest);
          elements.appendPrompt.hidden = !supported;
          elements.appendPrompt.disabled = pending || !canAppendPrompt(payload);
          elements.appendPrompt.textContent = t(pending ? "runConflictAppending" : "runConflictAppendButton");
          elements.appendPrompt.title = elements.appendPrompt.disabled && !pending ? t("toastPromptAppendUnsupported") : "";
          if (elements.runConflictAppendDesc) elements.runConflictAppendDesc.hidden = !supported;
          if (elements.pauseAndSend) elements.pauseAndSend.disabled = pending;
        }
        elements.runConflictOverlay.classList.toggle("visible", visible);
      }

      function openRunConflictOverlay(payload, draft) {
        const normalizedPayload = snapshotPromptPayloadForQueue(payload);
        if (!normalizedPayload) {
          return;
        }
        if (!elements.runConflictOverlay) {
          const sent = dispatchPrompt(normalizedPayload);
          if (sent) {
            clearSubmittedPromptDraft(draft);
          }
          return;
        }
        const runtimeState = getActiveConversationRuntimeState();
        if (!runtimeState) {
          return;
        }
        runtimeState.pendingRunPrompt = normalizedPayload;
        runtimeState.pendingRunDraft = draft;
        runtimeState.overlays.runConflict = true;
        syncRunConflictOverlay();
      }

      function closeRunConflictOverlay(options = {}) {
        const runtimeState = getActiveConversationRuntimeState({ create: false });
        if (runtimeState) {
          runtimeState.overlays.runConflict = false;
          if (options.clearPending !== false) {
            runtimeState.pendingRunPrompt = null;
            runtimeState.pendingRunDraft = null;
          }
        }
        syncRunConflictOverlay();
      }

      function isRunArtifactsVisibleForActiveTab() {
        return true;
      }

      function getRunPromptHistory(tabId) {
        const runtimeState = getConversationRuntimeState(tabId, { create: false });
        if (!runtimeState) {
          return [];
        }
        const prompts = ensureRuntimeStateMessages(runtimeState)
          .map((message, index) => ({ message, index }))
          .filter(({ message }) => {
            const content = String(message && message.content || "").trim();
            return message && message.role === "user" && content && !isHiddenLoopPlusProtocolPrompt(content);
          })
          .map(({ message, index }) => ({
            content: String(message.content || "").trim(),
            createdAt: Number.isFinite(message.createdAt) ? message.createdAt : 0,
            executionModel: message.executionModel,
            index,
          }))
          .sort((left, right) => right.createdAt - left.createdAt || right.index - left.index);
        const currentPrompt = String(runtimeState.currentRunPrompt || "").trim();
        if (
          currentPrompt
          && !isHiddenLoopPlusProtocolPrompt(currentPrompt)
          && (!prompts[0] || prompts[0].content !== currentPrompt)
        ) {
          prompts.unshift({ content: currentPrompt, createdAt: 0, index: Number.MAX_SAFE_INTEGER });
        }
        return prompts;
      }

      function renderRunPromptHistory(tabId) {
        if (!elements.runPromptContent) {
          return;
        }
        const prompts = getRunPromptHistory(tabId);
        elements.runPromptContent.replaceChildren();
        if (prompts.length === 0) {
          const empty = document.createElement("div");
          empty.className = "run-prompt-empty";
          empty.textContent = t("runPromptEmpty");
          elements.runPromptContent.appendChild(empty);
          return;
        }
        prompts.forEach((prompt, index) => {
          const item = document.createElement("article");
          item.className = "run-prompt-item";

          const meta = document.createElement("div");
          meta.className = "run-prompt-item-meta";
          if (prompt.createdAt > 0) {
            const time = document.createElement("time");
            const date = new Date(prompt.createdAt);
            time.dateTime = date.toISOString();
            time.textContent = date.toLocaleString();
            meta.appendChild(time);
          }
          if (index === 0) {
            const latest = document.createElement("span");
            latest.className = "run-prompt-latest-badge";
            latest.textContent = t("runPromptLatestLabel");
            meta.appendChild(latest);
          }

          const content = document.createElement("div");
          content.className = "run-prompt-item-content";
          const modelName = typeof prompt.executionModel === "string" && prompt.executionModel.trim()
            ? prompt.executionModel.trim()
            : prompt.executionModel === null ? t("runPromptDefaultModel") : t("runPromptUnknownModel");
          content.textContent = "[" + modelName + "] " + prompt.content;
          item.appendChild(meta);
          item.appendChild(content);
          elements.runPromptContent.appendChild(item);
        });
      }

      function updateRunPromptButton() {
        if (!elements.runPromptButton) {
          return;
        }
        const hasPrompt = getRunPromptHistory(getActiveConversationTabId()).length > 0;
        elements.runPromptButton.style.display = hasPrompt && isRunArtifactsVisibleForActiveTab() ? "inline-flex" : "none";
        updateRunWait();
      }

      function syncRunPromptOverlay() {
        if (!elements.runPromptOverlay || !elements.runPromptContent) {
          return;
        }
        const runtimeState = getActiveConversationRuntimeState({ create: false });
        const hasPrompt = getRunPromptHistory(getActiveConversationTabId()).length > 0;
        const visible = Boolean(runtimeState && runtimeState.overlays.runPrompt && hasPrompt && isRunArtifactsVisibleForActiveTab());
        if (visible) {
          renderRunPromptHistory(getActiveConversationTabId());
        } else {
          elements.runPromptContent.replaceChildren();
          if (runtimeState) {
            runtimeState.overlays.runPrompt = false;
          }
        }
        elements.runPromptOverlay.classList.toggle("visible", visible);
      }

      function openRunPromptOverlay() {
        const runtimeState = getActiveConversationRuntimeState({ create: false });
        if (!runtimeState) {
          return;
        }
        const hasPrompt = getRunPromptHistory(getActiveConversationTabId()).length > 0;
        if (!hasPrompt || !isRunArtifactsVisibleForActiveTab()) {
          return;
        }
        runtimeState.overlays.runPrompt = true;
        syncRunPromptOverlay();
      }

      function closeRunPromptOverlay() {
        const runtimeState = getActiveConversationRuntimeState({ create: false });
        if (runtimeState) {
          runtimeState.overlays.runPrompt = false;
        }
        syncRunPromptOverlay();
      }

`;
