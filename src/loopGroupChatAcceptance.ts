import type { LoopGroupChatSegment } from "./loopGroupChat";
import { buildLoopPlusFinishEventId, type LoopPlusSeenAttempt } from "./loopPlusScheduler";

const ACCEPTANCE_METADATA_PATTERN = /<!-- loop-plus-acceptance:([^\n]*?) -->/gu;
const ACCEPTANCE_TIME_PATTERN = /(?:^|\n)<!-- loop-plus-acceptance-at:([^\n]*?) -->$/u;
const ACCEPTANCE_PASSED_VERDICT = "**整体验收结果：✅ 通过**";
const ACCEPTANCE_FAILED_VERDICT = "**整体验收结果：❌ 未通过**";

export function buildLoopGroupChatAcceptanceMetadata(eventIds: readonly string[]): string {
  return `<!-- loop-plus-acceptance:${encodeURIComponent(JSON.stringify(eventIds))} -->`;
}

export function appendLoopGroupChatAcceptanceTime(body: string, timestamp: number): string {
  return `${body}\n\n<!-- loop-plus-acceptance-at:${new Date(timestamp).toISOString()} -->`;
}

export function readLoopGroupChatAcceptanceTime(body: string): string | null {
  const time = body.match(ACCEPTANCE_TIME_PATTERN)?.[1];
  if (!time) return null;
  const timestamp = Date.parse(time);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === time ? time : null;
}

export function stripLoopGroupChatAcceptanceMetadata(body: string): string {
  return body.replace(ACCEPTANCE_TIME_PATTERN, "").replace(ACCEPTANCE_METADATA_PATTERN, "").trim();
}

export function readLoopGroupChatAcceptanceEventIds(body: string): string[] | null {
  const metadata = Array.from(body.matchAll(ACCEPTANCE_METADATA_PATTERN));
  if (metadata.length === 0) return null;
  const eventIds: string[] = [];
  try {
    for (const [, encoded] of metadata) {
      const parsed: unknown = JSON.parse(decodeURIComponent(encoded));
      if (!Array.isArray(parsed) || !parsed.every((eventId) => typeof eventId === "string" && eventId.length > 0)) {
        return [];
      }
      eventIds.push(...parsed);
    }
    return eventIds;
  } catch {
    return [];
  }
}

export type LoopGroupChatAcceptanceAnchors = {
  byParticipantId: Map<string, string>;
  bySegmentIndex: Map<number, string>;
  bySegmentEntryIndex: Map<number, Map<number, string>>;
};

type AcceptanceEntry = {
  title: string;
  body: string;
};

export function splitLoopGroupChatAcceptanceEntries(body: string): { preamble: string; entries: AcceptanceEntry[] } {
  const headings = Array.from(body.matchAll(/^\*\*子任务：(.+)\*\*[ \t]*$/gmu));
  const preamble = body.slice(0, headings[0]?.index ?? body.length);
  const entries = headings.map((heading, index) => {
    const start = heading.index ?? 0;
    const end = headings[index + 1]?.index ?? body.length;
    return { title: heading[1].trim(), body: body.slice(start, end).replace(/^\*\*子任务：/u, "**") };
  });
  return { preamble, entries };
}

export function getLoopGroupChatAcceptanceSummary(
  preamble: string,
  entries: readonly AcceptanceEntry[],
  fallbackTitles: readonly string[] = [],
): { passed: boolean; titles: string[] } | null {
  const verdict = entries.length > 1
    ? preamble.trim()
    : entries.length === 1
      ? entries[0].body.split("\n").slice(1).find((line) => line.trim())?.trim()
      : preamble.split("\n").find((line) => line.trim().startsWith("**整体验收结果："))?.trim();
  if (verdict !== ACCEPTANCE_PASSED_VERDICT && verdict !== ACCEPTANCE_FAILED_VERDICT) return null;
  const titles = fallbackTitles.length > 0 ? fallbackTitles : entries.map((entry) => (
    entry.title === "主任务验收" ? "" : entry.title
  ));
  return {
    passed: verdict === ACCEPTANCE_PASSED_VERDICT,
    titles: titles.map((title) => unescapeAcceptanceTitle(title.trim())).filter(Boolean),
  };
}

