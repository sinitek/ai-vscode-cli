import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "fs";
import * as path from "path";
import { decisionHelperEntry as entry, invokeDecisionHelper as invokeRaw, withDecisionHelperHome as withHome } from "../loopPlusDecisionHelperFixture";
import { getLoopPlusDefaultAcceptanceCheckNames } from "../../loopPlusAcceptancePlan";
import {
  deriveLoopPlusAcceptanceItemPassed,
  getLoopPlusDefaultAcceptanceCriteria,
} from "../../loopPlusAcceptancePolicy";
import { parseLoopPlusDecisionForFrozenInput, parseLoopPlusDecisionWithFeedback } from "../../loopPlusDecision";
import { buildLoopBlockerSummary, type LoopBlocker } from "../../loopBlocker";
import { sameLoopPlusReportIds } from "../../extensionHost/loopPlusDecisionStrategies";
import { loopPlusFrozenBatchKey } from "../../loopPlusProtocolDiagnostics";
import { createLoopPlusDecisionDirectory, readLoopPlusDecisionReceipt } from "../../loopPlusDecisionReceipt";
import { CLONE_REVIEW_EVENT_MAX } from "../../loopplusclonereview";

const secretPrompt = "SECRET_PROMPT_BODY_do_not_log";
const secretPath = "/tmp/session/do-not-log-path";
const reports = ["report-z-first", "report-a-second"];

type Json = Record<string, unknown>;

function invoke(home: string, args: string[], input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return invokeRaw(home, args, input);
  const inputObject = input as Json;
  const rawFields = inputObject.fields;
  if (!rawFields || typeof rawFields !== "object" || Array.isArray(rawFields)) return invokeRaw(home, args, input);

  const fields: Json = { ...(rawFields as Json) };
  const nestedDecision = fields.decision && typeof fields.decision === "object" && !Array.isArray(fields.decision)
    ? fields.decision as Json
    : undefined;
  const decisionFields = nestedDecision ?? fields;
  if (!Object.prototype.hasOwnProperty.call(decisionFields, "progressEstimate")) {
    const percent = typeof decisionFields.progressPercent === "number" && Number.isInteger(decisionFields.progressPercent)
      ? Math.max(0, Math.min(decisionFields.progressPercent, 99))
      : 0;
    decisionFields.progressEstimate = { delivered: percent, implementation: 100 - percent, verification: 0, rework: 0 };
  }
  for (const field of ["subtasks", "independentSubtasks"]) {
    const items = decisionFields[field];
    if (Array.isArray(items)) {
      decisionFields[field] = items.map(item => item && typeof item === "object" && !Array.isArray(item)
        ? { progressWeightPercent: 10, ...(item as Json) }
        : item);
    }
  }
  if (Array.isArray(decisionFields.reviews)) {
    decisionFields.reviews = decisionFields.reviews.map(review => {
      if (!review || typeof review !== "object" || Array.isArray(review)) return review;
      const reviewFields = review as Json;
      return {
        ...reviewFields,
        ...(Array.isArray(reviewFields.followUps)
          ? { followUps: reviewFields.followUps.map(item => item && typeof item === "object" && !Array.isArray(item)
            ? { progressWeightPercent: 10, ...(item as Json) }
            : item) }
          : {}),
      };
    });
  }
  if (decisionFields.subtask && typeof decisionFields.subtask === "object" && !Array.isArray(decisionFields.subtask)) {
    decisionFields.subtask = { progressWeightPercent: 10, ...(decisionFields.subtask as Json) };
  }
  if (nestedDecision) fields.decision = decisionFields;
  return invokeRaw(home, args, { ...inputObject, fields });
}

test("build receipts use random invocation references and leave protocol validation to the host", (t) => {
  const directory = createLoopPlusDecisionDirectory();
  const other = createLoopPlusDecisionDirectory();
  t.after(() => { for (const dir of [directory, other]) fs.rmSync(dir, { recursive: true, force: true }); });
  withHome(home => {
    const args = ["build", "--status", "dispatch"];
    const input = (id: string) => envelope(context({ reviews: [], reportEventIds: [] }), {
      subtasks: [{ id, title: id, taskType: "general", prompt: "核对已交付工作并记录依据。".repeat(1800) }],
    });
    const build = (id: string, dir: string) => invoke(home, [...args, "--receipt-dir", dir], input(id));
    const first = build("first", directory);
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout.trimEnd(), /^\{"loopPlusDecisionRef":"[A-Za-z0-9_-]{22}"\}$/u);
    const second = build("second", directory);
    assert.equal(second.status, 0, second.stderr);
    const original = invoke(home, args, input("first"));
    assert.equal(original.status, 0, original.stderr);
    assert.ok(original.stdout.length > 16000 && first.stdout.length < 60);
    assert.equal(readLoopPlusDecisionReceipt(directory, first.stdout), original.stdout.trimEnd());
    assert.notEqual(readLoopPlusDecisionReceipt(directory, second.stdout), original.stdout.trimEnd());
    assert.notEqual(build("first", other).stdout, first.stdout);
    assert.equal(readLoopPlusDecisionReceipt(other, first.stdout), null);
    assert.equal(readLoopPlusDecisionReceipt(directory, '{"loopPlusDecisionRef":"../other"}'), null);
    assert.equal(readLoopPlusDecisionReceipt(directory, first.stdout + second.stdout), null);
    assert.equal(readLoopPlusDecisionReceipt(directory, original.stdout), undefined);
    const file = path.join(directory, JSON.parse(first.stdout).loopPlusDecisionRef + ".json");
    const changed = '{"status":"wait"}';
    fs.writeFileSync(file, changed);
    assert.equal(readLoopPlusDecisionReceipt(directory, first.stdout), changed);
    fs.unlinkSync(file);
    assert.equal(readLoopPlusDecisionReceipt(directory, first.stdout), null);
    const failed = invoke(home, [...args, "--receipt-dir", directory], envelope(context(), { subtasks: "invalid" }));
    assert.notEqual(failed.status, 0);
    assert.equal(failed.stdout, "");
    fs.rmSync(directory, { recursive: true });
    const late = build("late", directory);
    assert.notEqual(late.status, 0);
    assert.match(late.stderr, /--receipt-dir/);
    assert.equal(late.stdout, "");
    assert.equal(fs.existsSync(directory), false);
  });
});

function context(overrides: Json = {}): Json {
  return {
    v: 1,
    statuses: ["dispatch", "accept", "wait", "steer", "blocked", "completed", "clarify"],
    reviews: [],
    reportEventIds: reports,
    subtaskMax: 6,
    acceptancePlanKeys: [],
    allowDirectCompletion: false,
    requireAcceptanceFeedback: true,
    requireProgressPercent: true,
    ...overrides,
  };
}

function checks(testsPassed = true) {
  return getLoopPlusDefaultAcceptanceCheckNames(1).map((name) => ({
    name,
    passed: name === "tests" ? testsPassed : true,
    detail: "证据已核对",
  }));
}

function priorityChecks(failedCriterionId?: string) {
  return getLoopPlusDefaultAcceptanceCheckNames(2).map((name) => {
    const criteria = getLoopPlusDefaultAcceptanceCriteria(name, 2).map(({ id, priority }) => ({
      id,
      priority,
      passed: id !== failedCriterionId,
      detail: `证据 ${id}`,
    }));
    return { name, passed: deriveLoopPlusAcceptanceItemPassed(criteria), detail: "高优先级证据已核对", criteria };
  });
}

function envelope(value: Json, fields: Json): Json {
  return { context: value, fields };
}

test("the helper requires a progress estimate for every main-decision status", () => {
  withHome(home => {
    const statuses = ["dispatch", "accept", "parallel_review", "wait", "steer", "blocked", "clarify", "completed"];
    for (const status of statuses) {
      const isParallelReview = status === "parallel_review";
      const decisionContext = context({
        statuses: [status],
        reviews: isParallelReview ? [{ eventId: "review-1", subtaskId: "subtask-1", outcome: "completed" }] : [],
        reportEventIds: [],
        allowParallelReview: isParallelReview,
      });
      const result = invokeRaw(home, ["build", "--status", status], {
        context: decisionContext,
        fields: isParallelReview ? { reviewEventId: "review-1" } : {},
      });
      assert.equal(result.status, 1, status);
      assert.match(result.stderr, /fields\.progressEstimate/u, status);
    }
  });
});

test("new subtasks require a one-decimal progress weight and the helper preserves it", () => {
  withHome(home => {
    const dispatchContext = context({ statuses: ["dispatch"], reportEventIds: [] });
    const fields = (progressWeightPercent?: number) => ({
      progressEstimate: { delivered: 1, implementation: 1, verification: 1, rework: 0 },
      subtasks: [{ id: "weighted-task", title: "加权任务", prompt: "完成并交付。", taskType: "general",
        ...(progressWeightPercent === undefined ? {} : { progressWeightPercent }) }],
    });

    const missing = invokeRaw(home, ["build", "--status", "dispatch"], { context: dispatchContext, fields: fields() });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /fields\.subtasks\[0\]\.progressWeightPercent/u);

    for (const value of [0, 0.01, 7.77, 100.1]) {
      const invalid = invokeRaw(home, ["build", "--status", "dispatch"], {
        context: dispatchContext,
        fields: { ...fields(value) },
      });
      assert.equal(invalid.status, 1, String(value));
      assert.match(invalid.stderr, /fields\.subtasks\[0\]\.progressWeightPercent/u, String(value));
    }

    const valid = invokeRaw(home, ["build", "--status", "dispatch"], {
      context: dispatchContext,
      fields: fields(7.7),
    });
    assert.equal(valid.status, 0, valid.stderr);
    assert.equal(JSON.parse(valid.stdout).subtasks[0].progressWeightPercent, 7.7);
  });
});

function readLogs(home: string): string {
  const directory = path.join(home, ".sinitek_cli", "logs");
  if (!fs.existsSync(directory)) return "";
  return fs.readdirSync(directory)
    .filter((name) => name.endsWith(".log"))
    .map((name) => fs.readFileSync(path.join(directory, name), "utf8"))
    .join("\n");
}

function reparse(stdout: string, options: Json) {
  const decision = JSON.parse(stdout) as Json;
  const again = parseLoopPlusDecisionWithFeedback(stdout, options);
  assert.deepEqual(again.decision, decision);
  assert.equal(again.rejectionReason, null);
  return decision;
}

function hostOptions(snapshot: Json): Json {
  const reviews = snapshot.reviews as Array<{ eventId: string; subtaskId: string }>;
  return {
    subtaskMax: snapshot.subtaskMax,
    waitingRepairs: snapshot.waitingRepairs,
    allowDirectCompletion: snapshot.allowDirectCompletion,
    acceptancePlanKeys: snapshot.acceptancePlanKeys,
    requireAcceptanceFeedback: snapshot.requireAcceptanceFeedback,
    requireProgressPercent: snapshot.requireProgressPercent,
    requireProgressEstimate: true,
    requireProgressWeightPercent: true,
    frozenReviewEventIds: reviews.map((item) => item.eventId),
    frozenReviewSubtasks: reviews.map(({ eventId, subtaskId }) => ({ eventId, subtaskId })),
  };
}

