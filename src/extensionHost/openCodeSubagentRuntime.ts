import { applyOpenCodeServerAuthEnvironment } from "../cli/openCodeRunArgs";
import { randomBytes } from "crypto";
import * as http from "http";
import * as https from "https";
import type { RunProcess } from "../cli/commandRunner";
import type {
  OpenCodeSubagentConnection,
  OpenCodeSubagentMonitor,
} from "../cli/openCodeSubagentMonitor";
import type {
  OpenCodeRuntimePreparation,
  PreparedOpenCodeSubagentRuntime,
} from "./promptExecutionShared";
import type { LoopPeerMcpLaunch } from "../loopPeerCommunication";

type OpenCodeSubagentRuntimeLogPayload = Record<string, unknown>;

function requestOwnershipStatus(connection: OpenCodeSubagentConnection, directory: string, authorized: boolean): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = new URL("/config", `${connection.serverUrl.replace(/\/+$/u, "")}/`);
    url.searchParams.set("directory", directory);
    const client = url.protocol === "https:" ? https : http;
    const request = client.get(url, {
      ...(authorized && connection.authorization ? { headers: { Authorization: connection.authorization } } : {}),
    }, (response) => {
      response.resume();
      response.once("end", () => resolve(response.statusCode ?? 0));
    });
    request.setTimeout(2000, () => request.destroy(new Error("opencode-managed-owner-check-timeout")));
    request.once("error", reject);
  });
}

async function verifyOpenCodeSubagentOwnership(connection: OpenCodeSubagentConnection, directory: string): Promise<boolean> {
  try {
    if (await requestOwnershipStatus(connection, directory, false) !== 401) return false;
    return await requestOwnershipStatus(connection, directory, true) === 200;
  } catch {
    return false;
  }
}

type OpenCodeSubagentServerHandlers = {
  onStderr?: (content: string) => void;
  onError?: (error: Error) => void;
  onExit?: (code: number | null) => void;
};

type OpenCodeSubagentServerOptions = {
  cwd?: string;
  model?: string | null;
  openCodeSmallModel?: string | null;
  openCodeVariant?: string | null;
  openCodeSmallVariant?: string | null;
  openCodeConfigContent?: string;
  envOverrides?: Record<string, string>;
  isolateProjectInstructions?: boolean;
  processLabel?: string;
  loopPeerMcp?: LoopPeerMcpLaunch;
};

export type PrepareOpenCodeSubagentRuntimeOptions = {
  cwd: string | undefined;
  runId: string;
  runtime: OpenCodeRuntimePreparation;
  isolateProjectInstructions?: boolean;
  loopPeerMcp?: LoopPeerMcpLaunch;
  signal?: AbortSignal;
};

export type OpenCodeSubagentRuntimeDeps = {
  getOpenCodeCliArgs: () => readonly string[];
  resolveConnection: (
    args: readonly string[],
    options: { env: Record<string, string> },
  ) => Promise<OpenCodeSubagentConnection>;
  startServer: (
    port: number,
    handlers: OpenCodeSubagentServerHandlers,
    options: OpenCodeSubagentServerOptions,
  ) => RunProcess;
  waitForServerReady: (
    connection: OpenCodeSubagentConnection,
    directory: string,
  ) => Promise<void>;
  verifyOwnership?: (connection: OpenCodeSubagentConnection, directory: string) => Promise<boolean>;
  buildServerProcessLabel: (runId: string) => string;
  getDefaultDirectory: () => string;
  logDebug: (event: string, payload: OpenCodeSubagentRuntimeLogPayload) => void;
  logInfo: (event: string, payload: OpenCodeSubagentRuntimeLogPayload) => void;
  logError: (event: string, payload: OpenCodeSubagentRuntimeLogPayload) => void;
};

export function createDisabledOpenCodeSubagentMonitor(): OpenCodeSubagentMonitor {
  return {
    setParentSessionId: () => undefined,
    pollNow: async () => undefined,
    finish: () => undefined,
    dispose: () => undefined,
  };
}

