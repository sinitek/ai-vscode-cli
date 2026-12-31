import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { getCanonicalConfigContent } from "../config/configprofilenormalization";
import {
  parseZcodeProviderConfig,
  readZcodeConfigModels,
  resolveZcodeModelWireForRun,
} from "../config/zcodeConfig";
import type { ConfigItem } from "../config/types";
import { parseZcodeModelRef } from "../interactive/zcodeAppServerProtocol";
import {
  createZcodeDelegationMcpOptions,
  verifyZcodeDelegationMcpProcess,
} from "../interactive/zcodeDelegationMcp";

const ZCODE_DELEGATION_CLI_VERSION = "4.2.0-54";
const ZCODE_DELEGATION_RUNTIME_VERSION = "0.18.4";
const runVersion = promisify(execFile);

async function readZcodeDelegationBin(command: string) {
  const entrypoint = await fs.realpath(command);
  const manifestPath = path.resolve(path.dirname(entrypoint), "..", "package.json");
  const manifest = await fs.readFile(manifestPath, "utf8");
  const metadata = JSON.parse(manifest);
  if (metadata.name !== "zcode-app-cli" || metadata.version !== ZCODE_DELEGATION_CLI_VERSION
    || typeof metadata.bin?.zcode !== "string"
    || path.resolve(path.dirname(manifestPath), metadata.bin.zcode) !== entrypoint) {
    throw zcodeDelegationUnavailable();
  }
  const launcher = await fs.readFile(entrypoint);
  const fingerprint = createHash("sha256").update(manifest).update("\0").update(launcher).digest("hex");
  return { entrypoint, fingerprint };
}

export type ZcodeDelegationLaunchInput = {
  boundary: { kind: "read-only" } | { kind: "workspace-write" };
  workspaceKey: string;
  cwd: string;
  configId: string;
  profileRevision: string;
  scratchRoot: string;
  command: string;
  executableSearchPath: string;
  signal: AbortSignal;
  isCurrent(): boolean;
  readSelection(): Promise<{ ready: boolean; configId: string | null; revision: string } | null | undefined>;
  readProfile(configId: string): Promise<Pick<ConfigItem, "id" | "content" | "configContent"> | null>;
  /** Recheck the original turn's grant, without recording a verified send or starting the child. */
  recheckGrant(): Promise<void>;
};

export type ZcodeDelegationLease = {
  ready: Promise<{
    entrypoint: string;
    env: NodeJS.ProcessEnv;
    sessionOptions: ReturnType<typeof createZcodeDelegationMcpOptions>;
  }>;
  verifyMcpProcess(result: unknown): Promise<void>;
  verifyBeforeSend(): Promise<void>;
  dispose(): Promise<void>;
};

export type ZcodeDelegationTrustLaunch = {
  readonly cwd: string;
  readonly command: string;
  readonly workspaceKey: string;
  readonly configId: string;
  readonly profileRevision: string;
  readonly model: string;
  readonly modelWire: string;
  readonly thoughtLevel: string;
  readonly signal: AbortSignal;
  claim(): ZcodeDelegationLease;
};

export function zcodeDelegationUnavailable(message = "ZCode 当前无法确认完整的只读执行来源，委派正文未发送。"): Error {
  return Object.assign(new Error(message), { code: "PERMISSION_UNAVAILABLE" });
}

function staleBinding(): Error {
  return Object.assign(new Error("ZCode 委派已停止，或工作区、激活档案已变化。"), { code: "STALE_OPTIONS" });
}

