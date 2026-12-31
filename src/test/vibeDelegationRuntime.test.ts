import { deepStrictEqual, ok, rejects, strictEqual } from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { CLI_LIST, type CliName } from "../cli/types";
import { createVibeDelegationCapabilities } from "../extensionHost/vibeDelegationCapabilities";
import { createVibeDelegationHost } from "../extensionHost/vibeDelegationHost";
import type { PromptRunInput } from "../promptRunTypes";
import {
  inferVibeProposalGrant, parseVibeToolFrame, type VibeGrant, type VibeRunRequest, type VibeToolCall,
} from "../vibeDelegationProtocol";
import { VibeDelegationRuntime, type VibeFinal, type VibeRuntimeDeps, type VibeTurn, type VibeTurnState } from "../vibeDelegationRuntime";

type ChildInput = Parameters<ReturnType<VibeRuntimeDeps["prepareChild"]>["run"]>[0];
type RunCall = Extract<VibeToolCall, { tool: "vibe_run" }>;

const originalPrompt = "按本轮范围检查输入校验";
const workspaceKey = "workspace-1";
const grant: VibeGrant = { targets: "auto", maxCalls: 2, permission: "read", scope: originalPrompt };

function runCall(callId: string, cli: CliName = "pi", overrides: Partial<VibeRunRequest> = {}): RunCall {
  return {
    callId,
    tool: "vibe_run",
    input: { cli, prompt: `检查 ${cli} 的输入校验。\n附上证据。`, revision: `profile-${cli}-revision-1`, ...overrides },
  };
}

function frame(calls: VibeToolCall[], challenge: string): string {
  return `[vibe_tool_calls:${challenge}]\n${JSON.stringify(calls)}\n[/vibe_tool_calls]`;
}

function createHarness(overrides: Partial<VibeRuntimeDeps> = {}) {
  const states: VibeTurnState[] = [];
  const stops: string[] = [];
  const validations: VibeRunRequest[] = [];
  const permissionChecks: { cli: CliName; turn: VibeTurn; scope: VibeGrant }[] = [];
  const children: { cli: CliName; tabId: string; input: ChildInput; finish: (final: VibeFinal) => void }[] = [];
  const prepared: { cli: CliName; turn: VibeTurn; taskId: string; tabId: string }[] = [];
  let nextChild = 1;
  const deps: VibeRuntimeDeps = {
    listClis: async () => CLI_LIST.map(cli => ({ cli })),
    getOptions: async ({ cli, model }) => ({ cli, model: model ?? `default-${cli}`, revision: `profile-${cli}-revision-1` }),
    validate: async request => {
      validations.push(request);
      return {
        ok: true,
        value: {
          workspaceKey, configId: `profile-${request.cli}`,
          model: request.model ?? `default-${request.cli}`, thinkingMode: request.thinkingMode ?? "medium",
          requiresSessionVerification: false,
        },
      };
    },
    checkPermission: (cli, turn, scope) => {
      permissionChecks.push({ cli, turn, scope });
      return undefined;
    },
    isCurrent: () => true,
    prepareChild: (cli, turn, taskId) => {
      const tabId = `child-${cli}-${nextChild++}`;
      prepared.push({ cli, turn, taskId, tabId });
      return {
        tabId,
        run: async input => {
          await input.verifyBeforeSend();
          input.onStarted();
          return new Promise<VibeFinal>(finish => children.push({ cli, tabId, input, finish }));
        },
      };
    },
    stopChild: tabId => { stops.push(tabId); },
    publish: state => { states.push(state); },
    ...overrides,
  };
  return { runtime: new VibeDelegationRuntime(deps), deps, states, stops, validations, permissionChecks, children, prepared };
}

function open(runtime: VibeDelegationRuntime, options: {
  cli?: CliName; tabId?: string; userMessageId?: string; prompt?: string; grant?: VibeGrant; inferred?: VibeGrant;
} = {}): VibeTurn {
  return runtime.open({
    tabId: options.tabId ?? "parent", workspaceKey, parentCli: options.cli ?? "codex",
    userMessageId: options.userMessageId ?? "user-message-1", originalPrompt: options.prompt ?? originalPrompt,
  }, options.grant, options.inferred);
}

async function submit(runtime: VibeDelegationRuntime, turn: VibeTurn, calls: VibeToolCall[]) {
  const parsed = parseVibeToolFrame(frame(calls, turn.turnId), turn.turnId);
  ok(parsed);
  return runtime.process(turn, parsed);
}

function taskIdOf(reply: Awaited<ReturnType<typeof submit>>[number]): string {
  strictEqual(reply.error, undefined);
  ok(reply.result && typeof reply.result === "object" && "taskId" in reply.result);
  ok(typeof reply.result.taskId === "string");
  return reply.result.taskId;
}

test("规则补发请求不作为业务答复，失败项保留会话，引用错误的正常答复仍可完成", async () => {
  const closed: string[] = [];
  const { runtime, children, states } = createHarness({
    autoCloseCompleted: true, closeChild: async (_turn, _id, tabId) => { closed.push(tabId); },
  });
  const turn = open(runtime, { grant });
  await submit(runtime, turn, [runCall("grok", "grok"), runCall("pi", "pi")]);
  await setImmediate();
  const marker = "RULES_UNREADABLE:0123456789abcdef";
  children[0].finish({ status: "end", sessionId: "groksession", content: "[final_answer]\n" + marker });
  children[1].finish({ status: "end", sessionId: "pisession", content: "诊断中提到 " + marker });
  const [failed, completed] = await runtime.remainingResults(turn);
  await setImmediate();
  strictEqual(failed.status, "failed");
  strictEqual(failed.error?.code, "RULES_UNREADABLE");
  strictEqual(failed.summary, undefined);
  strictEqual(failed.sessionId, "groksession");
  ok(!states.some(state => state.tasks.some(task => task.cli === "grok" && task.status === "completed")));
  strictEqual(completed.status, "completed");
  deepStrictEqual(closed, [children[1].tabId]);
});

test("首次准备子执行器时绑定运行时分配的 taskId 与所属父轮", async () => {
  const { runtime, prepared, children } = createHarness();
  const turn = open(runtime, { grant: { ...grant, maxCalls: 1 } });
  const taskId = taskIdOf((await submit(runtime, turn, [runCall("bind-initial-task")]))[0]);

  await setImmediate();

  strictEqual(prepared.length, 1);
  strictEqual(prepared[0]?.turn, turn);
  strictEqual(prepared[0]?.taskId, taskId);
  strictEqual(prepared[0]?.tabId, children[0]?.tabId);
  children[0]?.finish({ status: "end", sessionId: "bound-child-session", content: "完成" });
  strictEqual((await runtime.remainingResults(turn))[0]?.taskId, taskId);
});

test("自主分工先展示实际分工，用户确认后并行送出原提示词并收集部分失败", async () => {
  const { runtime, children, permissionChecks } = createHarness();
  const prompt = "你选两个 CLI，一个看边界，一个看测试，别改文件。";
  const inferred = inferVibeProposalGrant(prompt);
  ok(inferred);
  const turn = open(runtime, { prompt, inferred });
  const tasks = [
    runCall("review-input", "grok", { prompt: "检查输入边界并列出证据。", model: "review", thinkingMode: "high" }),
    runCall("review-tests", "pi", { prompt: "检查测试覆盖，报告未覆盖分支。", model: "local/test", thinkingMode: "off" }),
  ];
  deepStrictEqual(await submit(runtime, turn, tasks), []);
  const proposal = runtime.state(turn.tabId, turn.turnId)?.proposal;
  ok(proposal);
  deepStrictEqual(proposal.grant, inferred);
  deepStrictEqual(proposal.tasks, tasks.map(({ callId, input }) => ({ callId, ...input })));
  strictEqual(runtime.state(turn.tabId)?.grant, undefined);
  strictEqual(await runtime.approve(turn, "other-proposal"), undefined);
  strictEqual(children.length, 0);

  const replies = await runtime.approve(turn, proposal.id);
  ok(replies);
  const taskIds = replies.map(taskIdOf);
  await setImmediate();
  deepStrictEqual(children.map(child => child.input.request), tasks.map(task => task.input));
  ok(permissionChecks.every(check => check.turn === turn && check.scope.permission === "read" && check.scope.scope === prompt));
  strictEqual(runtime.state(turn.tabId)?.proposal, undefined);
  strictEqual(await runtime.approve(turn, proposal.id), undefined);
  deepStrictEqual(runtime.state(turn.tabId)?.tasks.map(task => task.status), ["running", "running"]);

  children[1].finish({ status: "error", sessionId: "pi-session-1" });
  children[0].finish({
    status: "end", sessionId: "grok-session-1",
    content: '[final_answer]\n{"summary":"输入边界已核对","evidence":["src/input.ts:5"],"changes":[],"unresolved":["需补空串测试"]}',
  });
  const results = await runtime.remainingResults(turn);
  deepStrictEqual(results.map(task => [task.taskId, task.cli, task.status, task.sessionId]), [
    [taskIds[0], "grok", "completed", "grok-session-1"], [taskIds[1], "pi", "failed", "pi-session-1"],
  ]);
  strictEqual(results[0].summary, "输入边界已核对");
  deepStrictEqual(results[0].evidence, ["src/input.ts:5"]);
  deepStrictEqual(results[0].changes, []);
  deepStrictEqual(results[0].unresolved, ["需补空串测试"]);
  strictEqual(results[1].error?.code, "CHILD_RUN_FAILED");
  deepStrictEqual(await runtime.remainingResults(turn), []);
});

