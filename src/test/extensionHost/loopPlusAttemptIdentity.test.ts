import test = require("node:test");
import assert = require("node:assert/strict");
import * as matching from "../../extensionHost/loopPlusInvocationMatching";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const { selectLoopPlusContinuationDetail, selectLoopPlusInvocationAssistant, selectLoopPlusInvocationRun } = require("../../extensionHost/loopPlusRuntimeAdapter") as typeof import("../../extensionHost/loopPlusRuntimeAdapter");
const { normalizeTaskRunRecord } = require("../../promptRunState") as typeof import("../../promptRunState");
const { sanitizeMessages } = require("../../sessionStore") as typeof import("../../sessionStore");
const { resolveLoopSubtaskConversationContextFromMessages } = require("../../loopConversationPresentation") as typeof import("../../loopConversationPresentation");
import type { TaskRunRecord } from "../../promptRunState";
import type { ChatMessage } from "../../webview/types";

function run(id: string, loopAttemptId?: string, status: TaskRunRecord["status"] = "end"): TaskRunRecord {
  return {
    id,
    cli: "codex",
    sessionId: "session",
    prompt: "same prompt",
    startedAt: 100,
    endedAt: 300,
    durationMs: 200,
    status,
    taskRole: "subtask",
    loopTaskId: "task",
    loopRound: 2,
    loopSubtaskId: "child",
    ...(loopAttemptId ? { loopAttemptId } : {}),
  };
}

const boundary = { messageIds: new Set<string>(), runIds: new Set<string>(), startedAt: 90 };
const query = { taskId: "task", round: 2, role: "subtask" as const, subtaskId: "child", displayPrompt: "same prompt", attemptId: "attempt-b" };

function assistantFor(record: TaskRunRecord, patch: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: "assistant", role: "assistant", content: "result", createdAt: 250,
    taskRole: record.taskRole, loopTaskId: record.loopTaskId, loopRound: record.loopRound,
    loopSubtaskId: record.loopSubtaskId, loopAttemptId: record.loopAttemptId, ...patch,
  };
}

test("adapter selection exports preserve the pure strategy functions and signatures", () => {
  assert.equal(selectLoopPlusInvocationRun, matching.selectLoopPlusInvocationRun);
  assert.equal(selectLoopPlusInvocationAssistant, matching.selectLoopPlusInvocationAssistant);
  assert.equal(selectLoopPlusContinuationDetail, matching.selectLoopPlusContinuationDetail);
  const compatibleBoundary: import("../../extensionHost/loopPlusRuntimeAdapter").LoopPlusInvocationBoundary = boundary;
  const compatibleQuery: import("../../extensionHost/loopPlusRuntimeAdapter").LoopPlusInvocationQuery = query;
  assert.equal(selectLoopPlusInvocationRun([run("current", "attempt-b")], compatibleBoundary, compatibleQuery)?.id, "current");
});

test("run, assistant, user anchor and continuation share exact identity with legacy omission", () => {
  for (const role of ["main", "subtask"] as const) {
    for (const attemptId of [undefined, "attempt-b", ""]) {
      const currentQuery = { ...query, role, attemptId };
      const record = { ...run("current", attemptId), taskRole: role, loopAttemptId: attemptId, startedAt: 200 };
      const cases: Array<[string, Partial<TaskRunRecord>, boolean]> = [
        ["exact", {}, true],
        ["other task", { loopTaskId: "other" }, false],
        ["other round", { loopRound: 3 }, false],
        ["other role", { taskRole: role === "main" ? "subtask" : "main" }, false],
        ["missing role", { taskRole: undefined }, false],
        ["other child", { loopSubtaskId: "other" }, role === "main"],
        ["missing child", { loopSubtaskId: undefined }, role === "main"],
        ["other attempt", { loopAttemptId: "attempt-a" }, attemptId === undefined],
        ["missing attempt", { loopAttemptId: undefined }, attemptId === undefined],
      ];
      for (const [name, patch, accepts] of cases) {
        const label = `${role}/${String(attemptId)}/${name}`;
        const candidate = { ...record, ...patch };
        const assistant = assistantFor(candidate);
        assert.equal(selectLoopPlusInvocationRun([candidate], boundary, currentQuery), accepts ? candidate : null, label);
        assert.equal(selectLoopPlusInvocationAssistant([assistant], boundary, currentQuery, record), accepts ? "result" : null, label);
        assert.equal(selectLoopPlusContinuationDetail([assistantFor(record)], candidate, currentQuery), accepts ? "result" : null, label);
        // The anchor is deliberately after the assistant in array order and before run.startedAt.
        const anchor = { ...assistant, id: "anchor", role: "user" as const, content: currentQuery.displayPrompt, createdAt: 150 };
        assert.equal(selectLoopPlusInvocationAssistant([assistantFor(record), anchor], boundary, currentQuery, record), accepts ? null : "result", label);
      }
    }
  }
});

