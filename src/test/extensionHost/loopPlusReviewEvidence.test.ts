import assert = require("node:assert/strict");
import crypto = require("node:crypto");
import fs = require("node:fs/promises");
import { tmpdir } from "node:os";
import { join } from "node:path";
import test = require("node:test");
import { createLoopPlusReviewMaterials } from "../../extensionHost/loopPlusReviewMaterials";
import { readWorkspaceEvidence, reviewWithEvidence } from "../../extensionHost/loopPlusReviewEvidence";
import { receiptFieldsTemplate } from "../../extensionHost/loopPlusReviewReceiptFields";
import { captureReviewOutputScope } from "../../loopPlusReviewScope";
import { buildLoopPlusFinishEventId, createLoopPlusScheduler } from "../../loopPlusScheduler";
import type { LoopTaskRecord } from "../../loopTaskStore";

for (const change of ["edit", "delete", "description", "policy", "revoke", "attempt", "cancel"] as const) {
  test("issued permit and report-only frozen evidence through receipt: " + change, async t => {
    const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "review-service-")));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const file = join(root, "proof.ts");
    const report = join(root, "report.md");
    await fs.writeFile(file, "first observation");
    await fs.writeFile(report, "核对 `proof.ts` 和 `../outside.ts`。");
    const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
    const subtaskId = "survey", attemptId = "survey-attempt";
    const event = { subtaskId, attemptId, eventId: buildLoopPlusFinishEventId(subtaskId, attemptId) };
    const task = { id: "parent", cli: "codex", status: "running", workspaceKey: "workspace", sessionId: "main",
      rootPrompt: "original", subTasks: [{ id: subtaskId, title: "Survey", taskType: "general",
        writeFiles: [], status: "completed", communicationFile: report }], loopPlus: scheduler.snapshot() } as unknown as LoopTaskRecord;
    const route = { cli: "codex", mainSessionId: "native", configId: "a".repeat(64), model: "model", thinking: "high" } as const;
    const owner = { taskId: task.id, target: { cli: route.cli, tabId: "tab", sessionId: "main" } };
    const service = createLoopPlusReviewMaterials(undefined, () => root);
    await service.issue(task, "tab", root, route, captureReviewOutputScope([], "system_default")!);
    scheduler.dispatch([{ subtaskId, attemptId, writeFiles: [] }]);
    task.loopPlus = scheduler.snapshot();
    service.observeCompletion({ taskId: task.id, subtaskId, attemptId, round: 1, title: "Survey", prompt: "", modelPrompt: "",
      writeFiles: [], targetCli: "codex", execution: { role: "general", configId: null } },
      { id: "child", status: "end", taskRole: "subtask", cli: "codex", sessionId: "survey-session", loopTaskId: task.id,
        loopSubtaskId: subtaskId, loopRound: 1, loopAttemptId: attemptId, prompt: "", startedAt: 1, endedAt: 2, durationMs: 1 }, task);
    scheduler.finish({ subtaskId, attemptId, outcome: "completed", detail: "report ready" });
    const state = scheduler.snapshot();
    task.loopPlus = state;
    const controller = new AbortController();
    const input = { parentTaskId: task.id, reviewRunId: "batch", events: [event], route, expiresAt: null, signal: controller.signal };
    const observe = () => service.observeVersion(input, owner, task, root);
    const approved = () => service.readApprovedMaterial(input, owner, task, root);
    assert.equal(await observe(), true);
    const frozen = approved()!;
    const request = { ...input, snapshot: frozen.snapshot };
    const material = request.snapshot.materials[0];
    const first = material.evidence.find(item => item.id === "reported-source-1")!.text;
    assert.equal(first, "proof.ts\nfirst observation");
    assert.match(await service.readEvidence(request, event.eventId, { root: "workspace", path: "../outside.ts" }), /不可读取/u);
    const assigned = { request, eventIds: [event.eventId], current: () => {
      const live = service.readApprovedMaterial(input, owner, task, root);
      return request.parentTaskId === owner.taskId && request.route === route
        && request.events.length === 1 && request.events[0].eventId === event.eventId
        && request.events[0].attemptId === event.attemptId && request.events[0].subtaskId === event.subtaskId && live === frozen;
    } };
    const reply = reviewWithEvidence(first, async prompt => {
      if (change === "edit") await fs.writeFile(file, "replacement");
      if (change === "delete") await fs.unlink(file);
      if (change === "description") task.rootPrompt = "updated";
      if (change === "policy") {
        const acceptancePolicyVersion = material.reportPolicyVersion === 1 ? 2 : 1;
        task.loopPlus = { ...state, currentReview: { ...state.currentReview!, acceptancePolicyVersion } };
      }
      if (change === "revoke") service.revoke(task.id);
      if (change === "cancel") controller.abort();
      if (change === "attempt") task.loopPlus = { ...state, currentReview: { ...state.currentReview!, attemptId: "later" } };
      for (const method of ["open", "realpath", "readFile", "stat", "lstat"] as const) {
        const spy = t.mock.method(fs, method);
        t.after(() => assert.equal(spy.mock.callCount(), 0, method));
      }
      let evidenceHashUpdates = 0;
      const createHash = crypto.createHash;
      t.mock.method(crypto, "createHash", ((...args: Parameters<typeof createHash>) => {
        const hash = createHash(...args);
        const update = hash.update.bind(hash);
        hash.update = ((data: unknown) => {
          if (typeof data === "string" ? data.includes("first observation") : Buffer.from(data as Uint8Array).includes(Buffer.from("first observation"))) {
            evidenceHashUpdates++;
          }
          return update(data as never);
        }) as typeof hash.update;
        return hash;
      }) as typeof createHash);
      t.after(() => assert.equal(evidenceHashUpdates, 0, "receipt phase must not hash the first-read file content"));
      const valid = change === "edit" || change === "delete" || change === "description";
      assert.equal(await observe(), valid);
      if (valid) {
        assert.equal(approved(), frozen);
        assert.equal(await service.readEvidence(request, event.eventId, { root: "workspace", path: "proof.ts" }), prompt.split("\n")[1]);
      }
      return receiptFieldsTemplate(material).replace(/<passed 或 failed>/g, "passed").replace(/<pass 或 fail>/g, "pass")
        .replace(/<[^>]+>/g, "first observation").replace(/^repairGuidance .*$/gm, "endReceipt");
    }, assigned);
    if (change === "edit" || change === "delete" || change === "description") {
      assert.equal(JSON.parse(await reply)[0].verdict, "pass");
    } else {
      await assert.rejects(reply, /已失效/u);
    }
  });
}

test("first read rejects a redirected directory even after successful path validation", async t => {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "review-directory-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const folder = join(root, "source");
  const moved = join(root, "renamed");
  await fs.mkdir(folder);
  const file = join(folder, "proof.txt");
  await fs.writeFile(file, "fixture");
  const open = fs.open;
  const opening = t.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
    assert.equal(args[0], file);
    await fs.rename(folder, moved);
    await fs.symlink(moved, folder, "junction");
    return open(...args);
  });
  await assert.rejects(readWorkspaceEvidence(root, "source/proof.txt"), /ELOOP|文件路径不可读取/u);
  assert.equal(opening.mock.callCount(), 1);
});
