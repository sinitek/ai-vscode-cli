import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { LEGACY_SCAFFOLD_MEMORY_TEMPLATES } from "../../memory/legacyScaffoldMemoryTemplates";
import { appendMemoryEntry, appendPitfallRecord, MEMORY_HOT_FILES } from "../../memory/memoryFiles";
import { buildWorkspaceMemoryIndex } from "../../memory/memoryIndexer";
import { resolveWorkspaceMemoryPaths, type WorkspaceMemoryPaths } from "../../memory/memoryPaths";
import { ensureWorkspaceHarnessScaffold } from "../../workspaceScaffold";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();
const { maybeInjectLongTermMemoryForPromptWithDeps } = require("../../promptRuntime") as typeof import("../../promptRuntime");

const emptyScaffoldQueries = [
  "什么时候更新", "建议结构", "starter", "TODO", "维护规则",
  "保留原因", "核心命令", "沟通偏好", "触发条件", "长期规避", "隐私边界",
];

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

function installLegacyMemory(t: test.TestContext): { paths: WorkspaceMemoryPaths; files: string[] } {
  const paths = installScaffold(t);
  const files = MEMORY_HOT_FILES.map(({ id, fileName }) => {
    const file = path.join(paths.memoryDir, fileName);
    fs.writeFileSync(file, LEGACY_SCAFFOLD_MEMORY_TEMPLATES[id]);
    return file;
  });
  fs.writeFileSync(paths.pitfallsFile, LEGACY_SCAFFOLD_MEMORY_TEMPLATES.pitfalls);
  return { paths, files: [...files, paths.pitfallsFile] };
}

function injectMemory(paths: WorkspaceMemoryPaths, query: string, enabled = true): string {
  return maybeInjectLongTermMemoryForPromptWithDeps(query, query, [], {
    runtimeSettings: { memoryEnabled: enabled },
    memoryPaths: paths,
    getActiveEditorPromptContext: () => null,
    onError: (error) => { throw error; },
  });
}

