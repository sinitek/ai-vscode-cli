import * as os from "os";
import type * as vscode from "vscode";
import { inspectCodeGraphStatus, type CodeGraphStatus } from "../cli/codegraphStatus";
import { getCodeGraphInstallCommand, getCodeGraphInstallSteps, type CodeGraphInstallStep } from "../cli/installer";

const CODEGRAPH_INSTALL_TERMINAL_NAME = "CodeGraph Install";
const CODEGRAPH_INSTALL_POLL_MS = 2000;
const CODEGRAPH_INSTALL_TIMEOUT_MS = 15 * 60 * 1000;

type CodeGraphInstallMessage = "installAction" | "registerAction" | "initAction" | "installConfirm" | "installConfirmNoWorkspace" | "registerAndInitConfirm" | "registerConfirm" | "initConfirm" | "installNeedsWorkspace" | "installStarted" | "installReady" | "installTimeout";

export type CodeGraphInstallControllerDeps = {
  resolveWorkspaceCwd: () => string | undefined;
  inspectStatus: (workspaceRoot: string | null) => CodeGraphStatus;
  showWarningMessage: (message: string, options: { modal: boolean }, ...items: string[]) => Promise<string | undefined>;
  showInformationMessage: (message: string) => unknown;
  createTerminal: (options: vscode.TerminalOptions) => vscode.Terminal;
  postPanelState: () => Promise<void>;
  translate: (key: CodeGraphInstallMessage, values?: Record<string, string>) => string;
  logInstall: (payload: Record<string, unknown>) => void;
  homeDir?: () => string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  setInterval?: (callback: () => void, delayMs: number) => ReturnType<typeof setInterval>;
  clearInterval?: (timer: ReturnType<typeof setInterval>) => void;
  now?: () => number;
};

export function createCodeGraphInstallController(deps: CodeGraphInstallControllerDeps) {
  const homeDir = deps.homeDir ?? os.homedir;
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const startInterval = deps.setInterval ?? setInterval;
  const stopInterval = deps.clearInterval ?? clearInterval;
  const now = deps.now ?? Date.now;
  let installing = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let pollStartedAt = 0;

  const inspectActiveStatus = () => deps.inspectStatus(deps.resolveWorkspaceCwd() ?? null);

  function stopWatch(): void {
    if (pollTimer) {
      stopInterval(pollTimer);
      pollTimer = null;
    }
    pollStartedAt = 0;
  }

  async function refreshWatch(): Promise<void> {
    const status = inspectActiveStatus();
    if (status.ready || (!deps.resolveWorkspaceCwd() && status.cliInstalled && status.mcpConfigured)) {
      const becameReady = status.ready;
      stopWatch();
      installing = false;
      if (becameReady) deps.showInformationMessage(deps.translate("installReady"));
      await deps.postPanelState();
      return;
    }
    if (pollStartedAt > 0 && now() - pollStartedAt >= CODEGRAPH_INSTALL_TIMEOUT_MS) {
      stopWatch();
      installing = false;
      deps.showWarningMessage(deps.translate("installTimeout"), { modal: false });
      await deps.postPanelState();
    }
  }

  function startWatch(): void {
    stopWatch();
    installing = true;
    pollStartedAt = now();
    pollTimer = startInterval(() => { void refreshWatch(); }, CODEGRAPH_INSTALL_POLL_MS);
    void deps.postPanelState();
    void refreshWatch();
  }

  function createTerminal(name: string, cwd: string): vscode.Terminal {
    const options: vscode.TerminalOptions = { name, cwd };
    if (platform === "win32") options.shellPath = env.ComSpec || "cmd.exe";
    return deps.createTerminal(options);
  }

  function describePrompt(steps: CodeGraphInstallStep[], workspaceRoot: string | undefined, command: string): { actionLabel: string; confirmMessage: string } {
    const hasInit = steps.includes("initWorkspace");
    const hasInstall = steps.includes("installCli");
    const hasRegister = steps.includes("registerMcp");
    if (hasInstall && hasInit) return { actionLabel: deps.translate("installAction"), confirmMessage: deps.translate("installConfirm", { workspace: workspaceRoot ?? "", command }) };
    if (hasInstall) return { actionLabel: deps.translate("installAction"), confirmMessage: deps.translate("installConfirmNoWorkspace", { command }) };
    if (hasRegister && hasInit) return { actionLabel: deps.translate("registerAction"), confirmMessage: deps.translate("registerAndInitConfirm", { workspace: workspaceRoot ?? "", command }) };
    if (hasRegister) return { actionLabel: deps.translate("registerAction"), confirmMessage: deps.translate("registerConfirm", { command }) };
    return { actionLabel: deps.translate("initAction"), confirmMessage: deps.translate("initConfirm", { workspace: workspaceRoot ?? "", command }) };
  }

  async function install(): Promise<void> {
    if (installing) return;
    const status = inspectActiveStatus();
    if (status.ready) { await deps.postPanelState(); return; }
    const workspaceRoot = deps.resolveWorkspaceCwd();
    const initializeWorkspace = Boolean(workspaceRoot) && !status.workspaceIndexed;
    const options = { cliInstalled: status.cliInstalled, mcpConfigured: status.mcpConfigured, initializeWorkspace };
    const steps = getCodeGraphInstallSteps(options);
    const command = getCodeGraphInstallCommand(options);
    if (!command) {
      deps.showInformationMessage(deps.translate("installNeedsWorkspace"));
      await deps.postPanelState();
      return;
    }
    const prompt = describePrompt(steps, workspaceRoot, command);
    const selection = await deps.showWarningMessage(prompt.confirmMessage, { modal: true }, prompt.actionLabel);
    if (selection !== prompt.actionLabel) return;
    const terminal = createTerminal(CODEGRAPH_INSTALL_TERMINAL_NAME, workspaceRoot ?? homeDir());
    terminal.show();
    terminal.sendText(command);
    startWatch();
    deps.logInstall({ workspace: workspaceRoot ?? null, command, initializeWorkspace, cliInstalled: status.cliInstalled, mcpConfigured: status.mcpConfigured, steps, platform });
    deps.showInformationMessage(deps.translate("installStarted", { command }));
  }

  return { install, isInstalling: () => installing, createTerminal };
}

export type CodeGraphInstallController = ReturnType<typeof createCodeGraphInstallController>;
