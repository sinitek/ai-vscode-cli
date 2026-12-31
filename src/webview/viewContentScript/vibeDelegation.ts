export const VIEW_CONTENT_SCRIPT_VIBE_DELEGATION = `
      const vibeManage = document.getElementById("vibeDelegationManage");
      const vibeUnanchored = document.getElementById("vibeDelegationUnanchored");
      const vibeRoundsByTab = new Map();
      const vibeMountedCards = new Map();
      const vibeTaskStatusLabels = {
        queued: "排队中",
        running: "运行中",
        waiting_user: "等待用户",
        stopping: "停止中",
        completed: "已完成",
        failed: "失败",
        cancelled: "已停止",
        unknown: "状态未知",
      };
      let vibeTrackerTabId = null;

      function vibeElement(tag, className, text) {
        const element = document.createElement(tag);
        if (className) element.className = className;
        if (text) element.textContent = text;
        return element;
      }

      function getVibeParentTab() {
        const tab = getConversationTabSummary(getActiveConversationTabId());
        if (!tab || normalizeInteractiveMode(state.interactiveMode) !== "coding"
          || tab.loopReview || tab.vibeDelegationChild || getLoopMetaForTabSummary(tab)?.taskRole === "subtask"
          || isCreatingConversationTab(tab.id)) return null;
        return tab;
      }

      function formatVibeGrant(grant) {
        const targets = grant.targets === "auto" ? "由 Vibe 选择" : grant.targets.map(formatCliDisplayName).join("、");
        return targets + " · " + (grant.permission === "read" ? "只读" : "允许修改")
          + " · 最多 " + grant.maxCalls + " 次 · 仅本轮";
      }

      function makeVibeDetails(key, label, content, openKeys) {
        const details = vibeElement("details", "vibe-delegation-details");
        details.dataset.vibeDetail = key;
        details.open = openKeys.has(key);
        details.append(vibeElement("summary", "", label), vibeElement("pre", "", content));
        return details;
      }

      function appendVibeError(parent, error, prefix = "") {
        if (!error?.message) return;
        const message = error.code ? error.message + "（" + error.code + "）" : error.message;
        const line = vibeElement("p", "vibe-delegation-error", prefix + message);
        line.setAttribute("role", "status");
        parent.append(line);
      }

      function isVibeTaskStoppable(task) {
        return task.status === "queued" || task.status === "running" || task.status === "waiting_user";
      }

      function createVibeAction(label, action, disabled = false, primary = false) {
        const button = vibeElement("button", primary ? "action-button" : "secondary", label);
        button.type = "button";
        button.disabled = disabled;
        button.addEventListener("click", action);
        return button;
      }

      function postVibeRoundAction(entry, type, fields = {}) {
        const round = entry.data;
        if (getVibeParentTab()?.id !== round.tabId || entry.pending
          || vibeRoundsByTab.get(round.tabId)?.get(round.turnId) !== entry) return;
        if (type !== "vibeDelegationOpenTask") {
          entry.pending = true;
          syncVibeCards();
        }
        vscode.postMessage({ type, tabId: round.tabId, turnId: round.turnId, ...fields });
      }

      function getBoundVibeChildTab(task) {
        const tab = getConversationTabSummary(task.childTabId);
        return tab?.cli === task.cli && (!task.sessionId || tab.sessionId === task.sessionId) ? tab : null;
      }

      function canControlVibeTask(round, task, action) {
        if (task.tabClosed || round.recovery || task.status === "unknown" || task.status === "stopping") return false;
        if (action === "close") {
          return task.availableControls?.includes("close") === true
            && getBoundVibeChildTab(task)?.vibeDelegationChild === true;
        }
        if (action === "reprompt") return task.availableControls?.includes("reprompt") === true && !round.revoked;
        return isVibeTaskStoppable(task) && (task.availableControls
          ? task.availableControls.includes("stop") : true);
      }

      function refreshVibeTaskControls(entry) {
        entry.controlRevision++;
        if (entry.data.tabId === getActiveConversationTabId()) syncVibeCards();
      }

      function postVibeTaskControl(entry, task, action) {
        const { tabId, turnId } = entry.data;
        const control = entry.controls.get(task.taskId);
        if (getVibeParentTab()?.id !== tabId || vibeRoundsByTab.get(tabId)?.get(turnId) !== entry
          || entry.pending || control?.pending || !canControlVibeTask(entry.data, task, action)) return;
        const prompt = control.draft.trim();
        if (action === "reprompt" && !prompt) return;
        const requestId = createMessageId();
        control.pending = { requestId, action };
        control.error = undefined;
        refreshVibeTaskControls(entry);
        vscode.postMessage({
          type: "vibeDelegationControl", tabId, turnId, taskId: task.taskId, requestId, action,
          ...(action === "reprompt" ? { prompt } : {}),
        });
      }

      function applyVibeTaskControlResult(data) {
        const entry = vibeRoundsByTab.get(data.tabId)?.get(data.turnId);
        const control = entry?.controls.get(data.taskId);
        if (!control?.pending || control.pending.requestId !== data.requestId || control.pending.action !== data.action) return;
        control.pending = undefined;
        const rejected = data.result?.ok === false ? {
          code: data.result.code,
          message: data.error?.message || ({
            TASK_NOT_FOUND: "宿主找不到这项子任务。",
            CONTROL_UNAVAILABLE: "子任务的当前状态不允许此操作。",
            INVALID_CONTROL: "补充内容或操作状态无效，请检查后重试。",
          }[data.result.code] || "宿主没有接受此项子任务操作。"),
        } : undefined;
        control.error = rejected || data.error;
        const accepted = !control.error && (data.result?.ok === true || !data.result);
        if (accepted && data.action === "reprompt") {
          control.draft = "";
          control.expanded = false;
        }
        if (accepted && data.action === "close") control.closed = true;
        refreshVibeTaskControls(entry);
      }

      function createVibeReprompt(entry, task, control, disabled) {
        const details = vibeElement("details", "vibe-delegation-details");
        details.open = control.expanded;
        details.addEventListener("toggle", () => { control.expanded = details.open; });
        const input = vibeElement("textarea", "vibe-delegation-reprompt");
        input.rows = 2;
        input.value = control.draft;
        input.disabled = disabled;
        input.dataset.vibeReprompt = task.taskId;
        input.setAttribute("aria-label", formatCliDisplayName(task.cli) + " 补充提示词");
        const actions = vibeElement("div", "vibe-delegation-actions");
        const send = createVibeAction("发送补充", () =>
          postVibeTaskControl(entry, task, "reprompt"), disabled || !control.draft.trim(), true);
        input.addEventListener("input", () => {
          control.draft = input.value;
          send.disabled = disabled || !input.value.trim();
        });
        actions.append(send);
        details.append(vibeElement("summary", "", "补充提示词"), input, actions);
        return details;
      }

      function createVibeTask(entry, task, openKeys, proposed = false) {
        const row = vibeElement("li", "vibe-delegation-task");
        const header = vibeElement("div", "vibe-delegation-heading");
        const refusedBeforeSend = !proposed && task.status === "failed"
          && task.error?.code === "PERMISSION_UNAVAILABLE" && !Number.isFinite(task.startedAt);
        const status = proposed ? "待委派" : refusedBeforeSend ? "发送前被拒绝"
          : vibeTaskStatusLabels[task.status] || "状态未知";
        header.append(vibeElement("strong", "", formatCliDisplayName(task.cli)),
          vibeElement("span", "vibe-delegation-status", status));
        row.append(header);
        const effective = task.effective || {};
        const describe = (value, fallback) => value === null ? fallback : (value || (task.finishedAt ? "未报告" : "待确认"));
        const model = proposed ? (task.model || "沿用当前模型")
          : describe(effective.model, "跟随配置");
        const thinking = proposed ? (task.thinkingMode || "沿用当前力度")
          : describe(effective.thinkingMode, "跟随配置");
        let parameters = (proposed ? "拟用" : "实际") + "模型 " + model + " · 思考力度 " + thinking;
        if (!proposed && Number.isFinite(task.startedAt) && Number.isFinite(task.finishedAt)) {
          parameters += " · 耗时 " + formatElapsedTime(Math.max(0, task.finishedAt - task.startedAt));
        }
        if (!refusedBeforeSend) row.append(vibeElement("p", "vibe-delegation-note", parameters));
        if (task.status === "waiting_user" && Array.isArray(task.unresolved) && task.unresolved.length) {
          row.append(vibeElement("p", "vibe-delegation-note", "需要用户输入：" + task.unresolved.join("；")));
        }
        const key = (proposed ? "proposal-" : "task-") + (proposed ? task.callId : task.taskId);
        if (proposed) row.dataset.vibeCallId = task.callId;
        if (proposed && entry.data.proposal?.grant.permission === "write") {
          const rootInput = vibeElement("textarea", "vibe-delegation-write-scope");
          rootInput.dataset.vibeWriteScope = task.callId;
          rootInput.rows = 2;
          rootInput.placeholder = "本项可写子目录，相对当前工作区，每行一个目录";
          rootInput.setAttribute("aria-label", formatCliDisplayName(task.cli) + " 本项可写子目录");
          row.append(rootInput);
        }
        row.append(makeVibeDetails(key + "-prompt", "查看提示词", task.prompt, openKeys));
        if (task.summary || task.evidence?.length || task.changes?.length || task.unresolved?.length) {
          const lines = task.summary ? [task.summary] : [];
          for (const [title, entries] of [["证据", task.evidence], ["变更", task.changes], ["待解决", task.unresolved]]) {
            if (entries?.length) lines.push(title + "\\n" + entries.map(text => "• " + text).join("\\n"));
          }
          row.append(makeVibeDetails(key + "-result", "查看结果与证据", lines.join("\\n\\n"), openKeys));
        }
        appendVibeError(row, task.error);
        if (!proposed && !refusedBeforeSend && task.status !== "unknown") {
          row.dataset.vibeTaskId = task.taskId;
          if (!entry.controls.has(task.taskId)) entry.controls.set(task.taskId, { draft: "", expanded: false });
          const control = entry.controls.get(task.taskId);
          const actions = vibeElement("div", "vibe-delegation-actions");
          const actionDisabled = entry.pending || Boolean(control.pending);
          if (!task.tabClosed && !control.closed && (task.childTabId ? getBoundVibeChildTab(task) : task.sessionId)) {
            actions.append(createVibeAction("打开子会话", () =>
              postVibeRoundAction(entry, "vibeDelegationOpenTask", { taskId: task.taskId }), actionDisabled));
          }
          if (canControlVibeTask(entry.data, task, "stop")) {
            actions.append(createVibeAction("停止此项", () => postVibeTaskControl(entry, task, "stop"), actionDisabled));
          }
          if (!control.closed && canControlVibeTask(entry.data, task, "close")) {
            actions.append(createVibeAction("关闭子会话", () => postVibeTaskControl(entry, task, "close"), actionDisabled));
          }
          if (actions.children.length) row.append(actions);
          if (canControlVibeTask(entry.data, task, "reprompt")) {
            row.append(createVibeReprompt(entry, task, control, actionDisabled));
          }
          if (control.pending) {
            const pending = vibeElement("p", "vibe-delegation-note", "正在处理子任务操作…");
            pending.setAttribute("role", "status");
            row.append(pending);
          }
          appendVibeError(row, control.error);
        }
        return row;
      }

      function createVibeRejectedCall(call) {
        const row = vibeElement("li", "vibe-delegation-task");
        row.dataset.vibeRejectedCall = call.callId;
        const header = vibeElement("div", "vibe-delegation-heading");
        header.append(vibeElement("strong", "", formatCliDisplayName(call.cli)),
          vibeElement("span", "vibe-delegation-status", "登记前被拒绝"));
        row.append(header);
        appendVibeError(row, call.error);
        return row;
      }

      function renderVibeRound(card, entry) {
        const round = entry.data;
        const proposal = round.revoked ? null : round.proposal;
        const grant = proposal?.grant || round.grant;
        const rejectedCalls = round.rejectedCalls || [];
        const openKeys = new Set(Array.from(card.querySelectorAll("details[open]"), (node) => node.dataset.vibeDetail));
        const focused = card.contains(document.activeElement) && document.activeElement;
        const focusedTask = focused?.dataset?.vibeReprompt;
        const heading = vibeElement("div", "vibe-delegation-heading");
        const title = proposal ? "本轮待确认委派" : "Vibe 委派";
        heading.append(vibeElement("strong", "", title));
        const actions = vibeElement("div", "vibe-delegation-actions");
        if (proposal) {
          actions.append(
            createVibeAction("本轮委派", () => {
              const writeScopes = {};
              const scopeInputs = Array.from(card.querySelectorAll("[data-vibe-write-scope]"));
              for (const input of scopeInputs) {
                const roots = input.value.split(/\\r?\\n/).map((root) => root.trim()).filter(Boolean);
                if (roots.length) writeScopes[input.dataset.vibeWriteScope] = roots;
              }
              if (proposal.grant.permission === "write"
                && (scopeInputs.length !== proposal.tasks.length || Object.keys(writeScopes).length !== proposal.tasks.length)) return;
              postVibeRoundAction(entry, "vibeDelegationGrant", {
                proposalId: proposal.id,
                ...(proposal.grant.permission === "write" ? { writeScopes } : {}),
              });
            }, entry.pending, true),
            createVibeAction("取消", () => postVibeRoundAction(entry, "vibeDelegationCancel"), entry.pending)
          );
        } else if (round.tasks.some(isVibeTaskStoppable)
          || (grant && !round.revoked && !round.tasks.length && !rejectedCalls.length && !round.error)) {
          actions.append(createVibeAction("全部停止", () => postVibeRoundAction(entry, "vibeDelegationCancel"), entry.pending));
        }
        if (actions.children.length) heading.append(actions);
        card.setAttribute("aria-label", title);
        card.replaceChildren(heading);
        if (round.recovery === "restarted") {
          card.append(vibeElement("p", "vibe-delegation-note",
            "扩展宿主已重启，本轮授权已失效。未完成任务的状态需要核对，不会自动重发。"));
        }
        if (grant) {
          card.append(vibeElement("p", "vibe-delegation-note", formatVibeGrant(grant)));
          if (grant.scope) card.append(makeVibeDetails("scope", "查看本轮授权范围", grant.scope, openKeys));
        }
        if (round.error?.code === "PERMISSION_UNAVAILABLE") {
          // A pre-queue refusal has no task row. Only a single-target grant identifies
          // the CLI independently of the host's error message.
          const targets = round.grant?.targets;
          const target = Array.isArray(targets) && targets.length === 1 ? formatCliDisplayName(targets[0]) + " · " : "";
          appendVibeError(card, round.error, target + "发送前被拒绝 · ");
        } else {
          appendVibeError(card, round.error);
        }
        const tasks = round.tasks.length ? round.tasks : proposal?.tasks || [];
        if (tasks.length || rejectedCalls.length) {
          const list = vibeElement("ul", "vibe-delegation-task-list");
          for (const task of tasks) list.append(createVibeTask(entry, task, openKeys, !round.tasks.length));
          for (const call of rejectedCalls) list.append(createVibeRejectedCall(call));
          card.append(list);
          if (focusedTask) {
            const input = Array.from(list.querySelectorAll("[data-vibe-reprompt]")).find(
              (candidate) => candidate.dataset.vibeReprompt === focusedTask && !candidate.disabled,
            );
            if (input) {
              input.focus({ preventScroll: true });
              input.setSelectionRange(focused.selectionStart, focused.selectionEnd, focused.selectionDirection);
            }
          }
        } else if (!round.error) {
          const note = round.recovery === "restarted" ? "本轮没有可恢复的子任务。"
            : round.revoked ? "本轮委派已取消。" : "等待分工，尚未启动子任务。";
          card.append(vibeElement("p", "vibe-delegation-note", note));
        }
      }

      function getVibeManagementCard() {
        return Array.from(vibeMountedCards.values()).reverse().find(({ card }) =>
          card.querySelector("[data-vibe-task-id] .vibe-delegation-actions, [data-vibe-reprompt]"))?.card;
      }

      // Keep authorization and controls bound to the user message. Only the
      // visual position follows the request, never later wait/control frames.
      function vibeRoundContainer(parent, userIndex) {
        let anchor = parent;
        for (let i = userIndex + 1; i < state.messages.length; i++) {
          const message = state.messages[i];
          if (message.role === "user" && message.content !== "Vibe 委派工具回传") break;
          if (message.role !== "assistant" || !vibeRequestParts(message)) continue;
          const wrapper = findRenderedMessageElement(message.id);
          if (wrapper?.querySelector('.bubble .vibe-request[data-vibe-request="run"]')) return wrapper;
          if (wrapper?.querySelector('.bubble .vibe-request[data-vibe-request="query"]')) anchor = wrapper;
        }
        return anchor;
      }

      function syncVibeCards() {
        if (!vibeUnanchored) return;
        const tab = getVibeParentTab();
        const rounds = vibeRoundsByTab.get(tab?.id);
        const mounted = new Set();
        for (const entry of rounds?.values() || []) {
          const round = entry.data;
          const hasRejections = Boolean(round.rejectedCalls?.length);
          if (!round.proposal && !round.grant && !round.tasks.length && !hasRejections && !round.error) continue;
          const userIndex = state.messages.findIndex(message => message.id === round.userMessageId && message.role === "user");
          const loaded = !round.userMessageId || userIndex >= 0;
          const parent = loaded && round.userMessageId && findRenderedMessageElement(round.userMessageId);
          const matchesSession = round.sessionId === undefined || round.sessionId === tab.sessionId;
          if (!parent && (hasRejections || !(loaded && matchesSession))) continue;
          const key = JSON.stringify([tab.id, round.turnId]);
          const existing = vibeMountedCards.get(key);
          const card = existing?.card || vibeElement("section", "vibe-delegation-card");
          card.tabIndex = -1;
          const bindings = JSON.stringify(round.tasks.map((task) => {
            const child = getBoundVibeChildTab(task);
            return child ? child.vibeDelegationChild === true : null;
          }));
          if (!existing || existing.entry !== entry || existing.pending !== entry.pending
            || existing.controlRevision !== entry.controlRevision || existing.bindings !== bindings) {
            renderVibeRound(card, entry);
            vibeMountedCards.set(key, { card, entry, pending: entry.pending, controlRevision: entry.controlRevision, bindings });
          }
          card.dataset.vibeUserMessageId = round.userMessageId || "";
          const container = parent ? vibeRoundContainer(parent, userIndex) : vibeUnanchored;
          if (card.parentElement !== container) container.append(card);
          mounted.add(key);
        }
        for (const [key, view] of vibeMountedCards) {
          if (!mounted.has(key)) {
            view.card.remove();
            vibeMountedCards.delete(key);
          }
        }
        vibeUnanchored.hidden = !vibeUnanchored.children.length;
        if (vibeManage) vibeManage.hidden = !getVibeManagementCard();
      }

      function applyVibeDelegationMessage(data) {
        if (!vibeUnanchored || !data) return false;
        if (data.type === "vibeDelegationControlResult") {
          applyVibeTaskControlResult(data);
          return true;
        }
        if (data.type !== "vibeDelegationState") return false;
        if (!data.turnId || !Array.isArray(data.tasks) || !getConversationTabSummary(data.tabId)) return true;
        let rounds = vibeRoundsByTab.get(data.tabId);
        if (!rounds) {
          rounds = new Map();
          vibeRoundsByTab.set(data.tabId, rounds);
        }
        const previous = rounds.get(data.turnId);
        if (previous?.data.userMessageId && data.userMessageId !== previous.data.userMessageId) return true;
        if (Number.isFinite(data.sequence) && Number.isFinite(previous?.data.sequence)) {
          if (data.sequence < previous.data.sequence) return true;
          if (data.sequence === previous.data.sequence && !previous.pending
            && data.userMessageId === previous.data.userMessageId && data.sessionId === previous.data.sessionId) return true;
        }
        rounds.set(data.turnId, { data, pending: false, controls: previous?.controls || new Map(), controlRevision: 0 });
        if (data.tabId === getActiveConversationTabId()) {
          const nearBottom = isChatNearBottom();
          syncVibeCards();
          if (nearBottom) stickChatToBottom("auto");
        }
        return true;
      }

      function syncVibeDelegation() {
        if (!vibeUnanchored) return;
        const tab = getVibeParentTab();
        if (tab?.id !== vibeTrackerTabId) {
          vibeTrackerTabId = tab?.id;
          if (tab) vscode.postMessage({ type: "vibeDelegationStatus", tabId: tab.id });
        }
        for (const tabId of vibeRoundsByTab.keys()) {
          if (!getConversationTabSummary(tabId)) vibeRoundsByTab.delete(tabId);
        }
        syncVibeCards();
      }

      vibeManage?.addEventListener("click", () => {
        const card = getVibeManagementCard();
        if (!card) return;
        card.scrollIntoView({ block: "nearest" });
        card.focus({ preventScroll: true });
      });
      if (vibeUnanchored) elements.interactiveModeSelect?.addEventListener("change", syncVibeDelegation);
`;
