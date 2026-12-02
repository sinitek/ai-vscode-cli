import assert = require("node:assert/strict");
import test = require("node:test");
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLoopPlusReviewMaterials } from "../../extensionHost/loopPlusReviewMaterials";
import type { LoopPlusAttemptRequest } from "../../extensionHost/loopPlusOrchestration";
import { buildLoopPlusFinishEventId, createLoopPlusScheduler } from "../../loopPlusScheduler";
import type { LoopTaskRecord } from "../../loopTaskStore";
import { captureReviewOutputScope } from "../../loopPlusReviewScope";
import type { CloneReviewMaterial, CloneReviewRoute } from "../../loopplusclonereview";
import { createCodexReviewTransport, codexReviewConfigDigest } from "../../extensionHost/loopplusclonereviewcodextransport";
import { LoopPlusCloneReviewRunner } from "../../extensionHost/loopplusclonereviewrunner";
import type { TaskRunRecord } from "../../promptRunState";
import { loopPlusAcceptanceChecksFixture } from "../loopPlusAcceptFixture";
import { getLoopPlusAdditionalAcceptanceCriteria } from "../../loopPlusAcceptancePolicy";
import type { ChatMessage } from "../../webview/types";

test("local preview scope follows selected output and ordinary user paths", () => {
  assert.deepEqual(captureReviewOutputScope("完成 `docs/start.md` 和 usage.md。", ["ui_aesthetics"], "ui")?.previewFiles.map(item => item.path), ["docs/start.md", "usage.md"]);
  assert.equal(captureReviewOutputScope("review sample.md", undefined, "ui"), undefined);
  assert.equal(captureReviewOutputScope("review sample.md", [], "system_default")?.previewFiles.length, 1);
  for (const path of ["../a.md", "/tmp/a.md", "src\\a.md", "src/logs/a.md", "src/secret.md", "src/con.md"]) {
    assert.equal(captureReviewOutputScope(path, ["ui_aesthetics"], "ui")?.previewFiles.length ?? 0, 0, path);
  }
});