test("parallel authorization canonicalizes only exact single-event echoes and leaves pending reports untouched", () => {
  withHome(home => {
    const snapshot = context({ statuses: ["parallel_review"], allowParallelReview: true,
      reviews: [{ eventId: "ev", subtaskId: "task", outcome: "completed" }], reportEventIds: ["pending"] });
    const run = (fields: Json) => invokeRaw(home, ["build", "--status", "parallel_review"], envelope(snapshot, fields));
    const progressEstimate = { delivered: 1, implementation: 3, verification: 1, rework: 0 };
    for (const echo of [{}, { reviewEventId: "ev" }, { reviewEventIds: ["ev"] }, { reviewEventId: "ev", reviewEventIds: ["ev"] }]) {
      const built = run({ ...echo, progressEstimate });
      assert.equal(built.status, 0, built.stderr);
      assert.deepEqual(JSON.parse(built.stdout), { status: "parallel_review", reviewEventId: "ev", progressEstimate, progressPercent: 20 });
    }
    for (const echo of [{ reviewEventIds: ["other"] }, { reviewEventId: "ev", reviewEventIds: ["other"] },
      { reviewEventIds: ["ev", "ev"] }, { reviewEventIds: ["ev"], reportEventIds: ["pending"] }]) {
      const rejected = run({ ...echo, progressEstimate });
      assert.notEqual(rejected.status, 0);
      assert.equal(rejected.stdout, "");
    }
    const template = invokeRaw(home, ["template", "--status", "parallel_review"], envelope(snapshot, {}));
    assert.equal(template.status, 0, template.stderr);
    const fields = JSON.parse(template.stdout).fields as Json[];
    assert.ok(!fields.some((field) => field.path === "reportEventIds"));
    assert.equal(fields.find((field) => field.path === "reviewEventId")?.required, false);
  });
});

test("packaged helper accepts the nine-event parallel review batch and rejects overflow", () => {
  withHome(home => {
    const reviews = Array.from({ length: CLONE_REVIEW_EVENT_MAX }, (_, index) => ({
      eventId: `event-${index}`, subtaskId: `task-${index}`, attemptId: `attempt-${index}`, outcome: "completed",
    }));
    const eventIds = reviews.map(review => review.eventId);
    const snapshot = context({ statuses: ["parallel_review"], reviews, reportEventIds: [], allowParallelReview: true });
    const template = invoke(home, ["template", "--status", "parallel_review"], envelope(snapshot, {}));
    assert.equal(template.status, 0, template.stderr);
    assert.match(template.stdout, /最多创建 3 个 reviewer/u);

    const built = invoke(home, ["build", "--status", "parallel_review"], envelope(snapshot, { reviewEventIds: eventIds }));
    assert.equal(built.status, 0, built.stderr);
    assert.deepEqual(reparse(built.stdout, { allowParallelReview: true, frozenReviewEventIds: eventIds }), {
      status: "parallel_review", reviewEventIds: eventIds,
      progressEstimate: { delivered: 0, implementation: 100, verification: 0, rework: 0 }, progressPercent: 0,
    });

    const overflow = context({ statuses: ["parallel_review"], reviews: [...reviews, {
      eventId: "event-overflow", subtaskId: "task-overflow", attemptId: "attempt-overflow", outcome: "completed",
    }], reportEventIds: [], allowParallelReview: true });
    const rejected = invoke(home, ["build", "--status", "parallel_review"], envelope(overflow, {
      reviewEventIds: [...eventIds, "event-overflow"],
    }));
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /当前快照未提供可用的并行验收批次/u);
    assert.equal(rejected.stdout, "");
  });
});

test("packaged helper selects waiting repairs by original ID and shares slots with new tasks", () => {
  withHome(home => {
    const waitingRepairs = { ids: Array.from({ length: 7 }, (_, i) => `prior-${i}`), availableSlots: 10 };
    const snapshot = context({ waitingRepairs, subtaskMax: 10, reportEventIds: [] });
    const selected = { repairSubtaskIds: waitingRepairs.ids };
    const newTasks = Array.from({ length: 3 }, (_, i) => ({
      id: `new-${i + 1}`, title: `新增交付 ${i + 1}`, prompt: "核对交付", taskType: "general",
    }));
    const run = (command: string, fields: Json, inputs = snapshot) =>
      invoke(home, [command, "--status", "dispatch"], envelope(inputs, fields));
    const template = run("template", {});
    assert.equal(template.status, 0, template.stderr);
    const listed = JSON.parse(template.stdout).fields as Array<{ path: string; required: boolean }>;
    assert.ok(listed.some(field => field.path === "repairSubtaskIds"));
    assert.equal(listed.find(field => field.path === "subtasks")?.required, false);
    const only = run("build", selected);
    assert.equal(only.status, 0, only.stderr);
    assert.deepEqual(reparse(only.stdout, hostOptions(snapshot)), {
      status: "dispatch", ...selected,
      progressEstimate: { delivered: 0, implementation: 100, verification: 0, rework: 0 }, progressPercent: 0,
    });
    const mixed = run("build", { ...selected, subtasks: newTasks });
    assert.equal(mixed.status, 0, mixed.stderr);
    assert.deepEqual(reparse(mixed.stdout, hostOptions(snapshot)), {
      status: "dispatch", ...selected,
      progressEstimate: { delivered: 0, implementation: 100, verification: 0, rework: 0 }, progressPercent: 0,
      subtasks: newTasks.map(task => ({ ...task, progressWeightPercent: 10 })),
    });

    for (const fields of [
      { repairSubtaskIds: ["unknown"] }, { repairSubtaskIds: ["prior-0", "prior-0"] },
      { repairSubtaskIds: ["prior-0", "missing"], subtasks: [newTasks[0]] },
      { ...selected, subtasks: [{ ...newTasks[0], id: "prior-0" }] },
      { ...selected, controls: [{ id: "prior-0", action: "close" }] },
    ]) {
      const invalid = run("build", fields);
      assert.equal(invalid.status, 1);
      assert.equal(invalid.stdout, "");
      assert.match(invalid.stderr, /fields\.repairSubtaskIds/u);
    }
    for (const overrides of [
      { waitingRepairs: undefined },
      { waitingRepairs: { ...waitingRepairs, availableSlots: 0 } },
      { reviews: [{ eventId: "frozen", subtaskId: "current" }] },
    ]) {
      const inputs = { ...snapshot, ...overrides };
      const unavailable = run("template", {}, inputs);
      assert.equal(unavailable.status, 0, unavailable.stderr);
      assert.equal(JSON.parse(unavailable.stdout).fields.some((f: Json) => f.path === "repairSubtaskIds"), false);
      assert.match(run("build", selected, inputs).stderr, /fields\.repairSubtaskIds/u);
    }
  });
});

test("waiting repair controls require an explicit close reason even at zero capacity", () => {
  withHome(home => {
    const snapshot = context({ waitingRepairs: { ids: ["old-api"], availableSlots: 0 }, reportEventIds: [] });
    const run = (control: Json) => invoke(home, ["build", "--status", "steer"], envelope(snapshot, { controls: [control] }));
    const close = { id: "old-api", action: "close", reason: "接口已退役" };
    const built = run(close);
    assert.equal(built.status, 0, built.stderr);
    assert.deepEqual(reparse(built.stdout, hostOptions(snapshot)).controls, [close]);
    for (const invalid of [{ id: "old-api", action: "close" },
      { id: "old-api", action: "reprompt", title: "重新派发", prompt: "检查交付" }]) {
      const rejected = run(invalid);
      assert.equal(rejected.status, 1);
      assert.match(rejected.stderr, /fields\.controls/u);
    }
  });
});

test("accept can select an earlier waiting repair alongside a current failure and independent dispatch", () => {
  withHome(home => {
    const waitingRepairs = { ids: ["earlier"], availableSlots: 3 };
    const snapshot = context({ waitingRepairs,
      reviews: [{ eventId: "current-event", subtaskId: "current" }] });
    const fields = {
      repairSubtaskIds: ["earlier"], progressPercent: 30, reportEventIds: reports,
      reviews: [{ acceptance: "failed", reason: "定向测试失败", checks: checks(false), repairGuidance: "修复后重跑定向测试" }],
      independentSubtasks: [{ id: "docs", title: "补充文档", prompt: "补充使用说明", taskType: "backend" }],
    };
    const run = (command: string, inputs: Json, facts: Json) => invoke(home, [command, "--status", "accept"], envelope(inputs, facts));
    const template = run("template", snapshot, {});
    assert.equal(template.status, 0, template.stderr);
    assert.ok(JSON.parse(template.stdout).fields.some((field: Json) => field.path === "repairSubtaskIds"));
    const valid = run("build", snapshot, fields);
    assert.equal(valid.status, 0, valid.stderr);
    const decision = reparse(valid.stdout, hostOptions(snapshot));
    assert.deepEqual(decision.repairSubtaskIds, ["earlier"]);
    assert.deepEqual(decision.independentSubtaskIds, ["docs"]);
    assert.deepEqual(decision.subtasks, fields.independentSubtasks.map(task => ({ ...task, progressWeightPercent: 10 })));
    assert.deepEqual(decision.reportEventIds, reports);
    assert.match(run("build", { ...snapshot, waitingRepairs: { ...waitingRepairs, availableSlots: 2 } }, fields).stderr, /fields\.repairSubtaskIds/u);
    assert.match(run("build", snapshot, { ...fields, repairSubtaskIds: ["current"] }).stderr, /fields\.repairSubtaskIds/u);
  });
});

function recoverableBlocker(): LoopBlocker {
  return {
    kind: "recoverable",
    constraintSource: "用户要求通过外部接口的实际联验。",
    externalPrerequisite: { kind: "external_input", check: "读取目标服务的已发布契约。", observed: "当前版本文档仍没有字段定义。" },
    cause: "接口联调缺少已确认的请求字段",
    affectedRequirements: ["接口约定"],
    evidence: ["文档没有必填字段"],
    attempts: ["已查阅现有文档"],
    nextSteps: [{ owner: "接口负责人", action: "确认字段", verification: "字段齐全" }],
    resumeCondition: "字段已经明确",
  };
}

test("the packaged helper points to the missing constraint source for an otherwise complete blocker", () => {
  withHome((home) => {
    const result = invoke(home, ["build", "--status", "blocked"], envelope(context({ reportEventIds: [] }), {
      finalSummary: "用户要求的接口联验尚缺字段约定。",
      blocker: { ...recoverableBlocker(), constraintSource: undefined },
    }));
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /fields\.blocker\.constraintSource/);
  });
});

test("the packaged entry starts on macOS and rejects an incomplete command", () => {
  assert.equal(process.platform, "darwin");
  assert.equal(fs.existsSync(entry), true);
  withHome((home) => {
    const launched = invoke(home, [], "{}");
    assert.equal(launched.status, 2, launched.stderr);
    assert.equal(launched.stdout, "");
    assert.match(launched.stderr, /template --status/);
    assert.match(launched.stderr, /build --status/);
    assert.match(readLogs(home), /"reason":"input\.usage"/);
  });
});

