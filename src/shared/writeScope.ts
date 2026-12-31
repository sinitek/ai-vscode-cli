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

export type WriteScope = {
  conflictGroup?: string;
  writeFiles?: string[];
};

export function getWriteScopeConflict(
  left: WriteScope,
  right: WriteScope,
): { reason: "conflictGroup" | "writeFiles"; value: string } | null {
  const leftConflictGroup = normalizeConflictGroup(left.conflictGroup);
  const rightConflictGroup = normalizeConflictGroup(right.conflictGroup);
  if (leftConflictGroup && rightConflictGroup && leftConflictGroup === rightConflictGroup) {
    return {
      reason: "conflictGroup",
      value: leftConflictGroup,
    };
  }

  const leftFiles = normalizeWriteFiles(left.writeFiles);
  const rightFiles = normalizeWriteFiles(right.writeFiles);
  for (const leftFile of leftFiles) {
    for (const rightFile of rightFiles) {
      if (writeFilePathsOverlap(leftFile, rightFile)) {
        return {
          reason: "writeFiles",
          value: leftFile === rightFile ? leftFile : `${leftFile} <-> ${rightFile}`,
        };
      }
    }
  }

  return null;
}
