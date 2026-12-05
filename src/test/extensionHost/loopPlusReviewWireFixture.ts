import assert = require("node:assert/strict");
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { createLoopPlusReviewMaterials } from "../../extensionHost/loopPlusReviewMaterials";
import { buildCloneReviewPrompt } from "../../extensionHost/loopPlusReviewPrompt";
import type { BatchEvidenceReader } from "../../extensionHost/loopPlusReviewEvidence";
import { receiptFieldsTemplate } from "../../extensionHost/loopPlusReviewReceiptFields";
import type { VerifiedCloneReviewTransport } from "../../extensionHost/loopplusclonereviewrunner";
import type { CloneReviewRoute } from "../../loopplusclonereview";
import { captureReviewOutputScope } from "../../loopPlusReviewScope";
import { buildLoopPlusFinishEventId, createLoopPlusScheduler } from "../../loopPlusScheduler";
import type { LoopTaskRecord } from "../../loopTaskStore";
import type { TaskRunRecord } from "../../promptRunState";

export async function verifyFrozenReviewExchange(t: TestContext, route: CloneReviewRoute,
  createTransport: (reader: BatchEvidenceReader) => VerifiedCloneReviewTransport, wireModel: string,
  scenario: "truncated-report" | "repair-scope" | "line-links" = "truncated-report") {
  const root = await realpath(await mkdtemp(join(tmpdir(), "review-exchange-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const reports = join(root, "reports");
  await mkdir(reports);
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  const task = { id: "parent", cli: route.cli, status: "running", workspaceKey: "workspace", sessionId: route.mainSessionId,
    subTasks: [] } as unknown as LoopTaskRecord;
  const runs: TaskRunRecord[] = [];
  const events = [];
  const bodies = scenario === "line-links"
    ? ["[源码](src/view.ts#L42)", "[缺失](src/missing.ts#L42)", "[兄弟](src/ViewModel.ts#L7-L12)"]
    : ["See src/view.ts.", "核对 `src/ViewModel.ts:42`。", "a".repeat(16000) + " src/hidden.ts " + "b".repeat(16000)];
  if (scenario === "repair-scope") {
    bodies.pop();
    bodies[1] += " 运行 `git diff --check -- src/ViewModel.ts tools.cjs`。旧名 `OldView.ts` 只用于版本说明。交付包含 `contract.sql`。";
    await writeFile(join(root, "tools.cjs"), "module.exports = true;");
    await writeFile(join(root, "contract.sql"), "SELECT 42 AS verified;");
  }
  const source = "export const view = true;";
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src/view.ts"), source);
  await writeFile(join(root, "src/ViewModel.ts"), "export class ViewModel {}");
  await writeFile(join(root, "src/hidden.ts"), "export const hidden = true;");
  for (const [index, body] of bodies.entries()) {
    const subtaskId = "delivery-" + index, attemptId = subtaskId + "-1", sessionId = "child-" + index;
    const communicationFile = join(reports, subtaskId + ".md");
    await writeFile(communicationFile, body);
    task.subTasks.push({ id: subtaskId, title: subtaskId, status: "completed", taskType: "backend", writeFiles: [],
      communicationFile, executionSession: { cli: route.cli, sessionId, configId: null } });
    scheduler.dispatch([{ subtaskId, attemptId, writeFiles: [] }]);
    scheduler.finish({ subtaskId, attemptId, outcome: "completed", detail: "完成" });
    runs.push({ id: subtaskId, cli: route.cli, taskRole: "subtask", status: "end", loopTaskId: task.id, loopSubtaskId: subtaskId,
      loopAttemptId: attemptId, sessionId, loopRound: 1, prompt: "", startedAt: 1, endedAt: 2, durationMs: 1, loopPlusNativeFinal: true });
    events.push({ subtaskId, attemptId, eventId: buildLoopPlusFinishEventId(subtaskId, attemptId) });
  }
  scheduler.prepareReviewBatch(events.length, true);
  task.loopPlus = scheduler.snapshot();
  const service = createLoopPlusReviewMaterials({ readRuns: () => runs, readMessages: () => [] }, () => reports);
  const owner = { taskId: task.id, target: { tabId: "main", cli: route.cli, sessionId: route.mainSessionId } };
  const signal = AbortSignal.timeout(30_000);
  const input = { parentTaskId: task.id, reviewRunId: "review", route, events, signal, expiresAt: null };
  assert.equal(service.issue(task, "main", root, route, captureReviewOutputScope([], "system_default")!), "permit-issued");
  assert.equal(await service.observeVersion(input, owner, task, root), true);
  await writeFile(join(root, "src/view.ts"), "export const view = false;");
  assert.equal(await service.observeVersion(input, owner, task, root), true);
  const approval = service.readApprovedMaterial(input, owner, task, root);
  assert.ok(approval);
  const request = { ...input, snapshot: approval.snapshot };
  const materials = request.snapshot.materials;
  const ids = events.map(event => event.eventId);
  const valid = (material: typeof materials[number]) => receiptFieldsTemplate(material).split("\n").filter(line => !line.startsWith("repairGuidance "))
    .map(line => line.replace(/ <passed 或 failed>.*/, " passed").replace(/ <本项验收依据>.*/, " 已核对报告和导出")
      .replace(/ <pass 或 fail>.*/, " pass 已核对导出"));
  const session = await createTransport(service.readEvidence).openVerifiedSession(route, signal);
  assert.ok(session);
  t.after(() => session.dispose());
  const exchanges: Array<{ request: unknown; response: unknown }> = [];
  const fetch = t.mock.method(globalThis, "fetch", async (_url: unknown, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    const codex = route.cli === "codex";
    const prompt = codex ? body.input[0].content[0].text : body.messages[0].content;
    const payload = JSON.parse(prompt.split("\n").at(-1));
    const correcting = prompt.startsWith("本轮补正验收回执。");
    assert.deepEqual(payload.materials.map((row: typeof materials[number]) => row.event.eventId), correcting ? [ids[1]] : ids);
    const rows: typeof materials = payload.materials;
    const sources = rows.map(row => row.evidence.filter(item => item.id.startsWith("reported-source")));
    assert.deepEqual(rows.map(row => row.evidence.find(item => item.id === "delivery-report-content")?.text).slice(0, 2), correcting ? [bodies[1]] : bodies.slice(0, 2));
    if (correcting) {
      assert.equal(scenario, "repair-scope");
      assert.match(prompt, /unauthorized-changes\/explicit_scope/u);
      assert.match(prompt, /missing-field/u);
      assert.ok(!prompt.includes(ids[0]));
    } else {
      assert.equal(sources[0][0]?.text, "src/view.ts\n" + source);
    }
    if (scenario === "line-links") {
      assert.equal(sources[1][0]?.id, "reported-source-unavailable-1");
      assert.match(sources[1][0].text, /^src\/missing\.ts\n/u);
      assert.equal(rows[2].evidence.find(item => item.id === "delivery-report-content")?.text, bodies[2]);
    }
    if (scenario === "repair-scope") {
      const material = rows[correcting ? 0 : 1];
      assert.ok(material.evidence.some(item => item.text === "tools.cjs\nmodule.exports = true;"));
      assert.ok(material.evidence.some(item => item.id.startsWith("reported-reference-") && item.text.startsWith("OldView.ts\n")));
      assert.ok(!material.evidence.some(item => item.id.includes("unavailable")));
      if (exchanges.length) assert.match(prompt, /SELECT 42 AS verified/u);
      else assert.doesNotMatch(prompt, /SELECT 42 AS verified/u);
    }
    assert.equal(sources[correcting ? 0 : scenario === "line-links" ? 2 : 1][0]?.text, "src/ViewModel.ts\nexport class ViewModel {}");
    if (scenario === "truncated-report") assert.ok(rows[2].evidence.some(item => item.id === "delivery-report-truncated-unavailable"));
    assert.doesNotMatch(prompt, /src\/hidden\.ts|export const hidden/);
    const requesting = scenario === "repair-scope" && !exchanges.length;
    const reply = requesting ? JSON.stringify({ readEvidence: [{ eventId: ids[1], root: "workspace", path: "contract.sql" },
      { eventId: ids[1], root: "communication", path: "delivery-1.md" }] }) : rows.flatMap(material => {
      if ((scenario === "line-links" && material.event.eventId === ids[1])
        || (scenario === "truncated-report" && material.event.eventId === ids[2])) {
        return ["buildReceipt " + material.event.eventId, "acceptance inconclusive", "reason 关键取证材料无法核对。", "endReceipt"];
      }
      const fields = valid(material);
      const omit = scenario === "repair-scope" && !correcting && material.event.eventId === ids[1];
      return [...fields.filter(line => !omit || !line.startsWith("unauthorized-changes/explicit_scope ")), "endReceipt"];
    }).join("\n");
    const response = codex ? { model: wireModel, status: "completed", output: [{ type: "message", role: "assistant",
      status: "completed", content: [{ type: "output_text", text: reply }] }] }
      : { model: wireModel, choices: [{ finish_reason: "stop", message: { role: "assistant", content: reply } }] };
    exchanges.push({ request: body, response });
    return Response.json(response);
  });
  const chunks = [];
  try {
    for await (const chunk of session.finalResponse(buildCloneReviewPrompt(request, materials), signal, events.length,
      { request, eventIds: ids, current: () => true })) chunks.push(Buffer.from(chunk));
    assert.equal(fetch.mock.callCount(), scenario === "repair-scope" ? 3 : 1);
  } finally { fetch.mock.restore(); }
  const receipts = JSON.parse(Buffer.concat(chunks).toString());
  assert.deepEqual(receipts.map((row: { eventId: string }) => row.eventId), ids);
  assert.equal(receipts[0].report.acceptance, "passed");
  if (scenario === "truncated-report") {
    assert.equal(receipts[1].report.acceptance, "passed");
    assert.equal(receipts[2].verdict, "inconclusive");
  } else if (scenario === "line-links") {
    assert.equal(receipts[1].verdict, "inconclusive");
    assert.equal(receipts[2].report.acceptance, "passed");
  } else {
    assert.equal(receipts[1].report.acceptance, "passed");
    assert.match(receipts[1].report.reason, /已核对报告和导出/u);
  }
  if (process.env.LOOP_REVIEW_CAPTURE_DIR) await writeFile(join(process.env.LOOP_REVIEW_CAPTURE_DIR, scenario === "truncated-report" ? route.cli + ".json" : route.cli + (scenario === "line-links" ? "-links.json" : "-mixed.json")),
    JSON.stringify({ sessionId: session.sessionId, exchanges, receipts }, null, 2));
}
