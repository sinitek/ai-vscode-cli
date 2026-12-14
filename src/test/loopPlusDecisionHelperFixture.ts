import assert = require("node:assert/strict");
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { LoopPlusDecisionHelperContext } from "../loopPlusDecisionHelper";

export const decisionHelperEntry = path.join(__dirname, "../loopPlusDecisionHelper.js");

export function helperContextFromPrompt(prompt: string): LoopPlusDecisionHelperContext {
  const marker = "LOOP_PLUS_DECISION_HELPER_CONTEXT\n```json\n";
  const start = prompt.indexOf(marker);
  assert.ok(start >= 0, "missing decision helper context");
  const jsonStart = start + marker.length;
  const jsonEnd = prompt.indexOf("\n```", jsonStart);
  assert.ok(jsonEnd > jsonStart);
  return JSON.parse(prompt.slice(jsonStart, jsonEnd)) as LoopPlusDecisionHelperContext;
}

export function withDecisionHelperHome<T>(run: (home: string) => T): T {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "loop-plus-decision-helper-"));
  fs.mkdirSync(path.join(home, ".sinitek_cli"), { recursive: true });
  fs.writeFileSync(path.join(home, ".sinitek_cli", "settings.json"), JSON.stringify({ historyRetentionDays: 1 }));
  try {
    return run(home);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

export function invokeDecisionHelper(home: string, args: string[], input: unknown) {
  const text = typeof input === "string" ? input : JSON.stringify(input);
  const options = {
    encoding: "utf8" as const,
    timeout: 20000,
    env: { ...process.env, HOME: home, USERPROFILE: home },
  };
  const argv = [decisionHelperEntry, ...args];
  // macOS 上 spawnSync 通过管道传入大段 UTF-8 文本时偶发超时。保留完整输入和真实 CLI。
  if (process.platform === "darwin" && Buffer.byteLength(text) > 64 * 1024) {
    const file = path.join(home, "decision-stdin.json");
    fs.writeFileSync(file, text);
    const fd = fs.openSync(file, "r");
    try {
      return spawnSync(process.execPath, argv, { ...options, stdio: [fd, "pipe", "pipe"] });
    } finally {
      fs.closeSync(fd);
      fs.unlinkSync(file);
    }
  }
  return spawnSync(process.execPath, argv, { ...options, input: text });
}
