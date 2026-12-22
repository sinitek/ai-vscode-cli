import test = require("node:test");
import type { TestContext } from "node:test";
import assert = require("node:assert/strict");
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { resolveWorkspaceMemoryPaths } from "../../memory/memoryPaths";
import {
  ensureWorkspaceHarnessScaffold,
  isWorkspaceHarnessInstalled,
  resolveWorkspaceScaffoldRoot,
  workspaceAgentsAppendMarker,
} from "../../workspaceScaffold";

const extensionRoot = path.resolve(__dirname, "../../..");
const scaffoldRoot = resolveWorkspaceScaffoldRoot(extensionRoot);
const markers = workspaceAgentsAppendMarker();

function fixture(context: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek harness 测试-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace);
  const paths = resolveWorkspaceMemoryPaths(workspace, { runtimeDataDir: path.join(root, "runtime") });
  assert.ok(paths);
  const write = (relative: string, content: string): void => {
    const target = path.join(workspace, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, "utf8");
  };
  const read = (relative: string): string => fs.readFileSync(path.join(workspace, relative), "utf8");
  const install = (): void => ensureWorkspaceHarnessScaffold(extensionRoot, paths);
  return { workspace, paths, write, read, install };
}

test("blank workspace installs once and immediately repeats without changing any files", (context) => {
  const { workspace, install, read } = fixture(context);
  assert.equal(isWorkspaceHarnessInstalled(workspace), false);
  install();
  assert.equal(isWorkspaceHarnessInstalled(workspace), true);
  const snapshot = new Map(fs.readdirSync(workspace, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const relative = path.relative(workspace, path.join(entry.parentPath, entry.name));
      return [relative, read(relative)];
    }));
  assert.match(read("CLAUDE.md"), /AGENTS\.md/);
  assert.equal(read(".gitignore"), ".codegraph/\n");

  install();
  assert.deepEqual(fs.readdirSync(workspace, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile()).map((entry) => path.relative(workspace, path.join(entry.parentPath, entry.name))).sort(),
  [...snapshot.keys()].sort());
  for (const [relative, content] of snapshot) assert.equal(read(relative), content, relative);
});

test("a missing workspace, a file named .ch, and an empty .ch are not installed", (context) => {
  const { workspace, write, install } = fixture(context);
  assert.equal(isWorkspaceHarnessInstalled(null), false);
  write(".ch", "blocked");
  assert.equal(isWorkspaceHarnessInstalled(workspace), false);
  assert.throws(install);
  assert.equal(fs.existsSync(path.join(workspace, "AGENTS.md")), false);
  fs.rmSync(path.join(workspace, ".ch"));
  fs.mkdirSync(path.join(workspace, ".ch"));
  assert.equal(isWorkspaceHarnessInstalled(workspace), false);
  install();
  assert.equal(isWorkspaceHarnessInstalled(workspace), true);
});

test("adds managed rules and the ignore entry once while preserving authored CRLF bytes", (context) => {
  const { write, install, read } = fixture(context);
  const agents = "\uFEFF# 项目规则\r\n\r\n保留这条规则。";
  const gitignore = "# 项目忽略项\r\nbuild/\r\n!build/keep\r\n.codegraph/\r\n!/.codegraph/";
  write("AGENTS.md", agents);
  write(".gitignore", gitignore);
  write("CLAUDE.md", "# 项目自己的 Claude 规则\r\n");

  install();
  const installedAgents = read("AGENTS.md");
  assert.ok(installedAgents.startsWith(`${agents}\r\n\r\n${markers.start}\r\n`));
  assert.equal(installedAgents.split(markers.start).length, 2);
  assert.equal(installedAgents.split(markers.end).length, 2);
  assert.equal(installedAgents.replace(/\r\n/g, "").includes("\n"), false);
  assert.equal(read(".gitignore"), `${gitignore}\r\n.codegraph/\r\n`);
  assert.equal(read("CLAUDE.md"), "# 项目自己的 Claude 规则\r\n");

  install();
  assert.equal(read("AGENTS.md"), installedAgents);
  assert.equal(read(".gitignore"), `${gitignore}\r\n.codegraph/\r\n`);
});

test("recognizes legacy starter rules and preserves an edited unmarked copy", (context) => {
  const { workspace, write, read, install } = fixture(context);
  const legacy = fs.readFileSync(path.join(scaffoldRoot, "AGENTS.md"), "utf8").trim().replace(/\r?\n/g, "\r\n") + "\r\n";
  write("AGENTS.md", legacy);
  write(".gitignore", "# notes\r\n.codegraph\r\n");
  install();
  assert.equal(read("AGENTS.md"), legacy);
  assert.equal(isWorkspaceHarnessInstalled(workspace), true);

  const edited = `# 项目补充\r\n\r\n${legacy}`;
  write("AGENTS.md", edited);
  install();
  assert.equal(read("AGENTS.md"), edited);
  assert.equal(isWorkspaceHarnessInstalled(workspace), false);
  assert.equal(read(".gitignore"), "# notes\r\n.codegraph\r\n");
});