test("启动期授权复核可重复，撤销后仍阻止最终发送", async t => {
  for (const revokeBeforeSend of [false, true]) {
    await t.test(revokeBeforeSend ? "复核后撤销" : "重复复核后发送一次", async () => {
      let runtime!: VibeDelegationRuntime;
      let turn!: VibeTurn;
      let permissionChecks = 0;
      let delivered = 0;
      let childSerial = 0;
      const { deps, stops } = createHarness({
        verifyPermission: async () => {
          permissionChecks += 1;
          return undefined;
        },
        prepareChild: () => ({
          tabId: `recheck-child-${++childSerial}`,
          run: async input => {
            await input.recheckGrant();
            await input.recheckGrant();
            if (revokeBeforeSend) runtime.revoke(turn.tabId);
            await input.verifyBeforeSend();
            delivered += 1;
            input.onStarted();
            return { status: "end", sessionId: null };
          },
        }),
      });
      runtime = new VibeDelegationRuntime(deps);
      turn = open(runtime, { grant: { ...grant, maxCalls: 1 } });
      await submit(runtime, turn, [runCall("single-authorized-call")]);
      const results = await runtime.remainingResults(turn);

      strictEqual(results.length, revokeBeforeSend ? 0 : 1);
      if (!revokeBeforeSend) strictEqual(results[0].status, "completed");
      strictEqual(delivered, revokeBeforeSend ? 0 : 1);
      strictEqual(permissionChecks, revokeBeforeSend ? 4 : 5);
      if (revokeBeforeSend) {
        const state = runtime.state(turn.tabId, turn.turnId);
        strictEqual(state?.revoked, true);
        strictEqual(state?.tasks[0]?.status, "cancelled");
        strictEqual(state?.tasks[0]?.error?.code, "NOT_AUTHORIZED");
        deepStrictEqual(stops, ["recheck-child-1"]);
      } else {
        strictEqual(runtime.state(turn.tabId, turn.turnId)?.tasks.length, 1);
        deepStrictEqual(stops, []);
      }
    });
  }
});

test("CLI_LIST 父子组合经真实协议和状态机分配目标，包括同一 CLI", async t => {
  for (const parentCli of CLI_LIST) {
    for (const childCli of CLI_LIST) {
      await t.test(`${parentCli} → ${childCli}`, async () => {
        const { runtime, children, permissionChecks } = createHarness();
        const turn = open(runtime, { cli: parentCli, grant: { ...grant, targets: [childCli], maxCalls: 1 } });
        const request = runCall("delegate", childCli, { model: `${childCli}-model`, thinkingMode: "off" });
        const [directory, options, reply] = await submit(runtime, turn, [
          { callId: "discover", tool: "vibe_list_clis", input: {} },
          { callId: "options", tool: "vibe_get_options", input: { cli: childCli, model: request.input.model } },
          request,
        ]);
        deepStrictEqual(directory.result, CLI_LIST.map(cli => ({ cli })));
        deepStrictEqual(options.result, { cli: childCli, model: request.input.model, revision: request.input.revision });
        const taskId = taskIdOf(reply);
        await setImmediate();
        strictEqual(children.length, 1);
        const [child] = children;
        strictEqual(child.cli, childCli);
        deepStrictEqual(child.input.request, request.input);
        deepStrictEqual(child.input.run, {
          workspaceKey, configId: `profile-${childCli}`, model: `${childCli}-model`, thinkingMode: "off",
          requiresSessionVerification: false,
        });
        ok(permissionChecks.some(check => check.turn.parentCli === parentCli && check.cli === childCli));
        ok(child.tabId !== turn.tabId);
        strictEqual(runtime.childTabId(turn.tabId, turn.turnId, taskId), child.tabId);
        strictEqual(runtime.isChild(child.tabId), true);

        child.finish({ status: "end", sessionId: `native-session-${childCli}`, content: `来自 ${childCli} 的结果` });
        const [result] = await runtime.remainingResults(turn);
        strictEqual(result.taskId, taskId);
        strictEqual(result.sessionId, `native-session-${childCli}`);
        strictEqual(result.summary, `来自 ${childCli} 的结果`);
        deepStrictEqual(result.effective, { model: `${childCli}-model`, thinkingMode: "off" });
        strictEqual(runtime.state(turn.tabId)?.userMessageId, turn.userMessageId);
      });
    }
  }
});

test("无授权或目标、次数及指定选项越界时不分配子会话", async () => {
  const { runtime, children, validations } = createHarness();
  const unauthorized = open(runtime);
  const [ungranted] = await submit(runtime, unauthorized, [runCall("ungranted")]);
  strictEqual(ungranted.error?.code, "NOT_AUTHORIZED");
  strictEqual(validations.length, 0);

  const locked = { ...grant, targets: ["pi" as const], model: "fixed", thinkingMode: "off" as const, revision: "fixed-revision", maxCalls: 1 };
  const turn = open(runtime, { grant: locked });
  const fixed = { model: locked.model, thinkingMode: locked.thinkingMode, revision: locked.revision };
  const attempts = [
    runCall("other-target", "dsh", fixed),
    runCall("other-model", "pi", { ...fixed, model: "other" }),
    runCall("other-effort", "pi", { ...fixed, thinkingMode: "low" }),
    runCall("other-revision", "pi", { ...fixed, revision: "old-revision" }),
    runCall("omit-off", "pi", { ...fixed, thinkingMode: undefined }),
  ];
  const rejections = await submit(runtime, turn, attempts);
  deepStrictEqual(rejections.map(reply => reply.error?.code), attempts.map(() => "NOT_AUTHORIZED"));
  strictEqual(validations.length, 0);
  deepStrictEqual(runtime.state(turn.tabId)?.tasks, []);
  strictEqual(children.length, 0);

  taskIdOf((await submit(runtime, turn, [runCall("in-scope", "pi", fixed)]))[0]);
  const [exhausted] = await submit(runtime, turn, [runCall("out-of-calls", "pi", fixed)]);
  strictEqual(exhausted.error?.code, "NOT_AUTHORIZED");
  await setImmediate();
  strictEqual(children.length, 1);
  children[0].finish({ status: "end", sessionId: "only-session" });
  await runtime.remainingResults(turn);
});

test("宿主工作区权限拒绝在分配前生效，激活档案变更在发送前拦截", async () => {
  const denied = createHarness({ checkPermission: () => ({ code: "PERMISSION_UNAVAILABLE", message: "目标无法强制只读" }) });
  const deniedTurn = open(denied.runtime, { grant });
  const [denial] = await submit(denied.runtime, deniedTurn, [runCall("deny")]);
  strictEqual(denial.error?.code, "PERMISSION_UNAVAILABLE");
  deepStrictEqual(denied.runtime.state(deniedTurn.tabId)?.tasks, []);
  deepStrictEqual(denied.children, []);

  let reads = 0;
  const changed = createHarness({
    validate: async () => ({
      ok: true, value: {
        workspaceKey, configId: ++reads === 1 ? "before" : "after",
        model: null, thinkingMode: null, requiresSessionVerification: false,
      },
    }),
  });
  const changedTurn = open(changed.runtime, { grant });
  taskIdOf((await submit(changed.runtime, changedTurn, [runCall("stale")]))[0]);
  const [failed] = await changed.runtime.remainingResults(changedTurn);
  strictEqual(failed.status, "failed");
  strictEqual(failed.error?.code, "STALE_OPTIONS");
  deepStrictEqual(changed.children, []);
});

