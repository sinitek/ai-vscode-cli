import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import * as commandResolution from "../../cli/commandResolution";
import { splitConfiguredCliCommand } from "../../cli/commandResolution";

import {
  beginCliCommandAutoRepair,
  buildRepairedCliCommand,
  inspectUnresolvedCliCommands,
  isCliCommandRepairableError,
  locateCliExecutableForRepair,
  planUnresolvedCliCommandRepairs,
  resetCliCommandAutoRepairForTests,
  shouldAwaitCliCommandAutoRepair,
  waitForCliCommandAutoRepair,
} from "../../cli/cliCommandRepair";

type CommandRepairEnvironment = {
  HOME?: string;
  USERPROFILE?: string;
  PATH?: string;
  PATHEXT?: string;
  APPDATA?: string;
  LOCALAPPDATA?: string;
  ProgramFiles?: string;
  npm_config_prefix?: string;
  NPM_CONFIG_PREFIX?: string;
  PNPM_HOME?: string;
  SCOOP?: string;
};

test("identifies command startup ENOENT without treating ordinary file errors or cancellation as repairable", () => {
  assert.equal(isCliCommandRepairableError(Object.assign(new Error("spawn codex ENOENT"), { code: "ENOENT" })), true);
  assert.equal(isCliCommandRepairableError(new Error("spawn C:\\Tools\\codex.exe ENOENT")), true);
  assert.equal(isCliCommandRepairableError("spawn claude ENOENT"), true);
  for (const error of [null, undefined, "open data.json ENOENT", new Error("ENOENT while reading configuration"), Object.assign(new Error("open data.json ENOENT"), { code: "ENOENT", syscall: "open" }), new Error("HTTP 401"), Object.assign(new Error("spawn codex ENOENT"), { name: "AbortError" })]) {
    assert.equal(isCliCommandRepairableError(error), false);
  }
});

test("识别 Codex shell 启动的 command-not-found，不把工具正文或普通退出误判为命令缺失", () => {
  const message = "Codex app-server 异常退出（code 127）：zsh:1: command not found: codex\n";
  assert.equal(isCliCommandRepairableError(new Error(message)), true);
  assert.equal(isCliCommandRepairableError(message), true);
  for (const error of [
    new Error("Codex app-server 异常退出（code 127）：missing shared library"),
    new Error("Codex app-server 异常退出（code 1）：command not found: codex"),
    new Error("工具执行失败：zsh:1: command not found: rg"),
    Object.assign(new Error(message), { name: "AbortError" }),
  ]) {
    assert.equal(isCliCommandRepairableError(error), false);
  }
});

function setCommandRepairEnvironment(homeDir: string): () => void {
  const original: CommandRepairEnvironment = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    PATH: process.env.PATH,
    PATHEXT: process.env.PATHEXT,
    APPDATA: process.env.APPDATA,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    ProgramFiles: process.env.ProgramFiles,
    npm_config_prefix: process.env.npm_config_prefix,
    NPM_CONFIG_PREFIX: process.env.NPM_CONFIG_PREFIX,
    PNPM_HOME: process.env.PNPM_HOME,
    SCOOP: process.env.SCOOP,
  };
  process.env.HOME = homeDir;
  process.env.USERPROFILE = homeDir;
  process.env.PATH = "";
  process.env.PATHEXT = ".exe;.cmd";
  process.env.APPDATA = path.join(homeDir, "Roaming");
  process.env.LOCALAPPDATA = path.join(homeDir, "Local");
  process.env.ProgramFiles = path.join(homeDir, "ProgramFiles");
  delete process.env.npm_config_prefix;
  delete process.env.NPM_CONFIG_PREFIX;
  delete process.env.PNPM_HOME;
  delete process.env.SCOOP;
  return () => {
    restoreEnvironmentVariable("HOME", original.HOME);
    restoreEnvironmentVariable("USERPROFILE", original.USERPROFILE);
    restoreEnvironmentVariable("PATH", original.PATH);
    restoreEnvironmentVariable("PATHEXT", original.PATHEXT);
    restoreEnvironmentVariable("APPDATA", original.APPDATA);
    restoreEnvironmentVariable("LOCALAPPDATA", original.LOCALAPPDATA);
    restoreEnvironmentVariable("ProgramFiles", original.ProgramFiles);
    restoreEnvironmentVariable("npm_config_prefix", original.npm_config_prefix);
    restoreEnvironmentVariable("NPM_CONFIG_PREFIX", original.NPM_CONFIG_PREFIX);
    restoreEnvironmentVariable("PNPM_HOME", original.PNPM_HOME);
    restoreEnvironmentVariable("SCOOP", original.SCOOP);
  };
}