test("an empty installed scaffold has no memory observations or prompt augmentation", (t) => {
  const paths = installScaffold(t);
  const index = buildWorkspaceMemoryIndex(paths);
  const augmentedQueries = emptyScaffoldQueries.filter((query) => injectMemory(paths, query) !== query);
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

test("legacy scaffold guidance produces no observations and is left on disk", (t) => {
  const { paths, files } = installLegacyMemory(t);
  fs.writeFileSync(paths.pitfallsFile, LEGACY_SCAFFOLD_MEMORY_TEMPLATES.pitfalls.replace(/\n/g, "\r\n"));
  const before = files.map((file) => fs.readFileSync(file));

  const index = buildWorkspaceMemoryIndex(paths);
  const augmentedQueries = emptyScaffoldQueries.filter((query) => injectMemory(paths, query) !== query);
  assert.deepEqual(augmentedQueries, [], `${index.observations.length} observations in the legacy scaffold`);
  assert.deepEqual(index.observations, []);
  assert.deepEqual(index.sourceFiles.map(({ observationCount }) => observationCount), Array(8).fill(0));
  assert.equal(fs.readFileSync(path.join(paths.generatedDir, "observations.jsonl"), "utf8").trim(), "");
  assert.deepEqual(files.map((file) => fs.readFileSync(file)), before);
});

test("legacy guidance beside project records is filtered without changing their text or source anchors", (t) => {
  const { paths, files } = installLegacyMemory(t);
  const contextPath = path.join(paths.memoryDir, "PROJECT_CONTEXT.md");
  const lessonPath = path.join(paths.memoryDir, "LESSONS_LEARNED.md");
  const projectFact = "- TODO 必须保留。daybreakbuild 使用仓库声明的验证命令。";
  const interleavedFact = "- brightcache 新增的说明已在项目回归中核对。";
  const lessonFact = "| frostledger | 校验批次编号，重复批次保持幂等 | docs/batches.md |";
  const pitfallBefore = "emberqueue 的本地记录使用当前版本号。";
  const pitfallAfter = "indigoqueue 重放前须核对已确认的游标。";
  const recordedPitfall = "copperstream 重放发生过重复提交。";
  const customRule = "- 什么时候更新：tracewindow 在部署会话结束时刷新。";
  const fencedCustom = "- 大段架构解释";

  fs.writeFileSync(contextPath, LEGACY_SCAFFOLD_MEMORY_TEMPLATES.projectContext
    .replace("- 大段架构解释", `- 大段架构解释\n${interleavedFact}`)
    .replace(/^(.*最小命令集。)$/mu, `$1\n${projectFact}`));
  fs.writeFileSync(lessonPath, LEGACY_SCAFFOLD_MEMORY_TEMPLATES.lessonsLearned
    .replace("| --- | --- | --- |", `| --- | --- | --- |\n${lessonFact}`)
    + `\n## 建议结构\n\n${customRule}\n`);
  fs.writeFileSync(paths.pitfallsFile, LEGACY_SCAFFOLD_MEMORY_TEMPLATES.pitfalls
    .replace("## 建议模板\n", `## 建议模板\n\n${pitfallBefore}\n`)
    .replace("\n## 历史归档入口", `\n${pitfallAfter}\n\n## 记录原则\n\n\`\`\`text\n${fencedCustom}\n\`\`\`\n\n## 历史归档入口`));
  appendPitfallRecord(paths, {
    title: "游标断点",
    phenomenon: [recordedPitfall],
    avoidance: ["从最近确认的游标重放。"],
  });
  const before = files.map((file) => fs.readFileSync(file));

  const index = buildWorkspaceMemoryIndex(paths);
  const recorded = index.observations.at(-1);
  assert.equal(recorded?.sourcePath, ".ch/docs/runbooks/PITFALLS.md#游标断点");
  assert.ok(recorded?.summary.includes(recordedPitfall));
  assert.deepEqual(index.observations.slice(0, -1).map(({ sourcePath, summary }) => [sourcePath, summary]), [
    [".ch/docs/memory/PROJECT_CONTEXT.md#不该写什么", interleavedFact],
    [".ch/docs/memory/PROJECT_CONTEXT.md#建议结构", `### 核心命令 ${projectFact}`],
    [".ch/docs/memory/LESSONS_LEARNED.md#当前经验", lessonFact],
    [".ch/docs/memory/LESSONS_LEARNED.md#建议结构", customRule],
    [".ch/docs/runbooks/PITFALLS.md#建议模板", `${pitfallBefore} ${pitfallAfter}`],
    [".ch/docs/runbooks/PITFALLS.md#记录原则", `\`\`\`text ${fencedCustom} \`\`\``],
  ]);
  for (const [query, fact] of [
    ["brightcache", interleavedFact], ["daybreakbuild", projectFact], ["frostledger", lessonFact], ["tracewindow", customRule],
    ["emberqueue", pitfallBefore], ["indigoqueue", pitfallAfter], ["copperstream", recordedPitfall],
  ]) {
    assert.ok(injectMemory(paths, query).includes(fact), query);
  }
  assert.equal(injectMemory(paths, "indigoqueue", false), "indigoqueue");
  const artifact = fs.readFileSync(path.join(paths.generatedDir, "observations.jsonl"), "utf8");
  assert.doesNotMatch(artifact, /starter|<坑点标题>|接入真实项目后/u);
  assert.deepEqual(files.map((file) => fs.readFileSync(file)), before);
});

test("a partial match in a project-authored section is preserved", (t) => {
  const paths = installScaffold(t);
  const customContent = "- 大段架构解释\n- redcedar 是架构文档的检索入口。";
  fs.writeFileSync(path.join(paths.memoryDir, "PROJECT_CONTEXT.md"),
    `# 项目上下文\n\n## 不该写什么\n\n${customContent}\n`);

  const { observations } = buildWorkspaceMemoryIndex(paths);
  assert.equal(observations.length, 1);
  assert.equal(observations[0].sourcePath, ".ch/docs/memory/PROJECT_CONTEXT.md#不该写什么");
  assert.equal(observations[0].summary, customContent.replace("\n", " "));
  assert.ok(injectMemory(paths, "redcedar").includes("大段架构解释"));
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
