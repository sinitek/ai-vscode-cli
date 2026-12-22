import { appendMemoryEntryIfAbsent, appendPitfallRecord, ensureMemoryWorkspaceScaffold, stripMemoryPrivateBlocks } from "./memoryFiles";
import { buildWorkspaceMemoryIndex, writeWorkspaceMemoryIndex } from "./memoryIndexer";
import type { WorkspaceMemoryPaths } from "./memoryPaths";

export type PromptRunMemoryCaptureStatus = "end" | "error" | "stopped";

export type PromptRunMemoryCaptureInput = {
  prompt: string;
  assistantResponse: string;
  cli: string;
  status?: PromptRunMemoryCaptureStatus;
  taskRole?: "main" | "subtask";
  loopTaskId?: string;
  loopRound?: number;
  loopSubtaskId?: string;
  capturedAt?: Date;
};

export type PromptRunMemoryCaptureResult = {
  skipped: boolean;
  updatedFiles: string[];
  reason?: string;
};

function compactWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function shorten(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, Math.max(0, maxLength - 1)).trimEnd()}...`;
}

const EVENT_LINE_PATTERN =
  /(?:失败原因|根因|成功方案|可复用方案|关键决策|决定改为|明确决定|迁移|回滚|事故|\b(?:root cause|successful approach|key decision|decided to|rollback|rolled back|incident|migration|migrated)\b)/iu;
const PITFALL_LINE_PATTERN =
  /(?:踩坑|坑点|避坑|报错|错误|失败|阻塞|回滚|事故|异常|缺陷|\b(?:pitfall|gotcha|fail(?:ed|ure)?|error|bug|regression|blocked|rollback|incident|exception)\b)/iu;
const EVENT_CLAIM_PATTERN =
  /^(?:失败原因|根因|成功方案|可复用方案|关键决策|root cause|successful approach|key decision)\s*[:：]|(?:决定改为|明确决定|已(?:完成|执行|实施)(?:迁移|回滚)|迁移了|回滚到|发生了?事故|\b(?:decided to|migrated|rolled back)\b)/iu;
const PITFALL_CLAIM_PATTERN =
  /^(?:踩坑|坑点|pitfall|gotcha)\s*[:：]|(?:(?:出现|发生|触发|导致|遇到|收到|复现了)\s*(?:了|同一|重复|一次|\d+\s*次)?\s*(?:报错|错误|失败|阻塞|回滚|事故|异常|缺陷)|(?:启动|构建|安装|写入|读取|恢复|请求|运行)(?:时)?(?:失败|报错)|\b(?:failed|was blocked|crashed|hit (?:an? )?(?:error|bug|regression)|threw (?:an? )?exception)\b)/iu;
const SCENARIO_PATTERN =
  /^(?:场景|现象|触发条件|适用条件|scenario|phenomenon|trigger|context)\s*[:：]|^(?:当|在|during\b|when\b|while\b)|(?:安装|构建|启动|恢复|重试|执行|运行|读取|写入).+(?:时|失败|报错)|\b(?:install|build|start|restore|retry|run|read|write)\b.+\b(?:failed|blocked|returned|reported)\b/iu;
const ACTION_LABEL_PATTERN =
  /^(?:成功方案|可复用方案|措施|长期规避|修复|关键决策|方案|successful approach|reusable approach|fix|mitigation|key decision|long-term avoidance)\s*[:：]\s*/iu;
const ACTION_PATTERN =
  /(?:采用|改为|切换|使用|增加|保留|移除|移到|拆分|合并|先.+再|检查.+(?:后|再)|只(?:把|将|在|从)|通过.+(?:实现|解决|规避|避免)|\b(?:use|add|keep|remove|replace|move|separate|split|switch|check|require|decided to)\b|\b(?:avoid|prevent)\b.+\bby\b)/iu;
const CAUSE_PATTERN = /^(?:根因|失败原因|root cause|cause)\s*[:：]/iu;
const UNCLEAR_CAUSE_PATTERN = /(?:不(?:明确|清楚)|未知|无法(?:确认|确定)|没有结论|\b(?:unclear|undetermined|unknown|inconclusive)\b)/iu;
const OBSERVATION_PATTERN =
  /(?:验证|测试|复测|回归|实测|断言|观察|日志|输出|\b(?:verified|verification|test|assert|observed|output|log|exit|http|npm|tsc)\b)/iu;
const OUTCOME_PATTERN =
  /(?:通过(?!后|前)|已复现|稳定复现|复现了|仅出现|只出现|恰好|只生成|不再|未再|返回\s*\d|退出(?:码|状态)\s*[:：=]?\s*\d|\b(?:passed|succeeded|reproduced|appeared once|no longer|returned \d|exited (?:with (?:code )?)?\d)\b)/iu;
const PLANNED_CHECK_PATTERN =
  /(?:预期|如果|则|应该|需要|必须|应当|(?:需|拟)先|(?:重新运行|重跑|执行).+(?:并检查|以验证|以确认)|\b(?:expected|if|should|will|must|needs? to)\b)/iu;
const PLANNED_ACTION_PATTERN =
  /^(?:(?:待|尚未|还未|未(?:实施|执行|采用)|计划|考虑|拟)|(?:planned|consider|proposed|todo|not yet)\b)/iu;
const SOURCE_LABEL_PATTERN = /^(?:来源|证据来源|source|evidence source)\s*[:：]/iu;
const SOURCE_REFERENCE_PATTERN =
  /(?:https?:\/\/[^\s)]+|[\p{L}\p{N}_@./\\-]+\.(?:[cm]?[jt]sx?|py|sh|ps1|cmd|jsonl?|log|md|txt|xml|ya?ml)\b|\b(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:test|build|lint)\b|\b(?:npm|pnpm|yarn)\s+run\s+[\w:-]+|\bnode\s+--test\s+\S+)/iu;
const DENIED_EVENT_PATTERN =
  /(?:(?:没有|并无|不存在|无此|未再?|不(?:涉及|存在|需要|必|用|属于))(?:发生|出现|发现|遇到|涉及|执行|进行|触发|实施)?\s*[“「`"]?\s*(?:踩坑|坑点|报错|错误|失败|阻塞|异常|迁移|回滚|事故|缺陷)|\b(?:0|no|no longer|without|did not|never)\s+(?:(?:any|known|observed|need to|require|encounter|perform|have|see)\s+)*(?:pitfalls?|gotchas?|fail(?:ed|ures?)|errors?|bugs?|regressions?|rollbacks?|incidents?|migrations?)\b)/iu;