test("user anchors use boundary time while assistants use the later start, with inclusive end", () => {
  const record = { ...run("current", "attempt-b"), startedAt: 200 };
  for (const createdAt of [89, 90, 199, 200, 300, 301, NaN, Infinity, -Infinity, undefined]) {
    const anchor: ChatMessage = { ...assistantFor(record), id: "anchor", role: "user", content: query.displayPrompt, createdAt };
    const anchors = createdAt !== undefined && createdAt >= 90 && createdAt <= 300;
    assert.equal(selectLoopPlusInvocationAssistant([assistantFor(record), anchor], boundary, query, record), anchors ? null : "result", `anchor ${createdAt}`);
    const inside = createdAt !== undefined && createdAt >= 200 && createdAt <= 300;
    assert.equal(selectLoopPlusInvocationAssistant([assistantFor(record, { createdAt })], boundary, query, record), inside ? "result" : null, `assistant ${createdAt}`);
    assert.equal(selectLoopPlusContinuationDetail([assistantFor(record, { createdAt })], record, query), inside ? "result" : null, `continuation ${createdAt}`);
  }
  for (const createdAt of [199, 200, 300, 301]) {
    assert.equal(selectLoopPlusInvocationAssistant([assistantFor(record, { createdAt })], { ...boundary, startedAt: 250 }, query, record), createdAt === 300 ? "result" : null);
  }
  // Continuation creates a fresh boundary at run.startedAt, so earlier user prompts do not anchor it.
  const preloaded: ChatMessage = { ...assistantFor(record), id: "preloaded", role: "user", content: query.displayPrompt, createdAt: 150 };
  assert.equal(selectLoopPlusInvocationAssistant([assistantFor(record), preloaded], boundary, query, record), null);
  assert.equal(selectLoopPlusContinuationDetail([assistantFor(record), preloaded], record, query), "result");
});

test("run selection keeps reverse array order, prompt and prior-run filtering without requiring success", () => {
  const first = run("first", "attempt-b");
  const last = { ...run("last", "attempt-b"), startedAt: 90 };
  assert.equal(selectLoopPlusInvocationRun([first, last], boundary, query), last);
  assert.equal(selectLoopPlusInvocationRun([first, last], { ...boundary, runIds: new Set([last.id]) }, query), first);
  for (const patch of [{ startedAt: 89 }, { prompt: "other" }, { startedAt: NaN }, { endedAt: Infinity }, { startedAt: 301 }]) {
    assert.equal(selectLoopPlusInvocationRun([{ ...first, ...patch }], boundary, query), null);
  }
  const instant = { ...first, startedAt: 90, endedAt: 90 };
  assert.equal(selectLoopPlusInvocationRun([instant], boundary, query), instant);
  assert.equal(selectLoopPlusInvocationAssistant([assistantFor(instant, { createdAt: 90 })], boundary, query, instant), "result");
  for (const status of ["end", "error", "stopped"] as const) {
    const record = { ...first, status };
    assert.equal(selectLoopPlusInvocationRun([record], boundary, query), record);
    assert.equal(selectLoopPlusInvocationAssistant([assistantFor(record)], boundary, query, record), "result");
    assert.equal(selectLoopPlusContinuationDetail([assistantFor(record)], record, query), status === "end" ? "result" : null);
  }
  assert.equal(selectLoopPlusInvocationRun([], boundary, query), null);
  assert.equal(selectLoopPlusContinuationDetail([], null, query), null);
});