test("template lists the fields for one frozen review and the FIFO report prefix", () => {
  withHome((home) => {
    const launched = invoke(home, ["template", "--status", "accept"], envelope(context({
      reviews: [{ eventId: "event-only", subtaskId: "sub-only" }],
      acceptancePlanKeys: ["security"],

    }), {}));
    assert.equal(launched.status, 0, launched.stderr);
    assert.equal(launched.stderr, "");
    const listed = JSON.parse(launched.stdout) as { status: string; fields: Array<{ path: string; required: boolean; description: string }> };
    assert.equal(listed.status, "accept");
    const paths = listed.fields.map((field) => field.path);
    assert.ok(paths.includes("progressEstimate"));
    assert.ok(paths.includes("reviews[0].acceptance"));
    assert.ok(paths.includes("reviews[0].repairGuidance"));
    assert.equal(listed.fields.find((field) => field.path === "reviews[0].repairGuidance")?.required, false);
    assert.match(listed.fields.find((field) => field.path === "reviews[0].repairGuidance")?.description ?? "", /仅 failed 时必填/u);
    assert.ok(paths.includes("independentSubtasks"));
    assert.equal(paths.includes("remainingGoalAssessment"), false);
    assert.ok(paths.includes("reportEventIds"));
    assert.equal(paths.filter((item) => item === "reportEventIds").length, 1);
  });
});

test("template requests detailed repair analysis after the first failure", () => {
  withHome((home) => {
    for (const [failures, expected] of [[0, false], [1, true]] as const) {
      const eventId = `event-after-${failures}`;
      const attemptId = `attempt-after-${failures}`;
      const launched = invoke(home, ["template", "--status", "accept"], envelope(context({
        reviews: [{ eventId, subtaskId: "same-subtask", attemptId, outcome: "completed" }],
        reviewHistory: [{
          eventId, subtaskId: "same-subtask", attemptId,
          ...(failures >= 1 ? { priorAcceptanceFailures: failures,
            recentFailures: [{ attemptId: "attempt-before", reason: "缺少边界证据", guidance: "补充对应边界" }] } : {}),
        }],
      }), {}));
      assert.equal(launched.status, 0, launched.stderr);
      const listed = JSON.parse(launched.stdout) as { fields: Array<{ path: string; required: boolean; description: string }> };
      const field = listed.fields.find((item) => item.path === "reviews[0].repairAnalysis");
      assert.equal(Boolean(field), expected);
      if (field) {
        assert.equal(field.required, false);
        assert.match(field.description, /需求与实际差异/u);
        assert.match(field.description, /此前修复方向/u);
        assert.match(field.description, /预期结果/u);
      }
    }
  });
});

test("build accepts matching frozen IDs and keyed evidence without mixing event outcomes", () => {
  const snapshot = context({
    statuses: ["accept"], acceptancePlanKeys: ["security"], reportEventIds: [],
    reviews: [{ eventId: "ev-b", subtaskId: "b" }, { eventId: "ev-a", subtaskId: "a" }],

  });
  const rows = [false, true].map((passed, index) => ({
    reviewEventId: index === 0 ? "ev-b" : "ev-a",
    acceptance: passed ? "passed" : "failed", reason: "已核对本项交付",
    ...(passed ? {} : { repairGuidance: "补充失败项并复验" }),
    checks: Object.fromEntries(checks(passed).reverse().map(({ name, ...result }) => [name, result])),
    acceptancePlanResults: { security: { passed, reason: `本项专项证据 ${index}` } },
  }));
  const fields = {
    status: "accept", reviewEventIds: ["ev-b", "ev-a"], reviews: rows, progressPercent: 35, reportEventIds: [],
  };
  withHome(home => {
    const build = (facts: Json) => invoke(home, ["build", "--status", "accept"], envelope(snapshot, facts));
    const result = build({ decision: fields });
    assert.equal(result.status, 0, result.stderr);
    const legacy = invoke(home, ["build", "--status", "accept"], envelope({ ...snapshot, requireRemainingGoalAssessment: true },
      { ...fields, remainingGoalAssessment: { requirements: [], noRemainingReason: "其它目标已完成。" } }));
    assert.equal(legacy.status, 0, legacy.stderr);
    assert.equal(legacy.stdout, result.stdout);
    const { decision } = parseLoopPlusDecisionForFrozenInput(result.stdout, hostOptions(snapshot));
    assert.deepEqual(decision, JSON.parse(result.stdout));
    assert.deepEqual(decision?.reviews?.map(row => [row.reviewEventId, row.acceptance, row.acceptancePlanResults?.[0].reason]),
      [["ev-b", "failed", "本项专项证据 0"], ["ev-a", "passed", "本项专项证据 1"]]);
    assert.deepEqual(decision?.reviews?.[0].checks, checks(false));
    for (const [invalid, diagnostic] of [
      [{ ...fields, status: "wait" }, "fields.status"],
      [{ ...fields, reviewEventIds: ["ev-a", "ev-b"] }, "fields.reviewEventIds"],
      [{ ...fields, reviewEventId: "ev-b" }, "fields.reviewEventId"],
      [{ ...fields, reviews: [...rows].reverse() }, "fields.reviews[0].reviewEventId"],
      [{ ...fields, reviews: [{ ...rows[0], subtaskId: "a" }, rows[1]] }, "fields.reviews[0].subtaskId"],
      [{ ...fields, reviews: [{ ...rows[0], checks: { ...rows[0].checks, tests: { name: "contracts", passed: true, detail: "证据" } } }, rows[1]] }, "fields.reviews[0].checks"],
      [{ ...fields, reviews: [{ ...rows[0], checks: { tests: { passed: false, detail: "只有一项" } } }, rows[1]] }, "fields.reviews[0].checks"],
      [{ ...fields, acceptance: { passed: true, checks: checks() } }, "fields.reviews"],
      [{ ...fields, decision: fields }, "fields.decision"],
    ] as const) {
      const rejected = build(invalid);
      assert.equal(rejected.status, 1);
      assert.equal(rejected.stdout, "");
      assert.ok(rejected.stderr.includes(diagnostic), rejected.stderr);
    }
  });
});

test("single-event legacy evidence and explicit task owners round-trip in submitted dispatch order", () => {
  const snapshot = context({ reviews: [{ eventId: "ev", subtaskId: "original" }], reportEventIds: [] });
  const follow = { id: "follow", title: "复核", prompt: "复核本项", taskType: "general" };
  const independent = { id: "other", title: "另一项", prompt: "完成独立项", taskType: "backend" };
  const row = { acceptance: "passed", reason: "已验证", subtaskIds: ["follow"] };
  const fields = {
    reviewEventId: "ev", reviewEventIds: ["ev"], progressPercent: 17, reviews: [row],
    acceptance: { passed: true, checks: checks(), summary: "本项验收" },
    subtasks: [independent, follow], independentSubtaskIds: ["other"],
  };
  withHome(home => {
    const build = (facts: Json) => invoke(home, ["build", "--status", "accept"], envelope(snapshot, facts));
    const result = build(fields);
    assert.equal(result.status, 0, result.stderr);
    const decision = parseLoopPlusDecisionForFrozenInput(result.stdout, hostOptions(snapshot)).decision;
    assert.deepEqual(decision, JSON.parse(result.stdout));
    assert.equal(decision?.reviewEventId, "ev");
    assert.deepEqual(decision?.reviews?.[0].checks, checks());
    assert.equal(decision?.acceptance?.summary, "本项验收");
    assert.deepEqual(decision?.reviews?.[0].subtaskIds, ["follow"]);
    assert.deepEqual(decision?.independentSubtaskIds, ["other"]);
    assert.deepEqual(decision?.subtasks?.map(task => task.id), ["other", "follow"]);
    for (const invalid of [
      { ...fields, reviews: [{ ...row, subtaskIds: ["absent"] }] },
      { ...fields, reviews: [{ ...row, subtaskIds: [] }] },
      { ...fields, independentSubtaskIds: ["follow", "other"] },
      { ...fields, independentSubtasks: [{ ...independent, prompt: "另一个任务指令" }] },
      { ...fields, subtasks: [independent, follow, follow] },
      { ...fields, reviews: [{ ...row, checks: checks(false) }] },
    ]) {
      const rejected = build(invalid);
      assert.equal(rejected.status, 1, rejected.stdout);
      assert.equal(rejected.stdout, "");
    }
  });
});

test("V2 keyed checks preserve criterion evidence and send detailed repair guidance to the host once", () => {
  const snapshot = context({ acceptancePolicyVersion: 2, reportEventIds: [],
    reviews: [{ eventId: "v2", subtaskId: "original", outcome: "completed" }] });
  const keyed = Object.fromEntries(priorityChecks("required_delivery").map(({ name, ...check }) => [name, check]));
  const analysis = { requirementGap: "交付缺一项", failedApproach: "此前只调整文案", verification: "复验缺项" };
  const row = { acceptance: "failed", reason: "已核对交付", repairGuidance: "补齐所缺交付", repairAnalysis: analysis, checks: keyed };
  const options = { ...hostOptions(snapshot), acceptancePolicyVersion: 2 as const,
    frozenReviewOutcomes: [{ eventId: "v2", outcome: "completed" as const }] };
  withHome(home => {
    const build = (review: Json) => invoke(home, ["build", "--status", "accept"], envelope(snapshot, {
      decision: { reviewEventId: "v2", progressPercent: 20, reviews: [review] },
    }));
    const result = build(row);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).reviews[0].repairGuidance, "补齐所缺交付");
    const parsed = parseLoopPlusDecisionForFrozenInput(result.stdout, options);
    assert.deepEqual(parsed.decision?.reviews?.[0].repairAnalysis, analysis);
    assert.deepEqual(parsed.decision?.reviews?.[0].checks, priorityChecks("required_delivery"));
    assert.equal(parsed.decision?.reviews?.[0].repairGuidance?.match(/具体修复步骤：/gu)?.length, 1);
    const incomplete = build({ ...row, checks: { ...keyed, tests: { ...keyed.tests, criteria: [] } } });
    assert.equal(incomplete.status, 1);
    assert.equal(incomplete.stdout, "");
    assert.ok(incomplete.stderr.includes("fields.reviews[0].checks"), incomplete.stderr);
  });
});

test("a previously failing event can submit a passed draft while a repeat failure still needs its own analysis", () => {
  const review = { eventId: "ev", subtaskId: "sub", attemptId: "current", outcome: "completed" };
  const snapshot = context({
    reviews: [review], reportEventIds: [],
    reviewHistory: [{ ...review, priorAcceptanceFailures: 2, recentFailures: [{ attemptId: "prior" }] }],
  });
  withHome(home => {
    const template = invoke(home, ["template", "--status", "accept"], envelope(snapshot, {}));
    assert.equal(template.status, 0, template.stderr);
    const draft = JSON.parse(template.stdout).fieldsDraft;
    const row = draft.reviews[0];
    assert.equal(row.reviewEventId, "ev");
    assert.ok(row.repairAnalysis);
    Object.assign(row, { acceptance: "passed", reason: "本次交付已复验", checks: checks() });
    draft.progressEstimate = { delivered: 2, implementation: 1, verification: 1, rework: 0 };
    const build = () => invoke(home, ["build", "--status", "accept"], envelope(snapshot, draft));
    const passed = build();
    assert.equal(passed.status, 0, passed.stderr);
    assert.equal(JSON.parse(passed.stdout).reviews[0].repairAnalysis, undefined);
    Object.assign(row, { acceptance: "failed", checks: checks(false), repairGuidance: "修复后重跑", followUps: [] });
    const missing = build();
    assert.equal(missing.status, 1);
    assert.equal(missing.stdout, "");
    assert.ok(missing.stderr.includes("fields.reviews[0].repairAnalysis"), missing.stderr);
    row.repairAnalysis.requirementGap = "只填一项";
    const partial = build();
    assert.equal(partial.status, 1);
    assert.equal(partial.stdout, "");
    assert.ok(partial.stderr.includes("fields.reviews[0].repairAnalysis"), partial.stderr);
  });
});