test("多次登记前拒绝按调用保留，已登记任务仍可停止并只交付一次结果", async () => {
  const error = { code: "PERMISSION_UNAVAILABLE", message: "无法强制本轮权限。" };
  const { runtime, children, stops } = createHarness({
    checkPermission: cli => cli === "pi" || cli === "kimi-code" ? error : undefined,
  });
  const turn = open(runtime, { grant: { ...grant, maxCalls: 3 } });
  const [completeId, runningId] = (await submit(runtime, turn, [runCall("done", "codex"), runCall("running", "dsh")])).map(taskIdOf);
  await setImmediate();
  children[0].finish({ status: "end", sessionId: "completed-session", content: '{"summary":"已检查","evidence":["src/input.ts:5"]}' });
  const wait: VibeToolCall = { callId: "wait-done", tool: "vibe_wait", input: { taskId: completeId } };
  const [result] = await submit(runtime, turn, [wait]);
  const denied = [runCall("deny-pi", "pi"), runCall("deny-kimi", "kimi-code")];
  const [original, replay] = await Promise.all([submit(runtime, turn, denied), submit(runtime, turn, [denied[0]])]);
  deepStrictEqual(replay, [original[0]]);
  const [conflict] = await submit(runtime, turn, [runCall("deny-pi", "grok")]);
  strictEqual(conflict.error?.code, "DUPLICATE_CALL");
  const state = runtime.state(turn.tabId);
  deepStrictEqual(state?.rejectedCalls, denied.map(({ callId, input }) => ({ callId, cli: input.cli, error })));
  strictEqual(state?.error, undefined);
  deepStrictEqual(state?.tasks.map(task => [task.taskId, task.status]), [[completeId, "completed"], [runningId, "running"]]);
  strictEqual(children.length, 2);
  deepStrictEqual(state?.tasks[0].evidence, ["src/input.ts:5"]);
  deepStrictEqual(result.result, state?.tasks[0]);
  const [waitReplay] = await submit(runtime, turn, [wait]);
  strictEqual((waitReplay.result as { summary?: string }).summary, undefined);
  strictEqual((waitReplay.result as { evidence?: string[] }).evidence, undefined);
  strictEqual(runtime.cancel(turn.tabId, turn.turnId, runningId), true);
  deepStrictEqual(stops, [children[1].tabId]);
  children[1].finish({ status: "stopped", sessionId: null });
  const [cancelled] = await runtime.remainingResults(turn);
  strictEqual(cancelled.status, "cancelled");
  deepStrictEqual(runtime.state(turn.tabId)?.rejectedCalls, state?.rejectedCalls);
});

test("写入任务缺少已绑定的工作区目录范围时拒绝，不启动子会话", async () => {
  const { runtime, children } = createHarness();
  const turn = open(runtime, { grant: { ...grant, permission: "write", maxCalls: 2 } });
  const responses = await submit(runtime, turn, [
    runCall("write-first", "codex", { prompt: "修改 src/first.ts。" }),
    runCall("write-second", "dsh", { prompt: "修改 src/second.ts。" }),
  ]);

  deepStrictEqual(responses.map(response => response.error?.code), ["NOT_AUTHORIZED", "NOT_AUTHORIZED"]);
  strictEqual(children.length, 0);
  strictEqual(runtime.state(turn.tabId)?.tasks.length, 0);
});

test("现有提案确认未提交经宿主核验的目录时回传拒绝而不悬置提案", async () => {
  const { runtime, children } = createHarness();
  const inferred = { ...grant, permission: "write" as const, maxCalls: 1 };
  const turn = open(runtime, { inferred });
  const call = runCall("proposal-write");
  strictEqual((await submit(runtime, turn, [call])).length, 0);
  const proposal = runtime.state(turn.tabId)?.proposal;
  ok(proposal);

  const replies = await runtime.approve(turn, proposal.id);

  strictEqual(replies?.[0].error?.code, "NOT_AUTHORIZED");
  strictEqual(children.length, 0);
  strictEqual(runtime.state(turn.tabId)?.proposal, undefined);
  strictEqual(runtime.state(turn.tabId)?.tasks.length, 0);
});

test("自动写委派按同批预计路径和冲突组区分高冲突，共用授权根仍保持串行", async () => {
  for (const [left, right, conflict] of [
    [{ writeFiles: ["src/a.ts"] }, { writeFiles: ["./SRC"] }, true],
    [{ writeFiles: ["src/a.ts"] }, { writeFiles: ["src/b.ts"] }, false],
    [{ writeFiles: ["a"], conflictGroup: "Build" }, { writeFiles: ["b"], conflictGroup: " build " }, true],
    [{}, {}, true],
  ] as [Partial<VibeRunRequest>, Partial<VibeRunRequest>, boolean][]) {
    const { runtime, children } = createHarness();
    const turn = open(runtime, { inferred: { ...grant, permission: "write" } });
    const calls = [runCall("first", "codex", left), runCall("second", "claude", right)];
    const replies = await runtime.process(turn, calls, { permission: "write", writeRoots: ["/workspace"] });
    strictEqual(replies.length, 2);
    await setImmediate();
    for (let i = 0; i < 2; i++) {
      strictEqual(children.length, i + 1);
      strictEqual(children[i].input.siblingWriteConflict, conflict);
      deepStrictEqual(children[i].input.scope.taskWriteRoots, ["/workspace"]);
      children[i].finish({ status: "end", sessionId: "session-" + i });
      await setImmediate();
    }
    await runtime.remainingResults(turn);
  }
});

test("user-confirmed disjoint write roots run in parallel and pass the call-specific root to permission checks", async () => {
  const { runtime, children, permissionChecks } = createHarness();
  const turn = open(runtime, { grant: {
    ...grant, permission: "write", maxCalls: 2,
    writeScopes: { "write-first": ["/workspace/src/first"], "write-second": ["/workspace/src/second"] },
  } });
  const ids = (await submit(runtime, turn, [runCall("write-first"), runCall("write-second", "dsh")])).map(taskIdOf);
  await setImmediate();

  strictEqual(children.length, 2);
  ok(children.every(child => child.input.siblingWriteConflict === false));
  ok(permissionChecks.length >= 2);
  ok(permissionChecks.every(check => JSON.stringify(check.scope.taskWriteRoots)
    === JSON.stringify(check.cli === "pi" ? ["/workspace/src/first"] : ["/workspace/src/second"])));
  deepStrictEqual(runtime.state(turn.tabId)?.tasks.map(task => [task.taskId, task.status]), [
    [ids[0], "running"], [ids[1], "running"],
  ]);
  children[0].finish({ status: "end", sessionId: "first-write-session", content: "第一项完成" });
  children[1].finish({ status: "end", sessionId: "second-write-session", content: "第二项完成" });
  deepStrictEqual((await runtime.remainingResults(turn)).map(task => task.summary), ["第一项完成", "第二项完成"]);
});

test("包含范围和缺少范围不会被当作互斥写任务并行", async () => {
  const { runtime, children } = createHarness();
  const turn = open(runtime, { grant: {
    ...grant, permission: "write", maxCalls: 3,
    writeScopes: {
      "write-parent": ["/workspace/src"],
      "write-child": ["/workspace/src/feature"],
      "write-unknown": [],
    },
  } });
  const responses = await submit(runtime, turn, [
    runCall("write-parent"), runCall("write-child", "dsh"), runCall("write-unknown", "pi"),
  ]);
  strictEqual(responses[2].error?.code, "NOT_AUTHORIZED");
  await setImmediate();
  strictEqual(children.length, 1);
  strictEqual(children[0].input.siblingWriteConflict, true);
  children[0].finish({ status: "end", sessionId: "parent-write-session" });
  await setImmediate();
  strictEqual(children.length, 2);
  children[1].finish({ status: "end", sessionId: "child-write-session" });
  await runtime.remainingResults(turn);
});