function setPlatform(value: NodeJS.Platform): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
  if (!descriptor?.configurable) {
    throw new Error("process.platform must be configurable for command repair tests");
  }
  Object.defineProperty(process, "platform", { ...descriptor, value });
  return () => {
    Object.defineProperty(process, "platform", descriptor);
  };
}

function restoreEnvironmentVariable(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}

async function writeCommand(filePath: string, contents = "@echo off\r\n"): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, contents);
}

test("reports spawn ENOENT only for CLI commands the extension host cannot use", async () => {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "cli-repair-inspect-"));
  const restoreEnv = setCommandRepairEnvironment(homeDir);
  const restorePlatform = setPlatform("win32");
  try {
    const missing = inspectUnresolvedCliCommands({
      codex: "codex",
      claude: "claude",
      opencode: "opencode",
    }, "win32");
    assert.deepEqual(missing.map((issue) => issue.summary), [
      "spawn codex ENOENT",
      "spawn claude ENOENT",
      "spawn opencode ENOENT",
      "spawn grok ENOENT",
      "spawn dsh ENOENT",
      "spawn kimi-code ENOENT",
      "spawn zcode ENOENT",
      "spawn pi ENOENT",
    ]);

    const windowsAppsDir = path.join(homeDir, "Local", "Microsoft", "WindowsApps");
    await writeCommand(path.join(windowsAppsDir, "codex.exe"), "");
    process.env.PATH = windowsAppsDir;
    const stubOnly = inspectUnresolvedCliCommands({ codex: "codex" }, "win32");
    assert.equal(stubOnly[0]?.summary, "spawn codex ENOENT");

    await writeCommand(path.join(homeDir, "Local", "Programs", "OpenAI", "Codex", "bin", "codex.exe"));
    const resolved = inspectUnresolvedCliCommands({
      codex: "codex",
      claude: "claude",
      opencode: "opencode",
    }, "win32");
    assert.deepEqual(resolved.map((issue) => issue.cli), ["claude", "opencode", "grok", "dsh", "kimi-code", "zcode", "pi"]);
  } finally {
    restorePlatform();
    restoreEnv();
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("repairs a Windows CLI from the fresh registry PATH and ignores app execution aliases", async () => {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "cli-repair-locate-"));
  const restoreEnv = setCommandRepairEnvironment(homeDir);
  const restorePlatform = setPlatform("win32");
  try {
    const stubDir = path.join(homeDir, "Local", "Microsoft", "WindowsApps");
    const realDir = path.join(homeDir, "tools", "codex");
    await writeCommand(path.join(stubDir, "codex.exe"), "");
    const realPath = path.join(realDir, "codex.exe");
    await writeCommand(realPath);
    const located = await locateCliExecutableForRepair("codex", "codex", {
      platform: "win32",
      env: process.env,
      homeDir,
      readRegistryPath: async () => `${stubDir};${realDir}`,
    });
    assert.equal(located, realPath);
    assert.equal(
      buildRepairedCliCommand("codex --profile work", "codex", path.join(homeDir, "Program Files", "codex.exe")),
      `"${path.join(homeDir, "Program Files", "codex.exe")}" --profile work`,
    );
  } finally {
    restorePlatform();
    restoreEnv();
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("Windows repair keeps registry directory priority and tries PATHEXT before a usable bare file", async (context) => {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "cli-repair-pathext-"));
  context.after(() => fs.rm(homeDir, { recursive: true, force: true }));
  const firstDir = path.join(homeDir, "first");
  const laterDir = path.join(homeDir, "later");
  const barePath = path.join(firstDir, "codex");
  const deps = {
    platform: "win32" as const,
    homeDir,
    env: { PATHEXT: " ; cmd ; .exe ; " },
    readRegistryPath: async () => `${firstDir};${laterDir}`,
  };
  await writeCommand(barePath);
  await writeCommand(`${barePath}.cmd`, "");
  await writeCommand(path.join(laterDir, "codex.cmd"));
  assert.equal(await locateCliExecutableForRepair("codex", "codex", deps), barePath);

  await writeCommand(`${barePath}.exe`);
  await writeCommand(`${barePath}.cmd`);
  assert.equal(await locateCliExecutableForRepair("codex", "codex", deps), `${barePath}.cmd`);
  assert.equal(await locateCliExecutableForRepair("codex.exe", "codex", deps), `${barePath}.exe`);
  assert.equal(await locateCliExecutableForRepair("codex", "codex", { ...deps, env: { PATHEXT: "" } }), barePath);
});

