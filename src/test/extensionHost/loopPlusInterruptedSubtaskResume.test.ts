import test = require("node:test");
import { createLoopPlusScheduler } from "../../loopPlusScheduler";
import type { LoopGroupChatPanelBaseMessage } from "../../webview/loopGroupChatPanelTypes";
import assert = require("node:assert/strict");
import { createInterruptedPanelFixture, clickInterruptedMember } from "./fixtures/loopInterruptedPanelFixture";
import { waitForLoopPlus } from "./fixtures/loopPlusRuntimeFixture";

type ResumeMessage = Extract<LoopGroupChatPanelBaseMessage, { type: "loopGroupChatChat:resumeInterruptedSubtask" }>;

for (const mode of ["classic", "plus"] as const) {
  test(`${mode}: actual mini-button message resumes only the original member through extension wiring`, { timeout: 10000 }, async context => {
    const env = await createInterruptedPanelFixture(mode);
    context.after(() => env.dispose());
    const before = env.read();
    assert.equal(env.state().rounds.flatMap(round => round.participants).filter(member => member.resumeTarget).length, 2);
    const message = clickInterruptedMember(env.html()) as ResumeMessage;
    assert.equal(message.type, "loopGroupChatChat:resumeInterruptedSubtask");
    assert.equal(message.taskId, env.taskId);
    assert.equal(message.subtaskId, "repair");
    assert.equal(message.round, before.currentRound);
    assert.match(message.sessionToken!, /^[a-f0-9]{64}$/u);
    assert.doesNotMatch(env.html(), /original-repair-session/u, "the Webview never gets the session id");
    const attemptsBefore = env.runtime?.attemptCalls.length ?? 0;
    const mainsBefore = env.runtime?.mainCalls.length ?? 0;
    await env.send(message);
    await env.send(message);
    await waitForLoopPlus(() => mode === "plus" ? env.runtime!.attemptCalls.length === attemptsBefore + 1 : env.classicCalls.length === 1, "one selected runner starts");
    if (env.runtime) {
      const resumed = env.runtime.attemptCalls.at(-1)!;
      assert.equal(resumed.loopTaskId, env.taskId);
      assert.equal(resumed.loopSubtaskId, "repair");
      assert.equal(resumed.loopAttemptId, message.attemptId);
      assert.equal(resumed.loopRound, message.round);
      const selected = before.subTasks.find(item => item.id === "repair")!;
      assert.equal(env.read().subTasks.find(item => item.id === "repair")?.prompt, selected.prompt, "original instructions stay persisted; runner continues the original session");
      assert.match(resumed.modelPrompt, /保留原始目标，补失败恢复测试并复验/u);
      assert.equal(env.runtime.createdSubtaskTargets.at(-1)?.sessionId, "original-repair-session");
      assert.match(env.runtime.attemptCalls[0].modelPrompt, /coding under fullstack mode/u);
      assert.equal(env.runtime.attemptCalls.filter(input => input.loopSubtaskId === "sibling").length, 1, "zero sibling restart");
      assert.equal(env.runtime.mainCalls.length, mainsBefore, "zero main-model calls");
      assert.equal(env.read().subTasks.find(item => item.id === "repair")?.continueFromSubtaskId, "repair");
      assert.ok(env.repairAttempt?.repairOfAttemptId);
      assert.equal(env.read().subTasks.find(item => item.id === "repair")?.communicationFile,
        before.subTasks.find(item => item.id === "repair")?.communicationFile);
      assert.deepEqual(createLoopPlusScheduler({ snapshot: env.read().loopPlus }).snapshot().seenAttempts.map(item => item.attemptId), createLoopPlusScheduler({ snapshot: before.loopPlus }).snapshot().seenAttempts.map(item => item.attemptId));
    } else {
      assert.equal(env.classicCalls.length, 1);
      assert.equal(env.classicCalls[0].input.loopTaskId, env.taskId);
      assert.equal(env.classicCalls[0].input.loopSubtaskId, "repair");
      assert.equal(env.classicCalls[0].input.loopRound, 3);
      assert.equal(env.classicCalls[0].sessionId, "original-repair-session");
      assert.equal(env.read().subTasks.find(item => item.id === "sibling")?.status, "blocked");
    }
    assert.ok(env.posted.some(message => message.type === "loopGroupChatChat:resumeInterruptedSubtaskSettled" && message.result === "accepted"));
    assert.deepEqual(env.warnings, []);
  });

  test(`${mode}: missing/invalid sessions hide the button and stale messages refuse before runner entry`, { timeout: 10000 }, async context => {
    const env = await createInterruptedPanelFixture(mode);
    context.after(() => env.dispose());
    const message = clickInterruptedMember(env.html()) as ResumeMessage;
    const baseline = env.runtime?.attemptCalls.length ?? env.classicCalls.length;
    const original = env.sessions.get("original-repair-session")!;
    for (const messages of [undefined, [{ ...original[0], loopTaskId: "other-parent" }],
      [{ ...original[0], loopRound: original[0].loopRound! + 1 }], [{ ...original[0], loopAttemptId: "stale-attempt" }]]) {
      if (messages) env.sessions.set("original-repair-session", messages);
      else env.sessions.delete("original-repair-session");
      await env.send(message);
      assert.equal(env.state().rounds.flatMap(round => round.participants).find(member => (member.subtaskId ?? member.id) === "repair")?.resumeTarget, undefined);
      assert.ok(env.notices.at(-1)?.includes("续跑条件已变化"));
      assert.equal(env.runtime?.attemptCalls.length ?? env.classicCalls.length, baseline);
      env.sessions.set("original-repair-session", original);
      await env.refresh();
    }
    for (const stale of [{ ...message, taskId: "other-parent" }, { ...message, round: message.round! + 1 },
      { ...message, sessionToken: "expired-token" }, { ...message, attemptId: "expired-attempt" }]) {
      await env.send(stale);
      assert.ok(env.notices.at(-1)?.includes("续跑条件已变化"));
      assert.equal(env.runtime?.attemptCalls.length ?? env.classicCalls.length, baseline);
    }
    const task = env.read();
    for (const executionSession of [undefined, { cli: "codex" as const, configId: "wrong-config", sessionId: "original-repair-session" }]) {
      env.save({ ...task, subTasks: task.subTasks.map(item => item.id === "repair" ? { ...item, executionSession } : item) });
      await env.send(message);
      assert.equal(env.state().rounds.flatMap(round => round.participants).find(member => (member.subtaskId ?? member.id) === "repair")?.resumeTarget, undefined);
      assert.equal(env.runtime?.attemptCalls.length ?? env.classicCalls.length, baseline);
      env.save(task);
      await env.refresh();
    }
    env.setWorkspace("different-workspace");
    await env.send(message);
    assert.equal(env.runtime?.attemptCalls.length ?? env.classicCalls.length, baseline, "panel workspace binding cannot cross workspaces");
    env.setWorkspace("workspace");
    assert.ok(env.state().rounds.flatMap(round => round.participants).some(member => member.resumeTarget));
  });

  test(`${mode}: failed reservation settles the button and a fresh click can retry once`, { timeout: 10000 }, async context => {
    const env = await createInterruptedPanelFixture(mode);
    context.after(() => env.dispose());
    const message = clickInterruptedMember(env.html()) as ResumeMessage;
    const baseline = env.runtime?.attemptCalls.length ?? 0;
    env.failWrites(true);
    await env.send(message);
    assert.equal(env.runtime?.attemptCalls.length ?? env.classicCalls.length, baseline);
    assert.ok(env.notices.some(message => message.includes("当前无法续跑")));
    assert.ok(env.posted.some(message => message.type === "loopGroupChatChat:resumeInterruptedSubtaskSettled" && message.subtaskId === "repair" && message.result === "failed"));
    env.failWrites(false);
    const retry = clickInterruptedMember(env.html()) as ResumeMessage;
    await env.send(retry);
    await waitForLoopPlus(() => mode === "plus" ? env.runtime!.attemptCalls.length === baseline + 1 : env.classicCalls.length === 1, "retry starts one original invocation");
    if (env.runtime) assert.equal(env.runtime.attemptCalls.at(-1)?.loopAttemptId, message.attemptId);
    else assert.equal(env.classicCalls[0].sessionId, "original-repair-session");
  });

  test(`${mode}: a thrown stale-session validation settles as failure without starting work`, { timeout: 10000 }, async context => {
    const env = await createInterruptedPanelFixture(mode);
    context.after(() => env.dispose());
    const message = clickInterruptedMember(env.html()) as ResumeMessage;
    const baseline = env.runtime?.attemptCalls.length ?? env.classicCalls.length;
    env.setSessionResolver(() => { throw new Error("fixture session lookup failure"); });
    await env.send(message);
    assert.equal(env.runtime?.attemptCalls.length ?? env.classicCalls.length, baseline);
    assert.ok(env.posted.some(item => item.type === "loopGroupChatChat:resumeInterruptedSubtaskSettled" && item.result === "failed"));
    assert.ok(env.warnings.some(item => item.includes("fixture session lookup failure")));
  });
}