test("推断提案的校验拒绝可以重放，已预留的有效调用仍可按原提案授权", async () => {
  let denials = 0;
  const error = { code: "TARGET_UNAVAILABLE", message: "无法读取档案。" };
  const { runtime, children } = createHarness({
    validate: async ({ cli }) => {
      if (cli === "pi") {
        denials++;
        return { ok: false, error };
      }
      return { ok: true, value: { workspaceKey, configId: "eligible-profile", model: null, thinkingMode: null, requiresSessionVerification: false } };
    },
  });
  const turn = open(runtime, { inferred: grant });
  const refused = runCall("refused-candidate", "pi");
  const eligible = runCall("eligible-candidate", "dsh");
  const [initial, replay] = await Promise.all([submit(runtime, turn, [refused, eligible]), submit(runtime, turn, [refused])]);
  deepStrictEqual(initial, replay);
  strictEqual(denials, 1);
  const proposal = runtime.state(turn.tabId)?.proposal;
  ok(proposal);
  deepStrictEqual(await submit(runtime, turn, [eligible]), []);
  strictEqual(children.length, 0);
  const accepted = await runtime.approve(turn, proposal.id);
  ok(accepted);
  const taskId = taskIdOf(accepted[0]);
  await setImmediate();
  deepStrictEqual(children.map(child => child.cli), ["dsh"]);
  children[0].finish({ status: "end", sessionId: "new-session" });
  strictEqual((await runtime.remainingResults(turn))[0].taskId, taskId);
  deepStrictEqual(runtime.state(turn.tabId)?.rejectedCalls, [{ callId: refused.callId, cli: "pi", error }]);
});

test("异步父会话复核在任务登记前拒绝已变化的激活档案", async () => {
  const { runtime, children } = createHarness({
    verifyPermission: async () => ({ code: "STALE_OPTIONS", message: "父激活档案已变化" }),
  });
  const turn = open(runtime, { grant });
  const [response] = await submit(runtime, turn, [runCall("stale-parent", "codex")]);

  strictEqual(response.error?.code, "STALE_OPTIONS");
  strictEqual(children.length, 0);
  strictEqual(runtime.state(turn.tabId)?.tasks.length, 0);
});

test("发送前复核发现模型配置漂移时拒绝且不启动子会话", async () => {
  let validations = 0;
  const { runtime, children } = createHarness({
    validate: async request => ({
      ok: true,
      value: {
        workspaceKey,
        configId: "stable-profile",
        model: ++validations === 1 ? "model-before" : "model-after",
        thinkingMode: request.thinkingMode ?? "medium",
        requiresSessionVerification: false,
      },
    }),
  });
  const turn = open(runtime, { grant });
  taskIdOf((await submit(runtime, turn, [runCall("stale-model", "codex", { model: "model-before" })]))[0]);
  const [response] = await runtime.remainingResults(turn);

  strictEqual(response.error?.code, "STALE_OPTIONS");
  strictEqual(children.length, 0);
  deepStrictEqual(runtime.state(turn.tabId)?.tasks.map(task => [task.status, task.error?.code]), [["failed", "STALE_OPTIONS"]]);
});

test("排队后同档案仅 profileRevision 漂移由实际能力修订拒绝，调用重放不重复占次", async () => {
  let profileRevision = "profile-revision-1";
  const capabilityService = createVibeDelegationCapabilities({
    readTarget: async cli => ({
      workspaceKey, configId: `profile-${cli}`, profileRevision,
      capability: { cli, displayName: cli, enabled: true, installed: true, active: true, availability: "ready" },
    }),
    readOptions: async (_target, input) => ({
      source: "profile" as const,
      model: { selected: input.model ?? "stable-model", editable: false, options: [
        { value: "stable-model", label: "Stable model", enabled: true },
      ] },
      thinkingMode: { selected: "high", editable: true, options: [
        { value: "off", label: "Off", enabled: true },
        { value: "high", label: "High", enabled: true },
      ] },
    }),
  });
  const { runtime, children } = createHarness({
    validate: async request => {
      const result = await capabilityService.validateRun(request);
      return result.ok
        ? {
            ok: true,
            value: {
              workspaceKey: result.workspaceKey, configId: result.configId, profileRevision: result.profileRevision,
              model: result.model, thinkingMode: result.thinkingMode as "off" | "high" | null,
              requiresSessionVerification: result.requiresSessionVerification,
            },
          }
        : { ok: false, error: { code: result.code, message: result.reason } };
    },
  });
  const options = await capabilityService.getOptions({ cli: "pi", model: "stable-model" });
  const scopedGrant = { ...grant, maxCalls: 3, permission: "write" as const, writeScopes: {
    "revision-blocker": ["/workspace/src/shared"],
    "queued-stale-revision": ["/workspace/src/shared"],
    "next-authorized-call": ["/workspace/src/shared"],
  } };
  const turn = open(runtime, { grant: scopedGrant });
  const first = runCall("revision-blocker", "pi", {
    revision: options.revision, model: "stable-model", thinkingMode: "high",
  });
  const queued = runCall("queued-stale-revision", "pi", {
    revision: options.revision, model: "stable-model", thinkingMode: "high",
  });
  const next = runCall("next-authorized-call", "pi", {
    revision: options.revision, model: "stable-model", thinkingMode: "high",
  });

  const firstTaskId = taskIdOf((await submit(runtime, turn, [first]))[0]);
  await setImmediate();
  strictEqual(children.length, 1);
  strictEqual(children[0].input.run.profileRevision, "profile-revision-1");
  const [queuedReply] = await submit(runtime, turn, [queued]);
  const queuedTaskId = taskIdOf(queuedReply);
  strictEqual((queuedReply.result as { status: string }).status, "queued");
  strictEqual(taskIdOf((await submit(runtime, turn, [queued]))[0]), queuedTaskId);
  const nextTaskId = taskIdOf((await submit(runtime, turn, [next]))[0]);
  ok(nextTaskId !== queuedTaskId);

  profileRevision = "profile-revision-2";
  children[0].finish({ status: "end", sessionId: "first-child-session", content: "首项完成" });
  const failures = await runtime.remainingResults(turn);
  strictEqual(children.length, 1);
  deepStrictEqual(failures.map(task => [task.taskId, task.status, task.error?.code]), [
    [firstTaskId, "completed", undefined],
    [queuedTaskId, "failed", "STALE_OPTIONS"],
    [nextTaskId, "failed", "STALE_OPTIONS"],
  ]);
  deepStrictEqual(failures.map(task => task.sessionId), ["first-child-session", undefined, undefined]);
  strictEqual(options.model.selected, "stable-model");
  strictEqual(options.thinkingMode.selected, "high");
  const refreshed = await capabilityService.getOptions({ cli: "pi", model: "stable-model" });
  strictEqual(refreshed.cli, options.cli);
  ok(refreshed.revision !== options.revision);
});

test("同轮重放调用复用任务，复用编号携带不同参数被拒绝", async () => {
  const { runtime, children } = createHarness();
  const turn = open(runtime, { grant });
  const call = runCall("stable-id");
  const [first] = await submit(runtime, turn, [call]);
  const [replay] = await submit(runtime, turn, [call]);
  strictEqual(taskIdOf(replay), taskIdOf(first));
  const [conflict] = await submit(runtime, turn, [runCall(call.callId, "pi", { prompt: "更换工作内容" })]);
  strictEqual(conflict.error?.code, "DUPLICATE_CALL");
  const [second] = await submit(runtime, turn, [runCall("second-id", "dsh")]);
  ok(taskIdOf(second) !== taskIdOf(first));
  await setImmediate();
  strictEqual(children.length, 2);
  for (const child of children) child.finish({ status: "end", sessionId: child.tabId });
  await runtime.remainingResults(turn);
});

test("同一调用重放时 JSON 参数顺序变化仍返回原任务", async () => {
  const { runtime, children } = createHarness();
  const turn = open(runtime, { grant });
  const call = runCall("stable-id", "pi");
  const [first] = await submit(runtime, turn, [call]);
  const { prompt, revision, cli } = call.input;
  const [replay] = await submit(runtime, turn, [{ ...call, input: { prompt, revision, cli } }]);
  await setImmediate();
  for (const child of children) child.finish({ status: "end", sessionId: child.tabId });
  await runtime.remainingResults(turn);
  strictEqual(children.length, 1);
  strictEqual(taskIdOf(replay), taskIdOf(first));
});

test("同轮并发重放在校验完成前也只分配一个子任务", async () => {
  const { runtime, children } = createHarness();
  const turn = open(runtime, { grant });
  const call = runCall("concurrent-id");
  const [[first], [replay]] = await Promise.all([submit(runtime, turn, [call]), submit(runtime, turn, [call])]);
  await setImmediate();
  for (const child of children) child.finish({ status: "end", sessionId: child.tabId });
  await runtime.remainingResults(turn);
  strictEqual(children.length, 1);
  strictEqual(taskIdOf(replay), taskIdOf(first));
});

