import { createHash } from "crypto";

import { LEGACY_SCAFFOLD_MEMORY_TEMPLATES } from "./legacyScaffoldMemoryTemplates";
import {
  readMemoryHotFiles,
  readPitfallsMemoryFile,
  type MemoryLayer,
  type MemoryHotFileSnapshot,
  type MemorySourceFileId,
  type SupplementalMemoryFileSnapshot,
  stripMemoryFrontMatter,
  writeGeneratedMemoryArtifact,
  writeGeneratedMemoryJson,
} from "./memoryFiles";
import type { WorkspaceMemoryPaths } from "./memoryPaths";

export type MemoryObservation = {
  id: string;
  fileId: MemorySourceFileId;
  layer: MemoryLayer;
  title: string;
  summary: string;
  sourcePath: string;
  contentHash: string;
  readCost: number;
  updatedAt: string | null;
  keywords: string[];
};

export type WorkspaceMemoryIndex = {
  generatedAt: string;
  sourceFiles: Array<{
    fileId: MemorySourceFileId;
    title: string;
    relativePath: string;
    updatedAt: string | null;
    observationCount: number;
  }>;
  observations: MemoryObservation[];
};

type WorkspaceMemorySourceFile = WorkspaceMemoryIndex["sourceFiles"][number];

type MemorySection = {
  title: string;
  body: string;
};

type MemorySourceSnapshot = MemoryHotFileSnapshot | SupplementalMemoryFileSnapshot;

type MarkdownBlock = { lines: string[]; fenced: boolean };
type MarkdownSection = { heading: string; level: number; scope: string; blocks: MarkdownBlock[] };

function splitMarkdownSections(content: string): MarkdownSection[] {
  const headings: string[] = [];
  let section: MarkdownSection = { heading: "", level: 0, scope: "", blocks: [] };
  const sections = [section];
  let lines: string[] = [];
  let fence: string | undefined;
  const flush = (fenced = false): void => {
    if (lines.length > 0) {
      section.blocks.push({ lines, fenced });
      lines = [];
    }
  };

  for (const line of content.split(/\r?\n/u)) {
    const fenceLine = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (fence) {
      lines.push(line);
      if (fenceLine && fenceLine[1].startsWith(fence) && !fenceLine[2].trim()) {
        flush(true);
        fence = undefined;
      }
      continue;
    }
    if (fenceLine) {
      flush();
      fence = fenceLine[1];
      lines.push(line);
      continue;
    }

    const heading = /^(#{1,6})[ \t]+(\S.*)$/u.exec(line);
    if (heading) {
      flush();
      const level = heading[1].length;
      headings.length = level;
      headings[level - 1] = heading[2].trim();
      section = { heading: line, level, scope: JSON.stringify(headings), blocks: [] };
      sections.push(section);
    } else if (line.trim()) {
      lines.push(line);
    } else {
      flush();
    }
  }
  flush(Boolean(fence));
  return sections;
}

const LEGACY_SECTIONS = new Map(
  Object.entries(LEGACY_SCAFFOLD_MEMORY_TEMPLATES).map(([fileId, template]) => [
    fileId,
    new Map(splitMarkdownSections(stripMemoryFrontMatter(template)).map((section) => [section.scope, section])),
  ]),
);

function withoutTemplateBlock(block: MarkdownBlock, known: MarkdownBlock): MarkdownBlock {
  const { lines, fenced } = block;
  if (fenced !== known.fenced || (fenced && lines.length !== known.lines.length)) {
    return block;
  }
  const start = lines.findIndex((_, offset) =>
    known.lines.every((line, lineIndex) => lines[offset + lineIndex] === line),
  );
  if (start >= 0) {
    return { ...block, lines: [...lines.slice(0, start), ...lines.slice(start + known.lines.length)] };
  }
  if (known.lines.length < 2 || !known.lines.every((line) => line.startsWith("- "))) {
    return block;
  }

  // A project may add its own bullets between the old bullets. Require the complete old list.
  const matched = new Set<number>();
  for (const [index, line] of lines.entries()) {
    if (line === known.lines[matched.size]) {
      matched.add(index);
    }
  }
  return matched.size === known.lines.length
    ? { ...block, lines: lines.filter((_, index) => !matched.has(index)) }
    : block;
}

function stripLegacyScaffoldGuidance(fileId: MemorySourceFileId, content: string): string {
  const legacy = LEGACY_SECTIONS.get(fileId);
  const sections = splitMarkdownSections(content);
  const retained: string[] = [];
  let changed = false;

  for (const [index, section] of sections.entries()) {
    const template = legacy?.get(section.scope);
    const blocks = section.blocks.map((block) => {
      const remainder = template?.blocks.reduce(withoutTemplateBlock, block) ?? block;
      changed ||= remainder !== block;
      return remainder.lines.join("\n");
    }).filter(Boolean);

    // Empty third-level template headings would become text in the parent observation.
    const next = sections[index + 1];
    if (template && section.level === 3 && !blocks.length && (!next || next.level <= section.level)) {
      changed = true;
      continue;
    }
    retained.push(section.heading, ...blocks);
  }
  return changed ? retained.filter(Boolean).join("\n\n") : content;
}

function compactWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function shorten(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, Math.max(0, maxLength - 1)).trimEnd()}...`;
}

function stripPrimaryHeading(content: string): string {
  return content.replace(/^#\s+[^\n]+\n?/u, "").trim();
}

function parseMemorySections(title: string, content: string): MemorySection[] {
  const body = stripPrimaryHeading(content);
  if (!body) {
    return [];
  }
  const lines = body.split(/\r?\n/);
  const sections: MemorySection[] = [];
  let currentTitle = title;
  let currentLines: string[] = [];
  let sawSectionHeading = false;

  const pushCurrent = (): void => {
    const normalizedBody = compactWhitespace(currentLines.join("\n"));
    if (!normalizedBody) {
      currentLines = [];
      return;
    }
    sections.push({ title: currentTitle, body: normalizedBody });
    currentLines = [];
  };

  lines.forEach((line) => {
    const matchedHeading = line.match(/^##\s+(.+)$/u);
    if (matchedHeading) {
      pushCurrent();
      currentTitle = matchedHeading[1].trim() || title;
      sawSectionHeading = true;
      return;
    }
    currentLines.push(line);
  });
  pushCurrent();

  if (!sawSectionHeading && sections.length > 0) {
    return sections.map((section) => ({
      title,
      body: section.body,
    }));
  }
  return sections;
}

function buildHash(value: string): string {
  return createHash("sha1").update(value).digest("hex");
}

function slugifyAnchor(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

function extractKeywords(value: string): string[] {
  const seen = new Set<string>();
  const tokens = value.match(/[\p{L}\p{N}_-]+/gu) ?? [];
  tokens.forEach((token) => {
    const normalized = token.toLowerCase();
    const hasHan = /\p{Script=Han}/u.test(normalized);
    if (!hasHan && normalized.length < 2) {
      return;
    }
    seen.add(normalized);
  });
  return [...seen];
}

function estimateReadCost(value: string): number {
  return Math.max(1, Math.ceil(value.length / 4));
}

function buildObservation(file: MemorySourceSnapshot, section: MemorySection): MemoryObservation {
  const summary = shorten(section.body, 320);
  const anchor = slugifyAnchor(section.title);
  const sourcePath = anchor
    ? `${file.relativePath}#${anchor}`
    : file.relativePath;
  const contentHash = buildHash(`${section.title}\n${summary}`);
  return {
    id: `mem-${contentHash.slice(0, 12)}`,
    fileId: file.id,
    layer: file.layer,
    title: section.title,
    summary,
    sourcePath,
    contentHash,
    readCost: estimateReadCost(summary),
    updatedAt: file.updatedAt,
    keywords: extractKeywords(`${section.title}\n${summary}`),
  };
}

