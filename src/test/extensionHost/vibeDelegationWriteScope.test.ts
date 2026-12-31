import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import * as ts from "typescript";
import { createVibeDelegationHost } from "../../extensionHost/vibeDelegationHost";
import {
  resolveAutomaticVibeWriteScope,
  resolveVibeDelegationWriteScope,
} from "../../extensionHost/vibeDelegationWriteScope";
import type { PromptRunInput } from "../../promptRunTypes";
import type { VibeTurn } from "../../vibeDelegationRuntime";
import type { VibeWriteBoundary } from "../../extensionHost/vibeDelegationPermissions";

const turn = { workspaceKey: "bound-workspace" } as VibeTurn;

test("the formal Vibe host composition root supplies the production scope resolver", () => {
  const source = fs.readFileSync(path.resolve("src/extension.ts"), "utf8");
  const file = ts.createSourceFile("extension.ts", source, ts.ScriptTarget.Latest, true);
  const host = file.statements.find(statement => ts.isVariableStatement(statement)
    && statement.declarationList.declarations.some(declaration => ts.isIdentifier(declaration.name)
      && declaration.name.text === "vibeDelegationHost"));
  assert.ok(host && ts.isVariableStatement(host));

  const declaration = host.declarationList.declarations.find(item => ts.isIdentifier(item.name)
    && item.name.text === "vibeDelegationHost");
  assert.ok(declaration?.initializer && ts.isCallExpression(declaration.initializer));
  const options = declaration.initializer.arguments[0];
  assert.ok(options && ts.isObjectLiteralExpression(options));
  const resolver = options.properties.find(property => ts.isPropertyAssignment(property)
    && property.name.getText(file) === "resolveWriteScope");
  assert.ok(resolver && ts.isPropertyAssignment(resolver));
  assert.equal(resolver.initializer.getText(file), "resolveVibeWriteScope");
  const automaticResolver = options.properties.find(property => ts.isPropertyAssignment(property)
    && property.name.getText(file) === "resolveAutomaticWriteScope");
  assert.ok(automaticResolver && ts.isPropertyAssignment(automaticResolver));
  assert.equal(automaticResolver.initializer.getText(file), "resolveVibeAutomaticWriteScope");
});

test("canonicalizes confirmed workspace directories and rejects unsafe or ambiguous roots", t => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-write-scope-"));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
  const workspaceRoot = path.join(temporaryRoot, "workspace");
  const parentRoot = path.join(workspaceRoot, "src");
  const featureRoot = path.join(parentRoot, "feature");
  const outsideRoot = path.join(temporaryRoot, "outside");
  fs.mkdirSync(featureRoot, { recursive: true });
  fs.mkdirSync(outsideRoot);
  fs.symlinkSync(parentRoot, path.join(workspaceRoot, "source-alias"), "junction");
  fs.symlinkSync(outsideRoot, path.join(workspaceRoot, "outside-link"), "junction");

  let trusted = true;
  let parentBoundary: VibeWriteBoundary | undefined = { kind: "workspace-write", writableRoots: [parentRoot] };
  const result = (roots: string[]) => resolveVibeDelegationWriteScope({
    isTrusted: () => trusted,
    resolveWorkspaceRoot: key => key === turn.workspaceKey ? workspaceRoot : undefined,
    getParentBoundary: () => parentBoundary,
  }, turn, roots);

  assert.deepEqual(result(["src/feature"]), [fs.realpathSync.native(featureRoot)]);
  assert.deepEqual(result([fs.realpathSync.native(featureRoot)]), [fs.realpathSync.native(featureRoot)]);
  assert.deepEqual(result(["source-alias/feature"]), [fs.realpathSync.native(featureRoot)]);
  assert.deepEqual(result(["src/feature", "source-alias/feature"]), [fs.realpathSync.native(featureRoot)]);
  assert.equal(result(["."]), undefined);
  assert.deepEqual(result(["src"]), [fs.realpathSync.native(parentRoot)]);
  assert.equal(result(["missing"]), undefined);
  assert.equal(result(["../outside"]), undefined);
  assert.equal(result(["outside-link"]), undefined);
  assert.equal(result(["C:\\workspace\\src"]), undefined);
  assert.equal(result([path.join(temporaryRoot, "outside")]), undefined);

  parentBoundary = undefined;
  assert.equal(result(["src/feature"]), undefined, "缺少可信父轮写入上限时必须拒绝写目录");

  trusted = false;
  assert.equal(result(["src/feature"]), undefined);
  trusted = true;
  parentBoundary = { kind: "workspace-write", writableRoots: [outsideRoot] };
  assert.equal(result(["src/feature"]), undefined);
  parentBoundary = { kind: "read-only" };
  assert.equal(result(["src/feature"]), undefined);
});