test("vibe_wait 查询等待进度，终态正文只交付给一次新调用", async () => {
  const { runtime, children } = createHarness();
  const turn = open(runtime, { grant });
  const taskId = taskIdOf((await submit(runtime, turn, [runCall("delegate")]))[0]);
  await setImmediate();
  const [child] = children;
  child.input.onWaitingUser("需要核对哪一份输入？");
  strictEqual(runtime.state(turn.tabId)?.tasks[0].status, "waiting_user");
  deepStrictEqual(runtime.state(turn.tabId)?.tasks[0].unresolved, ["需要核对哪一份输入？"]);
  child.input.onWaitingUser(undefined);
  strictEqual(runtime.state(turn.tabId)?.tasks[0].status, "running");

  const wait = (callId: string) => submit(runtime, turn, [{ callId, tool: "vibe_wait", input: { taskId, timeoutMs: 0 } }]);
  const [progress] = await wait("progress");
  const running = progress.result as { taskId: string; status: string };
  strictEqual(running.taskId, taskId);
  strictEqual(running.status, "running");
  const [foreign] = await submit(runtime, open(runtime, { tabId: "other-parent" }), [
    { callId: "different-parent", tool: "vibe_wait", input: { taskId, timeoutMs: 0 } },
  ]);
  strictEqual(foreign.error?.code, "TASK_NOT_FOUND");

  child.finish({ status: "end", sessionId: "child-session", content: "只回传一次的正文" });
  await setImmediate();
  const [returned] = await wait("first-terminal");
  const [statusOnly] = await wait("later-terminal");
  strictEqual((returned.result as { summary: string }).summary, "只回传一次的正文");
  strictEqual((statusOnly.result as { status: string }).status, "completed");
  strictEqual((statusOnly.result as { summary?: string }).summary, undefined);
  deepStrictEqual(await runtime.remainingResults(turn), []);
  strictEqual(runtime.state(turn.tabId)?.tasks[0].summary, "只回传一次的正文");
});

test("重放同一个 vibe_wait 调用编号不重新交付已回传的终态正文", async () => {
  const { runtime, children } = createHarness();
  const turn = open(runtime, { grant });
  const taskId = taskIdOf((await submit(runtime, turn, [runCall("delegate")]))[0]);
  await setImmediate();
  children[0].finish({ status: "end", sessionId: "child-session", content: "只回传一次的正文" });
  const call = { callId: "wait-for-final", tool: "vibe_wait", input: { taskId } } as const;
  const [first] = await submit(runtime, turn, [call]);
  const [replay] = await submit(runtime, turn, [call]);
  strictEqual((first.result as { summary: string }).summary, "只回传一次的正文");
  strictEqual((replay.result as { status: string }).status, "completed");
  strictEqual((replay.result as { summary?: string }).summary, undefined);
});

test("连接中断后按原调用编号查询同一任务，不重发子任务", async () => {
  const { runtime, children } = createHarness();
  const turn = open(runtime, { grant });
  const taskId = taskIdOf((await submit(runtime, turn, [runCall("disconnect-child")]))[0]);
  await setImmediate();
  strictEqual(children.length, 1);

  const wait = { callId: "wait-before-disconnect", tool: "vibe_wait", input: { taskId, timeoutMs: 0 } } as const;
  const [beforeDisconnect] = await submit(runtime, turn, [wait]);
  strictEqual((beforeDisconnect.result as { taskId: string }).taskId, taskId);
  strictEqual((beforeDisconnect.result as { status: string }).status, "running");

  const [reconnected] = await submit(runtime, turn, [wait]);
  strictEqual((reconnected.result as { taskId: string }).taskId, taskId);
  strictEqual((reconnected.result as { status: string }).status, "running");
  strictEqual(children.length, 1);

  children[0].finish({ status: "end", sessionId: "reconnected-session", content: "唯一一次子结果" });
  await setImmediate();
  const [completed] = await submit(runtime, turn, [{
    callId: "wait-after-reconnect", tool: "vibe_wait", input: { taskId, timeoutMs: 0 },
  }]);
  strictEqual((completed.result as { taskId: string }).taskId, taskId);
  strictEqual((completed.result as { summary: string }).summary, "唯一一次子结果");
  strictEqual(children.length, 1);
});

test("取消单项停止该子会话，其余已授权调用可以完成", async () => {
  const { runtime, children, stops } = createHarness();
  const turn = open(runtime, { grant });
  const [first, second] = (await submit(runtime, turn, [runCall("one"), runCall("two", "dsh")])).map(taskIdOf);
  await setImmediate();
  await submit(runtime, turn, [
    { callId: "stop-one", tool: "vibe_cancel", input: { taskId: first } },
    { callId: "stop-one-again", tool: "vibe_cancel", input: { taskId: first } },
  ]);
  deepStrictEqual(stops, [children[0].tabId]);
  strictEqual(children[0].input.signal.aborted, true);
  strictEqual(children[1].input.signal.aborted, false);
  deepStrictEqual(runtime.state(turn.tabId)?.tasks.map(task => task.status), ["stopping", "running"]);
  children[0].finish({ status: "end", sessionId: "cancelled-session", content: "迟到正文" });
  children[1].finish({ status: "end", sessionId: "successful-session", content: "保留正文" });
  const results = await runtime.remainingResults(turn);
  deepStrictEqual(results.map(task => [task.taskId, task.status, task.summary]), [
    [first, "cancelled", undefined], [second, "completed", "保留正文"],
  ]);
});

test("撤销取消排队和运行的写任务，迟到结果不会进入替换后的轮次", async () => {
  const { runtime, children, stops, states } = createHarness();
  const turn = open(runtime, { grant: { ...grant, permission: "write", writeScopes: {
    first: ["/workspace/src/shared"], second: ["/workspace/src/shared"],
  } } });
  const [running, queued] = (await submit(runtime, turn, [runCall("first"), runCall("second", "dsh")])).map(taskIdOf);
  await setImmediate();
  strictEqual(children.length, 1);
  deepStrictEqual(runtime.state(turn.tabId)?.tasks.map(task => [task.taskId, task.status]), [[running, "running"], [queued, "queued"]]);
  const pendingResults = runtime.remainingResults(turn);
  strictEqual(runtime.cancel(turn.tabId, "earlier-turn"), false);
  strictEqual(runtime.cancel(turn.tabId, turn.turnId), true);
  deepStrictEqual(stops, [children[0].tabId]);
  strictEqual(turn.signal.aborted, true);
  strictEqual(children[0].input.signal.aborted, true);
  strictEqual(runtime.state(turn.tabId)?.revoked, true);
  deepStrictEqual(runtime.state(turn.tabId)?.tasks.map(task => task.status), ["stopping", "cancelled"]);
  deepStrictEqual(await submit(runtime, turn, [runCall("after-revoke")]), []);

  const replacement = open(runtime, { userMessageId: "user-message-2", grant });
  const replacementTask = taskIdOf((await submit(runtime, replacement, [runCall("first")]))[0]);
  ok(replacementTask !== running);
  const updatesBeforeLateFinal = states.length;
  children[0].finish({ status: "end", sessionId: "old-native-session", content: "过期轮次正文" });
  deepStrictEqual(await pendingResults, []);
  await setImmediate();
  strictEqual(children.length, 2);
  ok(states.slice(updatesBeforeLateFinal).every(state => state.turnId === replacement.turnId));
  strictEqual(runtime.state(turn.tabId, turn.turnId), undefined);
  const current = runtime.state(replacement.tabId, replacement.turnId);
  strictEqual(current?.userMessageId, "user-message-2");
  deepStrictEqual(current?.tasks.map(task => [task.taskId, task.sessionId, task.summary]), [[replacementTask, undefined, undefined]]);
  children[1].finish({ status: "end", sessionId: "new-native-session", content: "新轮次正文" });
  const [result] = await runtime.remainingResults(replacement);
  strictEqual(result.sessionId, "new-native-session");
  strictEqual(result.summary, "新轮次正文");
});

