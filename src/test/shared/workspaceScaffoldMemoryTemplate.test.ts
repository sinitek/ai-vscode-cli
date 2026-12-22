import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { appendMemoryEntry, appendPitfallRecord, MEMORY_HOT_FILES } from "../../memory/memoryFiles";
import { buildWorkspaceMemoryIndex } from "../../memory/memoryIndexer";
import { resolveWorkspaceMemoryPaths, type WorkspaceMemoryPaths } from "../../memory/memoryPaths";
import { ensureWorkspaceHarnessScaffold } from "../../workspaceScaffold";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();
const { maybeInjectLongTermMemoryForPromptWithDeps } = require("../../promptRuntime") as typeof import("../../promptRuntime");

function installScaffold(t: test.TestContext): WorkspaceMemoryPaths {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-scaffold-memory-"));
  t.after(() => fs.rmSync(fixtureRoot, { recursive: true, force: true }));
  const paths = resolveWorkspaceMemoryPaths(path.join(fixtureRoot, "project"), {
    runtimeDataDir: path.join(fixtureRoot, "runtime"),
  });
  assert.ok(paths);
  ensureWorkspaceHarnessScaffold(process.cwd(), paths);
  return paths;
}

function injectMemory(paths: WorkspaceMemoryPaths, query: string): string {
  return maybeInjectLongTermMemoryForPromptWithDeps(query, query, [], {
    runtimeSettings: { memoryEnabled: true },
    memoryPaths: paths,
    getActiveEditorPromptContext: () => null,
    onError: (error) => { throw error; },
  });
}

test("an empty installed scaffold has no memory observations or prompt augmentation", (t) => {
  const paths = installScaffold(t);
  const queries = [
    "什么时候更新", "建议结构", "starter", "TODO", "维护规则",
    "保留原因", "核心命令", "沟通偏好", "触发条件", "长期规避", "隐私边界",
  ];
  const index = buildWorkspaceMemoryIndex(paths);
  const augmentedQueries = queries.filter((query) => injectMemory(paths, query) !== query);
  assert.deepEqual(augmentedQueries, [], `${index.observations.length} observations in the empty scaffold`);
  assert.deepEqual(index.observations, []);

  for (const { fileName, memoryType } of MEMORY_HOT_FILES) {
    const content = fs.readFileSync(path.join(paths.memoryDir, fileName), "utf8").replace(/\r\n/g, "\n");
    const [, frontMatter, body] = content.match(/^---\n([\s\S]+?)\n---\n([\s\S]*)$/u) ?? [];
    assert.ok(frontMatter && body, fileName);
    assert.ok(frontMatter.split("\n").includes(`memory_type: ${memoryType}`), fileName);
    const [title, ...headings] = body.split("\n").filter((line) => line.trim());
    assert.match(title, /^# \S/u, fileName);
    assert.ok(headings.length > 0, fileName);
    for (const heading of headings) {
      assert.match(heading, /^## \S/u, fileName);
    }
  }
  assert.match(
    fs.readFileSync(paths.pitfallsFile, "utf8").replace(/\r\n/g, "\n"),
    /^# \S[^\n]*\n+## \S[^\n]*\n*$/u,
  );
});

test("synthetic project memory and pitfalls stay recallable after a scaffold reinstall", (t) => {
  const paths = installScaffold(t);
  const lesson = "合成项目使用 frostledger 校验批次编号，重复批次保持幂等。";
  const pitfall = "合成项目的 indigoqueue 重放前须核对已确认的游标。";
  const lessonPath = appendMemoryEntry(paths, "lessonsLearned", {
    title: "批次编号校验",
    lines: [lesson],
  });
  appendPitfallRecord(paths, {
    title: "重放游标校验",
    phenomenon: [pitfall],
    trigger: [],
    rootCause: ["中断后保留了旧游标。"],
    avoidance: ["重放前读取最近确认的游标。"],
    verification: ["重放同一批次仅提交一次。"],
    relatedInfo: [],
  });
  const existingLesson = fs.readFileSync(lessonPath, "utf8");
  const existingPitfall = fs.readFileSync(paths.pitfallsFile, "utf8");

  ensureWorkspaceHarnessScaffold(process.cwd(), paths);
  assert.equal(fs.readFileSync(lessonPath, "utf8"), existingLesson);
  assert.equal(fs.readFileSync(paths.pitfallsFile, "utf8"), existingPitfall);

  const index = buildWorkspaceMemoryIndex(paths);
  assert.deepEqual(index.observations.map(({ fileId }) => fileId), ["lessonsLearned", "pitfalls"]);
  assert.ok(index.observations[0].sourcePath.startsWith(".ch/docs/memory/LESSONS_LEARNED.md#"));
  assert.ok(index.observations[1].sourcePath.startsWith(".ch/docs/runbooks/PITFALLS.md#"));
  assert.ok(injectMemory(paths, "frostledger").includes(lesson));
  assert.ok(injectMemory(paths, "indigoqueue").includes(pitfall));
});

test("the installed scaffold retains local entry docs for memory and pitfalls", (t) => {
  const paths = installScaffold(t);
  const docsGuide = fs.readFileSync(path.join(paths.docsDir, "README.md"), "utf8");
  const memoryIndex = fs.readFileSync(path.join(paths.memoryDir, "README.md"), "utf8");
  const memoryGuide = fs.readFileSync(path.join(paths.runbooksDir, "memory-maintenance.md"), "utf8");
  const runbookGuide = fs.readFileSync(path.join(paths.runbooksDir, "README.md"), "utf8");
  assert.ok(docsGuide.includes(".ch/docs/memory/README.md"));
  assert.ok(docsGuide.includes(".ch/docs/runbooks/README.md"));
  assert.ok(fs.statSync(path.join(paths.docsDir, "MEMORY.md")).isFile());
  for (const { fileName } of MEMORY_HOT_FILES) {
    assert.ok(memoryIndex.includes(`(./${fileName})`), fileName);
    assert.ok(memoryGuide.includes(`(../memory/${fileName})`), fileName);
  }
  assert.ok(memoryIndex.includes("(../MEMORY.md)"));
  assert.ok(memoryIndex.includes("(../runbooks/memory-maintenance.md)"));
  assert.doesNotMatch(memoryIndex, /## (?:隐私边界|填写示例)/u);
  assert.match(memoryGuide, /## 隐私边界/u);
  assert.match(memoryGuide, /## 填写示例/u);
  assert.ok(runbookGuide.includes("(./PITFALLS.md)"));
  assert.ok(runbookGuide.includes("(./PITFALLS_HISTORY.md)"));
  assert.ok(fs.statSync(path.join(paths.runbooksDir, "PITFALLS_HISTORY.md")).isFile());
  assert.match(runbookGuide, /## 坑点条目示例/u);
});
