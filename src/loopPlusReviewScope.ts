export const LOOP_PLUS_REVIEW_MAX_FILE_BYTES = 24 * 1024;

export type LocalReviewFile = Readonly<{ path: string; check: "preview-heading" | "public-esm" | "delivery-source" | "text-file" | "path-state" }>;
export type LoopPlusReviewScope = Readonly<{ output: "acceptance-check-results"; planId: string; checks: readonly string[]; previewFiles: readonly LocalReviewFile[] }>;

export function safeReviewPath(path: string): boolean {
  return path.length <= 240 && path.split("/").every(part => /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(part) && !part.endsWith(".")
    && !/(?:^|[._-])(?:env|secrets?|credentials?|auth|logs?|node_modules|dist)(?:$|[._-])|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part));
}

export function safeDeclaredReviewPath(path: string): boolean {
  return path === ".tmp" || path === ".gitignore" || safeReviewPath(path) || (path.startsWith(".tmp/") && safeReviewPath(path.slice(5)));
}

export function captureReviewOutputScope(prompt: string, checks: readonly string[] | undefined, planId: string): LoopPlusReviewScope | undefined {
  if (!checks || checks.includes("other") || prompt.length > 16_384) return undefined;
  const paths = new Set<string>();
  for (const match of prompt.matchAll(/(?:^|[\s`“「（(、，,])([A-Za-z0-9][A-Za-z0-9._/-]*\.md)(?=$|[\s`”」），。、,;)])/gu)) {
    const path = match[1];
    if (!safeReviewPath(path)) return undefined;
    paths.add(path);
    if (paths.size > 12) return undefined;
  }
  return Object.freeze({ output: "acceptance-check-results", planId, checks: Object.freeze([...checks]), previewFiles: Object.freeze([...paths].map(path => Object.freeze({ path, check: "preview-heading" as const }))) });
}

export function isLoopPlusReviewText(text: string): boolean {
  return text.trim().length > 0 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)
    && !/(?:-----BEGIN |\b(?:sk|ghp|gho|xoxb|xoxp)[-_][a-z0-9_-]{8,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}|\b(?:bearer|basic)\s+[a-z\d/+_=-]{8,}|(?:api[ _-]?key|access[ _-]?token|password|passwd|private[ _-]?key|secret|authorization|cookie)["']?\s*[:=]|:\/\/[^\s/@:]+:[^\s/@]+@)/iu.test(text);
}