for (const version of [1, 2, 3, 4, 5, 6]) {
  test(`accept fieldsDraft round-trips real evidence under V${version} without defaulting verdicts`, () => {
    withHome(home => {
      const snapshot = context({
        acceptancePolicyVersion: version,
        reviews: [{ eventId: "event-only", subtaskId: "sub-only", outcome: "completed" }],
        acceptancePlanKeys: ["security"],
      });
      const template = invoke(home, ["template", "--status", "accept"], envelope(snapshot, {}));
      assert.equal(template.status, 0, template.stderr);
      const draft = JSON.parse(template.stdout).fieldsDraft;
      const row = draft.reviews[0];
      assert.deepEqual(draft.reportEventIds, reports);
      assert.deepEqual(row.checks.map((check: Json) => check.name), getLoopPlusDefaultAcceptanceCheckNames(version));
      assert.deepEqual(row.acceptancePlanResults.map((item: Json) => item.key), ["security"]);
      assert.equal(row.acceptance, null);
      const build = () => invoke(home, ["build", "--status", "accept"], envelope(snapshot, draft));
      const unfilled = build();
      assert.notEqual(unfilled.status, 0);
      assert.equal(unfilled.stdout, "");
      row.acceptance = "passed";
      row.reason = "已核对本项交付";
      for (const result of [...row.checks, ...row.acceptancePlanResults]) {
        if (version >= 3) {
          assert.equal(result.passed, undefined);
          assert.equal(result.reason ?? result.detail, undefined);
        } else {
          assert.equal(result.passed, null);
          result.passed = true;
          if ("key" in result) result.reason = "已完成专项复核";
          else result.detail = "已核对交付证据";
        }
        if (version >= 2) {
          assert.ok(result.criteria.length);
          for (const criterion of result.criteria) {
            assert.equal(criterion.passed, null);
            criterion.passed = true;
            criterion.detail = "逐项核对通过";
          }
        } else assert.equal(result.criteria, undefined);
      }
      draft.progressEstimate = { delivered: 2, implementation: 1, verification: 1, rework: 0 };
      const filled = build();
      assert.equal(filled.status, 0, filled.stderr);
      assert.equal(JSON.parse(filled.stdout).reviews[0].reviewEventId, "event-only");
    });
  });
}

test("build rejects model-authored repair and no-repair decisions while keeping single and multi-event shapes", () => {
  const options = {
    subtaskMax: 6,
    allowDirectCompletion: false,
    acceptancePlanKeys: ["security"],
    requireAcceptanceFeedback: true,
    requireProgressPercent: true,
  };
  const frozen = [
    { eventId: "event-z", subtaskId: "sub-z" },
    { eventId: "event-a", subtaskId: "sub-a" },
    { eventId: "event-c", subtaskId: "sub-c" },
    { eventId: "event-b", subtaskId: "sub-b" },
  ];
  const fields = {
    progressPercent: 23,
    reportEventIds: reports,
    reviews: [
      { acceptance: "failed", reason: "定向测试失败", repairGuidance: "修复失败检查并重跑定向测试。", checks: checks(false), acceptancePlanResults: [{ key: "security", passed: false, reason: "定向测试失败" }] },
      { acceptance: "cancelled", reason: "该需求已撤销，不再需要此交付。" },
      { acceptance: "cancelled", reason: "该交付不再需要验收" },
      { acceptance: "passed", reason: "实现与契约一致", checks: checks(true), acceptancePlanResults: [{ key: "security", passed: true, reason: "未引入新的安全暴露" }] },
    ],
    independentSubtasks: [{ id: "sub-new", title: "独立派发", prompt: `完成剩余交付 ${secretPath}`, taskType: "general" }],
  };
  withHome((home) => {
    const snapshot = context({ reviews: frozen, acceptancePlanKeys: ["security"] });
    const rejectedRepair = invoke(home, ["build", "--status", "accept"], envelope(snapshot, {
      ...fields,
      reviews: fields.reviews.map((review, index) => index === 0
        ? { ...review, repair: { id: "wrong-id", title: "返工", prompt: secretPrompt, taskType: "backend" } }
        : review),
    }));
    assert.equal(rejectedRepair.status, 1, rejectedRepair.stderr);
    assert.equal(rejectedRepair.stdout, "");
    assert.match(rejectedRepair.stderr, /失败验收由宿主自动续接原会话返工/u);

    const rejectedOptOut = invoke(home, ["build", "--status", "accept"], envelope(snapshot, {
      ...fields,
      reviews: fields.reviews.map((review, index) => index === 0
        ? { ...review, noRepairReason: "不再返工" }
        : review),
    }));
    assert.equal(rejectedOptOut.status, 1, rejectedOptOut.stderr);
    assert.equal(rejectedOptOut.stdout, "");
    assert.match(rejectedOptOut.stderr, /失败验收由宿主自动续接原会话返工/u);

    const accepted = invoke(home, ["build", "--status", "accept"], envelope(snapshot, fields));
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.equal(accepted.stderr, "");
    assert.equal(accepted.stdout.trim().split("\n").length, 1);
    const decision = reparse(accepted.stdout, options);
    assert.deepEqual(decision.reviewEventIds, frozen.map((item) => item.eventId));
    assert.equal(decision.reviewEventId, undefined);
    assert.deepEqual(decision.reportEventIds, reports);
    const decisionReviews = decision.reviews as Array<Json>;
    assert.deepEqual(decisionReviews.map((item) => item.acceptance), ["failed", "cancelled", "cancelled", "passed"]);
    assert.equal(decisionReviews[0]?.repairGuidance, "修复失败检查并重跑定向测试。");
    assert.equal(decisionReviews[0]?.subtaskIds, undefined);
    assert.equal(decisionReviews[1]?.subtaskIds, undefined);
    assert.deepEqual(decision.independentSubtaskIds, ["sub-new"]);
    const subtasks = decision.subtasks as Array<Json>;
    assert.deepEqual(subtasks.map((item) => item.id), ["sub-new"]);
    assert.equal(subtasks.find((item) => item.id === "sub-z"), undefined);

    const single = invoke(home, ["build", "--status", "accept"], envelope(context({
      reviews: [{ eventId: "event-only", subtaskId: "sub-only" }],
      acceptancePlanKeys: ["security"],
    }), {
      progressEstimate: { delivered: 3, implementation: 0, verification: 2, rework: 3 },
      reportEventIds: reports,
      reviews: [{ acceptance: "passed", reason: "单项验收通过", checks: checks(true), acceptancePlanResults: [{ key: "security", passed: true, reason: "单项审查通过" }] }],
    }));
    assert.equal(single.status, 0, single.stderr);
    const singleDecision = reparse(single.stdout, options);
    assert.equal(singleDecision.progressPercent, 37);
    assert.equal(singleDecision.reviewEventId, "event-only");
    assert.equal(singleDecision.reviewEventIds, undefined);
    assert.deepEqual(singleDecision.reportEventIds, reports);
    const logs = readLogs(home);
    const combined = `${logs}\n${rejectedRepair.stderr}\n${rejectedOptOut.stderr}`;
    assert.equal(combined.includes(secretPrompt), false);
    assert.equal(combined.includes(secretPath), false);
    assert.match(logs, /"outcome":"error"/);
    assert.match(logs, /"reason":"input\.contradiction"/);
    assert.match(logs, /"outcome":"ok"/);
    assert.match(logs, /"reason":"decision\.authored"/);
  });
});

test("previous same-id repair behavior is rejected by the helper", () => {
  const options = {
    subtaskMax: 6,
    allowDirectCompletion: false,
    acceptancePlanKeys: [],
    requireAcceptanceFeedback: true,
    requireProgressPercent: true,
  };
  const snapshot = context({ reviews: [{ eventId: "event-only", subtaskId: "sub-only" }], reportEventIds: [], acceptancePlanKeys: [] });
  withHome((home) => {
    const oldRepair = invoke(home, ["build", "--status", "accept"], envelope(snapshot, {
      progressPercent: 23,
      reviews: [{ acceptance: "failed", reason: "定向测试失败", repair: { id: "sub-only", title: "返工", prompt: secretPrompt, taskType: "backend" } }],
    }));
    assert.equal(oldRepair.status, 1, oldRepair.stderr);
    assert.equal(oldRepair.stdout, "");
    assert.match(oldRepair.stderr, /失败验收由宿主自动续接原会话返工/u);
    assert.doesNotMatch(oldRepair.stderr, new RegExp(secretPrompt));
  });
});

test("report prefix failures stay on stderr and clarify echoes the prefix without consuming it", () => {
  withHome((home) => {
    for (const fields of [{ status: "wait" }, { status: "wait", reportEventIds: [] }]) {
      const unconfirmed = invoke(home, ["build", "--status", "wait"], envelope(context(), fields));
      assert.equal(unconfirmed.status, 1);
      assert.equal(unconfirmed.stdout, "");
      assert.match(unconfirmed.stderr, /fields\.reportEventIds/u);
    }
    const reversed = invoke(home, ["build", "--status", "wait"], envelope(context(), {
      reportEventIds: [...reports].reverse(),
    }));
    assert.equal(reversed.status, 1, reversed.stderr);
    assert.equal(reversed.stdout, "");
    assert.match(reversed.stderr, /fields\.reportEventIds/);
    assert.match(reversed.stderr, /report-z-first/);
    const waited = invoke(home, ["build", "--status", "wait"], envelope(context(), { reportEventIds: reports }));
    assert.equal(waited.status, 0, waited.stderr);
    const waitDecision = reparse(waited.stdout, { subtaskMax: 6, allowDirectCompletion: false, acceptancePlanKeys: [] });
    assert.deepEqual(waitDecision.reportEventIds, reports);
    const clarified = invoke(home, ["build", "--status", "clarify"], envelope(context(), {
      reportEventIds: reports,
      clarification: { formFields: [{ id: "scope", label: "范围", type: "text" }] },
    }));
    assert.equal(clarified.status, 0, clarified.stderr);
    const clarifyDecision = reparse(clarified.stdout, { subtaskMax: 6, allowDirectCompletion: false, acceptancePlanKeys: [] });
    assert.equal(clarifyDecision.status, "clarify");
    assert.deepEqual(clarifyDecision.reportEventIds, reports);
    assert.equal(sameLoopPlusReportIds(clarifyDecision.reportEventIds as string[], reports), true);
  });
});