test("repairs codex from a user bin directory that the normal resolver does not search", async () => {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "cli-repair-bun-"));
  const restoreEnv = setCommandRepairEnvironment(homeDir);
  const restorePlatform = setPlatform("win32");
  try {
    const bunPath = path.join(homeDir, ".bun", "bin", "codex.exe");
    await writeCommand(bunPath);
    assert.equal(inspectUnresolvedCliCommands({ codex: "codex" }, "win32")[0]?.summary, "spawn codex ENOENT");
    const located = await locateCliExecutableForRepair("codex", "codex", {
      platform: "win32",
      env: process.env,
      homeDir,
      readRegistryPath: async () => "",
    });
    assert.equal(located, bunPath);
  } finally {
    restorePlatform();
    restoreEnv();
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

for (const platform of ["darwin", "linux"] as const) {
  for (const installation of [".bun", ".volta"]) {
    test(`repairs a ${platform} CLI installed by ${installation} outside PATH and preserves arguments`, async () => {
      const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "cli repair unix-"));
      const restoreEnv = setCommandRepairEnvironment(homeDir);
      const restorePlatform = setPlatform(platform);
      try {
        const executablePath = path.join(homeDir, installation, "bin", "codex");
        await writeCommand(executablePath, "#!/bin/sh\nexit 0\n");
        await fs.chmod(executablePath, 0o755);
        const commands = { codex: "codex --profile work" };
        assert.equal(shouldAwaitCliCommandAutoRepair("codex", commands, platform), true);
        const plans = await planUnresolvedCliCommandRepairs(commands, {
          platform,
          homeDir,
          env: process.env,
          onlyBareCommands: true,
          readRegistryPath: async () => assert.fail("Unix repair must not query the Windows registry"),
        });
        const plan = plans.find((entry) => entry.cli === "codex");
        assert.equal(plan?.status, "repaired");
        assert.deepEqual(splitConfiguredCliCommand(plan?.nextCommand ?? ""), [executablePath, "--profile", "work"]);
        assert.equal(inspectUnresolvedCliCommands({ codex: plan?.nextCommand ?? "" }, platform)
          .some((issue) => issue.cli === "codex"), false);
        assert.equal(plans.find((entry) => entry.cli === "claude")?.status, "not-found");
      } finally {
        restorePlatform();
        restoreEnv();
        await fs.rm(homeDir, { recursive: true, force: true });
      }
    });
  }
}

