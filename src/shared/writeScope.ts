export function normalizeWriteFiles(value: unknown): string[] {
  return Array.from(new Set(normalizeDeclaredWriteFiles(value).map(file => file.toLowerCase())));
}

export function normalizeDeclaredWriteFiles(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const normalized = value
    .map((item) => normalizeWriteFilePath(item))
    .filter((item): item is string => Boolean(item));
  return Array.from(new Set(normalized));
}

export function normalizeConflictGroup(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const normalized = value.trim().replace(/\s+/g, " ").toLowerCase();
  return normalized || null;
}

export function writeFilePathsOverlap(left: string, right: string): boolean {
  if (left === right) {
    return true;
  }
  return isPathAncestor(left, right) || isPathAncestor(right, left);
}

function normalizeWriteFilePath(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  // Compatibility with decisions that put a no-write declaration in the path list.
  if (!trimmed || /^只读审计[，,]\s*不修改(?:工作区)?文件[。.]?$/u.test(trimmed)) {
    return null;
  }
  const normalized = trimmed
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/\.\//g, "/")
    .replace(/\/$/, "");
  return normalized || null;
}

function isPathAncestor(parent: string, child: string): boolean {
  return Boolean(parent && child.startsWith(`${parent}/`));
}