test("automatic write scope uses the trusted workspace and narrows to a known writable parent boundary", t => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-auto-write-scope-"));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
  const workspaceRoot = path.join(temporaryRoot, "workspace");
  const parentRoot = path.join(workspaceRoot, "src");
  const outsideRoot = path.join(temporaryRoot, "outside");
  fs.mkdirSync(parentRoot, { recursive: true });
  fs.mkdirSync(outsideRoot);

  let trusted = true;
  const resolve = (parentBoundary?: VibeWriteBoundary) => resolveAutomaticVibeWriteScope({
    isTrusted: () => trusted,
    resolveWorkspaceRoot: key => key === turn.workspaceKey ? workspaceRoot : undefined,
  }, turn, parentBoundary);

  assert.equal(resolve(), undefined, "missing parent boundary does not prove parent write permission");
  assert.deepEqual(resolve({ kind: "workspace-write", writableRoots: [parentRoot] }), [fs.realpathSync.native(parentRoot)]);
  assert.deepEqual(resolve({ kind: "unrestricted" }), [fs.realpathSync.native(workspaceRoot)]);
  assert.equal(resolve({ kind: "read-only" }), undefined, "a known read-only parent cannot be elevated");
  assert.equal(resolve({ kind: "workspace-write", writableRoots: [outsideRoot] }), undefined);
  assert.deepEqual(resolve({ kind: "workspace-write", writableRoots: [temporaryRoot] }), [fs.realpathSync.native(workspaceRoot)],
    "a parent root above the workspace is narrowed to their intersection");

  trusted = false;
  assert.equal(resolve({ kind: "workspace-write", writableRoots: [parentRoot] }), undefined,
    "an untrusted workspace cannot receive automatic write authorization");
});

