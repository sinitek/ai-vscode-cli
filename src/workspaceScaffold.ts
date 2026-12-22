import * as fs from "fs";
import * as path from "path";

import { resolveWorkspaceMemoryPaths, type WorkspaceMemoryPaths } from "./memory/memoryPaths";
import { withFileLockSync } from "./shared/fileLock";

const WORKSPACE_SCAFFOLD_ROOT = path.join("media", "workspace-scaffold");
const APPENDED_AGENTS_MARKER_START = "<!-- BEGIN SINITEK WORKSPACE HARNESS -->";
const APPENDED_AGENTS_MARKER_END = "<!-- END SINITEK WORKSPACE HARNESS -->";
const CLAUDE_POINTER_CONTENT = "See [AGENTS.md](./AGENTS.md) for workspace instructions.\n";
const CODEGRAPH_GITIGNORE_ENTRY = ".codegraph/";

function normalizeText(value: string): string {
  return value.replace(/\r\n/g, "\n");
}

function statIfPresent(filePath: string): fs.Stats | undefined {
  const stat = fs.statSync(filePath, { throwIfNoEntry: false });
  if (!stat && fs.lstatSync(filePath, { throwIfNoEntry: false })) {
    throw new Error(`Unresolved scaffold path: ${filePath}`);
  }
  return stat;
}

function hasFile(filePath: string): boolean {
  const stat = statIfPresent(filePath);
  if (stat && !stat.isFile()) throw new Error(`Expected a file at scaffold path: ${filePath}`);
  return Boolean(stat);
}

function readTextIfPresent(filePath: string): string | undefined {
  return hasFile(filePath) ? fs.readFileSync(filePath, "utf8") : undefined;
}

function readDirectoryIfPresent(dir: string): fs.Dirent[] {
  return statIfPresent(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : [];
}

function listScaffoldFiles(dir: string, skipDir?: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory() && entry.name !== "__pycache__" && entryPath !== skipDir) {
      return listScaffoldFiles(entryPath, skipDir);
    }
    return entry.isFile() ? [entryPath] : [];
  });
}

function canFillOntology(templateDir: string, projectDir: string): boolean {
  if (!statIfPresent(projectDir)) return true;
  const templateManifest = path.join(templateDir, "manifest.json");
  const manifest = readTextIfPresent(path.join(projectDir, "manifest.json"));
  if (manifest !== undefined) {
    return normalizeText(manifest).trim() === normalizeText(fs.readFileSync(templateManifest, "utf8")).trim();
  }

  // Recover an interrupted starter copy when all remaining inputs are identifiable as template files.
  const matchesTemplate = (dir: string): boolean => readDirectoryIfPresent(dir).every((entry) => {
    const existing = path.join(dir, entry.name);
    const template = path.join(templateDir, path.relative(projectDir, existing));
    const templateStat = statIfPresent(template);
    if (entry.isDirectory()) return Boolean(templateStat?.isDirectory()) && matchesTemplate(existing);
    return entry.isFile() && Boolean(templateStat?.isFile())
      && normalizeText(fs.readFileSync(existing, "utf8")) === normalizeText(fs.readFileSync(template, "utf8"));
  });
  return matchesTemplate(projectDir);
}

function inspectAgents(existing: string | undefined, template: string, hasHarnessFiles: boolean) {
  if (existing === undefined) return "missing";
  const normalized = normalizeText(existing).trim();
  if (normalized === template) return "managed";

  const lines = normalized.split("\n");
  const start = lines.indexOf(APPENDED_AGENTS_MARKER_START);
  const end = lines.indexOf(APPENDED_AGENTS_MARKER_END);
  if (start >= 0 && end > start + 1 && lines.slice(start + 1, end).some((line) => line.trim())
    && start === lines.lastIndexOf(APPENDED_AGENTS_MARKER_START)
    && end === lines.lastIndexOf(APPENDED_AGENTS_MARKER_END)) {
    return "managed";
  }
  if (hasHarnessFiles || normalized.includes(template)
    || normalized.includes(APPENDED_AGENTS_MARKER_START) || normalized.includes(APPENDED_AGENTS_MARKER_END)) {
    return "existing";
  }
  return "custom";
}

function appendLines(filePath: string, existing: string | undefined, lines: string[]): void {
  const eol = existing?.match(/\r?\n/)?.[0] ?? "\n";
  const separator = existing && !existing.endsWith("\n") ? eol : "";
  const content = separator + [...lines, ""].join(eol);
  if (existing === undefined) {
    fs.writeFileSync(filePath, content, { flag: "wx" });
  } else {
    fs.appendFileSync(filePath, content, { flag: "a" });
  }
}

