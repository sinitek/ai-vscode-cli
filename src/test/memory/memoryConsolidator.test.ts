import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { persistPromptRunSummary, type PromptRunMemoryCaptureInput } from "../../memory/memoryConsolidator";
import { ensureMemoryWorkspaceScaffold, getMemoryHotFilePath } from "../../memory/memoryFiles";
import { buildWorkspaceMemoryIndex } from "../../memory/memoryIndexer";
import { resolveWorkspaceMemoryPaths, type WorkspaceMemoryPaths } from "../../memory/memoryPaths";

function withMemoryPaths(run: (paths: WorkspaceMemoryPaths) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-memory-admission-"));
  try {
    const paths = resolveWorkspaceMemoryPaths(path.join(root, "workspace"), { runtimeDataDir: path.join(root, "runtime") });
    assert.ok(paths);
    ensureMemoryWorkspaceScaffold(paths);
    run(paths);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const captureInput = {
  cli: "codex",
  prompt: "核对导入任务的自动重试及写入行为。",
  taskRole: "subtask",
  loopTaskId: "loop-import",
  loopRound: 3,
  loopSubtaskId: "sub-import",
} satisfies Omit<PromptRunMemoryCaptureInput, "assistantResponse">;

function readMemory(paths: WorkspaceMemoryPaths) {
  return {
    events: fs.readFileSync(getMemoryHotFilePath(paths, "eventMemory"), "utf8"),
    rollingSummary: fs.readFileSync(getMemoryHotFilePath(paths, "rollingSummary"), "utf8"),
    pitfalls: fs.existsSync(paths.pitfallsFile) ? fs.readFileSync(paths.pitfallsFile, "utf8") : null,
  };
}

const scenario = "场景：批量导入在网络中断后重试，重复写入任务记录。";
const action = "措施：在提交导入批次前使用批次 ID 检查是否已写入。";
const observation = "复测：重放同一批次三次，日志显示只生成一条任务记录。";
const source = "来源：[重放测试日志](evidence/import-retry.log#L18)。";
const pitfall = "踩坑：批量导入重试会重复写入任务记录。";

const skippedCases: Array<{
  name: string;
  response: string;
  status?: PromptRunMemoryCaptureInput["status"];
  reason?: string;
}> = [
  { name: "否定踩坑与迁移回滚", response: "这次没有踩坑。不涉及迁移或回滚。构建和测试均通过。" },
  { name: "英文否定踩坑与迁移回滚", response: "No pitfalls observed. Did not perform any migration or rollback." },
  {
    name: "有完整普通验证的否定报告",
    response: ["没有发生回滚，也没有踩坑。", scenario, action, observation, source].join("\n"),
  },
  { name: "空响应", response: " \r\n\t", status: "error", reason: "empty-prompt-or-response" },
  { name: "仅有错误码", response: "Error: exit code 137 (EPIPE).", status: "error" },
  {
    name: "待验证根因",
    response: [pitfall, scenario, "根因待验证，疑似缺少幂等校验。", action, observation, source].join("\n"),
  },
  {
    name: "验证计划",
    response: [pitfall, scenario, action, "验证：重新运行 `npm run test:unit` 并检查只生成一条任务记录。"].join("\n"),
  },
  {
    name: "措施仍处于计划阶段",
    response: [pitfall, scenario, "措施：计划增加批次 ID 去重。", observation, source].join("\n"),
  },
  {
    name: "根因为占位符",
    response: [pitfall, scenario, "根因：未知。", action, observation, source].join("\n"),
  },
  {
    name: "根因尚不明确",
    response: [pitfall, scenario, "根因：目前仍不清楚。", action, observation, source].join("\n"),
  },
  {
    name: "证据仅出现在私有区块内",
    response: [pitfall, scenario, action, "<private>", observation, source, "</private>"].join("\n"),
  },
  { name: "缺少观察结果", response: [pitfall, scenario, action, source].join("\n") },
  { name: "缺少证据来源", response: [pitfall, scenario, action, observation].join("\n") },
  {
    name: "来源只有不可追溯的链接",
    response: [pitfall, scenario, action, observation, "来源：[待补](#)。"].join("\n"),
  },
  {
    name: "英文词中碰撞",
    response: [
      "Scenario: Recording telemetry for debuggable imports.",
      "Mitigation: Keep the import options in the preferences file.",
      "Verification: `npm run test:unit` passed.",
    ].join("\n"),
  },
  { name: "缺少适用场景", response: ["关键决策：使用批次 ID 防重。", observation, source].join("\n") },
  { name: "缺少可复用措施", response: [pitfall, scenario, observation, source].join("\n") },
  {
    name: "另一段的验证结果",
    response: [pitfall, scenario, action, "", observation, source].join("\n"),
  },
  {
    name: "普通成功",
    response: [
      "场景：更新导入页面的错误码说明。",
      "措施：保留原有导入选项，并增加错误码展示断言。",
      "验证：`npm run build` 通过。",
    ].join("\n"),
  },
];

for (const { name, response, status, reason } of skippedCases) {
  test(`自动记忆跳过${name}`, () => {
    withMemoryPaths((paths) => {
      const before = readMemory(paths);
      const result = persistPromptRunSummary(paths, { ...captureInput, assistantResponse: response, status });
      assert.deepEqual(result, { skipped: true, updatedFiles: [], reason: reason ?? "no-memory-capture-signals" });
      assert.deepEqual(readMemory(paths), before);
      assert.equal(fs.existsSync(path.join(paths.generatedDir, "manifest.json")), false);
    });
  });
}

test("有证据的正向经验保留措施、结果以及正文和索引的来源指针", () => {
  withMemoryPaths((paths) => {
    const response = [
      "不涉及迁移或回滚，根因待验证。",
      "",
      "场景：批量导入遇到网络中断后会重试同一批次。",
      "成功方案：在提交导入批次前使用批次 ID 检查是否已写入。",
      observation,
      source,
    ].join("\r\n");
    const eventFile = getMemoryHotFilePath(paths, "eventMemory");
    const input = { ...captureInput, assistantResponse: response };
    const before = readMemory(paths);
    assert.deepEqual(persistPromptRunSummary(paths, input), { skipped: false, updatedFiles: [eventFile] });
    const after = readMemory(paths);
    assert.match(after.events, /- Event: 成功方案：在提交导入批次前使用批次 ID 检查是否已写入。/);
    assert.match(after.events, /复测：.*只生成一条任务记录/);
    assert.match(after.events, /\[重放测试日志\]\(evidence\/import-retry\.log#L18\)/);
    assert.match(after.events, /- CLI: codex\n(?:.*\n)*- Loop task: loop-import\n- Loop round: 3\n- Loop subtask: sub-import/);
    assert.doesNotMatch(after.events, /待验证|迁移|回滚/);
    assert.equal(after.pitfalls, before.pitfalls);
    assert.equal(after.rollingSummary, before.rollingSummary);
    const index = buildWorkspaceMemoryIndex(paths);
    assert.ok(index.observations.some(({ fileId, sourcePath }) =>
      fileId === "eventMemory" && sourcePath.startsWith(".ch/docs/memory/EVENT_MEMORY.md#")));
    assert.equal(persistPromptRunSummary(paths, input).skipped, true);
    assert.deepEqual(readMemory(paths), after);
  });
});

test("有复测证据的踩坑条目沿用原结构，无根因时保留需观察状态", () => {
  withMemoryPaths((paths) => {
    const input: PromptRunMemoryCaptureInput = {
      ...captureInput,
      status: "error",
      assistantResponse: [pitfall, scenario, action, observation, source].join("\n"),
      capturedAt: new Date("2026-12-22T12:00:00Z"),
    };
    const result = persistPromptRunSummary(paths, input);

    assert.deepEqual(result, { skipped: false, updatedFiles: [paths.pitfallsFile] });
    const { pitfalls } = readMemory(paths);
    assert.ok(pitfalls);
    assert.match(pitfalls, /- Status: needs-observation/);
    assert.match(pitfalls, /### Long-Term Avoidance\n- 措施：/);
    assert.match(pitfalls, /### Verification\n- 复测：/);
    assert.match(pitfalls, /### Related Info\n- CLI: codex\n- Loop task: loop-import\n- Loop round: 3\n- Loop subtask: sub-import\n- 来源：/);
    assert.doesNotMatch(pitfalls, /### Root Cause/);
    const index = buildWorkspaceMemoryIndex(paths);
    assert.ok(index.observations.some(({ fileId, sourcePath }) =>
      fileId === "pitfalls" && sourcePath.startsWith(".ch/docs/runbooks/PITFALLS.md#")));
    const replay = persistPromptRunSummary(paths, { ...input, capturedAt: new Date("2026-12-24T12:00:00Z") });
    assert.equal(replay.skipped, true);
    assert.equal(readMemory(paths).pitfalls, pitfalls);
  });
});