test("旧轮次子任务的迟到错误不会污染替换后的父轮", async () => {
  const { runtime, children, states } = createHarness();
  const oldTurn = open(runtime, { grant });
  const oldTask = taskIdOf((await submit(runtime, oldTurn, [runCall("old-task")]))[0]);
  await setImmediate();
  const pending = runtime.remainingResults(oldTurn);
  strictEqual(children.length, 1);

  runtime.cancel(oldTurn.tabId, oldTurn.turnId);
  const replacement = open(runtime, { userMessageId: "replacement-message", grant });
  const replacementTask = taskIdOf((await submit(runtime, replacement, [runCall("replacement-task")]))[0]);
  children[0].finish({ status: "error", sessionId: "old-native-session" });

  deepStrictEqual(await pending, []);
  await setImmediate();
  strictEqual(runtime.state(replacement.tabId, replacement.turnId)?.error, undefined);
  deepStrictEqual(runtime.state(replacement.tabId, replacement.turnId)?.tasks.map(task => task.taskId), [replacementTask]);
  ok(states.slice(-2).every(state => state.turnId === replacement.turnId));
  strictEqual(oldTask === replacementTask, false);
  children[1].finish({ status: "end", sessionId: "replacement-session", content: "新轮次完成" });
  strictEqual((await runtime.remainingResults(replacement))[0].summary, "新轮次完成");
});

function createHostHarness(respond: (input: PromptRunInput, tabId: string) => string) {
  const harness = createHarness();
  const parent = { cli: "codex" as const, sessionId: "parent-session", configId: "parent-config", identity: {} };
  const child = { cli: "pi" as const, sessionId: "child-session", configId: "child-config", identity: {} };
  const prompts: { input: PromptRunInput; tabId: string }[] = [];
  const sent: Record<string, unknown>[] = [];
  const host = createVibeDelegationHost({
    ...harness.deps,
    getTarget: tabId => tabId === "parent" ? parent : tabId.startsWith("child-") ? child : undefined,
    getWorkspaceKey: () => workspaceKey,
    runPrompt: async (input, { targetTabId }) => {
      ok(targetTabId);
      prompts.push({ input, tabId: targetTabId });
      const content = respond(input, targetTabId);
      input.onVibeFinal?.({ status: "end", sessionId: targetTabId === "parent" ? parent.sessionId : child.sessionId, content });
    },
    openTab: async () => {},
    send: state => { sent.push(state); },
  });
  return { host, prompts, sent, children: harness.children };
}

function bridgeChallenge(input: PromptRunInput): string {
  const challenge = /\[vibe_tool_calls:([^\]]+)\]/.exec(input.modelPrompt)?.[1];
  ok(challenge, "父轮次应收到协议挑战");
  return challenge;
}

test("普通、示例、否定和不完整用户请求遇到模型运行帧时仍不创建提案或子任务", async () => {
  for (const prompt of [
    "帮我检查这些单元测试。", "例如让 Pi 检查边界。", "不要让 Pi 检查边界。", "请委派给",
  ]) {
    const { host, prompts, sent, children } = createHostHarness(input => input.vibeContinuation
      ? "请继续说明输入校验。"
      : frame([runCall("unrequested")], bridgeChallenge(input)));
    await host.runUserPrompt({ displayPrompt: prompt, modelPrompt: prompt, contextTags: [], preloadedUserMessageId: "user-message" },
      { targetTabId: "parent", performanceMode: "vibe" }, { originalPrompt: prompt, isAppend: false });
    deepStrictEqual(children, [], prompt);
    ok(sent.every(state => state.proposal === undefined && state.rejectedCalls === undefined
      && Array.isArray(state.tasks) && state.tasks.length === 0), prompt);
    strictEqual(prompts.length, 2, prompt);
    ok(prompts[1].input.modelPrompt.includes("NOT_AUTHORIZED"), prompt);
  }
});

test("托管子 Tab 的新用户输入和子结果都不能递归派发", async () => {
  const childPrompt = "请让 DSH 检查输入校验。";
  const { host, prompts, sent, children } = createHostHarness((input, tabId) => {
    if (tabId !== "parent") {
      strictEqual(input.modelPrompt, childPrompt);
      strictEqual(input.onVibeFinal, undefined);
      return "子 Tab 普通回复";
    }
    if (!input.vibeContinuation) return frame([runCall("first-level")], bridgeChallenge(input));
    return "父会话收到工具结果";
  });
  const pending = host.runUserPrompt({
    displayPrompt: originalPrompt, modelPrompt: originalPrompt, contextTags: [], preloadedUserMessageId: "parent-user-message",
  }, { targetTabId: "parent", performanceMode: "vibe" }, { grant, originalPrompt, expectedTabId: "parent", isAppend: false });
  await setImmediate();
  strictEqual(children.length, 1);
  const [child] = children;
  strictEqual(host.isChild(child.tabId), true);
  await host.runUserPrompt({ displayPrompt: childPrompt, modelPrompt: childPrompt, contextTags: [], preloadedUserMessageId: "child-user-message" },
    { targetTabId: child.tabId, performanceMode: "vibe" }, {
      grant: { ...grant, scope: childPrompt, targets: ["dsh"] }, originalPrompt: childPrompt, expectedTabId: child.tabId, isAppend: false,
    });
  const nestedFrame = frame([runCall("nested", "dsh")], bridgeChallenge(prompts[1].input));
  child.finish({ status: "end", sessionId: "child-session", content: nestedFrame });
  await pending;
  strictEqual(children.length, 1);
  deepStrictEqual(prompts.map(prompt => prompt.tabId), ["parent", "parent", child.tabId, "parent"]);
  const finalPrompt = prompts[prompts.length - 1].input;
  ok(finalPrompt.modelPrompt.includes(JSON.stringify(nestedFrame)));
  strictEqual(finalPrompt.vibeContinuation?.sessionId, "parent-session");
  ok(sent.length > 0);
  ok(sent.every(state => state.tabId === "parent" && state.userMessageId === "parent-user-message"));
});

test("父工具和父卡片的重复补充只追加一次，保留原任务、执行和结果等待", async () => {
  let confirmAppend!: (sent: boolean) => void;
  const receipt = new Promise<boolean>(resolve => { confirmAppend = resolve; });
  const appends: Parameters<NonNullable<VibeRuntimeDeps["tryAppendChild"]>>[] = [];
  let reprompts = 0;
  const { runtime, children, stops, prepared, states } = createHarness({
    tryAppendChild: async (...args) => {
      appends.push(args);
      await args[3].recheckGrant();
      await args[3].verifyBeforeSend();
      return receipt;
    },
    repromptChild: async () => { reprompts++; return undefined; },
  });
  const turn = open(runtime, { grant: { ...grant, maxCalls: 1, targets: ["pi"], model: "provider/model" } });
  const taskId = taskIdOf((await submit(runtime, turn, [runCall("append-original", "pi", { model: "provider/model" })]))[0]);
  await setImmediate();
  const [original] = children;
  const [before] = runtime.state(turn.tabId)!.tasks;
  const results = runtime.remainingResults(turn);
  const request = { taskId, action: "reprompt", prompt: "继续检查原会话中的遗漏。" };
  const model = submit(runtime, turn, [{ callId: "append-tool", tool: "vibe_control", input: request }]);
  await setImmediate();
  const card = runtime.controlTask(turn, request);

  strictEqual(appends.length, 1);
  const [[parent, task, tab, input]] = appends;
  strictEqual(parent, turn);
  strictEqual(task, taskId);
  strictEqual(tab, original.tabId);
  strictEqual(input.signal, original.input.signal);
  strictEqual(input.scope, original.input.scope);
  strictEqual(input.run, original.input.run);
  deepStrictEqual(input.request, { ...original.input.request, prompt: request.prompt });
  confirmAppend(true);

  const accepted = { ok: true, taskId, action: "reprompt", status: "accepted" };
  deepStrictEqual((await model)[0].result, accepted);
  deepStrictEqual(await card, accepted);
  deepStrictEqual(await runtime.controlTask(turn, request), accepted);
  strictEqual(appends.length, 1);
  strictEqual(reprompts, 0);
  strictEqual(prepared.length, 1);
  deepStrictEqual(stops, []);
  strictEqual(original.input.signal.aborted, false);
  deepStrictEqual(runtime.state(turn.tabId)?.tasks[0], before);

  original.finish({ status: "end", sessionId: "original-native-session", content: "追加后的原会话结果" });
  const [result] = await results;
  strictEqual(result.taskId, taskId);
  strictEqual(result.childTabId, original.tabId);
  strictEqual(result.sessionId, "original-native-session");
  strictEqual(result.summary, "追加后的原会话结果");
  deepStrictEqual(await runtime.remainingResults(turn), []);
  ok(states.every(state => state.tabId === turn.tabId && state.turnId === turn.turnId && state.userMessageId === turn.userMessageId));
});