async function whileCurrent<T>(signal: AbortSignal, action: () => Promise<T>): Promise<T> {
  if (signal.aborted) throw staleBinding();
  let onAbort!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () => reject(staleBinding());
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([stopped, action()]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

async function directoryIdentity(directory: string): Promise<{ dev: bigint; ino: bigint }> {
  const stat = await fs.lstat(directory, { bigint: true });
  if (!stat.isDirectory()) throw zcodeDelegationUnavailable();
  return { dev: stat.dev, ino: stat.ino };
}

async function pathAbsent(location: string): Promise<boolean> {
  try {
    await fs.lstat(location);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
}

async function readJsonFile(file: string): Promise<unknown> {
  if (!(await fs.lstat(file)).isFile()) throw zcodeDelegationUnavailable();
  return JSON.parse(await fs.readFile(file, "utf8")) as unknown;
}

export async function prepareZcodeDelegationTrustLaunch(
  request: ZcodeDelegationLaunchInput,
  selectedModel: string | null,
  requestedThought: string | null,
): Promise<ZcodeDelegationTrustLaunch> {
  const input = { ...request };
  // Desktop PATH may contain empty or relative entries. The delegated process
  // changes cwd, so retain only directories whose meaning is independent of it.
  const searchPath = input.executableSearchPath.split(path.delimiter).filter(directory => path.isAbsolute(directory));
  if (input.boundary.kind !== "read-only" || !path.isAbsolute(input.cwd)
    || !path.isAbsolute(input.scratchRoot) || !path.isAbsolute(input.command)
    || searchPath.length === 0 || !input.workspaceKey || !input.configId || !input.profileRevision) {
    throw zcodeDelegationUnavailable();
  }
  const assertCurrent = () => {
    if (input.signal.aborted || !input.isCurrent()) throw staleBinding();
  };
  const readSelectedProfile = async (signal: AbortSignal) => {
    assertCurrent();
    const selection = await whileCurrent(signal, () => input.readSelection());
    if (!selection?.ready || selection.configId !== input.configId || selection.revision !== input.profileRevision) {
      throw staleBinding();
    }
    const profile = await whileCurrent(signal, () => input.readProfile(input.configId));
    if (!profile || profile.id !== input.configId) throw staleBinding();
    assertCurrent();
    return getCanonicalConfigContent(profile);
  };

  const profileText = await readSelectedProfile(input.signal);
  const provider = parseZcodeProviderConfig(profileText);
  const configuredModels = readZcodeConfigModels(profileText);
  const model = selectedModel === null
    ? configuredModels.defaultModel
    : selectedModel.includes("$")
      ? selectedModel.slice(0, selectedModel.lastIndexOf("$")) : selectedModel;
  if (!provider?.enabled || !model || !configuredModels.models.includes(model)) {
    throw zcodeDelegationUnavailable("ZCode 委派模型不属于当前激活档案。");
  }
  const modelRef = parseZcodeModelRef(resolveZcodeModelWireForRun(profileText, model));
  const supplied = selectedModel?.includes("$") ? parseZcodeModelRef(selectedModel).reasoningLevel : undefined;
  const thoughtLevel = requestedThought ?? supplied ?? modelRef.reasoningLevel;
  if (!thoughtLevel || (supplied && supplied !== thoughtLevel)) {
    throw zcodeDelegationUnavailable("ZCode 委派缺少可核验的思考力度。");
  }
  const providerDocument: unknown = JSON.parse(profileText);
  const cwd = await fs.realpath(input.cwd);
  const workspaceIdentity = await directoryIdentity(cwd);
  const scratchRoot = await fs.realpath(input.scratchRoot);
  const relativeScratch = path.relative(cwd, scratchRoot);
  if (!relativeScratch || (!path.isAbsolute(relativeScratch)
    && relativeScratch !== ".." && !relativeScratch.startsWith(`..${path.sep}`))) {
    throw zcodeDelegationUnavailable("ZCode 专属存储必须位于本次授权的工作区之外。");
  }

  const verifyTarget = async (signal: AbortSignal) => {
    try {
      if (await fs.realpath(input.cwd) !== cwd || !isDeepStrictEqual(await directoryIdentity(cwd), workspaceIdentity)
        || !isDeepStrictEqual(JSON.parse(await readSelectedProfile(signal)), providerDocument)) {
        throw staleBinding();
      }
    } catch {
      throw staleBinding();
    }
    assertCurrent();
  };

  let claimed = false;
  return Object.freeze({
    cwd, command: input.command, workspaceKey: input.workspaceKey, configId: input.configId,
    profileRevision: input.profileRevision, model, modelWire: `${model}$${thoughtLevel}`,
    thoughtLevel, signal: input.signal,
    claim(): ZcodeDelegationLease {
      if (claimed) throw staleBinding();
      claimed = true;
      const leaseAbort = new AbortController();
      const signal = AbortSignal.any([input.signal, leaseAbort.signal]);
      let root: string | undefined;
      let disposing: Promise<void> | undefined;
      const ready = (async () => {
        await verifyTarget(signal);
        await whileCurrent(signal, () => input.recheckGrant());
        assertCurrent();
        const bin = await readZcodeDelegationBin(input.command).catch(() => {
          throw zcodeDelegationUnavailable("无法确认 ZCode 委派使用的受支持发行入口。");
        });
        root = await fs.mkdtemp(path.join(scratchRoot, "zc-"));
        const home = path.join(root, "h");
        const temp = path.join(root, "t");
        const trust = path.join(root, "s");
        const settingsFile = path.join(root, "settings.json");
        const providerFile = path.join(root, "provider.json");
        const credentialsFile = path.join(root, "credentials.json");
        const databaseFile = path.join(root, "sessions.sqlite");
        const mcpReceipt = path.join(root, "mcp-ready.json");
        const settings = {
          storage: { dir: trust, sessionDbPath: databaseFile },
          plugins: { enabled: false },
          hooks: { enabled: false },
          skills: { enabled: false, includeInstructions: false },
          features: { subagent: false, skill: false },
        };
        for (const directory of [home, temp, trust]) await fs.mkdir(directory, { mode: 0o700 });
        const trustIdentity = await directoryIdentity(trust);
        await fs.writeFile(settingsFile, JSON.stringify(settings), { mode: 0o600, flag: "wx" });
        await fs.writeFile(providerFile, profileText, { mode: 0o600, flag: "wx" });
        const verifyFiles = async (starting: boolean) => {
          try {
            if (!isDeepStrictEqual(await directoryIdentity(trust), trustIdentity)
              || (await fs.readdir(trust)).length !== 0
              || !isDeepStrictEqual(await readJsonFile(settingsFile), settings)
              || !isDeepStrictEqual(await readJsonFile(providerFile), providerDocument)
              || !await pathAbsent(credentialsFile)
              || (starting && !await pathAbsent(databaseFile))) {
              throw zcodeDelegationUnavailable();
            }
          } catch {
            throw zcodeDelegationUnavailable("无法确认 ZCode 专属设置、模型档案或空白信任存储。");
          }
        };
        const verifyBin = async () => {
          const current = await readZcodeDelegationBin(input.command).catch(() => null);
          if (!isDeepStrictEqual(current, bin)) {
            throw zcodeDelegationUnavailable("ZCode 委派发行入口在版本核验后发生变化。");
          }
        };
        const env = Object.freeze({
          HOME: home, USERPROFILE: home, PATH: searchPath.join(path.delimiter),
          TMPDIR: temp, TMP: temp, TEMP: temp,
          XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home, XDG_STATE_HOME: home,
          ZCODE_DATA_BASE_DIR: home,
          ZCODE_CLI_SETTINGS_FILE: settingsFile,
          ZCODE_SESSION_DB_PATH: databaseFile,
          ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: providerFile,
          ZCODE_CLI_CREDENTIALS_FILE: credentialsFile,
        });
        const version = await runVersion(bin.entrypoint, ["--version"], {
          cwd: home, env, windowsHide: true, timeout: 3_000, killSignal: "SIGKILL", maxBuffer: 8_192,
        }).catch(() => null);
        const expected = [
          `zcode-app-cli ${ZCODE_DELEGATION_CLI_VERSION}`,
          `zcode-runtime ${ZCODE_DELEGATION_RUNTIME_VERSION}`,
        ].join("\n");
        if (version?.stdout.trim().replace(/\r\n/g, "\n") !== expected) {
          throw zcodeDelegationUnavailable("无法确认 ZCode 委派使用的 CLI 和 runtime 版本。");
        }
        await verifyTarget(signal);
        await verifyFiles(true);
        await verifyBin();
        if (signal.aborted) throw staleBinding();
        return { entrypoint: bin.entrypoint, env, verifyBin, verifyFiles, mcpReceipt };
      })();
      const launch = ready.then(({ entrypoint, env, mcpReceipt }) => ({
        entrypoint, env, sessionOptions: createZcodeDelegationMcpOptions(cwd, mcpReceipt),
      }));
      return {
        ready: launch,
        async verifyMcpProcess(result) {
          const { mcpReceipt } = await ready;
          try {
            verifyZcodeDelegationMcpProcess(result, await readJsonFile(mcpReceipt), cwd);
          } catch {
            throw zcodeDelegationUnavailable("无法核对 ZCode 会话的受控读搜服务进程和握手回执。");
          }
        },
        async verifyBeforeSend() {
          const { verifyBin, verifyFiles } = await ready;
          await verifyTarget(signal);
          await whileCurrent(signal, () => input.recheckGrant());
          await verifyTarget(signal);
          await verifyFiles(false);
          await verifyBin();
          if (signal.aborted) throw staleBinding();
          assertCurrent();
        },
        dispose() {
          leaseAbort.abort();
          return disposing ??= (async () => {
            await launch.catch(() => undefined);
            if (root) await fs.rm(root, { recursive: true, force: true });
          })();
        },
      };
    },
  });
}