test("ordinary closeout with selected reviews uses the same concise fields in template and build", () => {
  const snapshot = context({ acceptancePlanKeys: ["security"] });
  const fields = {
    answerConclusion: "已交付", finalSummary: "输入安全检查和整体回归通过。",
    progressEstimate: { delivered: 3, implementation: 0, verification: 0, rework: 0 }, reportEventIds: reports,
  };
  withHome(home => {
    const run = (action: string, input: Json) => invoke(home, [action, "--status", "completed"], envelope(snapshot, input));
    const template = run("template", {});
    assert.equal(template.status, 0, template.stderr);
    const required = (JSON.parse(template.stdout).fields as Array<{ path: string; required: boolean }>)
      .filter(field => field.required).map(field => field.path);
    assert.deepEqual(required.sort(), Object.keys(fields).sort());
    const built = run("build", fields);
    assert.equal(built.status, 0, built.stderr);
    assert.deepEqual(parseLoopPlusDecisionForFrozenInput(built.stdout, hostOptions(snapshot)).decision,
      { status: "completed", ...fields, progressPercent: 99 });
    assert.match(run("build", { ...fields, reportEventIds: [] }).stderr, /reportEventIds/);
  });
});

test("direct completion, dispatch, and blocked facts follow the host flags", () => {
  withHome((home) => {
    const denied = invoke(home, ["build", "--status", "completed"], envelope(context(), {
      directCompletion: true,
      answerConclusion: "已处理",
      finalSummary: "已直接完成",
      reportEventIds: reports,
    }));
    assert.equal(denied.status, 1, denied.stderr);
    assert.match(denied.stderr, /fields\.directCompletion/);
    assert.equal(denied.stdout, "");
    const directContext = context({ allowDirectCompletion: true, reviews: [], acceptancePlanKeys: [], reportEventIds: reports });
    const direct = invoke(home, ["build", "--status", "completed"], envelope(directContext, {
      directCompletion: true,
      answerConclusion: "已处理",
      finalSummary: "已直接完成",
      reportEventIds: reports,
    }));
    assert.equal(direct.status, 0, direct.stderr);
    const decision = reparse(direct.stdout, { allowDirectCompletion: true, acceptancePlanKeys: [], subtaskMax: 6 });
    assert.equal(decision.directCompletion, true);
    assert.equal(decision.acceptance, undefined);
    const dispatched = invoke(home, ["build", "--status", "dispatch"], envelope(context(), {
      reportEventIds: reports,
      subtasks: [{ id: "sub-dispatch", title: "派发", prompt: "完成独立交付并记录结果", taskType: "backend" }],
    }));
    assert.equal(dispatched.status, 0, dispatched.stderr);
    const dispatchDecision = reparse(dispatched.stdout, { subtaskMax: 6, acceptancePlanKeys: [] });
    assert.equal(dispatchDecision.status, "dispatch");
    assert.deepEqual(dispatchDecision.reportEventIds, reports);
    const blocked = invoke(home, ["build", "--status", "blocked"], envelope(context({ reportEventIds: [] }), {
      blocker: { kind: "recoverable" },
      finalSummary: "熔断说明已填写，但 blocker 仍不完整",
    }));
    assert.equal(blocked.status, 1, blocked.stderr);
    assert.equal(blocked.stdout, "");
    assert.match(blocked.stderr, /blocker/);
    const recovered = invoke(home, ["build", "--status", "blocked"], envelope(context({ reportEventIds: [] }), {
      blocker: {
        kind: "recoverable",
        cause: "CAUSE_SENTINEL_do_not_log",
        constraintSource: "用户要求通过外部接口的实际联验。",
        externalPrerequisite: { kind: "external_input", check: "读取目标服务的已发布契约。", observed: "当前版本文档仍没有字段定义。" },
        affectedRequirements: ["接口约定"],
        evidence: ["文档没有必填字段"],
        attempts: ["已查阅现有文档"],
        nextSteps: [{ owner: "接口负责人", action: "确认字段", verification: "字段齐全" }],
        resumeCondition: "字段已经明确",
      },
      finalSummary: "外部依赖未确认，任务不能继续",
    }));
    assert.equal(recovered.status, 0, recovered.stderr);
    const blockerDecision = reparse(recovered.stdout, { subtaskMax: 6, acceptancePlanKeys: [] });
    assert.equal((blockerDecision.blocker as Json).kind, "recoverable");
    assert.equal(readLogs(home).includes("CAUSE_SENTINEL_do_not_log"), false);
  });
});

test("oversized, nested, and disallowed input exits nonzero with a field correction", () => {
  withHome((home) => {
    const huge = invoke(home, ["build", "--status", "wait"], `{${" ".repeat(300_000)}}`);
    assert.equal(huge.status, 1);
    assert.equal(huge.stdout, "");
    assert.match(huge.stderr, /stdin/);
    let nested: unknown = { leaf: true };
    for (let index = 0; index < 9; index += 1) nested = { nested };
    const deep = invoke(home, ["build", "--status", "wait"], { context: context(), fields: nested });
    assert.equal(deep.status, 1, deep.stderr);
    assert.match(deep.stderr, /嵌套/);
    const unavailable = invoke(home, ["build", "--status", "accept"], envelope(context({ statuses: ["wait"] }), {}));
    assert.equal(unavailable.status, 1, unavailable.stderr);
    assert.equal(unavailable.stdout, "");
    assert.match(unavailable.stderr, /--status/);
    assert.match(unavailable.stderr, /wait/);
  });
});

test("log retention removes expired helper logs and a log write failure still returns the decision", () => {
  withHome((home) => {
    const logs = path.join(home, ".sinitek_cli", "logs");
    fs.mkdirSync(logs);
    const expired = path.join(logs, "sinitek-cli.expired.log");
    const recent = path.join(logs, "sinitek-cli.recent.log");
    const note = path.join(logs, "notes.txt");
    fs.writeFileSync(expired, "expired");
    fs.writeFileSync(recent, "RECENT_KEEP");
    fs.writeFileSync(note, "keep-note");
    const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    fs.utimesSync(expired, old, old);
    fs.utimesSync(note, old, old);
    const launched = invoke(home, ["build", "--status", "wait"], envelope(context(), { reportEventIds: reports }));
    assert.equal(launched.status, 0, launched.stderr);
    assert.equal(fs.existsSync(expired), false);
    assert.equal(fs.readFileSync(recent, "utf8"), "RECENT_KEEP");
    assert.equal(fs.readFileSync(note, "utf8"), "keep-note");
    assert.match(readLogs(home), /"reason":"decision\.authored"/);
  });
  withHome((home) => {
    fs.writeFileSync(path.join(home, ".sinitek_cli", "logs"), "not-a-directory");
    const launched = invoke(home, ["build", "--status", "wait"], envelope(context(), { reportEventIds: reports }));
    assert.equal(launched.status, 0, launched.stderr);
    assert.match(launched.stdout, /"status":"wait"/);
    assert.equal(launched.stderr, "");
  });
});

test("accept and dispatch templates list controls and build keeps parser-checked controls", () => {
  withHome((home) => {
    const acceptSnapshot = context({
      reviews: [{ eventId: "event-only", subtaskId: "sub-only" }],
      reportEventIds: [],
      acceptancePlanKeys: [],

    });
    const acceptTemplate = invoke(home, ["template", "--status", "accept"], envelope(acceptSnapshot, {}));
    assert.equal(acceptTemplate.status, 0, acceptTemplate.stderr);
    const acceptFields = JSON.parse(acceptTemplate.stdout).fields as Array<{ path: string; required: boolean; description: string }>;
    const acceptControls = acceptFields.find((field) => field.path === "controls");
    assert.equal(acceptControls?.required, false);
    assert.match(acceptControls?.description ?? "", /close 或 reprompt/);
    const guidanceField = acceptFields.find((field) => field.path === "reviews[0].repairGuidance");
    assert.equal(guidanceField?.required, false);
    assert.match(guidanceField?.description ?? "", /仅 failed 时必填/u);
    assert.equal(acceptFields.some((field) => field.path === "reviews[0].repair"), false);

    const dispatchSnapshot = context({ reportEventIds: [] });
    const dispatchTemplate = invoke(home, ["template", "--status", "dispatch"], envelope(dispatchSnapshot, {}));
    assert.equal(dispatchTemplate.status, 0, dispatchTemplate.stderr);
    const dispatchFields = JSON.parse(dispatchTemplate.stdout).fields as Array<{ path: string; required: boolean; description: string }>;
    assert.equal(dispatchFields.find((field) => field.path === "controls")?.required, false);
    assert.match(dispatchFields.find((field) => field.path === "subtasks")?.description ?? "", /taskType/);

    const accepted = invoke(home, ["build", "--status", "accept"], envelope(acceptSnapshot, {
      progressPercent: 12,
      reviews: [{ acceptance: "passed", reason: "实现与契约一致", checks: checks(true) }],
      controls: [{ id: "running-other", action: "close", reason: "范围已取消" }],
    }));
    assert.equal(accepted.status, 0, accepted.stderr);
    const acceptDecision = reparse(accepted.stdout, hostOptions(acceptSnapshot));
    assert.deepEqual(acceptDecision.controls, [{ id: "running-other", action: "close", reason: "范围已取消" }]);

    const acceptConflict = invoke(home, ["build", "--status", "accept"], envelope(acceptSnapshot, {
      progressPercent: 12,
      reviews: [{
        acceptance: "failed",
        reason: "定向测试失败",
        repairGuidance: "修复定向测试指出的问题并重跑该测试。",
        checks: checks(false),
      }],
      controls: [{ id: "sub-only", action: "close", reason: "不要同时控制返工" }],
    }));
    assert.equal(acceptConflict.status, 1, acceptConflict.stderr);
    assert.equal(acceptConflict.stdout, "");
    assert.match(acceptConflict.stderr, /fields\.controls/);
    assert.match(acceptConflict.stderr, /冲突/);

    const unrelatedControl = invoke(home, ["build", "--status", "accept"], envelope(acceptSnapshot, {
      progressPercent: 12,
      reviews: [{
        acceptance: "failed",
        reason: "定向测试失败",
        repairGuidance: "修复定向测试指出的问题并重跑该测试。",
        checks: checks(false),
      }],
      controls: [{ id: "running-other", action: "close", reason: "无关任务范围已取消" }],
    }));
    assert.equal(unrelatedControl.status, 0, unrelatedControl.stderr);
    assert.deepEqual(reparse(unrelatedControl.stdout, hostOptions(acceptSnapshot)).controls, [
      { id: "running-other", action: "close", reason: "无关任务范围已取消" },
    ]);

    const dispatched = invoke(home, ["build", "--status", "dispatch"], envelope(dispatchSnapshot, {
      subtasks: [{ id: "sub-dispatch", title: "派发", prompt: "完成独立交付", taskType: "frontend" }],
      controls: [{ id: "running-other", action: "reprompt", title: "收窄范围", prompt: "只调整配置" }],
    }));
    assert.equal(dispatched.status, 0, dispatched.stderr);
    const dispatchDecision = reparse(dispatched.stdout, hostOptions(dispatchSnapshot));
    assert.deepEqual(dispatchDecision.controls, [{
      id: "running-other",
      action: "reprompt",
      title: "收窄范围",
      prompt: "只调整配置",
    }]);

    const dispatchConflict = invoke(home, ["build", "--status", "dispatch"], envelope(dispatchSnapshot, {
      subtasks: [{ id: "sub-dispatch", title: "派发", prompt: "完成独立交付", taskType: "frontend" }],
      controls: [{ id: "sub-dispatch", action: "close", reason: "同一 ID" }],
    }));
    assert.equal(dispatchConflict.status, 1, dispatchConflict.stderr);
    assert.match(dispatchConflict.stderr, /fields\.controls/);
    assert.match(dispatchConflict.stderr, /冲突/);

    const malformed = invoke(home, ["build", "--status", "dispatch"], envelope(dispatchSnapshot, {
      subtasks: [{ id: "sub-dispatch", title: "派发", prompt: "完成独立交付", taskType: "frontend" }],
      controls: [{ id: "running-other", action: "pause" }],
    }));
    assert.equal(malformed.status, 1, malformed.stderr);
    assert.match(malformed.stderr, /fields\.controls/);
    assert.match(malformed.stderr, /格式/);
  });
});