test("不同 callId 经宿主确认后把链接别名解析为重合范围并串行执行", async t => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-write-scope-host-"));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
  const workspaceRoot = path.join(temporaryRoot, "workspace");
  const featureRoot = path.join(workspaceRoot, "src", "feature");
  fs.mkdirSync(featureRoot, { recursive: true });
  fs.symlinkSync(featureRoot, path.join(workspaceRoot, "feature-link"), "junction");

  const proposalCalls = [
    { callId: "write-direct", tool: "vibe_run", input: { cli: "claude", prompt: "修改 feature 目录第一项。", revision: "child-revision" } },
    { callId: "write-alias", tool: "vibe_run", input: { cli: "claude", prompt: "修改 feature 目录第二项。", revision: "child-revision" } },
  ];
  const parent = { cli: "codex" as const, sessionId: "parent-session", configId: "parent-profile", identity: {} };
  const states: Record<string, unknown>[] = [];
  const childStarts: Array<{ prompt: string; roots: readonly string[] | undefined }> = [];
  const finishers: Array<() => void> = [];
  const startWaiters: Array<() => void> = [];
  let resolveBothQueued: () => void = () => undefined;
  const bothQueued = new Promise<void>(resolve => { resolveBothQueued = resolve; });
  let activeChildren = 0;
  let maximumActiveChildren = 0;
  let parentRuns = 0;
  let host!: ReturnType<typeof createVibeDelegationHost>;
  host = createVibeDelegationHost({
    prepareChild: () => ({
      tabId: `child-${childStarts.length + 1}`,
      run: async input => {
        childStarts.push({ prompt: input.request.prompt, roots: input.scope.taskWriteRoots });
        activeChildren++;
        maximumActiveChildren = Math.max(maximumActiveChildren, activeChildren);
        input.onStarted();
        startWaiters[childStarts.length - 1]?.();
        await new Promise<void>(resolve => finishers.push(resolve));
        activeChildren--;
        return { status: "end" as const, sessionId: `child-session-${childStarts.length}`, content: "完成" };
      },
    }),
    stopChild: () => undefined,
    checkPermission: () => undefined,
    getTarget: tabId => tabId === "parent-tab" ? parent : undefined,
    getWorkspaceKey: () => "workspace",
    readConfigRevision: async () => "parent-revision",
    resolveWriteScope: (turn, roots) => resolveVibeDelegationWriteScope({
      isTrusted: () => true,
      resolveWorkspaceRoot: workspaceKey => workspaceKey === "workspace" ? workspaceRoot : undefined,
      getParentBoundary: currentTurn => host.getParentBoundary(currentTurn),
    }, turn, roots),
    validate: async () => ({ ok: true as const, value: {
      workspaceKey: "workspace", configId: "claude-profile", model: null, thinkingMode: null,
      requiresSessionVerification: false,
    } }),
    listClis: async () => [],
    getOptions: async () => ({}),
    runPrompt: async (input: PromptRunInput) => {
      parentRuns++;
      let content = "汇总完成";
      let parentWriteBoundary: VibeWriteBoundary | undefined;
      if (parentRuns === 1) {
        const challenge = /\[vibe_tool_calls:([^\]]+)\]/u.exec(input.modelPrompt)?.[1];
        assert.ok(challenge);
        content = `[vibe_tool_calls:${challenge}]\n${JSON.stringify(proposalCalls)}\n[/vibe_tool_calls]`;
        parentWriteBoundary = { kind: "workspace-write", writableRoots: [workspaceRoot] };
      }
      input.onVibeFinal?.({ status: "end", sessionId: parent.sessionId, content, parentWriteBoundary });
    },
    openTab: async () => undefined,
    send: state => {
      states.push(state as unknown as Record<string, unknown>);
      const tasks = (state as unknown as { tasks?: Array<{ status?: string }> }).tasks ?? [];
      if (tasks.length === 2 && tasks.some(task => task.status === "queued")) resolveBothQueued();
    },
  } as Parameters<typeof createVibeDelegationHost>[0]);

  const prompt = "自选两个 CLI 协助修改两个目录项目，先给我看方案。";
  await host.runUserPrompt({
    displayPrompt: prompt, modelPrompt: prompt, contextTags: [], preloadedUserMessageId: "alias-scope-message",
  }, { targetTabId: "parent-tab", performanceMode: "vibe" }, {
    originalPrompt: prompt, isAppend: false, expectedTabId: "parent-tab",
  });
  const proposalState = states.find(state => state.proposal);
  assert.ok(proposalState, JSON.stringify(states));
  const turnId = proposalState.turnId as string;
  const proposalId = (proposalState.proposal as { id: string }).id;
  const firstStarted = new Promise<void>(resolve => { startWaiters[0] = resolve; });
  const secondStarted = new Promise<void>(resolve => { startWaiters[1] = resolve; });

  const approval = host.handleMessage({
    type: "vibeDelegationGrant", tabId: "parent-tab", turnId, proposalId,
    writeScopes: { "write-direct": ["src/feature"], "write-alias": ["feature-link"] },
  });
  await firstStarted;
  await bothQueued;

  assert.equal(childStarts.length, 1);
  assert.equal(maximumActiveChildren, 1);
  const queuedState = states.at(-1)?.tasks as Array<{ status: string }>;
  assert.deepEqual(queuedState.map(task => task.status).sort(), ["queued", "running"]);

  finishers[0]();
  await secondStarted;
  assert.equal(childStarts.length, 2);
  assert.equal(maximumActiveChildren, 1);
  const canonicalFeatureRoot = fs.realpathSync.native(featureRoot);
  assert.deepEqual(childStarts.map(child => child.roots), [[canonicalFeatureRoot], [canonicalFeatureRoot]]);
  assert.deepEqual(childStarts.map(child => child.prompt).sort(), [
    "修改 feature 目录第一项。", "修改 feature 目录第二项。",
  ]);

  finishers[1]();
  await approval;
  assert.equal(activeChildren, 0);
  assert.equal(maximumActiveChildren, 1);
  assert.equal(parentRuns, 3);
});

