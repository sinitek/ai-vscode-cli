import * as fs from "fs/promises";
import * as path from "path";
import * as TOML from "@iarna/toml";
import { expandHomePath, resolveCodexHomeDir } from "../shared/userHomePaths";
import { writeFileAtomically } from "../shared/atomicWrite";

const CODEX_CONFIG_FILE_NAME = "config.toml";
const TRUST_LEVEL_LINE = 'trust_level = "trusted"';
const CODEX_CHILD_ENV_KEYS_TO_UNSET = ["npm_config_prefix", "NPM_CONFIG_PREFIX"] as const;

export type CodexChildEnvResult = {
  env: NodeJS.ProcessEnv;
  codexHomeDir: string;
  removedEnvKeys: string[];
};

export type CodexProjectTrustResult = {
  status: "updated" | "already_trusted";
  configPath: string;
  projectRoot: string;
};

type CodexProjectTrustContentResult = {
  status: "updated" | "already_trusted";
  content: string;
};

function normalizeContent(content: string): string {
  return String(content || "").replace(/\r\n/g, "\n");
}

function ensureTrailingNewline(content: string): string {
  return content.endsWith("\n") ? content : `${content}\n`;
}

function isSectionHeaderLine(line: string): boolean {
  return /^\s*\[.+\]\s*$/.test(line);
}

async function readTextFile(filePath: string): Promise<string> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return "";
    }
    throw error;
  }
}

export { resolveCodexHomeDir };

export function resolveCodexConfigPath(codexHomeDir?: string): string {
  return path.join(expandHomePath(codexHomeDir) || resolveCodexHomeDir(), CODEX_CONFIG_FILE_NAME);
}

export function readCodexModelProvider(content: string): string | null {
  const match = content.match(/^\s*model_provider\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s#]+))/mu);
  const provider = (match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim();
  return provider || null;
}

export async function resolveCodexModelProvider(codexHomeDir?: string): Promise<string | null> {
  return readCodexModelProvider(await readTextFile(resolveCodexConfigPath(codexHomeDir)));
}

export function buildCodexChildEnv(env: NodeJS.ProcessEnv = process.env): CodexChildEnvResult {
  const codexHomeDir = resolveCodexHomeDir(env);
  const spawnedEnv: NodeJS.ProcessEnv = {
    ...env,
    CODEX_HOME: codexHomeDir,
    CODEX_HOME_DIR: codexHomeDir,
  };
  const removedEnvKeys: string[] = [];
  for (const key of CODEX_CHILD_ENV_KEYS_TO_UNSET) {
    if (Object.prototype.hasOwnProperty.call(spawnedEnv, key)) {
      removedEnvKeys.push(key);
    }
    delete spawnedEnv[key];
  }
  return { env: spawnedEnv, codexHomeDir, removedEnvKeys };
}

export async function resolveCodexProjectPath(projectRoot: string): Promise<string> {
  const normalizedProjectRoot = path.resolve(String(projectRoot || "").trim());
  if (!normalizedProjectRoot) {
    throw new Error("projectRoot is required.");
  }
  try {
    return await fs.realpath(normalizedProjectRoot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return normalizedProjectRoot;
    }
    throw error;
  }
}

export function buildCodexWorkspaceTrustConfigOverride(workspaceDir: string): string {
  // Codex splits dots in the -c key before parsing its TOML value.
  const projects = TOML.stringify.value({ [workspaceDir]: { trust_level: "trusted" } });
  return `projects=${projects}`;
}

function ensureCodexProjectTrustedContent(content: string, projectRoot: string): CodexProjectTrustContentResult {
  const normalizedProjectRoot = path.resolve(String(projectRoot || "").trim());
  if (!normalizedProjectRoot) {
    throw new Error("projectRoot is required.");
  }

  const normalizedContent = normalizeContent(content);
  const sectionHeader = `[projects.${JSON.stringify(normalizedProjectRoot)}]`;
  const lines = normalizedContent ? normalizedContent.split("\n") : [];
  const sectionStartIndex = lines.findIndex((line) => line.trim() === sectionHeader);

  if (sectionStartIndex < 0) {
    const baseContent = normalizedContent.trimEnd();
    const nextContent = baseContent
      ? `${baseContent}\n\n${sectionHeader}\n${TRUST_LEVEL_LINE}\n`
      : `${sectionHeader}\n${TRUST_LEVEL_LINE}\n`;
    return { status: "updated", content: nextContent };
  }

  let sectionEndIndex = lines.length;
  for (let index = sectionStartIndex + 1; index < lines.length; index += 1) {
    if (isSectionHeaderLine(lines[index])) {
      sectionEndIndex = index;
      break;
    }
  }

  const trustLineIndex = lines.findIndex((line, index) => {
    return index > sectionStartIndex && index < sectionEndIndex && /^\s*trust_level\s*=/.test(line);
  });

  if (trustLineIndex >= 0) {
    if (lines[trustLineIndex].trim() === TRUST_LEVEL_LINE) {
      return { status: "already_trusted", content: normalizedContent ? ensureTrailingNewline(normalizedContent) : "" };
    }
    lines[trustLineIndex] = TRUST_LEVEL_LINE;
    return { status: "updated", content: ensureTrailingNewline(lines.join("\n").replace(/\n+$/g, "")) };
  }

  let insertIndex = sectionEndIndex;
  while (insertIndex > sectionStartIndex + 1 && !lines[insertIndex - 1].trim()) {
    insertIndex -= 1;
  }
  lines.splice(insertIndex, 0, TRUST_LEVEL_LINE);
  return { status: "updated", content: ensureTrailingNewline(lines.join("\n").replace(/\n+$/g, "")) };
}

export async function ensureCodexProjectTrusted(input: {
  projectRoot: string;
  codexHomeDir: string;
}): Promise<CodexProjectTrustResult> {
  const projectRoot = await resolveCodexProjectPath(input.projectRoot);
  const configPath = resolveCodexConfigPath(input.codexHomeDir);
  const existingContent = await readTextFile(configPath);
  const ensuredContent = ensureCodexProjectTrustedContent(existingContent, projectRoot);
  if (ensuredContent.status !== "updated") {
    return { status: ensuredContent.status, configPath, projectRoot };
  }
  try {
    TOML.parse(ensuredContent.content);
  } catch {
    throw new Error("Codex 项目信任更新会使 config.toml 无效，已保留原文件。");
  }
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  await writeFileAtomically(configPath, ensuredContent.content);
  return { status: ensuredContent.status, configPath, projectRoot };
}