for (const cli of ["pi", "dsh"] as const) {
  test(`${cli} 无法原生追加时等待旧尝试退出，迟到事件不覆盖续跑结果`, async () => {
    type RepromptInput = Parameters<NonNullable<VibeRuntimeDeps["repromptChild"]>>[3];
    const continuations: { taskId: string; tabId: string; input: RepromptInput; finish: (final: VibeFinal) => void }[] = [];
    let appends = 0;
    const { runtime, children, stops } = createHarness({
      tryAppendChild: async () => { appends++; return false; },
      repromptChild: async (_turn, taskId, tabId, input) => new Promise<VibeFinal>(finish => {
        input.onStarted();
        continuations.push({ taskId, tabId, input, finish });
      }),
    });
    const turn = open(runtime, { grant: { ...grant, maxCalls: 1 } });
    const taskId = taskIdOf((await submit(runtime, turn, [runCall("reprompt-running", cli)]))[0]);
    await setImmediate();
    const original = children[0];
    const resultsPromise = runtime.remainingResults(turn);
    const reprompt = { taskId, action: "reprompt" as const, prompt: "继续检查遗漏的边界并报告证据。" };
    deepStrictEqual(await runtime.controlTask(turn, reprompt), {
      ok: true, taskId, action: "reprompt", status: "accepted",
    });
    strictEqual(appends, cli === "pi" ? 1 : 0);
    deepStrictEqual(stops, [original.tabId]);
    strictEqual(continuations.length, 0);

    original.finish({ status: "end", sessionId: "stale-session", content: "旧尝试迟到结果" });
    await setImmediate();
    strictEqual(continuations.length, 1);
    strictEqual(continuations[0].taskId, taskId);
    strictEqual(continuations[0].tabId, original.tabId);
    strictEqual(continuations[0].input.request.prompt, reprompt.prompt);
    original.input.onWaitingUser("旧尝试的迟到问题");
    continuations[0].finish({ status: "end", sessionId: "continued-session", content: "续跑完成" });

    const [result] = await resultsPromise;
    strictEqual(result.taskId, taskId);
    strictEqual(result.status, "completed");
    strictEqual(result.sessionId, "continued-session");
    strictEqual(result.summary, "续跑完成");
    strictEqual(runtime.state(turn.tabId)?.tasks[0].unresolved, undefined);
    deepStrictEqual(await runtime.remainingResults(turn), []);
  });
}

for (const failureMode of ["回执异常", "缺少发送核验", "发送前档案修订变化"] as const) {
  test(`原生追加${failureMode}时控制失败，重复请求不会另行发送或续派`, async () => {
    let appends = 0;
    let reprompts = 0;
    let profileRevision = "profile-revision-1";
    const { runtime, deps, children, stops } = createHarness({
      tryAppendChild: async (_turn, _taskId, _tabId, input) => {
        appends++;
        if (failureMode === "缺少发送核验") return true;
        if (failureMode === "发送前档案修订变化") profileRevision = "profile-revision-2";
        await input.verifyBeforeSend();
        if (failureMode === "回执异常") throw new Error("原生追加回执丢失");
        return true;
      },
      repromptChild: async () => { reprompts++; return undefined; },
    });
    const validate = deps.validate;
    deps.validate = async request => {
      const result = await validate(request);
      return result.ok ? { ...result, value: { ...result.value, profileRevision } } : result;
    };
    const turn = open(runtime, { grant });
    const taskId = taskIdOf((await submit(runtime, turn, [runCall("unconfirmed-append")]))[0]);
    await setImmediate();
    const request = { taskId, action: "reprompt", prompt: "补查尚未覆盖的条件。" };
    const rejected = { ok: false, taskId, action: "reprompt", code: "CONTROL_UNAVAILABLE" };
    deepStrictEqual(await runtime.controlTask(turn, request), rejected);
    deepStrictEqual(await runtime.controlTask(turn, request), rejected);
    strictEqual(appends, 1);
    strictEqual(runtime.state(turn.tabId)?.tasks[0].status, "running");
    deepStrictEqual(stops, []);
    children[0].finish({ status: "end", sessionId: "unchanged-session", content: "原任务完成" });
    strictEqual((await runtime.remainingResults(turn))[0].summary, "原任务完成");
    strictEqual(reprompts, 0);
    deepStrictEqual(await runtime.remainingResults(turn), []);
  });
}

for (const race of ["stop", "close", "settlement"] as const) {
  test(`原生追加核验期间遇到 ${race}，迟到的未发送回执不会续派`, async () => {
    let finishAppend!: (sent: boolean) => void;
    const receipt = new Promise<boolean>(resolve => { finishAppend = resolve; });
    let appendInput: Parameters<NonNullable<VibeRuntimeDeps["tryAppendChild"]>>[3] | undefined;
    let reprompts = 0;
    const closed: string[] = [];
    const { runtime, children, stops } = createHarness({
      tryAppendChild: async (_turn, _taskId, _tabId, input) => {
        appendInput = input;
        return receipt;
      },
      repromptChild: async () => { reprompts++; return undefined; },
      closeChild: async (_turn, _taskId, tabId) => { closed.push(tabId); },
    });
    const turn = open(runtime, { grant });
    const taskId = taskIdOf((await submit(runtime, turn, [runCall("racing-append")]))[0]);
    await setImmediate();
    const [original] = children;
    const control = { taskId, action: "reprompt", prompt: "补查这个任务的剩余边界。" };
    const pending = runtime.controlTask(turn, control);
    await setImmediate();
    ok(appendInput);
    const results = runtime.remainingResults(turn);
    const concurrent = race === "settlement" ? undefined : runtime.controlTask(turn, { taskId, action: race });
    original.finish(race === "settlement"
      ? { status: "end", sessionId: "completed-session", content: "按原尝试完成" }
      : { status: "stopped", sessionId: "stopped-session" });
    strictEqual((await results)[0].status, race === "settlement" ? "completed" : "cancelled");
    if (concurrent) strictEqual((await concurrent).ok, true);
    await rejects(appendInput.verifyBeforeSend(), { code: "NOT_AUTHORIZED" });
    finishAppend(false);
    deepStrictEqual(await pending, { ok: false, taskId, action: "reprompt", code: "CONTROL_UNAVAILABLE" });
    deepStrictEqual(stops, race === "settlement" ? [] : [original.tabId]);
    deepStrictEqual(closed, race === "close" ? [original.tabId] : []);
    strictEqual(reprompts, 0);
    deepStrictEqual(await runtime.remainingResults(turn), []);
  });
}

test("控制按父轮归属隔离，重复中止与关闭幂等且关闭等待子执行结算", async () => {
  const closed: string[] = [];
  const { runtime, children, stops } = createHarness({ closeChild: async (_turn, _taskId, tabId) => { closed.push(tabId); } });
  const turn = open(runtime, { grant });
  const taskId = taskIdOf((await submit(runtime, turn, [runCall("controlled-child")]))[0]);
  await setImmediate();
  const foreign = open(runtime, { tabId: "foreign-parent", grant });
  deepStrictEqual(await runtime.controlTask(foreign, { taskId, action: "stop" }), {
    ok: false, taskId, action: "stop", code: "TASK_NOT_FOUND",
  });

  const stop = { taskId, action: "stop" as const };
  const [firstStop, repeatedStop] = await Promise.all([runtime.controlTask(turn, stop), runtime.controlTask(turn, stop)]);
  deepStrictEqual(repeatedStop, firstStop);
  deepStrictEqual(stops, [children[0].tabId]);
  strictEqual(runtime.state(turn.tabId)?.tasks[0].status, "stopping");

  const close = { taskId, action: "close" as const };
  const closeResult = runtime.controlTask(turn, close);
  children[0].finish({ status: "stopped", sessionId: null });
  deepStrictEqual(await closeResult, { ok: true, taskId, action: "close", status: "accepted" });
  deepStrictEqual(closed, [children[0].tabId]);
  strictEqual(runtime.state(turn.tabId)?.tasks[0].status, "cancelled");
  strictEqual(runtime.state(turn.tabId)?.tasks[0].tabClosed, true);
  deepStrictEqual(await runtime.controlTask(turn, close), { ok: true, taskId, action: "close", status: "accepted" });
  deepStrictEqual(closed, [children[0].tabId]);
});