test("宿主批准前以生产解析器复核信任和父轮写入上限", async t => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-write-scope-recheck-"));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
  const workspaceRoot = path.join(temporaryRoot, "workspace");
  const parentRoot = path.join(workspaceRoot, "src");
  const featureRoot = path.join(parentRoot, "feature");
  fs.mkdirSync(featureRoot, { recursive: true });

  for (const failure of ["trust", "parent-boundary"] as const) {
    await t.test(`${failure} 在首次解析成功后失效`, async () => {
      let trusted = true;
      let parentBoundary: VibeWriteBoundary = { kind: "workspace-write", writableRoots: [parentRoot] };
      let resolverCalls = 0;
      let childStarts = 0;
      const states: Record<string, unknown>[] = [];
      const parent = { cli: "codex" as const, sessionId: "parent-session", configId: "parent-profile", identity: {} };
      let host!: ReturnType<typeof createVibeDelegationHost>;

      host = createVibeDelegationHost({
        prepareChild: () => ({
          tabId: "child-tab",
          run: async () => {
            childStarts++;
            return { status: "end" as const, sessionId: "child-session", content: "完成" };
          },
        }),
        stopChild: () => undefined,
        checkPermission: () => undefined,
        getTarget: tabId => tabId === "parent-tab" ? parent : undefined,
        getWorkspaceKey: () => "workspace",
        readConfigRevision: async () => "parent-revision",
        resolveWriteScope: (currentTurn, roots) => {
          resolverCalls++;
          const resolved = resolveVibeDelegationWriteScope({
            isTrusted: () => trusted,
            resolveWorkspaceRoot: key => key === "workspace" ? workspaceRoot : undefined,
            getParentBoundary: () => parentBoundary,
          }, currentTurn, roots);
          if (resolverCalls === 1) {
            if (failure === "trust") trusted = false;
            else parentBoundary = { kind: "read-only" };
          }
          return resolved;
        },
        validate: async () => ({ ok: true as const, value: {
          workspaceKey: "workspace", configId: "claude-profile", model: null, thinkingMode: null,
          requiresSessionVerification: false,
        } }),
        listClis: async () => [],
        getOptions: async () => ({}),
        runPrompt: async (input: PromptRunInput) => {
          const challenge = /\[vibe_tool_calls:([^\]]+)\]/u.exec(input.modelPrompt)?.[1];
          assert.ok(challenge);
          const proposal = [{ callId: "write-one", tool: "vibe_run", input: {
            cli: "claude", prompt: "修改 feature 目录中的文件。", revision: "child-revision",
          } }];
          input.onVibeFinal?.({ status: "end", sessionId: parent.sessionId,
            content: `[vibe_tool_calls:${challenge}]\n${JSON.stringify(proposal)}\n[/vibe_tool_calls]`,
            parentWriteBoundary: { kind: "workspace-write", writableRoots: [workspaceRoot] } });
        },
        openTab: async () => undefined,
        send: state => states.push(state as unknown as Record<string, unknown>),
      } as Parameters<typeof createVibeDelegationHost>[0]);

      const prompt = "自选两个 CLI 协助修改 feature 目录，先给我看方案。";
      await host.runUserPrompt({ displayPrompt: prompt, modelPrompt: prompt, contextTags: [],
        preloadedUserMessageId: `recheck-${failure}` }, { targetTabId: "parent-tab", performanceMode: "vibe" }, {
        originalPrompt: prompt, isAppend: false, expectedTabId: "parent-tab",
      });
      const proposalState = states.find(state => state.proposal);
      assert.ok(proposalState, JSON.stringify(states));
      const turnId = proposalState.turnId as string;
      const proposalId = (proposalState.proposal as { id: string }).id;

      await host.handleMessage({
        type: "vibeDelegationGrant", tabId: "parent-tab", turnId, proposalId,
        writeScopes: { "write-one": ["src/feature"] },
      });

      assert.equal(resolverCalls, 2, "production scope is resolved once from the confirmation and rechecked before approval");
      assert.equal(childStarts, 0, "invalidated trust or parent write authority prevents child startup");
      assert.equal((states.at(-1)?.error as { code?: string } | undefined)?.code, "NOT_AUTHORIZED");
    });
  }
});
