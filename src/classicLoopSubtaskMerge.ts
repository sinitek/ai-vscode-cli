import { isDeepStrictEqual } from "node:util";
import type { LoopSubtaskRecord, LoopTaskRecord } from "./loopTaskStore";

const classicSubtaskSource = Symbol("classicSubtaskSource");
type ClassicSubtaskSource = {
  taskId: string;
  version: number;
  members: ReadonlyMap<string, LoopSubtaskRecord>;
  activeIds: readonly string[];
};
type SourcedClassicSubtask = LoopSubtaskRecord & { [classicSubtaskSource]?: ClassicSubtaskSource };

function classicActiveIds(task: Partial<Pick<LoopTaskRecord, "activeSubtaskIds" | "activeSubtaskId">>): readonly string[] {
  const ids = task.activeSubtaskIds ?? [];
  return task.activeSubtaskId && !ids.includes(task.activeSubtaskId) ? [task.activeSubtaskId, ...ids] : ids;
}

/** Keep the read snapshot through callers' object spreads without adding fields to stored JSON. */
export function rememberClassicSubtaskSource(task: LoopTaskRecord): LoopTaskRecord {
  if (task.schedulingMode === "event_driven" || !task.subTasks.length) return task;
  const source: ClassicSubtaskSource = {
    taskId: task.id,
    version: task.updatedAt,
    members: new Map(structuredClone(task.subTasks).map(row => [row.id, row])),
    activeIds: [...classicActiveIds(task)],
  };
  return { ...task, subTasks: task.subTasks.map(row => ({ ...row, [classicSubtaskSource]: source })) };
}

function classicSubtaskState(row: LoopSubtaskRecord) {
  const { [classicSubtaskSource]: _source, executionSession, communicationFile, updatedAt, ...state } = row as SourcedClassicSubtask;
  return {
    executionSession, communicationFile, updatedAt,
    state: Object.fromEntries(Object.entries(state).filter(([, value]) => value !== undefined)),
  };
}

function isSameClassicDispatch(current: LoopSubtaskRecord, original: LoopSubtaskRecord): boolean {
  return current.classicAttemptId === original.classicAttemptId
    && (current.classicAttemptId !== undefined || current.status !== "pending"
      || (original.status === "pending" && current.updatedAt === original.updatedAt));
}

/** Commit compatible metadata independently and keep each execution result as a unit. */
function mergeClassicSubtaskChange(current: LoopSubtaskRecord, base: LoopSubtaskRecord, incoming: LoopSubtaskRecord): LoopSubtaskRecord {
  if (!isSameClassicDispatch(current, base)) return current;
  const original = classicSubtaskState(base);
  const latest = classicSubtaskState(current);
  const proposed = classicSubtaskState(incoming);
  const stateUnchanged = isDeepStrictEqual(latest.state, original.state);

  const executionSession = isDeepStrictEqual(latest.executionSession, original.executionSession)
    ? proposed.executionSession : latest.executionSession;
  const communicationFile = latest.communicationFile === original.communicationFile
    ? proposed.communicationFile : latest.communicationFile;
  const accepted = stateUnchanged || !isDeepStrictEqual(executionSession, latest.executionSession)
    || communicationFile !== latest.communicationFile;
  const updatedAt = accepted && proposed.updatedAt !== undefined
    ? Math.max(latest.updatedAt ?? proposed.updatedAt, proposed.updatedAt) : latest.updatedAt;
  return { ...(stateUnchanged ? incoming : current), executionSession, communicationFile, updatedAt };
}

function mergeUntrackedClassicSubtaskChange(current: LoopSubtaskRecord, incoming: LoopSubtaskRecord): LoopSubtaskRecord {
  const sourceIsNotNewer = incoming.updatedAt === undefined || current.updatedAt === undefined
    || incoming.updatedAt <= current.updatedAt;
  if (!sourceIsNotNewer) return incoming;
  return {
    ...current,
    executionSession: current.executionSession ?? incoming.executionSession,
    communicationFile: current.communicationFile ?? incoming.communicationFile,
  };
}

/** Rebase a classic member patch against its read snapshot and the committed task. */
export function rebaseClassicSubtaskPatch(existing: LoopTaskRecord, patch: Partial<LoopTaskRecord>): Partial<LoopTaskRecord> {
  const incoming = patch.subTasks;
  if (!Array.isArray(incoming) || !incoming.length) return patch;
  const latest = new Map(existing.subTasks.map(row => [row.id, row]));
  const sourceOf = (row: SourcedClassicSubtask) => {
    const source = row[classicSubtaskSource];
    return source?.taskId === existing.id ? source : undefined;
  };
  const staleSource = incoming.map(sourceOf).find(source => source && source.version !== existing.updatedAt);
  const subTasks = incoming.flatMap(row => {
    const current = latest.get(row.id);
    const source = sourceOf(row);
    const base = source?.members.get(row.id);
    if (base && source?.version !== existing.updatedAt) {
      return current ? [mergeClassicSubtaskChange(current, base, row)] : [];
    }
    // JSON copies lose in-memory provenance. With no newer member timestamp,
    // accept only independent metadata and retain the committed execution result.
    if (!source && current) {
      return [mergeUntrackedClassicSubtaskChange(current, row)];
    }
    return [row];
  });
  if (!staleSource && incoming.every(row => !!sourceOf(row))) return { ...patch, subTasks };

  const selected = new Map(subTasks.map(row => [row.id, row]));
  for (const current of existing.subTasks) {
    if (selected.has(current.id)) continue;
    const original = staleSource?.members.get(current.id);
    if (!original || !isDeepStrictEqual(classicSubtaskState(current), classicSubtaskState(original))) {
      subTasks.push(current);
      selected.set(current.id, current);
    }
  }
  if (!staleSource || !Array.isArray(patch.activeSubtaskIds) || (patch.status && patch.status !== "running")) return { ...patch, subTasks };

  const originalIds = new Set(staleSource.activeIds);
  const proposedIds = new Set(classicActiveIds(patch));
  const activeIds = new Set(classicActiveIds(existing));
  const canChangeActivity = (id: string) => {
    const current = latest.get(id);
    const original = staleSource.members.get(id);
    return !current || !!original && isSameClassicDispatch(current, original);
  };
  for (const id of originalIds) {
    if (!proposedIds.has(id) && canChangeActivity(id)) activeIds.delete(id);
  }
  for (const id of proposedIds) {
    const merged = selected.get(id);
    if (!originalIds.has(id) && merged && merged.status !== "completed" && merged.status !== "skipped"
      && canChangeActivity(id)) activeIds.add(id);
  }
  const activeSubtaskIds = [...activeIds];
  return { ...patch, subTasks, activeSubtaskIds, activeSubtaskId: activeSubtaskIds[0] ?? null };
}
