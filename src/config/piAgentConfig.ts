import { createHash } from "crypto";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import {
  parsePiConfigContent, parsePiNativeDocument, PI_NATIVE_DOCUMENTS,
  resolvePiAgentDirectory, resolvePiProfileConfig, resolvePiSessionBinding,
  type PiNativeDocument, type PiPathOptions, type PiProfileConfig, type PiSessionScope,
} from "./piConfig";

const nativeDocuments = Object.keys(PI_NATIVE_DOCUMENTS) as PiNativeDocument[];
const excludedEntries = new Set(["__config", "sessions", "mcp.log", "mcp.log.1", "trust.json", "trust.json.lock", "settings.json"]);
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
// Pi's resource loader uses the first readable context file in this order.
const contextFiles = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];

async function isFile(file: string): Promise<boolean> {
  return fs.stat(file).then((stat) => stat.isFile()).catch((error: unknown) => {
    if (!missing(error)) throw error;
    return false;
  });
}

export async function resolvePiGlobalRulesPath(agentDir: string): Promise<string> {
  const directory = await resolvePiUserLocation(agentDir);
  for (const name of contextFiles) {
    const candidate = path.join(directory, name);
    if (await isFile(candidate)) return candidate;
  }
  return path.join(directory, contextFiles[1]);
}

async function fingerprintPiContext(agentDir: string): Promise<string> {
  for (const name of contextFiles) {
    const file = path.join(agentDir, name);
    if (!await isFile(file)) continue;
    const content = await fs.readFile(file).catch((error: unknown) => {
      if (!missing(error)) throw error;
    });
    if (content !== undefined) return createHash("sha256").update(name).update("\0").update(content).digest("hex");
  }
  return "";
}

export async function resolvePiUserLocation(directory: string, options: PiPathOptions = {}): Promise<string> {
  const normalized = resolvePiAgentDirectory(directory, options);
  const actual = await fs.realpath(normalized).catch(async (error: unknown) => {
    if (!missing(error)) throw error;
    const parent = path.dirname(normalized);
    if (parent === normalized) throw error;
    return path.join(await resolvePiUserLocation(parent, options), path.basename(normalized));
  });
  const homeDir = options.homeDir ?? os.homedir();
  const canonicalHome = await fs.realpath(homeDir).catch((error: unknown) => {
    if (!missing(error)) throw error;
    return homeDir;
  });
  return resolvePiAgentDirectory(actual, { ...options, homeDir: canonicalHome });
}

export async function readPiAgentConfig(
  agentDir: string | undefined,
  documents: Record<"models" | "settings", boolean> = { models: true, settings: true },
  options: PiPathOptions = {},
): Promise<Partial<PiProfileConfig>> {
  try {
    const dir = await resolvePiUserLocation(resolvePiAgentDirectory(agentDir, options), options);
    const result: Partial<PiProfileConfig> = {};
    await Promise.all((["models", "settings"] as const).map(async (key) => {
      if (!documents[key]) return;
      const source = await fs.readFile(path.join(dir, PI_NATIVE_DOCUMENTS[key]), "utf8")
        .catch((error: unknown) => { if (!missing(error)) throw error; });
      if (source !== undefined) result[key] = parsePiNativeDocument(key, source);
    }));
    return result;
  } catch {
    throw new Error("无法读取 Pi Agent 原生配置，请检查文件权限和 JSON。");
  }
}