test("V2 helper uses frozen outcome and high criteria before classifying repair guidance or follow-ups", () => {
  withHome((home) => {
    const snapshot = context({
      reviews: [{ eventId: "event-v2", subtaskId: "sub-v2", outcome: "completed" }],
      reportEventIds: [],
      acceptancePlanKeys: [],
      acceptancePolicyVersion: 2,
    });
    const template = invoke(home, ["template", "--status", "accept"], envelope(snapshot, {}));
    assert.equal(template.status, 0, template.stderr);
    const templateFields = JSON.parse(template.stdout).fields as Array<{ path: string; required: boolean; description: string }>;
    assert.match(templateFields.find((field) => field.path === "reviews[0].acceptance")?.description ?? "", /冻结 outcome=completed 和全部 high 条件/u);
    assert.match(templateFields.find((field) => field.path === "reviews[0].repairGuidance")?.description ?? "", /最终 verdict 为 failed/u);
    assert.match(templateFields.find((field) => field.path === "reviews[0].followUps")?.description ?? "", /最终 verdict 为 passed/u);

    const built = invoke(home, ["build", "--status", "accept"], envelope(snapshot, {
      progressPercent: 42,
      reviews: [{
        acceptance: "failed",
        reason: "全部高优先级条件通过，只有额外测试建议未完成。",
        checks: priorityChecks("extra_coverage"),
        followUps: [{ id: "follow-v2", title: "关联后续交付", prompt: "继续处理相关后续工作。", taskType: "backend" }],
      }],
    }));
    assert.equal(built.status, 0, built.stderr);
    const decision = reparse(built.stdout, {
      ...hostOptions(snapshot),
      acceptancePolicyVersion: 2,
      frozenReviewOutcomes: [{ eventId: "event-v2", outcome: "completed" }],
    });
    const reviews = decision.reviews as Json[];
    assert.equal(reviews[0]?.acceptance, "passed");
    assert.deepEqual(reviews[0]?.subtaskIds, ["follow-v2"]);
    assert.deepEqual(decision.subtasks && (decision.subtasks as Json[]).map((task) => task.id), ["follow-v2"]);

    const failedOutcomeContext = context({
      reviews: [{ eventId: "event-v2", subtaskId: "sub-v2", outcome: "failed" }],
      reportEventIds: [],
      acceptancePlanKeys: [],
      acceptancePolicyVersion: 2,
    });
    const failedOutcome = invoke(home, ["build", "--status", "accept"], envelope(failedOutcomeContext, {
      progressPercent: 42,
      reviews: [{
        acceptance: "passed",
        reason: "高优先级验收材料完整，但宿主记录执行失败。",
        repairGuidance: "修复本次未成功执行的交付并复验。",
        checks: priorityChecks(),
        followUps: [{ id: "follow-invalid", title: "不能派发", prompt: "失败结果不应创建相关后续。", taskType: "backend" }],
      }],
    }));
    assert.equal(failedOutcome.status, 1);
    assert.equal(failedOutcome.stdout, "");
    assert.match(failedOutcome.stderr, /fields\.reviews\[0\]\.followUps/);

    const highFailure = invoke(home, ["build", "--status", "accept"], envelope(context({
      reviews: [{ eventId: "event-v2", subtaskId: "sub-v2", outcome: "completed" }],
      reportEventIds: [],
      acceptancePlanKeys: [],
      acceptancePolicyVersion: 2,
    }), {
      progressPercent: 42,
      reviews: [{ acceptance: "passed", reason: "有高优先级条件失败。", checks: priorityChecks("required_delivery") }],
    }));
    assert.equal(highFailure.status, 1);
    assert.equal(highFailure.stdout, "");
    assert.match(highFailure.stderr, /fields\.reviews\[0\]\.repairGuidance/);

    const missingOutcome = context({
      reviews: [{ eventId: "event-v2", subtaskId: "sub-v2" }],
      reportEventIds: [],
      acceptancePlanKeys: [],
      acceptancePolicyVersion: 2,
    });
    const rejected = invoke(home, ["template", "--status", "accept"], envelope(missingOutcome, {}));
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /context\.reviews/);
    assert.match(rejected.stderr, /V2 冻结验收缺少执行结果/);
  });
});

test("blocked template requires finalSummary and build submits it with blocker", () => {
  withHome((home) => {
    const snapshot = context({ reportEventIds: [] });
    const listed = invoke(home, ["template", "--status", "blocked"], envelope(snapshot, {}));
    assert.equal(listed.status, 0, listed.stderr);
    const fields = JSON.parse(listed.stdout).fields as Array<{ path: string; required: boolean }>;
    assert.equal(fields.find((field) => field.path === "finalSummary")?.required, true);
    assert.equal(fields.find((field) => field.path === "blocker")?.required, true);

    const missing = invoke(home, ["build", "--status", "blocked"], envelope(snapshot, {
      blocker: recoverableBlocker(),
    }));
    assert.equal(missing.status, 1, missing.stderr);
    assert.equal(missing.stdout, "");
    assert.match(missing.stderr, /fields\.finalSummary/);

    const blank = invoke(home, ["build", "--status", "blocked"], envelope(snapshot, {
      blocker: recoverableBlocker(),
      finalSummary: "  ",
    }));
    assert.equal(blank.status, 1, blank.stderr);
    assert.match(blank.stderr, /fields\.finalSummary/);

    const blocker = recoverableBlocker();
    const built = invoke(home, ["build", "--status", "blocked"], envelope(snapshot, {
      blocker,
      finalSummary: "调用方提交的非空熔断说明",
    }));
    assert.equal(built.status, 0, built.stderr);
    const decision = reparse(built.stdout, hostOptions(snapshot));
    assert.equal((decision.blocker as Json).kind, "recoverable");
    assert.equal(decision.finalSummary, buildLoopBlockerSummary(decision.blocker as LoopBlocker, "event_driven"));
    assert.equal((decision.finalSummary as string).includes("接口联调缺少已确认的请求字段"), true);
  });
});

test("dispatch, repair, and independent tasks require taskType and keep general read-only", () => {
  withHome((home) => {
    const dispatchSnapshot = context({ reportEventIds: [] });
    const missing = invoke(home, ["build", "--status", "dispatch"], envelope(dispatchSnapshot, {
      subtasks: [{ id: "sub-missing", title: "缺分类", prompt: "完成交付" }],
    }));
    assert.equal(missing.status, 1, missing.stderr);
    assert.match(missing.stderr, /fields\.subtasks\[0\]\.taskType/);
    assert.match(missing.stderr, /backend、frontend 或 general/);

    const unknown = invoke(home, ["build", "--status", "dispatch"], envelope(dispatchSnapshot, {
      subtasks: [{ id: "sub-bad", title: "错分类", prompt: "完成交付", taskType: "coding" }],
    }));
    assert.match(unknown.stderr, /fields\.subtasks\[0\]\.taskType/);

    const generalWrite = invoke(home, ["build", "--status", "dispatch"], envelope(dispatchSnapshot, {
      subtasks: [{ id: "sub-gen", title: "只读", prompt: "分析资料", taskType: "general", writeFiles: ["src/a.ts"] }],
    }));
    assert.match(generalWrite.stderr, /fields\.subtasks\[0\]\.writeFiles/);

    const generalDelivery = invoke(home, ["build", "--status", "dispatch"], envelope(dispatchSnapshot, {
      subtasks: [{ id: "sub-gen", title: "只读", prompt: "分析资料", taskType: "general", codingDelivery: false }],
    }));
    assert.match(generalDelivery.stderr, /fields\.subtasks\[0\]\.codingDelivery/);

    const dispatched = invoke(home, ["build", "--status", "dispatch"], envelope(dispatchSnapshot, {
      subtasks: [
        { id: "sub-be", title: "接口", prompt: "实现接口", taskType: "backend", writeFiles: ["src/a.ts"] },
        { id: "sub-fe", title: "页面", prompt: "实现页面", taskType: "frontend", codingDelivery: true },
        { id: "sub-gen", title: "阅读", prompt: "只读分析", taskType: "general" },
      ],
    }));
    assert.equal(dispatched.status, 0, dispatched.stderr);
    const dispatchDecision = reparse(dispatched.stdout, hostOptions(dispatchSnapshot));
    const dispatchedTasks = dispatchDecision.subtasks as Array<Json>;
    assert.deepEqual(dispatchedTasks.map((item) => item.taskType), ["backend", "frontend", "general"]);
    assert.deepEqual(dispatchedTasks[0]?.writeFiles, ["src/a.ts"]);
    assert.equal(dispatchedTasks[1]?.codingDelivery, true);
    assert.equal(dispatchedTasks[2]?.writeFiles, undefined);
    assert.equal(dispatchedTasks[2]?.codingDelivery, undefined);

    const acceptSnapshot = context({
      reviews: [{ eventId: "event-only", subtaskId: "sub-only" }],
      reportEventIds: [],
      acceptancePlanKeys: [],
    });
    const repairBase = { progressPercent: 18 };
    const invalidEstimate = invoke(home, ["build", "--status", "accept"], envelope(acceptSnapshot, {
      progressEstimate: { delivered: 1, implementation: 0, verification: 0 },
      reviews: [{ acceptance: "passed", reason: "已验收", checks: checks(true) }],
    }));
    assert.match(invalidEstimate.stderr, /fields\.progressEstimate/);
    const invalidLegacyProgress = invoke(home, ["build", "--status", "accept"], envelope(acceptSnapshot, {
      progressPercent: 101,
      reviews: [{ acceptance: "passed", reason: "已验收", checks: checks(true) }],
    }));
    assert.match(invalidLegacyProgress.stderr, /fields\.progressPercent/);
    const repairMissing = invoke(home, ["build", "--status", "accept"], envelope(acceptSnapshot, {
      ...repairBase,
      reviews: [{
        acceptance: "failed",
        reason: "需要返工",
        checks: checks(false),
      }],
    }));
    assert.match(repairMissing.stderr, /fields\.reviews\[0\]\.repairGuidance/);

    const repairGeneral = invoke(home, ["build", "--status", "accept"], envelope(acceptSnapshot, {
      ...repairBase,
      reviews: [{
        acceptance: "failed",
        reason: "需要返工",
        repairGuidance: "修复失败检查并重跑相关验证。",
        checks: checks(false),
        repair: { id: "sub-only", title: "返工", prompt: "修正失败分支", taskType: "general", codingDelivery: true },
      }],
    }));
    assert.match(repairGeneral.stderr, /失败验收由宿主自动续接原会话返工/u);

    const independentMissing = invoke(home, ["build", "--status", "accept"], envelope(acceptSnapshot, {
      ...repairBase,
      reviews: [{
        acceptance: "failed",
        reason: "需要返工",
        repairGuidance: "修复失败检查并重跑相关验证。",
        checks: checks(false),
      }],
      independentSubtasks: [{ id: "sub-new", title: "独立派发", prompt: "完成剩余交付" }],
    }));
    assert.match(independentMissing.stderr, /fields\.independentSubtasks\[0\]\.taskType/);

    const independentGeneral = invoke(home, ["build", "--status", "accept"], envelope(acceptSnapshot, {
      ...repairBase,
      reviews: [{
        acceptance: "failed",
        reason: "需要返工",
        repairGuidance: "修复失败检查并重跑相关验证。",
        checks: checks(false),
      }],
      independentSubtasks: [{ id: "sub-new", title: "独立阅读", prompt: "只读分析", taskType: "general", writeFiles: ["docs/a.md"] }],
    }));
    assert.match(independentGeneral.stderr, /fields\.independentSubtasks\[0\]\.writeFiles/);

    const accepted = invoke(home, ["build", "--status", "accept"], envelope(acceptSnapshot, {
      ...repairBase,
      reviews: [{
        acceptance: "failed",
        reason: "需要返工",
        repairGuidance: "修复失败检查并重跑相关验证。",
        checks: checks(false),
      }],
      independentSubtasks: [{ id: "sub-new", title: "独立阅读", prompt: "只读分析", taskType: "general" }],
    }));
    assert.equal(accepted.status, 0, accepted.stderr);
    const acceptDecision = reparse(accepted.stdout, hostOptions(acceptSnapshot));
    const acceptTasks = acceptDecision.subtasks as Array<Json>;
    assert.equal(acceptTasks.find((item) => item.id === "sub-only"), undefined);
    assert.equal(acceptTasks.find((item) => item.id === "sub-new")?.taskType, "general");
    assert.deepEqual(acceptDecision.independentSubtaskIds, ["sub-new"]);
  });

  const legacy = parseLoopPlusDecisionWithFeedback(JSON.stringify({
    status: "dispatch",
    subtasks: [{ id: "legacy", title: "旧任务", prompt: "保持兼容" }],
  }), { subtaskMax: 6, acceptancePlanKeys: [], frozenReviewEventIds: [] });
  assert.equal(legacy.rejectionReason, null);
  assert.equal(legacy.decision?.subtasks?.[0]?.taskType, undefined);
});

