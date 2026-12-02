import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { isLoopPlusReviewText, LOOP_PLUS_REVIEW_MAX_FILE_BYTES, safeReviewPath } from "../loopPlusReviewScope";

export async function committedText(root: string, base: string, path: string): Promise<string> {
  const { stdout } = await promisify(execFile)("git", ["--no-replace-objects", "-C", root, "cat-file", "blob", `${base}:${path}`], {
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1" }, timeout: 750, maxBuffer: LOOP_PLUS_REVIEW_MAX_FILE_BYTES, encoding: "buffer", windowsHide: true,
  });
  const text = new TextDecoder("utf-8", { fatal: true }).decode(stdout);
  if (!isLoopPlusReviewText(text)) throw new Error("unsupported baseline");
  return text;
}

export function publicModulePaths(manifest: string): string[] {
  const value = JSON.parse(manifest);
  if (value?.private === true || typeof value?.name !== "string" || !value.name) return [];
  const entries: unknown[] = typeof value.exports === "string" ? [value.exports] : Object.entries(value.exports ?? {})
    .filter(([key]) => key === "." || (key.startsWith("./") && safeReviewPath(key.slice(2))))
    .map(([, target]) => target);
  const paths = new Set<string>();
  for (const target of entries) {
    if (typeof target !== "string" || !target.startsWith("./")) continue;
    const path = target.slice(2);
    if (safeReviewPath(path) && (path.endsWith(".mjs") || (value.type === "module" && !path.includes("/") && path.endsWith(".js")))) paths.add(path);
  }
  return paths.size <= 12 ? [...paths] : [];
}

export async function checkPublicModule(isolated: string, slot: string) {
  const { stdout } = await promisify(execFile)(process.execPath, ["--no-warnings", "--experimental-vm-modules", join(__dirname, "loopPlusPublicModuleWorker.js"), slot], {
    cwd: isolated, timeout: 2000, maxBuffer: 1024, env: { ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true,
  });
  const result = /^(default|named|both) (pass|fail)\n$/u.exec(stdout);
  if (!result) throw new Error("missing same-version export check");
  const kind = result[1] === "both" ? "默认及命名" : result[1] === "named" ? "命名" : "默认";
  return { criterion: `核对本项公共模块的${kind}导出名对基线消费者的兼容性。需求明确允许的破坏性变更由主审裁决。`,
    evidence: `Node ES 模块链接检查（${kind}导出名兼容性）：${result[2] === "pass" ? "通过" : "失败"}。运行时语义另验。` };
}