test("Grok file delivery retries Git failures and tolerates a ten-second read within the batch deadline", { skip: process.platform === "win32" }, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "loopplus-grok-git-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", root]);
  execFileSync("git", ["-C", root, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-qm", "baseline"]);
  const bin = join(root, "bin");
  mkdirSync(bin);
  const shim = join(bin, "git");
  const attempts = join(root, ".git", "review-attempts");
  writeFileSync(shim, [
    "#!/bin/sh",
    'ledger="$3/.git/review-attempts"',
    'printf "read\\n" >> "$ledger"',
    'count=$(wc -l < "$ledger")',
    '[ "$count" -lt 3 ] && exit 128',
    '[ "$count" -eq 3 ] && sleep 10',
    'PATH="${PATH#*:}" exec git "$@"',
    "",
  ].join("\n"), { mode: 0o700 });
  const oldPath = process.env.PATH!;
  process.env.PATH = bin + ":" + oldPath;
  t.after(() => { process.env.PATH = oldPath; });

  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const task = { id: "parent", cli: "grok", status: "running", workspaceKey: "workspace", sessionId: "main",
    subTasks: [], loopPlus: scheduler.snapshot(),
    loopPlusAcceptancePlan: { id: "plan", name: "加强方案", checks: ["maintainability", "performance", "ui_aesthetics"], otherText: "", systemDefault: false },
  } as unknown as LoopTaskRecord;
  const route: CloneReviewRoute = { cli: "grok", mainSessionId: "main", model: "grok", thinking: "low", configDigest: "a".repeat(64) };
  const owner = { taskId: task.id, target: { cli: "grok" as const, tabId: "tab", sessionId: "main" } };
  const service = createLoopPlusReviewMaterials();
  await service.issue(task, "tab", root, route, captureReviewOutputScope("编写冒泡排序", task.loopPlusAcceptancePlan!.checks, "plan")!);
  const subtaskId = "sort", attemptId = "lp1-sort", writeFiles = ["tmp/bubble_sort.py"];
  scheduler.dispatch([{ subtaskId, attemptId, writeFiles }]);
  task.loopPlus = scheduler.snapshot();
  task.subTasks.push({ id: subtaskId, title: "排序", status: "completed", taskType: "backend", writeFiles });
  mkdirSync(join(root, "tmp"));
  writeFileSync(join(root, writeFiles[0]), "def sort(items): return sorted(items)\n");
  service.observeCompletion({ taskId: task.id, subtaskId, attemptId, writeFiles, targetCli: "grok", round: 1, title: "", prompt: "", modelPrompt: "" },
    { id: "run", cli: "grok", status: "end", taskRole: "subtask", loopTaskId: task.id, loopSubtaskId: subtaskId, loopAttemptId: attemptId,
      loopRound: 1, sessionId: "child", startedAt: 1, endedAt: 2, durationMs: 1, prompt: "" }, task);
  scheduler.finish({ subtaskId, attemptId, outcome: "completed" });
  task.loopPlus = scheduler.snapshot();
  const input = { parentTaskId: task.id, reviewRunId: "review", events: [{ subtaskId, attemptId, eventId: buildLoopPlusFinishEventId(subtaskId, attemptId) }],
    route, expiresAt: Date.now() + 20_000, signal: new AbortController().signal };
  const reasons: string[] = [];
  const observe = (request: typeof input) => service.observeVersion(request, owner, task, root, reason => reasons.push(reason));
  assert.equal(await observe(input), true, reasons.join(", "));
  assert.match(service.readApprovedMaterial(input, owner, task, root)!.snapshot.materials[0].evidence[1].text, /tmp\/bubble_sort\.py/u);
  assert.deepEqual(reasons.splice(0), ["material-git-retry", "material-git-retry"]);
  assert.equal(readFileSync(attempts, "utf8"), "read\n".repeat(4));

  writeFileSync(shim, "#!/bin/sh\nexec sleep 10\n");
  const stop = new AbortController();
  const cancelled = observe({ ...input, signal: stop.signal });
  setTimeout(() => stop.abort(), 50);
  assert.equal(await cancelled, false);

  writeFileSync(shim, '#!/bin/sh\nprintf "failed\\n" >> "$3/.git/review-attempts"\nexit 128\n');
  assert.equal(await observe({ ...input, expiresAt: Date.now() + 150, signal: new AbortController().signal }), false);
  assert.deepEqual(reasons.splice(0), ["cancelled", "timeout"]);
  assert.equal(readFileSync(attempts, "utf8"), "read\n".repeat(4) + "failed\n");

  assert.equal(await observe(input), true, "an ordinary frozen delivery can be rechecked during a Git outage");
  assert.ok(service.readApprovedMaterial(input, owner, task, root));
  assert.deepEqual(reasons.splice(0), ["material-git-retry", "material-git-retry", "material-git-unavailable"]);
  assert.equal(readFileSync(attempts, "utf8"), "read\n".repeat(4) + "failed\n".repeat(4));

  const noGit = { ...input, signal: new AbortController().signal };
  process.env.PATH = join(root, "missing-bin");
  assert.equal(await observe(noGit), true, "missing Git executable still freezes an ordinary delivery");
  assert.deepEqual(reasons.splice(0), ["material-git-unavailable"]);
  assert.equal(await observe(noGit), true, "no subsequent Git call is required for this snapshot");
  assert.deepEqual(reasons, []);
  assert.ok(service.readApprovedMaterial(noGit, owner, task, root));

  process.env.PATH = oldPath;
  execFileSync("git", ["-C", root, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-qm", "replacement"]);
  assert.equal(await observe(input), false, "a successfully read, different HEAD invalidates the original snapshot");
  assert.equal(service.readApprovedMaterial(input, owner, task, root), undefined);
  writeFileSync(join(root, writeFiles[0]), "changed after the directory-based freeze");
  assert.equal(await observe(noGit), false, "directory-based verification still detects a changed delivery");
  assert.equal(service.readApprovedMaterial(noGit, owner, task, root), undefined);
  assert.deepEqual(reasons, ["material-drift", "material-drift"]);
});

test("cold recovery freezes nine confirmed deliveries including temporary paths, large files and legacy sessions", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "loopplus-recover-materials-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".tmp/present"), { recursive: true });
  writeFileSync(join(root, ".tmp/present/private-output"), "fixture-private-content");
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 10 });
  const runs: TaskRunRecord[] = [];
  const messages: ChatMessage[] = [];
  const task = { id: "parent", cli: "codex", status: "running", workspaceKey: "workspace", sessionId: "main-session",
    subTasks: [], loopPlus: scheduler.snapshot() } as unknown as LoopTaskRecord;
  const events = Array.from({ length: 9 }, (_, i) => {
    const subtaskId = "delivery-" + i, attemptId = subtaskId + "-1", sessionId = "child-" + i;
    const detail = "已提交本项调查或文件交付 " + i;
    const writeFiles = i === 0 ? [] : i === 1 ? [join(root, ".tmp/present"), join(root, ".tmp/removed"), join(root, ".tmp")] : Array.from({ length: i === 2 ? 8 : 3 }, (_, n) => {
      const filename = `code-${i}-${n}.ts`;
      writeFileSync(join(root, filename), "fixture-private-content".repeat(n === 0 ? 2000 : 1));
      return filename;
    });
    task.subTasks.push({ id: subtaskId, title: subtaskId, status: "completed", taskType: i === 0 ? "general" : "backend",
      writeFiles, executionSession: { cli: "codex", configId: null, sessionId } });
    scheduler.dispatch([{ subtaskId, attemptId, writeFiles }]);
    scheduler.finish({ subtaskId, attemptId, outcome: "completed", detail });
    runs.push({ id: subtaskId, cli: "codex", taskRole: "subtask", status: "end", loopTaskId: task.id,
      loopSubtaskId: subtaskId, loopAttemptId: attemptId, sessionId, loopRound: 1, prompt: "", startedAt: 5, endedAt: 9, durationMs: 4,
      ...(i > 0 ? { loopPlusNativeFinal: true } : {}) });
    messages.push({ id: subtaskId, role: "assistant", taskRole: "subtask", loopTaskId: task.id, loopSubtaskId: subtaskId, loopAttemptId: attemptId,
      createdAt: 7, loopRound: 1, codexFinalAnswer: true, content: detail });
    return { subtaskId, attemptId, eventId: buildLoopPlusFinishEventId(subtaskId, attemptId) };
  });
  scheduler.prepareReviewBatch(4, () => true);
  task.loopPlus = scheduler.snapshot();
  const owner = { taskId: task.id, target: { tabId: "main", cli: "codex" as const, sessionId: task.sessionId! } };
  const route: CloneReviewRoute = { cli: "codex", mainSessionId: "main-session", configDigest: "a".repeat(64), model: "gpt-6.2-sol", thinking: "low" };
  const input = { parentTaskId: task.id, reviewRunId: "recover", route, events, signal: new AbortController().signal, expiresAt: null };
  const scope = captureReviewOutputScope("核对交付", [], "system_default")!;
  let storeReads = 0;
  const service = createLoopPlusReviewMaterials({
    readRuns: () => { storeReads++; return runs; },
    readMessages: (_cli, sessionId) => sessionId === "child-0" ? [messages[0]] : [],
  });
  const observe = (request = input) => service.observeVersion(request, owner, task, root);
  await service.issue(task, "main", root, route, scope);
  const original = { ...messages[0] };
  for (const override of [{ codexFinalAnswer: false }, { loopAttemptId: "other" }, { createdAt: 10 }, { content: "old report" }]) {
    Object.assign(messages[0], original, override);
    assert.equal(await observe(), false);
  }
  Object.assign(messages[0], original);
  runs[0].sessionId = "wrong-session";
  assert.equal(await observe(), false);
  runs[0].sessionId = "child-0";
  const currentReview = scheduler.snapshot().currentReview!;
  task.loopPlus = { ...scheduler.snapshot(), currentReview: { ...currentReview, outcome: "unconfirmed" } };
  assert.equal(await observe(), false);
  task.loopPlus = scheduler.snapshot();
  storeReads = 0;
  assert.equal(await observe(), true);
  assert.equal(storeReads, 1);
  const nextDay = Date.now() + 24 * 60 * 60_000;
  t.mock.method(Date, "now", () => nextDay);
  assert.equal(await observe(), true, "an active frozen batch can revalidate its materials after the idle permit would expire");
  const frozen = service.readApprovedMaterial(input, owner, task, root)!;
  assert.deepEqual(frozen.snapshot.materials.map(item => item.event), events);
  assert.match(frozen.snapshot.materials[1].evidence[1].text, /目录存在/u);
  assert.match(frozen.snapshot.materials[1].evidence[2].text, /不存在/u);
  assert.match(frozen.snapshot.materials[2].evidence[1].text, /文件存在/u);
  assert.doesNotMatch(JSON.stringify(frozen.snapshot), /fixture-private-content/u);
  writeFileSync(join(root, ".tmp", "unrelated.tmp"), "concurrent temporary output");
  assert.equal(await observe(), true, "a directory presence check tracks its identity, independent of its children");
  mkdirSync(join(root, ".tmp/removed"));
  assert.equal(await observe(), false);
  assert.equal(service.readApprovedMaterial(input, owner, task, root), undefined);
});