test("关闭释放失败后发布更高序号的原卡状态，允许关闭重试且不重复结算", async () => {
  let failRelease!: (error: Error) => void;
  const release = new Promise<void>((_resolve, reject) => { failRelease = reject; });
  const closes: { turn: VibeTurn; taskId: string; tabId: string }[] = [];
  const { runtime, deps, states, children, stops } = createHarness({
    closeChild: async (turn, taskId, tabId) => {
      closes.push({ turn, taskId, tabId });
      if (closes.length === 1) await release;
    },
  });
  const turn = open(runtime, { grant });
  const [targetId, siblingId] = (await submit(runtime, turn, [runCall("close-target"), runCall("close-sibling")])).map(taskIdOf);
  await setImmediate();
  const [target, sibling] = children;
  const publishedControls: ReturnType<typeof runtime.availableControls>[] = [];
  const publish = deps.publish;
  deps.publish = state => {
    publish(state);
    publishedControls.push(runtime.availableControls(turn, targetId));
  };
  const request = { taskId: targetId, action: "close" };
  const call = { callId: "first-close", tool: "vibe_control", input: request } as const;
  const first = runtime.controlTask(turn, request);
  const duplicate = submit(runtime, turn, [call]);
  target.finish({ status: "stopped", sessionId: "target-session" });
  await setImmediate();

  const before = states.at(-1);
  ok(before);
  strictEqual(before.tasks[0].status, "cancelled");
  deepStrictEqual(publishedControls.at(-1), []);
  const binding = { turn, taskId: targetId, tabId: target.tabId };
  deepStrictEqual(closes, [binding]);
  const wait = { callId: "target-final", tool: "vibe_wait", input: { taskId: targetId, timeoutMs: 0 } } as const;
  const [final] = await submit(runtime, turn, [wait]);
  deepStrictEqual(final.result, before.tasks[0]);

  failRelease(Object.assign(new Error("释放未确认"), { code: "CHILD_RELEASE_FAILED" }));
  const rejected = { ok: false, taskId: targetId, action: "close", code: "CONTROL_UNAVAILABLE" };
  deepStrictEqual(await first, rejected);
  deepStrictEqual(await duplicate, [{ callId: call.callId, tool: call.tool, result: rejected }]);
  deepStrictEqual((await submit(runtime, turn, [call]))[0]?.result, rejected);
  deepStrictEqual(closes, [binding]);
  const after = states.at(-1);
  ok(after && after.sequence > before.sequence);
  strictEqual(after.turnId, turn.turnId);
  strictEqual(after.userMessageId, turn.userMessageId);
  deepStrictEqual(after.tasks, before.tasks);
  strictEqual(after.tasks[0].childTabId, target.tabId);
  strictEqual(after.tasks[0].tabClosed, undefined);
  strictEqual(after.tasks[1].status, "running");
  deepStrictEqual(publishedControls.at(-1), ["close"]);
  deepStrictEqual(runtime.state(turn.tabId, turn.turnId), after);

  const accepted = { ok: true, taskId: targetId, action: "close", status: "accepted" };
  deepStrictEqual(await Promise.all([runtime.controlTask(turn, request), runtime.controlTask(turn, request)]), [accepted, accepted]);
  deepStrictEqual(await runtime.controlTask(turn, request), accepted);
  deepStrictEqual(closes, [binding, binding]);
  deepStrictEqual(stops, [target.tabId]);
  strictEqual(states.at(-1)?.tasks[0].tabClosed, true);
  deepStrictEqual(publishedControls.at(-1), []);
  sibling.finish({ status: "end", sessionId: "sibling-session", content: "兄弟任务已完成" });
  deepStrictEqual((await runtime.remainingResults(turn)).map(result => [result.taskId, result.summary]), [[siblingId, "兄弟任务已完成"]]);
  deepStrictEqual(await runtime.remainingResults(turn), []);
});

for (const invalidate of ["父轮撤销", "子 Tab 解绑"] as const) {
  test(`关闭释放失败遇到${invalidate}时不会恢复关闭入口`, async () => {
    let finishRelease!: () => void;
    const release = new Promise<void>(resolve => { finishRelease = resolve; });
    let closes = 0;
    const { runtime, states, children } = createHarness({
      closeChild: async () => {
        closes++;
        await release;
        throw Object.assign(new Error("释放未确认"), { code: "CHILD_RELEASE_FAILED" });
      },
    });
    const turn = open(runtime, { grant });
    const taskId = taskIdOf((await submit(runtime, turn, [runCall("close-invalidated")]))[0]);
    await setImmediate();
    const [{ tabId, finish }] = children;
    const request = { taskId, action: "close" };
    const pending = runtime.controlTask(turn, request);
    finish({ status: "stopped", sessionId: "stopped-session" });
    await setImmediate();
    strictEqual(closes, 1);

    if (invalidate === "父轮撤销") runtime.revoke(turn.tabId);
    else runtime.close(tabId);
    const before = states.at(-1);
    finishRelease();
    deepStrictEqual(await pending, { ok: false, taskId, action: "close", code: "CONTROL_UNAVAILABLE" });
    deepStrictEqual(runtime.availableControls(turn, taskId), []);
    if (invalidate === "父轮撤销") {
      strictEqual(states.at(-1), before);
      strictEqual(before?.revoked, true);
    }
    strictEqual((await runtime.controlTask(turn, request)).ok, false);
    strictEqual(closes, 1);
  });
}

test("终态任务可在同一授权与目录绑定下续接，续跑结果只回传一次", async () => {
  type RepromptInput = Parameters<NonNullable<VibeRuntimeDeps["repromptChild"]>>[3];
  let continuation: { input: RepromptInput; finish: (final: VibeFinal) => void } | undefined;
  const scope = ["/workspace/src/owned"];
  const { runtime, children, permissionChecks } = createHarness({
    repromptChild: async (_turn, _taskId, _tabId, input) => new Promise<VibeFinal>(finish => {
      input.onStarted();
      continuation = { input, finish };
    }),
  });
  const turn = open(runtime, { grant: {
    ...grant, permission: "write", maxCalls: 1, writeScopes: { "reusable-write": scope },
  } });
  const taskId = taskIdOf((await submit(runtime, turn, [runCall("reusable-write")]))[0]);
  await setImmediate();
  children[0].finish({ status: "end", sessionId: "original-session", content: "初次结果" });
  strictEqual((await runtime.remainingResults(turn))[0].summary, "初次结果");

  const result = await runtime.controlTask(turn, { taskId, action: "reprompt", prompt: "补查失败分支。" });
  strictEqual(result.ok, true);
  await setImmediate();
  ok(continuation);
  await continuation.input.verifyBeforeSend();
  strictEqual(continuation.input.request.prompt, "补查失败分支。");
  deepStrictEqual(continuation.input.scope.taskWriteRoots, scope);
  continuation.finish({ status: "end", sessionId: "continued-session", content: "续跑结果" });

  const [continued] = await runtime.remainingResults(turn);
  strictEqual(continued.taskId, taskId);
  strictEqual(continued.sessionId, "continued-session");
  strictEqual(continued.summary, "续跑结果");
  deepStrictEqual(await runtime.remainingResults(turn), []);
  ok(permissionChecks.some(check => JSON.stringify(check.scope.taskWriteRoots) === JSON.stringify(scope)));
});

test("补充提示词的重新授权失败时不停止当前任务也不安排续跑", async () => {
  let deny = false;
  let continuationCalls = 0;
  const { runtime, children, stops } = createHarness({
    checkPermission: () => deny ? { code: "NOT_AUTHORIZED", message: "权限已撤销" } : undefined,
    repromptChild: async () => {
      continuationCalls++;
      return { status: "end", sessionId: "unexpected" };
    },
  });
  const turn = open(runtime, { grant: { ...grant, maxCalls: 1 } });
  const taskId = taskIdOf((await submit(runtime, turn, [runCall("permission-recheck")]))[0]);
  await setImmediate();
  deny = true;

  deepStrictEqual(await runtime.controlTask(turn, {
    taskId, action: "reprompt", prompt: "补充检查。",
  }), { ok: false, taskId, action: "reprompt", code: "CONTROL_UNAVAILABLE" });
  strictEqual(runtime.state(turn.tabId)?.tasks[0].status, "running");
  deepStrictEqual(stops, []);
  strictEqual(continuationCalls, 0);
  children[0].finish({ status: "end", sessionId: "original-session", content: "原任务仍完成" });
  strictEqual((await runtime.remainingResults(turn))[0].summary, "原任务仍完成");
});
