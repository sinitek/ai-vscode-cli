import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { runCliStream, type RunProcess } from "../cli/commandRunner";
import { getCliCommand } from "../cli/config";
import type { CliName } from "../cli/types";
import { createConfigPaths } from "../config/configPaths";
import { buildConversationTaskSummaryPrompt, TASK_SUMMARY_OUTPUT_LIMIT } from "../conversationTaskSummary";
import { getConversationTaskSummaryCapability, type ConversationTaskSummaryStrategyInput } from "./conversationTaskSummaryStrategies";

function readConfig(filePath: string): string {
  try {
    if (fs.statSync(filePath).size > 512 * 1024) throw new Error("Summary configuration too large.");
    return fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

export function captureConversationTaskSummaryExecution(input: ConversationTaskSummaryStrategyInput & {
  cli: CliName;
  requirement: string;
  command?: string;
  parentEnv?: NodeJS.ProcessEnv;
  homeDir?: string;
}) {
  const capability = getConversationTaskSummaryCapability(input.cli);
  if (!capability.supported) {
    throw new Error(`Unsupported ${capability.feature} for ${capability.cli}: ${capability.reason}`);
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-task-summary-"));
  fs.chmodSync(root, 0o700);
  let runner: { dispose: () => void } | undefined;
  let process: RunProcess | undefined;
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    try { runner?.dispose(); } finally {
      try { process?.kill(); } finally { fs.rmSync(root, { recursive: true, force: true }); }
    }
  };
  try {
    const parentEnv = { ...(input.parentEnv ?? global.process.env) };
    const sourceHome = input.homeDir ?? os.homedir();
    const source = createConfigPaths(sourceHome, parentEnv);
    const command = input.command ?? getCliCommand(input.cli);
    const prompt = buildConversationTaskSummaryPrompt(input.requirement);
    const cwd = path.join(root, "workspace");
    const home = path.join(root, "home");
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(home, { recursive: true });
    const isolatedEnv: NodeJS.ProcessEnv = {
      HOME: home, USERPROFILE: home,
      PWD: cwd,
      XDG_CONFIG_HOME: path.join(home, ".config"),
      XDG_DATA_HOME: path.join(home, ".local", "share"),
      XDG_CACHE_HOME: path.join(home, ".cache"),
      CODEX_HOME: path.join(home, ".codex"), CODEX_HOME_DIR: path.join(home, ".codex"),
      GROK_HOME: path.join(home, ".grok"), DSH_HOME: path.join(home, ".dsh"),
      KIMI_CODE_HOME: path.join(home, ".kimi-code"),
      ZCODE_DATA_BASE_DIR: home,
    };
    const env: NodeJS.ProcessEnv = { ...parentEnv, ...isolatedEnv };
    delete env.OPENCODE_CONFIG_DIR;
    const writeConfig = (relativePath: string, content: string): string => {
      const target = path.join(home, relativePath);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, { mode: 0o600 });
      return target;
    };
    const runCapturedSummary = capability.strategy({
      input, source, sourceHome, parentEnv, command, prompt, cwd, env, readConfig, writeConfig,
    });
    // Provider settings can add environment values, so reapply the host's isolated paths.
    Object.assign(env, isolatedEnv);

    return {
      root,
      dispose,
      async run(signal: AbortSignal): Promise<string | undefined> {
        if (disposed || signal.aborted) return undefined;
        const abort = (): void => { runner?.dispose(); process?.kill(); };
        signal.addEventListener("abort", abort, { once: true });
        let outputSize = 0;
        let outputTooLarge = false;
        try {
          const output = await runCapturedSummary({
            ownRunner: (handle) => {
              runner = handle;
              return handle;
            },
            startProcess: (...args) => { process = runCliStream(...args); },
            killProcess: () => { process?.kill(); },
            acceptOutput: (text) => {
              if (outputSize + text.length > TASK_SUMMARY_OUTPUT_LIMIT) {
                outputTooLarge = true;
                runner?.dispose();
                return false;
              }
              outputSize += text.length;
              return true;
            },
          });
          return signal.aborted || outputTooLarge ? undefined : output;
        } finally {
          signal.removeEventListener("abort", abort);
          runner?.dispose();
        }
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