/** @deprecated Use getLoopGroupChatAcceptanceSummary for pass/fail-aware rendering. */
export function getLoopGroupChatPassedAcceptanceTitles(
  preamble: string,
  entries: readonly AcceptanceEntry[],
  fallbackTitles: readonly string[] = [],
): string[] {
  const summary = getLoopGroupChatAcceptanceSummary(preamble, entries, fallbackTitles);
  return summary?.passed ? summary.titles : [];
}

function unescapeAcceptanceTitle(title: string): string {
  return title.replace(/\\([\\`*_[\]<>|#])/gu, "$1");
}

function legacyEntryTitles(entry: AcceptanceEntry): string[] {
  return unescapeAcceptanceTitle(entry.title)
    .split("、")
    .map((title) => title.trim())
    .filter(Boolean);
}

export function buildLoopGroupChatAcceptanceAnchors(
  segments: readonly LoopGroupChatSegment[],
  participants: readonly { id: string; title: string }[],
  attempts?: readonly LoopPlusSeenAttempt[],
): LoopGroupChatAcceptanceAnchors {
  const byParticipantId = new Map<string, string>();
  const bySegmentIndex = new Map<number, string>();
  const bySegmentEntryIndex = new Map<number, Map<number, string>>();
  const reviewedEvents = new Map<string, string>();
  for (const attempt of attempts ?? []) {
    if (attempt.disposition === "reviewed") {
      reviewedEvents.set(attempt.subtaskId, buildLoopPlusFinishEventId(attempt.subtaskId, attempt.attemptId));
    }
  }
  const titles = participants.map((participant) => ({
    ...participant,
    title: participant.title.replace(/^子任务\s+\d+[：:]\s*/u, "").replace(/\s+/gu, " ").trim(),
  }));
  const matchedEntries = new Map<string, { segmentIndex: number; entryIndex: number }>();
  segments.forEach((segment, index) => {
    if (segment.kind !== "main-turn" || segment.heading !== "验收结果") return;
    const { entries } = splitLoopGroupChatAcceptanceEntries(segment.body);
    const hasMetadata = readLoopGroupChatAcceptanceEventIds(segment.body) !== null;
    if (hasMetadata) {
      const entryBodies = entries.length > 0 ? entries.map((entry) => entry.body) : [segment.body];
      entryBodies.forEach((body, entryIndex) => {
        const eventIds = readLoopGroupChatAcceptanceEventIds(body) ?? [];
        for (const participant of participants) {
          const eventId = reviewedEvents.get(participant.id);
          if (eventId && eventIds.includes(eventId)) matchedEntries.set(participant.id, { segmentIndex: index, entryIndex });
        }
      });
      return;
    }
    entries.forEach((entry, entryIndex) => {
      const entryTitles = legacyEntryTitles(entry);
      for (const participant of titles) {
        if (!reviewedEvents.has(participant.id) || !participant.title) continue;
        if (titles.some((other) => other.id !== participant.id && other.title === participant.title)) continue;
        if (entryTitles.includes(participant.title)) {
          matchedEntries.set(participant.id, { segmentIndex: index, entryIndex });
        }
      }
    });
  });

  const matchedBySegment = new Map<number, Map<number, string[]>>();
  matchedEntries.forEach(({ segmentIndex, entryIndex }, participantId) => {
    const segmentEntries = matchedBySegment.get(segmentIndex) ?? new Map<number, string[]>();
    const participantIds = segmentEntries.get(entryIndex) ?? [];
    participantIds.push(participantId);
    segmentEntries.set(entryIndex, participantIds);
    matchedBySegment.set(segmentIndex, segmentEntries);
  });
  matchedBySegment.forEach((entries, segmentIndex) => {
    const hasMultipleEntries = splitLoopGroupChatAcceptanceEntries(segments[segmentIndex].body).entries.length > 1;
    entries.forEach((participantIds, entryIndex) => {
      const anchor = hasMultipleEntries
        ? `loop-plus-acceptance-${segmentIndex}-item-${entryIndex}`
        : `loop-plus-acceptance-${segmentIndex}`;
      for (const participantId of participantIds) byParticipantId.set(participantId, anchor);
      if (hasMultipleEntries) {
        const segmentAnchors = bySegmentEntryIndex.get(segmentIndex) ?? new Map<number, string>();
        segmentAnchors.set(entryIndex, anchor);
        bySegmentEntryIndex.set(segmentIndex, segmentAnchors);
      } else {
        bySegmentIndex.set(segmentIndex, anchor);
      }
    });
  });
  return { byParticipantId, bySegmentIndex, bySegmentEntryIndex };
}