test("unsupported or contradictory fields get a field correction instead of being dropped", () => {
  withHome((home) => {
    const snapshot = context({ reportEventIds: [] });
    const blockedPlan = invoke(home, ["build", "--status", "blocked"], envelope(snapshot, {
      blocker: recoverableBlocker(),
      finalSummary: "已填写熔断说明",
      nextStepPlan: { objective: "继续" },
    }));
    assert.equal(blockedPlan.status, 1, blockedPlan.stderr);
    assert.match(blockedPlan.stderr, /fields\.nextStepPlan/);
    assert.match(blockedPlan.stderr, /blocked 不支持/);

    const waited = invoke(home, ["build", "--status", "wait"], envelope(context(), {
      reportEventIds: reports,
      controls: [{ id: "running-other", action: "close", reason: "不应出现" }],
    }));
    assert.equal(waited.status, 1, waited.stderr);
    assert.match(waited.stderr, /fields\.controls/);
    assert.match(waited.stderr, /wait 不支持/);

    const rounds = invoke(home, ["build", "--status", "wait"], envelope(context(), {
      reportEventIds: reports,
      estimatedRemainingRounds: 4,
    }));
    assert.equal(rounds.status, 0, rounds.stderr);
    const decision = reparse(rounds.stdout, hostOptions(context()));
    assert.equal(decision.estimatedRemainingRounds, 4);
    assert.deepEqual(decision.reportEventIds, reports);

    const tooManyRounds = invoke(home, ["build", "--status", "dispatch"], envelope(snapshot, {
      subtasks: [{ id: "sub-be", title: "接口", prompt: "实现接口", taskType: "backend" }],
      estimatedRemainingRounds: 101,
    }));
    assert.equal(tooManyRounds.status, 1, tooManyRounds.stderr);
    assert.match(tooManyRounds.stderr, /fields\.estimatedRemainingRounds/);
  });
});

test("passed follow-ups stay on that event and general rejects an existing empty classification field", () => {
  const frozen = [
    { eventId: "event-pass", subtaskId: "sub-pass" },
    { eventId: "event-fail", subtaskId: "sub-fail" },
    { eventId: "event-none", subtaskId: "sub-none" },
    { eventId: "event-cancel", subtaskId: "sub-cancel" },
  ];
  const snapshot = context({ reviews: frozen, reportEventIds: [], acceptancePlanKeys: [] });
  const mixedFields = {
    progressPercent: 30,
    reviews: [
      {
        acceptance: "passed",
        reason: "实现与契约一致",
        checks: checks(true),
        followUps: [
          { id: "follow-be", title: "补充接口", prompt: "补齐契约", taskType: "backend", writeFiles: [] },
          { id: "follow-gen", title: "阅读边界", prompt: "只读核对", taskType: "general", requiresAcceptance: false },
        ],
      },
      {
        acceptance: "failed",
        reason: "定向测试失败",
        repairGuidance: "修复定向测试指出的问题并重跑该测试。",
        checks: checks(false),
      },
      { acceptance: "cancelled", reason: "该需求已撤销，不再需要此交付。" },
      { acceptance: "cancelled", reason: "该交付不再需要验收" },
    ],
    independentSubtasks: [{ id: "ind-gen", title: "独立阅读", prompt: "只读剩余目标", taskType: "general" }],
  };
  withHome((home) => {
    const listed = invoke(home, ["template", "--status", "accept"], envelope(snapshot, {}));
    assert.equal(listed.status, 0, listed.stderr);
    const templateFields = JSON.parse(listed.stdout).fields as Array<{ path: string; description: string }>;
    const followUpField = templateFields.find((field) => field.path === "reviews[0].followUps");
    assert.match(followUpField?.description ?? "", /subtaskIds/);
    assert.match(followUpField?.description ?? "", /independentSubtasks/);

    const accepted = invoke(home, ["build", "--status", "accept"], envelope(snapshot, mixedFields));
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.equal(accepted.stdout.trim().split("\n").length, 1);
    const decision = reparse(accepted.stdout, hostOptions(snapshot));
    assert.deepEqual(decision.reviewEventIds, frozen.map((item) => item.eventId));
    const decisionReviews = decision.reviews as Array<Json>;
    assert.deepEqual(decisionReviews.map((item) => item.acceptance), ["passed", "failed", "cancelled", "cancelled"]);
    assert.deepEqual(decisionReviews[0]?.subtaskIds, ["follow-be", "follow-gen"]);
    assert.equal(decisionReviews[1]?.repairGuidance, "修复定向测试指出的问题并重跑该测试。");
    assert.equal(decisionReviews[1]?.subtaskIds, undefined);
    assert.equal(decisionReviews[2]?.subtaskIds, undefined);
    assert.equal(decisionReviews[3]?.subtaskIds, undefined);
    assert.deepEqual(decision.independentSubtaskIds, ["ind-gen"]);
    const tasks = decision.subtasks as Array<Json>;
    assert.deepEqual(tasks.map((item) => item.id), ["follow-be", "follow-gen", "ind-gen"]);
    assert.equal(tasks.find((item) => item.id === "follow-be")?.writeFiles, undefined);
    assert.equal(tasks.find((item) => item.id === "follow-gen")?.taskType, "general");
    assert.equal(tasks.find((item) => item.id === "follow-gen")?.requiresAcceptance, false);
    assert.equal((decision.independentSubtaskIds as string[]).includes("follow-gen"), false);
    assert.equal((decision.independentSubtaskIds as string[]).includes("follow-be"), false);

    const onFailed = invoke(home, ["build", "--status", "accept"], envelope(snapshot, {
      ...mixedFields,
      reviews: mixedFields.reviews.map((review, index) => index === 1
        ? { ...review, followUps: [{ id: "follow-extra", title: "不该挂在失败项", prompt: "不要关联", taskType: "backend" }] }
        : review),
    }));
    assert.equal(onFailed.status, 1, onFailed.stderr);
    assert.equal(onFailed.stdout, "");
    assert.match(onFailed.stderr, /fields\.reviews\[1\]\.followUps/);

    const atomicId = invoke(home, ["build", "--status", "accept"], envelope(snapshot, {
      ...mixedFields,
      reviews: mixedFields.reviews.map((review, index) => index === 0
        ? { ...review, followUps: [{ id: "sub-pass", title: "误用原子 ID", prompt: "不要复用", taskType: "backend" }] }
        : review),
    }));
    assert.equal(atomicId.status, 1, atomicId.stderr);
    assert.equal(atomicId.stdout, "");
    assert.match(atomicId.stderr, /fields\.reviews\[0\]\.followUps\[0\]\.id/);

    const sharedId = invoke(home, ["build", "--status", "accept"], envelope(snapshot, {
      ...mixedFields,
      independentSubtasks: [{ id: "follow-be", title: "重复归属", prompt: "不要两边都放", taskType: "general" }],
    }));
    assert.equal(sharedId.status, 1, sharedId.stderr);
    assert.equal(sharedId.stdout, "");
    assert.match(sharedId.stderr, /fields\.independentSubtasks\[0\]\.id/);
    assert.match(sharedId.stderr, /followUps/);

    const cancelled = invoke(home, ["build", "--status", "accept"], envelope(snapshot, {
      ...mixedFields,
      reviews: mixedFields.reviews.map((review, index) => index === 3
        ? { ...review, followUps: [{ id: "follow-cancel", title: "取消后的任务", prompt: "不要派发", taskType: "backend" }] }
        : review),
    }));
    assert.equal(cancelled.status, 1, cancelled.stderr);
    assert.equal(cancelled.stdout, "");
    assert.match(cancelled.stderr, /fields\.reviews\[3\]\.followUps/);

    const limitedSnapshot = context({
      reviews: [{ eventId: "event-pass", subtaskId: "sub-pass" }],
      reportEventIds: [],
      acceptancePlanKeys: [],
      subtaskMax: 1,
    });
    const limited = invoke(home, ["build", "--status", "accept"], envelope(limitedSnapshot, {
      progressPercent: 10,
      acceptance: { passed: true, checks: checks(true) },
      reviews: [{
        acceptance: "passed",
        reason: "实现通过",
        followUps: [
          { id: "follow-one", title: "第一项", prompt: "完成第一项", taskType: "backend" },
          { id: "follow-two", title: "第二项", prompt: "完成第二项", taskType: "frontend" },
        ],
      }],
    }));
    assert.equal(limited.status, 1, limited.stderr);
    assert.equal(limited.stdout, "");
    assert.match(limited.stderr, /fields\.reviews\[0\]\.followUps\[1\]\.id/);
    assert.match(limited.stderr, /上限 1/);

    const emptyWriteFiles = invoke(home, ["build", "--status", "dispatch"], envelope(context({ reportEventIds: [] }), {
      subtasks: [{ id: "sub-gen", title: "只读", prompt: "分析资料", taskType: "general", writeFiles: [] }],
    }));
    assert.equal(emptyWriteFiles.status, 1, emptyWriteFiles.stderr);
    assert.equal(emptyWriteFiles.stdout, "");
    assert.match(emptyWriteFiles.stderr, /fields\.subtasks\[0\]\.writeFiles/);

    const falseDelivery = invoke(home, ["build", "--status", "accept"], envelope(snapshot, {
      ...mixedFields,
      reviews: mixedFields.reviews.map((review, index) => index === 0
        ? {
          ...review,
          followUps: [{ id: "follow-gen", title: "阅读边界", prompt: "只读核对", taskType: "general", codingDelivery: false }],
        }
        : review),
    }));
    assert.equal(falseDelivery.status, 1, falseDelivery.stderr);
    assert.equal(falseDelivery.stdout, "");
    assert.match(falseDelivery.stderr, /fields\.reviews\[0\]\.followUps\[0\]\.codingDelivery/);

    const bothFields = invoke(home, ["build", "--status", "accept"], envelope(snapshot, {
      ...mixedFields,
      independentSubtasks: [{
        id: "ind-gen",
        title: "独立阅读",
        prompt: "只读剩余目标",
        taskType: "general",
        writeFiles: [],
        codingDelivery: false,
      }],
    }));
    assert.equal(bothFields.status, 1, bothFields.stderr);
    assert.equal(bothFields.stdout, "");
    assert.match(bothFields.stderr, /fields\.independentSubtasks\[0\]\.writeFiles/);
  });

  const historical = parseLoopPlusDecisionWithFeedback(JSON.stringify({
    status: "dispatch",
    subtasks: [{ id: "legacy-general", title: "历史只读", prompt: "保持兼容", taskType: "general", writeFiles: [] }],
  }), { subtaskMax: 6, acceptancePlanKeys: [], frozenReviewEventIds: [] });
  assert.equal(historical.rejectionReason, null);
  assert.equal(historical.decision?.subtasks?.[0]?.taskType, "general");
  assert.equal(historical.decision?.subtasks?.[0]?.writeFiles, undefined);
});