test("existing project assets and independent Ontology remain byte-for-byte after filling missing files", (context) => {
  const { workspace, paths, write, read, install } = fixture(context);
  const existing = {
    "AGENTS.md": "# 旧项目规则\r\n",
    "ARCHITECTURE.md": "# 真实项目架构\r\n",
    ".agents/skills/codegraph/SKILL.md": "# 项目定制 skill\r\n",
    ".ch/docs/README.md": "# 项目文档入口\r\n",
    ".ch/docs/memory/PROJECT_CONTEXT.md": "# 项目事实\r\n",
    ".ch/docs/generated/memory-index/local.json": '{"local":true}\r\n',
    ".ch/docs/ontology/manifest.json": '{"ontology_id":"project-real","domain_files":[".ch/docs/ontology/domains/project-real.json"]}\r\n',
    ".ch/docs/ontology/domains/project-real.json": '{"id":"project.real"}\r\n',
    ".ch/docs/exec-plans/active/2026-12-22-feature-project.md": "# 进行中\r\n",
    ".ch/docs/exec-plans/completed/2026-12/2026-12-01-bugfix-project.md": "# 已完成\r\n",
    ".gitignore": "# 自定义忽略\r\n.codegraph/\r\n",
  };
  for (const [relative, content] of Object.entries(existing)) write(relative, content);
  fs.mkdirSync(paths.generatedDir, { recursive: true });
  const runtimeIndex = path.join(paths.generatedDir, "index.json");
  fs.writeFileSync(runtimeIndex, '{"runtime":true}\r\n');

  assert.equal(isWorkspaceHarnessInstalled(workspace), false);
  install();
  install();

  for (const [relative, content] of Object.entries(existing)) assert.equal(read(relative), content, relative);
  assert.equal(isWorkspaceHarnessInstalled(workspace), false);
  assert.equal(fs.readFileSync(runtimeIndex, "utf8"), '{"runtime":true}\r\n');
  assert.equal(fs.existsSync(path.join(workspace, ".ch/docs/ontology/domains/project-system.json")), false);
  assert.equal(fs.existsSync(path.join(workspace, ".ch/docs/ontology/ontology.schema.json")), false);
  assert.match(read(".agents/skills/ontology/SKILL.md"), /name: ontology/);
  assert.match(read("CLAUDE.md"), /AGENTS\.md/);
});

test("deleting local scaffold files opens a repair path and repairs only the missing files", (context) => {
  const { workspace, write, read, install } = fixture(context);
  install();
  const missing = [
    "ARCHITECTURE.md",
    "CLAUDE.md",
    ".ch/docs/memory/README.md",
    ".ch/docs/ontology/domains/project-system.json",
    ".ch/docs/ontology/manifest.json",
    ".agents/skills/ontology/SKILL.md",
  ];
  const expected = missing.map(read);
  for (const relative of missing) fs.rmSync(path.join(workspace, relative));
  write(".ch/docs/memory/PROJECT_CONTEXT.md", "# 用户新增条目\r\n");
  const agents = read("AGENTS.md");

  assert.equal(isWorkspaceHarnessInstalled(workspace), false);
  install();
  assert.equal(isWorkspaceHarnessInstalled(workspace), true);
  assert.deepEqual(missing.map(read), expected);
  assert.equal(read("AGENTS.md"), agents);
  assert.equal(read(".ch/docs/memory/PROJECT_CONTEXT.md"), "# 用户新增条目\r\n");
});

test("preserves edited rules after their managed boundaries are removed", (context) => {
  const { workspace, write, read, install } = fixture(context);
  install();
  const edited = read("AGENTS.md").replace(markers.start, "").replace(markers.end, "")
    .replace("## 使命", "## 这个项目的使命");
  write("AGENTS.md", edited);
  fs.rmSync(path.join(workspace, "CLAUDE.md"));

  install();

  assert.equal(read("AGENTS.md"), edited);
  assert.match(read("CLAUDE.md"), /AGENTS\.md/);
  assert.equal(isWorkspaceHarnessInstalled(workspace), false);
});

test("serializes two simultaneous installers before appending workspace rules", async (context) => {
  const { workspace, paths, write, read } = fixture(context);
  write("AGENTS.md", "# 自定义项目规则\n");
  write(".gitignore", "build/\n");
  const runChild = promisify(execFile);
  const script = `
    const { ensureWorkspaceHarnessScaffold } = require(process.argv[1]);
    ensureWorkspaceHarnessScaffold(process.argv[2], JSON.parse(process.argv[3]));
  `;
  const args = ["-e", script, require.resolve("../../workspaceScaffold"), extensionRoot, JSON.stringify(paths)];
  await Promise.all([runChild(process.execPath, args), runChild(process.execPath, args)]);

  assert.equal(isWorkspaceHarnessInstalled(workspace), true);
  assert.equal(read("AGENTS.md").split(markers.start).length, 2);
  assert.equal(read("AGENTS.md").split(markers.end).length, 2);
  assert.equal(read(".gitignore"), "build/\n.codegraph/\n");
  assert.equal(fs.existsSync(path.join(workspace, ".sinitek-workspace-scaffold.lock")), false);
});

test("resumes after a mid-copy failure without appending rules again", (context) => {
  const { workspace, paths, write, read, install } = fixture(context);
  write("AGENTS.md", "# 已有规则\r\n");
  const copy = fs.copyFileSync;
  const failure = context.mock.method(fs, "copyFileSync", (...args: Parameters<typeof copy>) => {
    if (args[1] === paths.architectureFile) throw new Error("simulated scaffold copy failure");
    copy(...args);
  });

  assert.throws(install, /simulated scaffold copy failure/);
  const agents = read("AGENTS.md");
  const memory = read(".ch/docs/memory/README.md");
  assert.equal(isWorkspaceHarnessInstalled(workspace), false);
  assert.equal(fs.existsSync(path.join(workspace, ".sinitek-workspace-scaffold.lock")), false);
  failure.mock.restore();

  install();

  assert.equal(isWorkspaceHarnessInstalled(workspace), true);
  assert.equal(read("AGENTS.md"), agents);
  assert.equal(agents.split(markers.start).length, 2);
  assert.equal(read(".ch/docs/memory/README.md"), memory);
});
