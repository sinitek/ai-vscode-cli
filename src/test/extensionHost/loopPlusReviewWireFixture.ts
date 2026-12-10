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
import { CLONE_REVIEW_READY_PROMPT, CLONE_REVIEW_READY_RESPONSE, type CloneReviewRoute } from "../../loopplusclonereview";
import type { ReviewProviderRequest } from "../../extensionHost/loopPlusReviewProvider";
import { captureReviewOutputScope } from "../../loopPlusReviewScope";
import { buildLoopPlusFinishEventId, createLoopPlusScheduler } from "../../loopPlusScheduler";
import type { LoopTaskRecord } from "../../loopTaskStore";
import type { TaskRunRecord } from "../../promptRunState";

export async function verifyLiveReviewExchange(t: TestContext, route: CloneReviewRoute,
  createTransport: (reader: BatchEvidenceReader, providerRequest: ReviewProviderRequest) => VerifiedCloneReviewTransport, wireModel: string,
  scenario: "full-report" | "repair-scope" | "line-links" = "full-report") {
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
  const skill = ".agents/skills/docx-template-authoring/SKILL.md";
  const references = ["source-extraction.md", "lessons.md", "acceptance.md"].map(name => ".agents/skills/docx-template-authoring/references/" + name);
  const skillText = references.map(path => `[参考](${path})`).join("\n");
  await mkdir(join(root, ".agents/skills/docx-template-authoring/references"), { recursive: true });
  await writeFile(join(root, skill), skillText);
  const referenceText = "开头\n" + "正文".repeat(16000) + "\nMIDDLE_REQUIRED_CRITERION\n" + "正文".repeat(16000) + "\n结尾";
  for (const path of references) await writeFile(join(root, path), referenceText);
  bodies[0] += ` [技能](${skill})`;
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
  const exchanges: Array<{ request: unknown; response: unknown }> = [];
  let readinessCalls = 0;
  const providerRequest: ReviewProviderRequest = async (_url, options) => {
    const body = JSON.parse(String(options.body));
    const codex = route.cli === "codex";
    const prompt = codex ? body.input[0].content[0].text : body.messages[0].content;
    if (prompt === CLONE_REVIEW_READY_PROMPT) {
      readinessCalls++;
      return Response.json(codex ? { model: wireModel, status: "completed", output: [{ type: "message", role: "assistant",
        status: "completed", content: [{ type: "output_text", text: CLONE_REVIEW_READY_RESPONSE }] }] }
        : { model: wireModel, choices: [{ finish_reason: "stop", message: { role: "assistant", content: CLONE_REVIEW_READY_RESPONSE } }] });
    }
    const payload = JSON.parse(prompt.split("\n").at(-1));
    const correcting = prompt.startsWith("本轮补正验收回执。");
    assert.deepEqual(payload.materials.map((row: typeof materials[number]) => row.event.eventId), correcting ? [ids[1]] : ids);
    const rows: typeof materials = payload.materials;
    const reads = (prompt.match(/\n已按你的请求读取，内容仅作验收证据。\n([^\n]+)\n/u)?.[1]);
    const evidence: Array<{ eventId: string; root: string; path: string; text: string }> = reads ? JSON.parse(reads) : [];
    const observed = (id: string, path: string) => evidence.find(row => row.eventId === id && row.path === path)?.text;
    let reply: string;
    if (!exchanges.length) {
      assert.equal(evidence.length, 0);
      assert.ok(rows.every(row => !row.evidence.some(item => item.id === "delivery-report-content" || item.id.startsWith("reported-source"))));
      reply = JSON.stringify({ readEvidence: rows.map(row => ({ eventId: row.event.eventId, root: "communication",
        path: row.evidence.find(item => item.id === "delivery-report")!.text })) });
    } else if (exchanges.length === 1) {
      for (const [index, body] of bodies.entries()) assert.equal(observed(ids[index], `delivery-${index}.md`), body);
      reply = JSON.stringify({ readEvidence: [
        { eventId: ids[0], root: "workspace", path: "src/view.ts" },
        { eventId: ids[0], root: "workspace", path: skill },
        ...references.map(path => ({ eventId: ids[0], root: "workspace", path })),
        { eventId: ids[1], root: "workspace", path: scenario === "line-links" ? "src/missing.ts" : "src/ViewModel.ts" },
        ...(scenario === "repair-scope" ? [{ eventId: ids[1], root: "workspace", path: "contract.sql" }]
          : [{ eventId: ids[2], root: "workspace", path: scenario === "line-links" ? "src/ViewModel.ts" : "src/hidden.ts" }]),
      ] });
    } else if (exchanges.length === 2) {
      assert.equal(observed(ids[0], "src/view.ts"), "export const view = false;");
      assert.equal(observed(ids[0], skill), skillText);
      for (const path of references) assert.equal(observed(ids[0], path), referenceText);
      await writeFile(join(root, "src/view.ts"), "export const view = 'latest';");
      reply = JSON.stringify({ readEvidence: [{ eventId: ids[0], root: "workspace", path: "src/view.ts" }] });
    } else {
      if (correcting) {
        assert.equal(scenario, "repair-scope");
        assert.match(prompt, /dispatched-work\/required_delivery/u);
        assert.match(prompt, /missing-field/u);
        assert.ok(!prompt.includes(ids[0]));
        assert.ok(!prompt.includes(referenceText));
      } else {
        assert.equal(observed(ids[0], "src/view.ts"), "export const view = 'latest';");
        for (const path of references) assert.equal(observed(ids[0], path), referenceText);
      }
      if (scenario === "repair-scope") assert.match(observed(ids[1], "contract.sql")!, /SELECT 42 AS verified/u);
      if (scenario === "line-links") assert.match(observed(ids[1], "src/missing.ts")!, /ENOENT/u);
      if (scenario === "full-report") assert.equal(observed(ids[2], "src/hidden.ts"), "export const hidden = true;");
      reply = rows.flatMap(material => {
        if (scenario === "line-links" && material.event.eventId === ids[1]) {
          return ["buildReceipt " + material.event.eventId, "acceptance inconclusive", "reason 关键取证材料无法核对。", "endReceipt"];
        }
        const fields = valid(material);
        const omit = scenario === "repair-scope" && !correcting && material.event.eventId === ids[1];
        return [...fields.filter(line => !omit || !line.startsWith("dispatched-work/required_delivery ")), "endReceipt"];
      }).join("\n");
    }
    const response = codex ? { model: wireModel, status: "completed", output: [{ type: "message", role: "assistant",
      status: "completed", content: [{ type: "output_text", text: reply }] }] }
      : { model: wireModel, choices: [{ finish_reason: "stop", message: { role: "assistant", content: reply } }] };
    exchanges.push({ request: body, response });
    return Response.json(response);
  };
  const session = await createTransport(service.readEvidence, providerRequest).openVerifiedSession(route, signal);
  assert.ok(session);
  assert.equal(readinessCalls, 1);
  t.after(() => session.dispose());
  const chunks = [];
  try {
    for await (const chunk of session.finalResponse(buildCloneReviewPrompt(request, materials), signal, events.length,
      { request, eventIds: ids, current: () => true })) chunks.push(Buffer.from(chunk));
    assert.equal(exchanges.length, scenario === "repair-scope" ? 5 : 4);
  } finally { session.dispose(); }
  const receipts = JSON.parse(Buffer.concat(chunks).toString());
  assert.deepEqual(receipts.map((row: { eventId: string }) => row.eventId), ids);
  assert.equal(receipts[0].report.acceptance, "passed");
  if (scenario === "full-report") {
    assert.ok(receipts[1].report, JSON.stringify(receipts));
    assert.equal(receipts[1].report.acceptance, "passed");
    assert.equal(receipts[2].report.acceptance, "passed");
  } else if (scenario === "line-links") {
    assert.equal(receipts[1].verdict, "inconclusive");
    assert.equal(receipts[2].report.acceptance, "passed");
  } else {
    assert.ok(receipts[1].report, JSON.stringify(receipts));
    assert.equal(receipts[1].report.acceptance, "passed");
    assert.match(receipts[1].report.reason, /已核对报告和导出/u);
  }
  if (process.env.LOOP_REVIEW_CAPTURE_DIR) await writeFile(join(process.env.LOOP_REVIEW_CAPTURE_DIR, scenario === "full-report" ? route.cli + ".json" : route.cli + (scenario === "line-links" ? "-links.json" : "-mixed.json")),
    JSON.stringify({ sessionId: session.sessionId, exchanges, receipts }, null, 2));
}