test("helper calls share a frozen batch key, distinguish retries, and omit field text", () => {
  const eventId = "EVENT_FROZEN_DO_NOT_LOG";
  const otherEventId = "EVENT_OTHER_DO_NOT_LOG";
  const subtaskId = "SUBTASK_DO_NOT_LOG";
  const reportId = "REPORT_FROZEN_DO_NOT_LOG";
  const wrongReport = "REPORT_WRONG_DO_NOT_LOG";
  const secretBody = "SECRET_PROMPT_BODY_do_not_log";
  const hiddenPath = "/tmp/session/do-not-log-path";
  const snapshot = context({
    reviews: [{ eventId, subtaskId }],
    reportEventIds: [reportId],
  });
  const fields = {
    reportEventIds: [wrongReport],
    nextStepPlan: { objective: secretBody, note: hiddenPath },
  };
  const expectedKey = loopPlusFrozenBatchKey([eventId], [reportId]);
  withHome((home) => {
    const first = invoke(home, ["build", "--status", "wait"], envelope(snapshot, fields));
    const second = invoke(home, ["build", "--status", "wait"], envelope(snapshot, fields));
    const listed = invoke(home, ["template", "--status", "wait"], envelope(snapshot, {}));
    const other = invoke(home, ["build", "--status", "wait"], envelope(context({
      reviews: [{ eventId: otherEventId, subtaskId }],
      reportEventIds: [reportId],
    }), fields));
    const invalid = invoke(home, ["build", "--status", "wait"], ` ${secretBody} ${hiddenPath} `);
    assert.equal(first.status, 1, first.stderr);
    assert.equal(second.status, 1, second.stderr);
    assert.equal(listed.status, 0, listed.stderr);
    assert.equal(other.status, 1, other.stderr);
    assert.equal(invalid.status, 1, invalid.stderr);
    const entries = readLogs(home).split("\n").flatMap((line) => {
      if (!line.includes("loop-plus-decision-helper")) return [];
      return [JSON.parse(line.slice(line.indexOf(" | ") + 3)) as Json];
    });
    assert.equal(entries.length, 5);
    const [firstLog, secondLog, templateLog, otherLog, invalidLog] = entries;
    assert.equal(firstLog?.phase, "helper_script");
    assert.equal(firstLog?.reason, "input.contradiction");
    assert.equal(firstLog?.inputShape, "object");
    assert.equal(firstLog?.batchKey, expectedKey);
    assert.equal(secondLog?.batchKey, expectedKey);
    assert.equal(templateLog?.batchKey, expectedKey);
    assert.equal(templateLog?.outcome, "ok");
    assert.notEqual(firstLog?.callKey, secondLog?.callKey);
    assert.notEqual(secondLog?.callKey, templateLog?.callKey);
    assert.equal(otherLog?.batchKey, loopPlusFrozenBatchKey([otherEventId], [reportId]));
    assert.notEqual(otherLog?.batchKey, expectedKey);
    assert.equal(invalidLog?.reason, "input.invalid_json");
    assert.equal(invalidLog?.inputShape, "invalid_json");
    assert.equal(invalidLog?.batchKey, undefined);
    assert.equal(invalidLog?.charCount, ` ${secretBody} ${hiddenPath} `.length);
    for (const entry of entries) {
      assert.equal(typeof entry.callKey, "string");
      assert.match(String(entry.callKey), /^[a-f0-9]{12}$/);
      assert.equal(Number.isSafeInteger(entry.elapsedMs) && Number(entry.elapsedMs) >= 0, true);
      assert.equal(Number.isSafeInteger(entry.charCount) && Number(entry.charCount) >= 0, true);
    }
    const logged = JSON.stringify(entries);
    for (const forbidden of [secretBody, hiddenPath, eventId, otherEventId, subtaskId, reportId, wrongReport, "argv"]) {
      assert.equal(logged.includes(forbidden), false, forbidden);
    }
  });
});

test("third failure uses the final verdict to require distinct, independently verifiable repairParts", () => {
  const review = { eventId: "ev", subtaskId: "sub", attemptId: "current", outcome: "completed" };
  const snapshot = context({ acceptancePolicyVersion: 2, reviews: [review], reportEventIds: [],
    reviewHistory: [{ ...review, priorAcceptanceFailures: 2, recentFailures: [{ attemptId: "prior" }] }] });
  const repairParts = [
    { title: "交付接口", prompt: "修正响应结构", verification: "契约测试返回目标字段" },
    { title: "读取接口", prompt: "修正消费字段", verification: "页面渲染目标值" },
  ];
  withHome(home => {
    const template = invoke(home, ["template", "--status", "accept"], envelope(snapshot, {}));
    assert.equal(template.status, 0, template.stderr);
    assert.deepEqual(JSON.parse(template.stdout).fieldsDraft.reviews[0].repairParts, []);
    const build = (row: Json) => invoke(home, ["build", "--status", "accept"], envelope(snapshot, {
      decision: { reviewEventId: "ev", progressPercent: 20, reviews: [row] },
    }));
    const row = { acceptance: "passed", reason: "已核对产物", checks: priorityChecks("required_delivery"),
      repairGuidance: "逐项修正并复验", repairAnalysis: { requirementGap: "契约不一致", failedApproach: "只改了文案", verification: "运行契约检查" } };
    for (const parts of [[], [repairParts[0]], [repairParts[0], repairParts[0]], [repairParts[0], { ...repairParts[1], verification: "" }]]) {
      const rejected = build({ ...row, repairParts: parts });
      assert.equal(rejected.status, 1);
      assert.match(rejected.stderr, /fields\.reviews\[0\]\.repairParts/);
    }
    const accepted = build({ ...row, repairParts });
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.deepEqual(JSON.parse(accepted.stdout).reviews[0].repairParts, repairParts);
    const passed = build({ acceptance: "passed", reason: "本轮已修复", checks: priorityChecks(), repairParts: [] });
    assert.equal(passed.status, 0, passed.stderr);
    const cancelled = build({ acceptance: "cancelled", reason: "本项需求已撤销" });
    assert.equal(cancelled.status, 0, cancelled.stderr);
  });
});

for (const maximum of [1, 21, 30]) {
  test(`installed decision helper accepts task dispatch limit ${maximum}`, () => withHome(home => {
    const snapshot = context({ subtaskMax: maximum, reviews: [], reportEventIds: [] });
    const input = envelope(snapshot, {
      subtasks: Array.from({ length: maximum }, (_, index) => ({ id: `task-${index}`, title: `工作 ${index}`, taskType: "general", prompt: "独立核对并提交完整交付证据。".repeat(60) })),
    });
    const result = invoke(home, ["build", "--status", "dispatch"], input);
    assert.equal(result.status, 0, result.stderr);
    const parsed = parseLoopPlusDecisionForFrozenInput(result.stdout, { subtaskMax: maximum, frozenReviewEventIds: [] });
    assert.equal(parsed.decision?.subtasks?.length, maximum);
    const invalid = invoke(home, ["build", "--status", "dispatch"], envelope({ ...snapshot, subtaskMax: 31 }, {}));
    assert.notEqual(invalid.status, 0);
  }));
}

test("stdin syntax failures report strict JSON diagnostics without echoing input", () => withHome(home => {
  const malformed = [
    '{"context":{},"fields":{"SECRET_JSON_BODY_PRIVATE":}}',
    '{\n  "context": {},\n  "fields": { "broken": }\n}',
    '{"context":{"private":"TRUNCATED_SECRET',
    '{"context":{}, /* comment */ "fields":{}}',
    '{"context":{},"fields":{},}',
  ];
  const results = malformed.map(input => invokeRaw(home, ["template", "--status", "wait"], input));

  for (const result of results) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /JSON 语法错误（[A-Za-z]+/);
    assert.equal(result.stderr.includes("SECRET"), false);
    assert.equal(result.stderr.includes("private"), false);
  }
  assert.match(results[1].stderr, /第 3 行第 \d+ 列/);
  const logged = readLogs(home);
  assert.equal(logged.includes("SECRET_JSON_BODY_PRIVATE"), false);
  assert.equal(logged.includes("TRUNCATED_SECRET"), false);
}));

test("stdin JSON keeps empty, non-object, and valid input behavior", () => withHome(home => {
  for (const input of ["", " \n\t"]) {
    const empty = invokeRaw(home, ["template", "--status", "wait"], input);
    assert.equal(empty.status, 1);
    assert.match(empty.stderr, /不是 UTF-8 JSON 对象/);
    assert.doesNotMatch(empty.stderr, /JSON 语法错误/);
  }

  const nonObject = invokeRaw(home, ["template", "--status", "wait"], "[]");
  assert.equal(nonObject.status, 1);
  assert.match(nonObject.stderr, /顶层必须是对象/);

  const valid = invokeRaw(home, ["template", "--status", "wait"], JSON.stringify({
    context: context({ reportEventIds: [] }),
    fields: {},
  }));
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(JSON.parse(valid.stdout).status, "wait");
}));