test("message selection preserves duplicate, prior id, role, empty content and reverse-order rules", () => {
  const record = run("current", "attempt-b");
  const fresh = assistantFor(record);
  const anchor: ChatMessage = { ...fresh, id: "anchor", role: "user", content: query.displayPrompt };
  assert.equal(selectLoopPlusInvocationAssistant([fresh, { ...fresh, id: "last", content: "last", createdAt: 200 }], boundary, query, record), "last");
  assert.equal(selectLoopPlusInvocationAssistant([fresh, { ...fresh, id: "last", kind: "thinking" }], boundary, query, record), "result");
  assert.equal(selectLoopPlusInvocationAssistant([fresh, { ...fresh, id: "last", subagentId: "agent" }], boundary, query, record), "result");
  assert.equal(selectLoopPlusInvocationAssistant([fresh, { ...fresh, role: "system" }], boundary, query, record), null, "duplicates anywhere exclude all occurrences");
  assert.equal(selectLoopPlusInvocationAssistant([fresh], { ...boundary, messageIds: new Set([fresh.id]) }, query, record), null);
  assert.equal(selectLoopPlusInvocationAssistant([fresh, anchor], { ...boundary, messageIds: new Set([anchor.id]) }, query, record), "result");
  assert.equal(selectLoopPlusInvocationAssistant([fresh, anchor, { ...anchor }], boundary, query, record), "result");
  assert.equal(selectLoopPlusInvocationAssistant([anchor, fresh, { ...anchor, id: "last-anchor" }], boundary, query, record), null);
  assert.equal(selectLoopPlusInvocationAssistant([fresh, { ...anchor, content: "other" }], boundary, query, record), "result");
  for (const content of ["", " \n "]) {
    assert.equal(selectLoopPlusInvocationAssistant([{ ...fresh, content }], boundary, query, record), null);
    const mainQuery = { ...query, role: "main" as const };
    const mainRun = { ...record, taskRole: "main" as const };
    const mainMessage = { ...fresh, content, taskRole: "main" as const };
    assert.equal(selectLoopPlusInvocationAssistant([mainMessage], boundary, mainQuery, mainRun), content);
    assert.equal(selectLoopPlusContinuationDetail([mainMessage], mainRun, mainQuery), content);
  }
});

test("overlapping Loop+ attempts are selected only by an explicitly supplied identity", () => {
  const first = run("run-a", "attempt-a");
  const second = run("run-b", "attempt-b");
  assert.equal(selectLoopPlusInvocationRun([first, second], boundary, query)?.id, "run-b");
  assert.equal(selectLoopPlusInvocationRun([first], boundary, query), null);
  assert.equal(selectLoopPlusInvocationRun([run("run-missing")], boundary, query), null);

  const assistant: ChatMessage = {
    id: "assistant-b",
    role: "assistant",
    content: "result B",
    createdAt: 200,
    taskRole: "subtask",
    loopTaskId: "task",
    loopRound: 2,
    loopSubtaskId: "child",
    loopAttemptId: "attempt-b",
  };
  assert.equal(selectLoopPlusInvocationAssistant([assistant], boundary, query, second), "result B");
  assert.equal(selectLoopPlusInvocationAssistant([{ ...assistant, loopAttemptId: "attempt-a" }], boundary, query, second), null);
  assert.equal(selectLoopPlusContinuationDetail([assistant], { ...second, status: "error" }, query), null);
});

test("run and message normalization preserve identity while legacy records remain readable", () => {
  const deps = {
    isCliName: (value: string): value is "codex" => value === "codex",
    isLoopTaskRole: (value: unknown): value is "main" | "subtask" => value === "main" || value === "subtask",
  };
  assert.equal(normalizeTaskRunRecord(run("run-b", "attempt-b"), deps)?.loopAttemptId, "attempt-b");
  assert.equal(normalizeTaskRunRecord(run("legacy"), deps)?.loopAttemptId, undefined);

  const messages: ChatMessage[] = [{
    id: "user-b",
    role: "user",
    content: "continue",
    createdAt: 200,
    taskRole: "subtask",
    loopTaskId: "task",
    loopRound: 2,
    loopSubtaskId: "child",
    loopAttemptId: "attempt-b",
  }];
  const sanitized = sanitizeMessages(messages);
  assert.equal(sanitized.messages[0].loopAttemptId, "attempt-b");
  assert.deepEqual(resolveLoopSubtaskConversationContextFromMessages(sanitized.messages), {
    taskId: "task", subtaskId: "child", round: 2, attemptId: "attempt-b",
  });
  assert.deepEqual(resolveLoopSubtaskConversationContextFromMessages([{
    ...messages[0], loopAttemptId: undefined,
  }]), { taskId: "task", subtaskId: "child", round: 2 });
  assert.equal(resolveLoopSubtaskConversationContextFromMessages([
    { ...messages[0], role: "user", loopAsk: true },
  ]), null);
});