export function buildWorkspaceMemoryIndex(paths: WorkspaceMemoryPaths): WorkspaceMemoryIndex {
  const files = [...readMemoryHotFiles(paths), readPitfallsMemoryFile(paths)];
  const sourceFiles: WorkspaceMemorySourceFile[] = [];
  const observations: MemoryObservation[] = [];
  for (const file of files) {
    if (file.sanitizedContent === null) {
      continue;
    }
    const body = stripLegacyScaffoldGuidance(file.id, file.sanitizedContent);
    const sections = parseMemorySections(file.title, body);
    for (const section of sections) {
      observations.push(buildObservation(file, section));
    }
    sourceFiles.push({
      fileId: file.id,
      title: file.title,
      relativePath: file.relativePath,
      updatedAt: file.updatedAt,
      observationCount: sections.length,
    });
  }
  return {
    generatedAt: new Date().toISOString(),
    sourceFiles,
    observations,
  };
}

function buildIndexMarkdown(index: WorkspaceMemoryIndex): string {
  const lines = [
    "# Memory Index",
    "",
    `Generated at: ${index.generatedAt}`,
    "",
    "## Source Files",
  ];
  index.sourceFiles.forEach((file) => {
    lines.push(`- ${file.title}: \`${file.relativePath}\` (${file.observationCount} observations)`);
  });
  lines.push("");
  lines.push(`Total observations: ${index.observations.length}`);
  return lines.join("\n");
}

function buildRecallIndexMarkdown(index: WorkspaceMemoryIndex): string {
  const lines = [
    "# Recall Index",
    "",
    `Generated at: ${index.generatedAt}`,
    "",
  ];
  index.sourceFiles.forEach((file) => {
    lines.push(`## ${file.title}`);
    const matched = index.observations.filter((item) => item.fileId === file.fileId);
    if (!matched.length) {
      lines.push("- No observations yet.");
      lines.push("");
      return;
    }
    matched.forEach((item) => {
      lines.push(`- [${item.id}] ${item.title}: ${item.summary}`);
    });
    lines.push("");
  });
  return lines.join("\n").trimEnd();
}

export function writeWorkspaceMemoryIndex(paths: WorkspaceMemoryPaths, index: WorkspaceMemoryIndex): void {
  writeGeneratedMemoryArtifact(paths, "index.md", buildIndexMarkdown(index));
  writeGeneratedMemoryArtifact(paths, "recall-index.md", buildRecallIndexMarkdown(index));
  writeGeneratedMemoryArtifact(
    paths,
    "observations.jsonl",
    index.observations.map((item) => JSON.stringify(item)).join("\n"),
  );
  writeGeneratedMemoryJson(paths, "manifest.json", {
    generatedAt: index.generatedAt,
    observationCount: index.observations.length,
    sourceFiles: index.sourceFiles,
  });
}