for (const mode of ["verified", "missing", "old-attempt", "sensitive", "symlink", "modules", "dependency", "private", "manifest-drift", "unchanged", "no-plan", "active-conflict", "active-disjoint", "active-unknown-scope"] as const) {
  test(`material capture ${mode}`, { skip: process.platform === "win32" }, async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "loopplus-review-material-test-")));
    const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { stdio: ["ignore", "pipe", "ignore"] });
    try {
      git("init", "-q");
      const names = ["alpha", "beta", "gamma"];
      const modules = ["modules", "dependency", "private", "manifest-drift", "unchanged"].includes(mode);
      const filename = (name: string) => `${name}.${modules ? "mjs" : "md"}`;
      const originals = ["export default 1", "export const SAMPLE_B = 1", "export default 3; export const SAMPLE_C = 1"];
      if (modules) {
        writeFileSync(join(root, "package.json"), JSON.stringify({ name: "test-package", private: mode === "private",
          exports: Object.fromEntries(names.map(name => [`./${name}`, `./${filename(name)}`])) }));
        for (const [index, name] of names.entries()) writeFileSync(join(root, filename(name)), originals[index]);
        git("add", "package.json", ...names.map(filename));
      }
      const tree = git("write-tree").toString().trim();
      const commit = (message: string) => git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit-tree", tree, "-m", message).toString().trim();
      git("update-ref", "HEAD", commit("baseline"));
      const payloads = modules ? [mode === "unchanged" ? originals[0] : "throw Error('never evaluate'); export default 2", "export const SAMPLE_RENAMED = 2",
        mode === "dependency" ? "export * from './outside.mjs'" : `${originals[2]}; throw Error('never evaluate')`]
        : ["# SAMPLE_A", "```md\n# SAMPLE_B\n```", mode === "sensitive" ? "password: examplevalue" : "# SAMPLE_C"];
      // The default-plan fixture gets file scope from the subtask declarations.
      const prompt = mode === "no-plan" ? "核对已声明交付" : modules ? "修复公共模块并维持使用方兼容性" : names.map(filename).join(" ");
      const scope = captureReviewOutputScope(prompt,
        mode === "no-plan" ? [] : ["ui_aesthetics"], mode === "no-plan" ? "system_default" : "ui")!;
      const service = createLoopPlusReviewMaterials();
      const scheduler = createLoopPlusScheduler({ maxConcurrency: 4 });
      const task = { id: "parent", cli: "codex", status: "running", workspaceKey: "workspace", sessionId: "ui-session", loopPlus: scheduler.snapshot() } as LoopTaskRecord;
      if (mode === "no-plan") {
        task.subTasks = names.map(name => ({ id: name, writeFiles: [filename(name)] })) as LoopTaskRecord["subTasks"];
      }
      const executable = mode === "modules" && process.env.CODEX_REVIEW_TEST_EXECUTABLE;
      const binding = executable ? { provider: "openai-api-key" as const, providerId: "synthetic", providerDigest: "a".repeat(64),
        executable: realpathSync(executable), executableSha256: createHash("sha256").update(readFileSync(executable)).digest("hex"),
        apiKey: "local-fixture", model: "model", thinking: "high" as const, mainSessionId: "native-session" } : undefined;
      const route: CloneReviewRoute = { cli: "codex", mainSessionId: "native-session", configDigest: binding ? codexReviewConfigDigest(binding) : "1".repeat(64), model: "model", thinking: "high" };
      task.loopPlusAcceptancePlan = { id: "ui", name: "体验", checks: ["ui_aesthetics"], otherText: "", systemDefault: false };
      const owner = { taskId: task.id, target: { cli: "codex" as const, tabId: "main-tab", sessionId: task.sessionId ?? null } };
      if (mode === "no-plan") task.loopPlusAcceptancePlan = undefined;
      await service.issue(task, "main-tab", root, route, scope);
      if (mode === "manifest-drift") writeFileSync(join(root, "package.json"), "{}");
      const events = names.map((subtaskId, index) => {
        const attemptId = `${subtaskId}-1`;
        scheduler.dispatch([{ subtaskId, attemptId }]);
        task.loopPlus = scheduler.snapshot();
        const request: LoopPlusAttemptRequest = { taskId: task.id, subtaskId, attemptId, round: 1, title: "delivery",
          prompt: "", modelPrompt: "", writeFiles: [filename(subtaskId)], targetCli: "codex" };
        service.observeCompletion(request, { id: `run-${index}`, status: "end", taskRole: "subtask", cli: "codex",
          sessionId: `native-${index}`, loopTaskId: task.id, loopSubtaskId: subtaskId, loopRound: 1,
          loopAttemptId: mode === "old-attempt" && index === 2 ? "older" : attemptId,
          prompt: "", startedAt: 1, endedAt: 2, durationMs: 1 }, task);
        if (index !== 2 || mode !== "missing") {
          if (index === 2 && mode === "symlink") {
            writeFileSync(join(root, "hidden.txt"), payloads[index]);
            symlinkSync("hidden.txt", join(root, `${subtaskId}.md`));
          } else writeFileSync(join(root, filename(subtaskId)), payloads[index]);
        }
        scheduler.finish({ subtaskId, attemptId, outcome: "completed" });
        return { subtaskId, attemptId, eventId: buildLoopPlusFinishEventId(subtaskId, attemptId) };
      });
      task.loopPlus = scheduler.snapshot();
      if (mode === "active-conflict" || mode === "active-disjoint" || mode === "active-unknown-scope") {
        const activeFile = mode === "active-conflict" ? join(root, "alpha.md") : mode === "active-disjoint" ? "outside.md" : undefined;
        task.loopPlus = { ...scheduler.snapshot(), running: [{ subtaskId: "ongoing-writer", attemptId: "ongoing-writer-attempt",
          requiresAcceptance: true, title: "Concurrent writer", conflictGroup: null, writeFiles: activeFile ? [activeFile] : [], state: "running" }] };
      }
      const request = { parentTaskId: task.id, reviewRunId: "batch", events, expiresAt: Date.now() + 10_000,
        route, signal: new AbortController().signal };
      const denialReasons: string[] = [];
      const read = (input = request) => service.readApprovedMaterial(input, owner, task, root);
      const observe = (input = request) => service.observeVersion(input, owner, task, root, reason => denialReasons.push(reason));
      assert.equal(read(), undefined);
      assert.equal(await observe({ ...request, events: [...events].reverse() }), false);
      assert.equal(await observe({ ...request, route: { ...route, configDigest: "2".repeat(64) } }), false);
      const observed = await observe();
      if (mode === "old-attempt") assert.equal(denialReasons.at(-1), "completion-unobserved");
      if (mode === "missing") assert.equal(denialReasons.at(-1), "material-path-missing");
      assert.equal(observed, mode === "verified" || mode === "modules" || mode === "no-plan" || mode === "active-disjoint",
        JSON.stringify({ mode, denialReasons, snapshot: task.loopPlus }));
      if (mode === "active-conflict" || mode === "active-unknown-scope") assert.ok(denialReasons.includes("active-write-conflict"));
      assert.equal(read({ ...request, events: [...events].reverse() }), undefined);
      assert.equal(read({ ...request, parentTaskId: "other" }), undefined);
      assert.equal(read({ ...request, route: { ...route, configDigest: "2".repeat(64) } }), undefined);
      assert.equal(read({ ...request, expiresAt: 1 }), undefined);
      const result = read();
      if (mode !== "verified" && mode !== "modules" && mode !== "no-plan" && mode !== "active-disjoint") return assert.equal(result, undefined);
      assert.ok(result);
      assert.equal(result.snapshot.materials.length, 3);
      for (const [index, material] of result.snapshot.materials.entries()) {
        assert.match(material.evidence[0].text, /历史检查未证明/u);
        if (mode === "no-plan") {
          assert.equal(material.evidence[1].kind, "delivery");
          assert.equal(material.evidence[1].text, `已声明交付文件 ${filename(names[index])} 的冻结内容\n${payloads[index]}`);
        } else {
          assert.match(material.evidence[1].text, index === 1 ? /失败/u : /通过/u);
          assert.doesNotMatch(JSON.stringify(material), /SAMPLE_|\.md|\.mjs|never evaluate|test-package/u);
        }
        assert.ok(material.evidence[0].text.includes(result.codeStateDigest));
        assert.ok(!JSON.stringify(material).includes(createHash("sha256").update(payloads[index]).digest("hex")));
        if (modules) {
          assert.match(material.criteria.at(-1)!.text, [/默认导出/u, /命名导出/u, /默认及命名导出/u][index]);
          assert.equal(material.criteria.at(-1)!.id, "public-contract-1");
        }
      }
      assert.equal(read(), result);
      if (binding) {
        const runner = new LoopPlusCloneReviewRunner({ isCurrent: () => read() === result, beforeSend: () => observe(),
          transport: createCodexReviewTransport(binding, { beforeFork: async () => true, syntheticUpstream: async ({ model, effort, prompt }) => {
            assert.doesNotMatch(prompt, /SAMPLE_|\.mjs|never evaluate|local-fixture/u);
            const { materials, ...identity } = JSON.parse(prompt.split("\n").at(-1)!);
            assert.equal(materials.length, 1);
            const [material]: CloneReviewMaterial[] = materials;
            assert.ok(material.evidence[0].text.includes(result.codeStateDigest));
            const check = material.evidence.find(item => item.text.includes("导出名兼容性"));
            assert.ok(check);
            const passed = !check.text.includes("失败");
            const checks = loopPlusAcceptanceChecksFixture({ contracts: { passed, detail: check.text } });
            const report = { reviewEventId: material.event.eventId, acceptance: passed ? "passed" : "failed", reason: check.text,
              checks, acceptancePlanResults: [{ key: "ui_aesthetics", passed: true, reason: "该模块仅提供程序接口。",
                criteria: getLoopPlusAdditionalAcceptanceCriteria("ui_aesthetics").map(criterion => ({
                  id: criterion.id, priority: criterion.priority, passed: true, detail: "无用户界面，范围不适用。",
                })) }],
              ...(!passed ? { repairGuidance: "恢复公共导出，再核对使用方。" } : {}) };
            return { model, effort, text: JSON.stringify([{ ...identity, ...material.event, report }]) };
          } }) });
        const reports = await runner.run({ ...request, snapshot: result.snapshot });
        assert.equal(reports.kind, "reviewed");
        if (reports.kind !== "reviewed") throw new Error("missing code review");
        assert.equal(new Set(reports.findings.map(item => item.sessionId)).size, 3);
        assert.deepEqual(reports.findings.map(item => item.report?.acceptance), ["passed", "failed", "passed"]);
      }
      const plan = task.loopPlusAcceptancePlan;
      task.loopPlusAcceptancePlan = plan ? undefined : { id: "ui", name: "体验", checks: ["ui_aesthetics"], otherText: "", systemDefault: false };
      assert.equal(read(), undefined);
      task.loopPlusAcceptancePlan = plan;
      assert.equal(read({ ...request, route: { ...route, configDigest: "3".repeat(64) } }), undefined);
      git("update-ref", "HEAD", commit("changed baseline"));
      assert.equal(await observe(), false);
      assert.equal(read(), undefined);
      const next = { ...request, signal: new AbortController().signal };
      if (modules) {
        assert.equal(await observe(next), false, "a known different HEAD invalidates the granted module baseline");
        git("symbolic-ref", "HEAD", "refs/heads/unborn");
        const withoutBase = { ...request, signal: new AbortController().signal };
        assert.equal(await observe(withoutBase), true);
        const materials = read(withoutBase)!.snapshot.materials;
        assert.ok(materials.every(material => material.criteria.every(criterion => !criterion.id.startsWith("public-contract-"))));
        assert.ok(materials.every(material => material.evidence[1].text.includes("非空 UTF-8 文本")));
        return;
      }
      assert.equal(await observe(next), true);
      assert.ok(read(next));
      writeFileSync(join(root, "alpha.md"), "modified");
      assert.equal(await observe(next), false);
      assert.equal(read(next), undefined);
      service.revoke(task.id);
      assert.equal(read(next), undefined);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("freezes checks for files declared after the grant in a plain workspace", { skip: process.platform === "win32" }, async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "loopplus-declared-files-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const writeFiles = [join(root, "Sample.java"), join(root, ".gitignore"), join(root, ".tmp")];
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const task = { id: "parent", cli: "codex", status: "running", workspaceKey: "workspace",
    sessionId: "main-session", loopPlus: scheduler.snapshot() } as LoopTaskRecord;
  const route: CloneReviewRoute = { cli: "codex", mainSessionId: "main-session", configDigest: "a".repeat(64), model: "model", thinking: "low" };
  const owner = { taskId: task.id, target: { tabId: "main-tab", cli: "codex" as const, sessionId: task.sessionId! } };
  const service = createLoopPlusReviewMaterials();
  await service.issue(task, "main-tab", root, route, captureReviewOutputScope("创建并验收一个交付", [], "system_default")!);
  const event = { subtaskId: "code", attemptId: "code-1", eventId: buildLoopPlusFinishEventId("code", "code-1") };
  const attempt: LoopPlusAttemptRequest = { ...event, taskId: task.id, title: "Code", round: 1, prompt: "",
    modelPrompt: "", writeFiles, targetCli: "codex" };
  const run = { id: "run", cli: "codex", taskRole: "subtask", status: "end", sessionId: "child-session", loopTaskId: task.id,
    loopSubtaskId: event.subtaskId, loopAttemptId: event.attemptId, loopRound: 1, prompt: "", startedAt: 1, endedAt: 2, durationMs: 1 } as const;
  scheduler.dispatch([{ ...event, writeFiles }]);
  const running = scheduler.snapshot();
  const content = "class PrivateFixture {}";
  const checksum = createHash("sha256").update(content).digest("hex");
  scheduler.finish({ ...event, outcome: "completed", detail: `javac Sample.java: exit 0\n${checksum}  Sample.java\n${checksum}  .gitignore` });
  const finished = scheduler.snapshot();
  const input = { parentTaskId: task.id, reviewRunId: "review", route, events: [event], expiresAt: Date.now() + 10_000,
    signal: new AbortController().signal };
  const record = (paths: string[], requestPaths = writeFiles) => {
    task.loopPlus = running;
    task.subTasks = [{ id: event.subtaskId, writeFiles: paths }] as LoopTaskRecord["subTasks"];
    service.observeCompletion({ ...attempt, writeFiles: requestPaths }, run, task);
    task.loopPlus = finished;
  };
  record(["Other.java"]);
  const reasons: string[] = [];
  assert.equal(await service.observeVersion(input, owner, task, root, reason => reasons.push(reason)), false);
  assert.deepEqual(reasons, ["material-conflict"]);
  for (const unsafe of [root + "/../other/file", join(root, "..", "outside.txt"), root, "D:/foreign/file.txt", ".env"]) {
    record([unsafe], [unsafe]);
    assert.equal(await service.observeVersion(input, owner, task, root, reason => reasons.push(reason)), false);
    assert.equal(reasons.at(-1), "material-declaration-invalid", unsafe);
  }
  record(["Sample.java", ".gitignore", ".tmp"]);
  mkdirSync(join(root, ".tmp"));
  writeFileSync(join(root, "Sample.java"), content);
  writeFileSync(join(root, ".gitignore"), "local-output\n");
  assert.equal(await service.observeVersion(input, owner, task, root), true);
  const evidence = service.readApprovedMaterial(input, owner, task, root)!.snapshot.materials[0].evidence;
  task.subTasks[0].prompt = "修改后的派发目标";
  assert.equal(service.readApprovedMaterial(input, owner, task, root, reason => reasons.push(reason)), undefined);
  assert.equal(reasons.at(-1), "material-drift");
  delete (task.subTasks[0] as Partial<typeof task.subTasks[0]>).prompt;
  assert.deepEqual(evidence.slice(1).map(item => item.kind), ["test", "test", "test", "delivery"]);
  assert.match(evidence[1].text, /Sample\.java.*UTF-8/u);
  assert.match(evidence[1].text, /校验和一致/u);
  assert.doesNotMatch(evidence[2].text, /校验和一致/u);
  assert.match(evidence[2].text, /\.gitignore.*UTF-8/u);
  assert.doesNotMatch(JSON.stringify(evidence), /PrivateFixture|local-output/u);
  writeFileSync(join(root, "Sample.java"), "class Changed {}");
  assert.equal(await service.observeVersion(input, owner, task, root), false);
  assert.equal(service.readApprovedMaterial(input, owner, task, root), undefined);
});

