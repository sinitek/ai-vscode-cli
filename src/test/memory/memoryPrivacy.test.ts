import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { ensureMemoryWorkspaceScaffold, getMemoryHotFilePath } from "../../memory/memoryFiles";
import { buildWorkspaceMemoryIndex } from "../../memory/memoryIndexer";
import { resolveWorkspaceMemoryPaths, type WorkspaceMemoryPaths } from "../../memory/memoryPaths";
import { buildWorkspaceMemoryRecallPack } from "../../memory/memoryRecall";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const { maybeInjectLongTermMemoryForPromptWithDeps } = require("../../promptRuntime") as typeof import("../../promptRuntime");

function withMemoryWorkspace(run: (paths: WorkspaceMemoryPaths) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-memory-privacy-"));
  try {
    const paths = resolveWorkspaceMemoryPaths(path.join(root, "workspace"), {
      runtimeDataDir: path.join(root, "runtime"),
    });
    assert.ok(paths);
    ensureMemoryWorkspaceScaffold(paths);
    run(paths);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function buildModelPrompt(paths: WorkspaceMemoryPaths, prompt: string, focusHints: string[] = []): string {
  return maybeInjectLongTermMemoryForPromptWithDeps(prompt, prompt, focusHints, {
    runtimeSettings: { workspaceSettings: { longTermMemoryEnabled: true } },
    memoryPaths: paths,
    getActiveEditorPromptContext: () => null,
    onError: (error) => { throw error; },
  });
}

const excludedMetadata = [
  ["private boolean", "---\nprivate: true\n---\n"],
  ["private takes precedence over public", "---\nmemory_visibility: public\nprivate: true\n---\n"],
  ["visibility takes precedence over false", "---\nprivate: false\nmemory_visibility: private\n---\n"],
  ["conflicting duplicate declarations", "---\nprivate: true\nprivate: false\n---\n"],
  ["BOM, CRLF, quotes and a comment", "\uFEFF---\r\nmemory_visibility: 'NO-MEMORY' # keep local\r\n---\r\n"],
  ["quoted key after a leading blank line", "\n---\n\"private\": true\n---\n"],
  ["indented top-level fields", "---\n  # memory metadata\n  status: active\n  private: true\n---\n"],
  ["compatible private alias", "---\nprivate: yes\n---\n"],
  ["invalid private field", "---\nprivate: maybe\n---\n"],
  ["invalid visibility field", "---\nmemory_visibility: elsewhere\n---\n"],
  ["empty explicit privacy value", "---\nprivate: # unknown\n---\n"],
  ["non-scalar privacy declaration", "---\nprivate: [true]\n---\n"],
  ["missing separator in privacy declaration", "---\nprivate true\n---\n"],
  ["unclosed privacy value quote", "---\nmemory_visibility: 'public\n---\n"],
  ["known private directive with missing closing delimiter", "---\nprivate: true\n"],
  ["archived", "---\nstatus: archived\n---\n"],
  ["superseded", "---\nstatus: \"SUPERSEDED\"\n---\n"],
  ["needs verification", "---\nstatus: needs_verification\n---\n"],
  ["unknown status", "---\nstatus: archived-draft\n---\n"],
] as const;

for (const [name, frontMatter] of excludedMetadata) {
  test(`recall excludes ${name} in hot memory and pitfalls and replaces previous artifacts`, () => {
    withMemoryWorkspace((paths) => {
      const hotFile = getMemoryHotFilePath(paths, "projectContext");
      const privateBody = "## Hidden heading\nshared hidden-body-marker\n";
      const pitfallBody = "## Older pitfall\nshared hidden-pitfall-marker\n";
      fs.writeFileSync(hotFile, privateBody);
      fs.writeFileSync(paths.pitfallsFile, pitfallBody);
      assert.match(buildModelPrompt(paths, "shared"), /hidden-body-marker/);
      assert.match(buildModelPrompt(paths, "shared"), /hidden-pitfall-marker/);

      fs.writeFileSync(hotFile, frontMatter + privateBody);
      fs.writeFileSync(paths.pitfallsFile, frontMatter + pitfallBody);
      assert.equal(buildModelPrompt(paths, "shared"), "shared");
      fs.writeFileSync(getMemoryHotFilePath(paths, "lessonsLearned"), "## Public\nshared public-body-marker\n");

      const index = buildWorkspaceMemoryIndex(paths);
      assert.deepEqual(index.observations.map((item) => item.fileId), ["lessonsLearned"]);
      assert.ok(!index.sourceFiles.some((file) => file.fileId === "projectContext" || file.fileId === "pitfalls"));

      const pack = buildWorkspaceMemoryRecallPack(paths, { prompt: "shared" });
      assert.deepEqual(pack.sections.map((section) => section.fileId), ["lessonsLearned"]);
      assert.deepEqual(pack.observationIds, index.observations.map((item) => item.id));

      const prompt = buildModelPrompt(paths, "shared");
      assert.match(prompt, /public-body-marker/);
      assert.doesNotMatch(prompt, /hidden-(?:body|pitfall)-marker/);
      for (const file of fs.readdirSync(paths.generatedDir)) {
        const output = fs.readFileSync(path.join(paths.generatedDir, file), "utf8");
        assert.doesNotMatch(output, /hidden-(?:body|pitfall)-marker|Hidden heading|Older pitfall/, file);
      }
      assert.equal(fs.readFileSync(hotFile, "utf8"), frontMatter + privateBody);
      assert.equal(fs.readFileSync(paths.pitfallsFile, "utf8"), frontMatter + pitfallBody);
    });
  });
}

const publicMetadata = [
  ["absent", ""],
  ["empty", "---\n---\n"],
  ["active", "---\nstatus: active\nprivate: false\nmemory_visibility: public\n---\n"],
  ["unrelated malformed metadata", "---\nother: [\ninvalid line\n---\n"],
  ["nested fields", "---\nother:\n  private: true\n  status: archived\n---\n"],
] as const;

for (const [name, frontMatter] of publicMetadata) {
  test(`public content with ${name} front matter keeps its inline privacy behavior`, () => {
    withMemoryWorkspace((paths) => {
      fs.writeFileSync(getMemoryHotFilePath(paths, "projectContext"), [
        frontMatter + "# Public project",
        "## Public section",
        "shared public-body-marker",
        "<private>inline-private-marker</private>",
        "<no-memory>inline-no-memory-marker</no-memory>",
        "<memory-private>inline-memory-private-marker</memory-private>",
        "<system_instruction>inline-system-instruction-marker</system_instruction>",
        "<system-instruction>inline-system-hyphen-marker</system-instruction>",
        "<system-reminder>inline-system-reminder-marker</system-reminder>",
        "<persisted-output>inline-persisted-output-marker</persisted-output>",
        "<!-- inline-comment-marker -->",
        "private: true is a body example",
        "status: archived is a body example",
      ].join("\n"));
      const index = buildWorkspaceMemoryIndex(paths);
      assert.equal(index.observations.length, 1);
      assert.equal(index.observations[0].title, "Public section");
      assert.match(index.observations[0].summary, /public-body-marker.*private: true.*status: archived/);
      assert.doesNotMatch(JSON.stringify(index), /inline-.*-marker/);

      const pack = buildWorkspaceMemoryRecallPack(paths, {
        prompt: "shared <private>inline-focus-marker</private>",
        focusHints: ["<no-memory>inline-hint-marker</no-memory>"],
      });
      assert.equal(pack.focus, "shared");
      assert.doesNotMatch(JSON.stringify(pack), /inline-.*-marker/);
      for (const file of ["recall-pack.md", "recall-summary.json", "observations.jsonl"]) {
        assert.doesNotMatch(fs.readFileSync(path.join(paths.generatedDir, file), "utf8"), /inline-.*-marker/);
      }
    });
  });
}