export function createOpenCodeSubagentRuntimePreparer(
  deps: OpenCodeSubagentRuntimeDeps,
): (options: PrepareOpenCodeSubagentRuntimeOptions) => Promise<PreparedOpenCodeSubagentRuntime> {
  return async function prepareOpenCodeSubagentRuntime(
    options: PrepareOpenCodeSubagentRuntimeOptions,
  ): Promise<PreparedOpenCodeSubagentRuntime> {
    const directory = options.cwd ?? deps.getDefaultDirectory();
    let managedServerProcess: RunProcess | null = null;
    let loopPeerAvailable = false;
    const setLoopPeerAvailable = (available: boolean): void => {
      if (loopPeerAvailable === available) return;
      loopPeerAvailable = available;
      options.loopPeerMcp?.setAvailable(available);
    };
    try {
      const connection = await deps.resolveConnection(deps.getOpenCodeCliArgs(), {
        env: options.runtime.envOverrides,
      });
      if (!connection.serverPort) {
        return {
          connection,
          endpointSource: "configured-attach",
          error: null,
          dispose: () => undefined,
        };
      }

      if (options.signal?.aborted) throw new Error("opencode-managed-cancelled");

      // Each process gets an unshared capability. A listener that already owns
      // the port cannot pass readiness, and a later replacement cannot accept
      // this connection's requests.
      const username = `vibe-${randomBytes(12).toString("hex")}`;
      const password = randomBytes(32).toString("hex");
      const ownedConnection: OpenCodeSubagentConnection = Object.freeze({
        ...connection,
        authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`,
      });
      const verifyOwnership = deps.verifyOwnership ?? verifyOpenCodeSubagentOwnership;
      const managedServerEnvOverrides = applyOpenCodeServerAuthEnvironment(
        options.runtime.envOverrides,
        ownedConnection.authorization,
      );

      let serverReady = false;
      let releasePromise: Promise<boolean> | undefined;
      let processActive = true;
      let abortOwner: (() => void) | undefined;
      let rejectServerLifecycle: ((error: Error) => void) | null = null;
      const serverLifecycleFailure = new Promise<never>((_resolve, reject) => {
        rejectServerLifecycle = reject;
      });
      const serverProcess = deps.startServer(connection.serverPort, {
        onStderr: (content) => {
          if (content.trim()) {
            deps.logDebug("opencode-subagent-server-stderr", {
              runId: options.runId,
              port: ownedConnection.serverPort,
              contentLength: content.length,
            });
          }
        },
        onError: (error) => {
          deps.logError("opencode-subagent-server-error", {
            runId: options.runId,
            port: ownedConnection.serverPort,
            error: error.message,
          });
          if (!serverReady) {
            rejectServerLifecycle?.(error);
          }
        },
        onExit: (code) => {
          processActive = false;
          setLoopPeerAvailable(false);
          deps.logInfo("opencode-subagent-server-exit", {
            runId: options.runId,
            port: ownedConnection.serverPort,
            code,
          });
          if (!serverReady) {
            rejectServerLifecycle?.(new Error(`OpenCode server exited before readiness with code ${code ?? "unknown"}.`));
          }
        },
      }, {
        cwd: options.cwd,
        model: options.runtime.effectiveModel,
        openCodeSmallModel: options.runtime.subtaskModel,
        openCodeVariant: options.runtime.effectiveVariant,
        openCodeSmallVariant: options.runtime.subtaskVariant,
        openCodeConfigContent: options.runtime.configContent,
        envOverrides: managedServerEnvOverrides,
        isolateProjectInstructions: options.isolateProjectInstructions,
        loopPeerMcp: options.loopPeerMcp,
        processLabel: deps.buildServerProcessLabel(options.runId),
      });
      managedServerProcess = serverProcess;
      void serverProcess.lifecycle?.then(() => { processActive = false; });
      if (!serverProcess.pid) {
        throw new Error("OpenCode server process did not start.");
      }

      let removeAbortListener = (): void => undefined;
      const cancellation = options.signal
        ? new Promise<never>((_resolve, reject) => {
          const rejectCancelled = () => reject(new Error("opencode-managed-cancelled"));
          removeAbortListener = () => options.signal?.removeEventListener("abort", rejectCancelled);
          options.signal?.addEventListener("abort", rejectCancelled, { once: true });
          if (options.signal?.aborted) rejectCancelled();
        })
        : new Promise<never>(() => undefined);
      try {
        await Promise.race([
          deps.waitForServerReady(ownedConnection, directory),
          serverLifecycleFailure,
          cancellation,
        ]);
      } finally {
        removeAbortListener();
      }
      if (!await verifyOwnership(ownedConnection, directory)) {
        throw new Error("opencode-managed-owner-verification-failed");
      }
      serverReady = true;
      setLoopPeerAvailable(true);
      deps.logInfo("opencode-subagent-server-ready", {
        runId: options.runId,
        port: ownedConnection.serverPort,
        pid: serverProcess.pid ?? null,
      });
      if (options.signal) {
        abortOwner = () => { void release(); };
        options.signal.addEventListener("abort", abortOwner, { once: true });
        if (options.signal.aborted) void release();
      }
      return {
        connection: ownedConnection,
        endpointSource: "managed-server",
        error: null,
        dispose: () => {
          void release();
        },
        release,
        isOwned: () => processActive,
        verifyOwnership: async () => processActive && await verifyOwnership(ownedConnection, directory),
      };

      function release(): Promise<boolean> {
        if (releasePromise) return releasePromise;
        processActive = false;
        setLoopPeerAvailable(false);
        if (abortOwner) options.signal?.removeEventListener("abort", abortOwner);
        serverProcess.kill();
        releasePromise = serverProcess.lifecycle
          ? serverProcess.lifecycle.then((evidence) => evidence.processTerminal.status === "confirmed"
            && evidence.streams.status === "confirmed"
            && (evidence.temp?.status === "confirmed" || evidence.temp?.status === "not-applicable"), () => false)
          : Promise.resolve(false);
        return releasePromise;
      }
    } catch (error) {
      setLoopPeerAvailable(false);
      managedServerProcess?.kill();
      if (managedServerProcess?.lifecycle) await managedServerProcess.lifecycle.catch(() => undefined);
      const normalizedError = error instanceof Error ? error : new Error(String(error));
      deps.logError("opencode-subagent-server-unavailable", {
        runId: options.runId,
        error: normalizedError.message,
      });
      return {
        connection: null,
        endpointSource: "unavailable",
        error: normalizedError,
        dispose: () => undefined,
      };
    }
  };
}
