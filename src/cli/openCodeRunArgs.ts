export function buildOpenCodeRunArgs(
  sharedArgs: readonly string[],
  sessionId: string | null,
  prompt: string | undefined,
  serverUrl?: string,
): string[] {
  const hasRunSubcommand = sharedArgs[0] === "run";
  const runArgs = hasRunSubcommand ? [...sharedArgs] : ["run", ...sharedArgs];
  if (!runArgs.includes("--format") && !runArgs.some((arg) => arg.startsWith("--format="))) {
    runArgs.splice(2, 0, "--format", "json");
  }
  if (!runArgs.includes("--print-logs")) {
    const formatIndex = runArgs.findIndex((arg) => arg === "--format" || arg.startsWith("--format="));
    const insertAt = formatIndex >= 0
      ? formatIndex + (runArgs[formatIndex] === "--format" ? 2 : 1)
      : Math.min(2, runArgs.length);
    runArgs.splice(insertAt, 0, "--print-logs");
  }
  const hasAttach = runArgs.some((arg) => arg === "--attach" || arg.startsWith("--attach="));
  const normalizedServerUrl = typeof serverUrl === "string" ? serverUrl.trim().replace(/\/+$/u, "") : "";
  let nextArgs = runArgs;
  if (normalizedServerUrl) {
    nextArgs = runArgs.filter((arg, index, args) => (
      arg !== "--port"
      && !arg.startsWith("--port=")
      && args[index - 1] !== "--port"
    ));
    if (!hasAttach) nextArgs.push("--attach", normalizedServerUrl);
  }
  const sessionArgs = sessionId && !nextArgs.includes("--session") && !nextArgs.includes("-s")
    ? [...nextArgs, "--session", sessionId]
    : nextArgs;
  return prompt === undefined ? sessionArgs : [...sessionArgs, prompt];
}

/** Attach clients may use the managed server capability only for its own URL. */
export function usesOpenCodeAttachEndpoint(args: readonly string[], serverUrl: string): boolean {
  const separator = args.indexOf("--");
  const options = separator === -1 ? args : args.slice(0, separator);
  const endpoints = options.flatMap((arg, index) => arg === "--attach" ? [options[index + 1] ?? ""]
    : arg.startsWith("--attach=") ? [arg.slice("--attach=".length)] : []);
  return endpoints.length === 1 && endpoints[0] === serverUrl.trim().replace(/\/+$/u, "");
}

export function applyOpenCodeServerAuthEnvironment(
  envOverrides: Record<string, string> | undefined,
  authorization: string | undefined,
): Record<string, string> {
  const nextEnvOverrides = { ...envOverrides };
  if (!authorization?.startsWith("Basic ")) {
    return nextEnvOverrides;
  }
  const credentials = Buffer.from(authorization.slice("Basic ".length), "base64").toString("utf8");
  const separatorIndex = credentials.indexOf(":");
  if (separatorIndex >= 0) {
    nextEnvOverrides.OPENCODE_SERVER_USERNAME = credentials.slice(0, separatorIndex);
    nextEnvOverrides.OPENCODE_SERVER_PASSWORD = credentials.slice(separatorIndex + 1);
  }
  return nextEnvOverrides;
}