const UNCONFIRMED_PATTERN =
  /(?:待(?:验证|核验|确认|排查|复测)|(?:尚|仍)?未(?:验证|核验|确认|排查|定位|复测|通过|运行测试|执行测试)|有待|疑似|可能(?:是|由|导致)|推测|假设|计划(?:验证|复测)|预计|建议(?:验证|测试|复测|重新运行)|\b(?:unconfirmed|unverified|suspected|hypothesis|tentative|pending|to be (?:verified|confirmed)|not (?:yet )?(?:verified|confirmed|run|passed)|may be|might be|rerun .* (?:and|to) confirm|should (?:pass|verify|confirm))\b)/iu;

type MemoryCandidate = {
  event?: string;
  pitfall?: string;
  scenario: string;
  action: string;
  observation: string;
  source: string;
  cause?: string;
};

function splitCandidateLines(value: string): string[] {
  return value
    .split(/\r?\n|(?<=[。！？；])|(?<=[.!?])\s+/u)
    .map((line) => compactWhitespace(line
      .replace(/^(?:#{1,6}|[-*]|\d+\.)\s+/u, "")
      .replace(/^\*\*([^*]+)\*\*/u, "$1")))
    .filter(Boolean);
}

function hasDetail(line: string): boolean {
  const subject = line.replace(/^[^:：]{1,28}[:：]\s*/u, "");
  return /[\p{L}\p{N}]{2}/u.test(subject)
    && !/^(?:无|暂无|未知|略|同上|待补充|已修复|已验证|执行检查|修复问题|n\/a|none|unknown|fixed|verified|see above)[.!。\s]*$/iu.test(subject);
}

function hasSourceReference(line: string): boolean {
  const unsupportedLink = /\]\(\s*<?(?!https?:\/\/|[a-z]:[\\/])(?:[a-z][\w+.-]*:|\/\/)/iu;
  return SOURCE_REFERENCE_PATTERN.test(line) && !unsupportedLink.test(line);
}

function confirmMemoryCandidate(block: string): MemoryCandidate | undefined {
  const lines = splitCandidateLines(block);
  const cause = lines.find((line) => CAUSE_PATTERN.test(line));
  if (lines.some((line) => UNCONFIRMED_PATTERN.test(line))
    || (cause && (!hasDetail(cause) || UNCLEAR_CAUSE_PATTERN.test(cause)))) {
    return undefined;
  }

  // Match related evidence within one paragraph. An adjacent success or test
  // result should not supply evidence for a separate failure or decision.
  const citedSource = lines.find((line) => SOURCE_LABEL_PATTERN.test(line) && hasSourceReference(line));
  const observation = lines.find((line) => OBSERVATION_PATTERN.test(line) && OUTCOME_PATTERN.test(line) && !PLANNED_CHECK_PATTERN.test(line)
    && (citedSource || hasSourceReference(line)));
  const claims = lines.filter((line) =>
    line !== observation && !SOURCE_LABEL_PATTERN.test(line) && !DENIED_EVENT_PATTERN.test(line)
    && !/[?？]$/u.test(line) && hasDetail(line));
  const event = claims.find((line) => EVENT_LINE_PATTERN.test(line) && EVENT_CLAIM_PATTERN.test(line));
  const pitfall = claims.find((line) => PITFALL_LINE_PATTERN.test(line) && PITFALL_CLAIM_PATTERN.test(line));
  if (!event && !pitfall) {
    return undefined;
  }

  const scenario = claims.find((line) => SCENARIO_PATTERN.test(line));
  const action = claims.find((line) => {
    if (!ACTION_LABEL_PATTERN.test(line) && (SCENARIO_PATTERN.test(line) || CAUSE_PATTERN.test(line))) {
      return false;
    }
    const measure = line.replace(ACTION_LABEL_PATTERN, "");
    return ACTION_PATTERN.test(measure) && !PLANNED_ACTION_PATTERN.test(measure);
  });
  if (!scenario || !action || !observation) {
    return undefined;
  }

  return {
    event, pitfall, scenario, action, observation,
    source: citedSource ?? observation,
    cause: cause && claims.includes(cause) ? cause : undefined,
  };
}

function buildLoopContextLines(input: PromptRunMemoryCaptureInput): string[] {
  const lines: string[] = [];
  if (input.loopTaskId) {
    lines.push(`Loop task: ${input.loopTaskId}`);
  }
  if (typeof input.loopRound === "number") {
    lines.push(`Loop round: ${input.loopRound}`);
  }
  if (input.loopSubtaskId) {
    lines.push(`Loop subtask: ${input.loopSubtaskId}`);
  }
  return lines;
}

function buildEntryTitle(input: PromptRunMemoryCaptureInput): string {
  if (input.loopTaskId) {
    const role = input.taskRole === "subtask" ? "loop-subtask" : "loop-main";
    return `${role}:${input.loopTaskId}`;
  }
  return `${input.cli}-prompt`;
}

function buildPitfallScope(input: PromptRunMemoryCaptureInput): string {
  const parts = [input.cli];
  if (input.loopTaskId) {
    parts.push(`loop:${input.loopTaskId}`);
  }
  if (input.loopSubtaskId) {
    parts.push(`subtask:${input.loopSubtaskId}`);
  }
  return parts.join(" / ");
}

export function persistPromptRunSummary(
  paths: WorkspaceMemoryPaths,
  input: PromptRunMemoryCaptureInput,
): PromptRunMemoryCaptureResult {
  const prompt = compactWhitespace(stripMemoryPrivateBlocks(input.prompt));
  const assistantResponse = stripMemoryPrivateBlocks(input.assistantResponse);
  if (!prompt || !assistantResponse) {
    return {
      skipped: true,
      updatedFiles: [],
      reason: "empty-prompt-or-response",
    };
  }

  ensureMemoryWorkspaceScaffold(paths);
  const capturedAt = input.capturedAt ?? new Date();
  const status = input.status ?? "end";
  const title = buildEntryTitle(input);
  const updatedFiles: string[] = [];

  const candidates = assistantResponse.split(/\r?\n[ \t]*\r?\n/u).map(confirmMemoryCandidate);
  const eventCandidate = status === "end" ? candidates.find((candidate) => candidate?.event) : undefined;
  if (eventCandidate?.event) {
    const { event, scenario, action, observation, source } = eventCandidate;
    const details = new Set([scenario, action, observation, source]);
    details.delete(event);
    const eventPath = appendMemoryEntryIfAbsent(paths, "eventMemory", {
      title,
      occurredAt: capturedAt,
      lines: [`CLI: ${input.cli}`, `Event: ${event}`, ...details, ...buildLoopContextLines(input)],
    });
    if (eventPath) {
      updatedFiles.push(eventPath);
    }
  }

  const pitfallCandidate = candidates.find((candidate) => candidate?.pitfall);
  if (pitfallCandidate?.pitfall) {
    const { pitfall, scenario, cause, action, observation, source } = pitfallCandidate;
    const pitfallPath = appendPitfallRecord(paths, {
      title: `pitfall:${title}`,
      status: status === "error" && cause ? "active" : "needs-observation",
      firstSeen: capturedAt,
      scope: buildPitfallScope(input),
      phenomenon: [...new Set([pitfall, scenario]), `Prompt context: ${shorten(prompt, 220)}`],
      trigger: [scenario],
      rootCause: cause ? [cause] : undefined,
      avoidance: [action],
      verification: [observation],
      relatedInfo: [`CLI: ${input.cli}`, ...buildLoopContextLines(input), source],
    });
    if (pitfallPath) {
      updatedFiles.push(pitfallPath);
    }
  }

  if (!updatedFiles.length) {
    return {
      skipped: true,
      updatedFiles: [],
      reason: "no-memory-capture-signals",
    };
  }

  const index = buildWorkspaceMemoryIndex(paths);
  writeWorkspaceMemoryIndex(paths, index);
  return {
    skipped: false,
    updatedFiles,
  };
}
