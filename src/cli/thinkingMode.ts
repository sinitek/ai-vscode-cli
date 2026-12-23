import type { CliName, ThinkingMode } from "./types";

export function normalizeThinkingModeForCli(
  cli: CliName,
  mode: ThinkingMode,
  source: "preference" | "vscode" = "preference",
): ThinkingMode {
  if (cli === "codex" && mode === "off") {
    return "low";
  }

  if (source === "vscode") {
    // Keep the legacy setting mappings. OpenCode role variants and Pi's
    // explicit native levels use the preference path.
    if (cli === "opencode" && mode === "off") return "low";
    if (mode === "max" && (cli === "opencode" || cli === "pi")) return "high";
    if (cli === "pi" && mode === "xhigh") return "high";
  } else if (cli === "dsh" && mode === "off") {
    return "high";
  }

  return mode;
}