export async function preparePiAgentConfig(content: string, profileId: string | null, options: PiPathOptions = {}) {
  const profile = parsePiConfigContent(content);
  const resolved = resolvePiProfileConfig(content, options);
  resolved.agentDir = await resolvePiUserLocation(resolved.agentDir, options);
  const globalRulesFingerprint = await fingerprintPiContext(resolved.agentDir);
  const overrides = nativeDocuments.filter((key) => profile[key] !== undefined);
  if (!profileId || !overrides.length) {
    return { ...resolved, globalRulesFingerprint };
  }

  try {
    const home = options.homeDir ?? os.homedir();
    const profileKey = createHash("sha256").update(profileId).digest("hex").slice(0, 32);
    const directory = path.join(home, ".pi", "sinitek-agents", profileKey);
    const inheritedSettings = profile.settings === undefined ? await fs.readFile(path.join(resolved.agentDir, "settings.json"), "utf8")
      .catch((error: unknown) => { if (!missing(error)) throw error; }) : undefined;
    const entries = await fs.readdir(resolved.agentDir).then((names) => names.sort()).catch((error: unknown) => {
      if (!missing(error)) throw error;
      return [];
    });
    const projectedResources: Array<{ name: string; source: string; isDirectory: boolean; content?: string }> = [];
    for (const name of entries) {
      if (excludedEntries.has(name) || name.endsWith(".lock")
        || overrides.some((key) => PI_NATIVE_DOCUMENTS[key] === name)) continue;
      const source = await fs.realpath(path.join(resolved.agentDir, name)).catch((error: unknown) => {
        if (!missing(error)) throw error;
      });
      if (!source) continue;
      resolvePiAgentDirectory(source, options);
      const stats = await fs.stat(source);
      const isContextFile = stats.isFile() && contextFiles.includes(name);
      projectedResources.push({
        name, source, isDirectory: stats.isDirectory(),
        ...(isContextFile ? { content: await fs.readFile(source, "utf8") } : {}),
      });
    }
    const revision = createHash("sha256").update(JSON.stringify([
      overrides.map((key) => [PI_NATIVE_DOCUMENTS[key], profile[key]]),
      inheritedSettings,
      projectedResources.map(({ name, source, isDirectory, content }) => [name, source, isDirectory, content]),
    ])).digest("hex").slice(0, 32);
    const target = path.join(directory, revision);
    const prepared = await fs.lstat(target).catch((error: unknown) => {
      if (!missing(error)) throw error;
    });
    if (prepared) {
      if (!prepared.isDirectory()) throw new Error("Pi Agent 修订路径不可用。");
      return { ...resolved, agentDir: target, globalRulesFingerprint };
    }
    // Prepared revisions use a private staging directory. A sibling process can
    // publish the same revision safely, and runs with other revisions keep their files.
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const staging = await fs.mkdtemp(path.join(directory, ".prepare-"));
    try {
      for (const { name, source, isDirectory, content } of projectedResources) {
        const link = path.join(staging, name);
        // Pi loads global context files at runner startup. Snapshot them into the
        // revision so edits create a new Agent directory and cannot reuse a stale runner.
        if (content !== undefined) {
          await fs.writeFile(link, content, { mode: 0o600 });
        // Windows directory junctions and file hard links work without elevated symlink privileges.
        } else if (process.platform === "win32" && !isDirectory) await fs.link(source, link);
        else await fs.symlink(source, link, isDirectory ? "junction" : "file");
      }
      for (const key of overrides) {
        await fs.writeFile(path.join(staging, PI_NATIVE_DOCUMENTS[key]),
          JSON.stringify(profile[key], null, 2) + "\n", { mode: 0o600 });
      }
      if (inheritedSettings !== undefined) {
        await fs.writeFile(path.join(staging, "settings.json"), inheritedSettings, { mode: 0o600 });
      }
      try {
        await fs.rename(staging, target);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "EEXIST" && code !== "ENOTEMPTY" && code !== "EPERM") throw error;
        if (!(await fs.lstat(target)).isDirectory()) throw error;
      }
    } finally {
      await fs.rm(staging, { force: true, recursive: true });
    }
    return { ...resolved, agentDir: target, globalRulesFingerprint };
  } catch {
    throw new Error("无法准备 Pi 档案的原生 Agent 目录，请检查目录权限和磁盘。");
  }
}

export type PiSessionLaunch = { sessionDir: string; sessionPath: string | null; fork: boolean; newSessionId?: string };

export async function preparePiSession(scope: PiSessionScope, options: PiPathOptions = {}): Promise<PiSessionLaunch> {
  const proposed = resolvePiSessionBinding(scope, options);
  const names = await fs.readdir(proposed.sessionDir, { withFileTypes: true }).catch((error: unknown) => {
    if (!missing(error)) throw error;
    return [];
  });
  const files = names.filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
    .map((entry) => entry.name).sort().reverse();
  const preferred = proposed.sessionPath ? path.basename(proposed.sessionPath) : null;
  const filename = preferred && files.includes(preferred) ? preferred : files[0];
  if (!filename) {
    return { sessionDir: proposed.sessionDir, sessionPath: null, fork: false, newSessionId: scope.newSessionId };
  }
  const sessionPath = path.join(proposed.sessionDir, filename);
  // An explicit Pi --session path adopts the file's cwd. When Loop+ recreated
  // its execution directory, use the native --fork to carry history into the live cwd.
  const recordedCwd = await readPiSessionCwd(sessionPath);
  const normalize = (cwd: string) => process.platform === "win32" ? path.resolve(cwd).toLowerCase() : path.resolve(cwd);
  return { sessionDir: proposed.sessionDir, sessionPath, fork: normalize(recordedCwd) !== normalize(scope.cwd) };
}

export async function readPiSessionCwd(sessionPath: string): Promise<string> {
  const file = await fs.open(sessionPath, "r");
  let header: { type?: string; cwd?: string };
  try {
    const bytes = Buffer.alloc(16384);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    header = JSON.parse(bytes.subarray(0, bytesRead).toString("utf8").split("\n", 1)[0]);
  } catch {
    throw new Error("无法读取 Pi 会话的工作目录。");
  } finally {
    await file.close();
  }
  if (header?.type !== "session" || typeof header.cwd !== "string") throw new Error("Pi 会话头无效。");
  return header.cwd;
}