test("Unix repair rejects files without execute permission and continues to a usable installation", {
  skip: process.platform === "win32" ? "POSIX execute permissions are unavailable on Windows" : false,
}, async () => {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "cli-repair-permissions-"));
  const restoreEnv = setCommandRepairEnvironment(homeDir);
  try {
    const blockedPath = path.join(homeDir, ".bun", "bin", "codex");
    await writeCommand(blockedPath, "#!/bin/sh\nexit 0\n");
    await fs.chmod(blockedPath, 0o644);
    const deps = { homeDir, env: process.env };
    assert.equal(await locateCliExecutableForRepair("codex", "codex", deps), null);
    assert.equal(inspectUnresolvedCliCommands({ codex: blockedPath }).some((issue) => issue.cli === "codex"), true);
    const plans = await planUnresolvedCliCommandRepairs({ codex: "codex" }, deps);
    assert.equal(plans.find((entry) => entry.cli === "codex")?.status, "not-found");
    const usablePath = path.join(homeDir, ".volta", "bin", "codex");
    await writeCommand(usablePath, "#!/bin/sh\nexit 0\n");
    await fs.chmod(usablePath, 0o755);
    assert.equal(await locateCliExecutableForRepair("codex", "codex", deps), usablePath);
  } finally {
    restoreEnv();
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("plans one startup repair for bare commands and skips explicit paths", async () => {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "cli-repair-plan-"));
  const restoreEnv = setCommandRepairEnvironment(homeDir);
  const restorePlatform = setPlatform("win32");
  try {
    const realDir = path.join(homeDir, "tools", "codex");
    const codexPath = path.join(realDir, "codex.exe");
    await writeCommand(codexPath);
    const missingAbsolute = path.join(homeDir, "missing", "claude.exe");
    let registryReads = 0;
    const plans = await planUnresolvedCliCommandRepairs({
      codex: "codex --profile work",
      claude: `"${missingAbsolute}"`,
      opencode: "opencode",
    }, {
      platform: "win32",
      env: process.env,
      homeDir,
      onlyBareCommands: true,
      readRegistryPath: async () => {
        registryReads += 1;
        return realDir;
      },
    });
    assert.equal(registryReads, 1);
    assert.deepEqual(plans.map((plan) => plan.cli), ["codex", "opencode", "grok", "dsh", "kimi-code", "zcode", "pi"]);
    assert.equal(plans[0]?.status, "repaired");
    assert.equal(plans[0]?.nextCommand, `${codexPath} --profile work`);
    assert.equal(plans[1]?.status, "not-found");
    assert.equal(plans[1]?.nextCommand, null);
    assert.equal(plans[2]?.status, "not-found");
    assert.equal(plans[2]?.nextCommand, null);
  } finally {
    restorePlatform();
    restoreEnv();
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("startup repair reads the registry once and keeps going when lookup fails", async () => {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "cli-repair-plan-fail-"));
  const restoreEnv = setCommandRepairEnvironment(homeDir);
  const restorePlatform = setPlatform("win32");
  try {
    const plans = await planUnresolvedCliCommandRepairs({
      codex: "codex",
      claude: "claude",
      opencode: "opencode",
    }, {
      platform: "win32",
      env: process.env,
      homeDir,
      onlyBareCommands: true,
      readRegistryPath: async () => {
        throw new Error("registry unavailable");
      },
    });
    assert.deepEqual(plans.map((plan) => plan.cli), ["codex", "claude", "opencode", "grok", "dsh", "kimi-code", "zcode", "pi"]);
    assert.deepEqual(plans.map((plan) => plan.status), ["not-found", "not-found", "not-found", "not-found", "not-found", "not-found", "not-found", "not-found"]);
  } finally {
    restorePlatform();
    restoreEnv();
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("startup repair gate waits once and does not stay blocked after failure", async () => {
  resetCliCommandAutoRepairForTests();
  let release = (): void => undefined;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  beginCliCommandAutoRepair(pending);
  let finished = false;
  const waiting = waitForCliCommandAutoRepair().then(() => {
    finished = true;
  });
  await Promise.resolve();
  assert.equal(finished, false);
  release();
  await waiting;
  assert.equal(finished, true);

  beginCliCommandAutoRepair(Promise.reject(new Error("registry failed")));
  await waitForCliCommandAutoRepair();
  resetCliCommandAutoRepairForTests();
});

test("only waits for startup repair when the selected bare command is unresolved", async () => {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "cli-repair-wait-"));
  const restoreEnv = setCommandRepairEnvironment(homeDir);
  const restorePlatform = setPlatform("win32");
  try {
    await writeCommand(path.join(homeDir, "Local", "Programs", "OpenAI", "Codex", "bin", "codex.exe"));
    const commands = {
      codex: "codex",
      claude: "claude",
      opencode: "opencode",
    };
    assert.equal(shouldAwaitCliCommandAutoRepair("codex", commands, "win32"), false);
    assert.equal(shouldAwaitCliCommandAutoRepair("claude", commands, "win32"), true);
    assert.equal(shouldAwaitCliCommandAutoRepair("codex", {
      codex: path.join(homeDir, "missing", "codex.exe"),
    }, "win32"), false);
  } finally {
    restorePlatform();
    restoreEnv();
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("startup repair waiting reads and probes only the selected CLI", (context) => {
  const resolve = context.mock.method(commandResolution, "resolveCliCommand", () => null);
  const commands = {
    get codex(): string {
      throw new Error("must not read another CLI configuration");
    },
    claude: "custom-claude --profile work",
  };

  assert.equal(shouldAwaitCliCommandAutoRepair("claude", commands, "win32"), true);
  assert.deepEqual(resolve.mock.calls.map((call) => call.arguments), [["custom-claude"]]);
});