test("freezes a completed general report while an unrelated general attempt is still running", { skip: process.platform === "win32" }, async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "loopplus-review-parallel-report-")));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { stdio: ["ignore", "pipe", "ignore"] });
  try {
    git("init", "-q");
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "review-fixture", exports: {} }));
    git("add", "package.json");
    const tree = git("write-tree").toString().trim();
    const commit = git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit-tree", tree, "-m", "baseline").toString().trim();
    git("update-ref", "HEAD", commit);
    const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
    const plan = { id: "plan", name: "review", checks: ["maintainability"], otherText: "", systemDefault: false } as const;
    let task = {
      id: "parent", cli: "codex", status: "running", workspaceKey: "workspace", sessionId: "main-session",
      loopPlusAcceptancePlan: plan, communicationDir: "reports", subTasks: [
        { id: "survey", title: "Survey", taskType: "general", writeFiles: [], status: "completed", communicationFile: "reports/survey.md" },
        { id: "ongoing", title: "Ongoing", taskType: "general", writeFiles: [], status: "running" },
      ], loopPlus: scheduler.snapshot(),
    } as unknown as LoopTaskRecord;
    const route: CloneReviewRoute = { cli: "codex", mainSessionId: "native-main", configDigest: "a".repeat(64), model: "model", thinking: "high" };
    const owner = { taskId: task.id, target: { cli: "codex" as const, tabId: "main-tab", sessionId: task.sessionId ?? null } };
    const materials = createLoopPlusReviewMaterials();
    await materials.issue(task, "main-tab", root, route, captureReviewOutputScope("Review each report", plan.checks, plan.id)!);
    scheduler.dispatch([{ subtaskId: "survey", attemptId: "survey-attempt", writeFiles: [] }]);
    task = { ...task, loopPlus: scheduler.snapshot() };
    const request: LoopPlusAttemptRequest = { taskId: task.id, subtaskId: "survey", attemptId: "survey-attempt", round: 1,
      title: "Survey", prompt: "", modelPrompt: "", writeFiles: [], targetCli: "codex", execution: { role: "general", configId: null } };
    materials.observeCompletion(request, { id: "run", status: "end", taskRole: "subtask", cli: "codex", sessionId: "survey-session",
      loopTaskId: task.id, loopSubtaskId: "survey", loopRound: 1, loopAttemptId: "survey-attempt", prompt: "", startedAt: 1,
      endedAt: 2, durationMs: 1 }, task);
    scheduler.finish({ subtaskId: "survey", attemptId: "survey-attempt", outcome: "completed",
      detail: "只读调查报告。候选证据与局限已记录。" });
    scheduler.dispatch([{ subtaskId: "ongoing", attemptId: "ongoing-attempt", writeFiles: [] }]);
    task = { ...task, loopPlus: scheduler.snapshot() };
    const event = { eventId: buildLoopPlusFinishEventId("survey", "survey-attempt"), subtaskId: "survey", attemptId: "survey-attempt" };
    const frozenRequest = { parentTaskId: task.id, reviewRunId: "batch", events: [event], route, expiresAt: Date.now() + 10_000,
      signal: new AbortController().signal };
    assert.equal(task.loopPlus && (task.loopPlus as { running: unknown[] }).running.length, 1);
    assert.equal(await materials.observeVersion(frozenRequest, owner, task, root), true);
    const approved = materials.readApprovedMaterial(frozenRequest, owner, task, root);
    assert.ok(approved);
    assert.equal(approved.snapshot.materials[0].evidence[1].kind, "delivery");
    assert.equal(approved.snapshot.materials[0].evidence[1].text, "只读调查报告。候选证据与局限已记录。");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