function hasCodeGraphIgnore(content: string | undefined): boolean {
  const entries = normalizeText(content ?? "").split("\n").map((line) => line.trim());
  return entries.reverse().find((line) => /^!?\/?\.codegraph\/?$/.test(line))?.startsWith("!") === false;
}

function inspectScaffold(extensionRoot: string, paths: WorkspaceMemoryPaths) {
  const scaffoldRoot = resolveWorkspaceScaffoldRoot(extensionRoot);
  const templateAgents = normalizeText(fs.readFileSync(path.join(scaffoldRoot, "AGENTS.md"), "utf8")).trim();
  if (!templateAgents) throw new Error("Workspace scaffold AGENTS.md is empty");
  const hasHarnessFiles = readDirectoryIfPresent(paths.projectChDir).length > 0;
  const existingAgents = readTextIfPresent(paths.workspaceAgentsFile);
  const agents = inspectAgents(existingAgents, templateAgents, hasHarnessFiles);

  const templateCh = path.join(scaffoldRoot, ".ch");
  const templateSkills = path.join(scaffoldRoot, ".agents");
  const templateOntology = path.join(templateCh, "docs", "ontology");
  const fillOntology = canFillOntology(templateOntology, path.join(paths.docsDir, "ontology"));
  const templateFiles = [
    ...listScaffoldFiles(templateCh, fillOntology ? undefined : templateOntology)
      .map((source) => ({ source, target: path.join(paths.projectChDir, path.relative(templateCh, source)) })),
    ...listScaffoldFiles(templateSkills)
      .map((source) => ({ source, target: path.join(paths.workspaceAgentsDir, path.relative(templateSkills, source)) })),
    { source: path.join(scaffoldRoot, "ARCHITECTURE.md"), target: paths.architectureFile },
  ];
  const missingFiles = templateFiles.filter(({ target }) => {
    if (path.basename(target) === ".gitkeep" && statIfPresent(path.dirname(target))?.isDirectory()) return false;
    return !hasFile(target);
  });

  const gitignorePath = path.join(paths.workspaceRoot, ".gitignore");
  const gitignore = readTextIfPresent(gitignorePath);
  const missingClaude = !hasFile(paths.claudeFile);
  return {
    templateAgents, existingAgents, agents, missingFiles, missingClaude, gitignorePath, gitignore,
    missingCodeGraphIgnore: !hasCodeGraphIgnore(gitignore),
  };
}

export function resolveWorkspaceScaffoldRoot(extensionRoot: string): string {
  return path.join(extensionRoot, WORKSPACE_SCAFFOLD_ROOT);
}

export function isWorkspaceHarnessInstalled(workspaceRoot?: string | null): boolean {
  const paths = resolveWorkspaceMemoryPaths(workspaceRoot);
  if (!paths) return false;
  try {
    const scaffold = inspectScaffold(path.resolve(__dirname, ".."), paths);
    return scaffold.agents === "managed" && scaffold.missingFiles.length === 0
      && !scaffold.missingClaude && !scaffold.missingCodeGraphIgnore;
  } catch {
    return false;
  }
}

export function ensureWorkspaceHarnessScaffold(extensionRoot: string, paths: WorkspaceMemoryPaths): void {
  const lockPath = path.join(paths.workspaceRoot, ".sinitek-workspace-scaffold.lock");
  withFileLockSync(lockPath, "Workspace scaffold lock was replaced", () => {
    const scaffold = inspectScaffold(extensionRoot, paths);
    if (scaffold.agents === "missing" || scaffold.agents === "custom") {
      const block = [
        APPENDED_AGENTS_MARKER_START,
        ...scaffold.templateAgents.split("\n"),
        APPENDED_AGENTS_MARKER_END,
      ];
      if (scaffold.existingAgents) block.unshift("");
      appendLines(paths.workspaceAgentsFile, scaffold.existingAgents, block);
    }

    for (const { source, target } of scaffold.missingFiles) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    }
    if (scaffold.missingClaude) {
      fs.writeFileSync(paths.claudeFile, CLAUDE_POINTER_CONTENT, { flag: "wx" });
    }
    if (scaffold.missingCodeGraphIgnore) {
      appendLines(scaffold.gitignorePath, scaffold.gitignore, [CODEGRAPH_GITIGNORE_ENTRY]);
    }
  });
}

export function workspaceAgentsAppendMarker(): { start: string; end: string } {
  return {
    start: APPENDED_AGENTS_MARKER_START,
    end: APPENDED_AGENTS_MARKER_END,
  };
}
