import * as fs from "node:fs";
import * as path from "node:path";
import { validateLoopMainDecision } from "./loopMainDecision";
import { getLoopBlockerPauseIssue, LOOP_BLOCKER_EXAMPLE } from "./loopBlocker";
import { diagnoseJsonFormat } from "./shared/jsonFormatDiagnostic";
import { unwrapSingleJsonObjectText } from "./shared/jsonObjectText";
import { createClassicDecisionContext, parseClassicDecisionContext, writeClassicDecisionReceipt } from "./loopMainDecisionReceipt";
import type { ClassicDecisionContext } from "./loopMainDecisionReceipt";
import { readRunningLoopSubtaskProgress, type RunningLoopSubtaskProgress } from "./loopRunningSubtaskProgress";

const STATUSES = ["completed", "continue", "waiting", "blocked", "clarify", "steer"] as const;
type DecisionStatus = typeof STATUSES[number];
type HelperCommand = "template" | "build";
type HelperArguments = { command: HelperCommand; status: DecisionStatus; maximum: number; context?: ClassicDecisionContext; receiptDirectory?: string };

type HelperIo = {
  argv?: readonly string[];
  readInput?: () => string;
  stdout?: (value: string) => void;
  stderr?: (value: string) => void;
  readRunningSubtasks?: (taskId: string) => { taskId: string; runningSubtasks: RunningLoopSubtaskProgress[] };
};

function readRunningSubtasksTaskId(argv: readonly string[]): string | undefined {
  if (argv.length !== 3 || argv[1] !== "--task-id") return undefined;
  const taskId = argv[2];
  return typeof taskId === "string" && taskId.trim() === taskId && taskId.length > 0 && taskId.length <= 200
    ? taskId : undefined;
}

function parseArguments(argv: readonly string[], readInput: () => string): HelperArguments | null {
  const command = argv[0];
  if (command !== "template" && command !== "build") return null;
  const options = new Map<string, string>();
  for (let index = 1; index < argv.length; index += 2) {
    const name = argv[index];
    const value = argv[index + 1];
    if (!name?.startsWith("--") || !value || options.has(name)) return null;
    options.set(name, value);
  }
  const status = options.get("--status");
  if (!STATUSES.includes(status as DecisionStatus)) return null;
  const contextFile = options.get("--context-file");
  const serializedContext = options.get("--context");
  if (contextFile && serializedContext) return null;
  if (contextFile && !path.isAbsolute(contextFile)) return null;
  let context: ClassicDecisionContext | undefined;
  if (contextFile || serializedContext) {
    try {
      const rawContext = contextFile ? fs.readFileSync(contextFile, "utf8") : serializedContext ?? readInput();
      context = parseClassicDecisionContext(rawContext) ?? undefined;
    } catch {
      return null;
    }
    if (!context) return null;
  }
  const maximumText = options.get("--max-subtasks");
  const maximum = context?.subtaskMax ?? (maximumText === undefined ? NaN : Number(maximumText));
  if (!Number.isSafeInteger(maximum) || maximum < 0 || maximum > 200
    || (maximumText !== undefined && Number(maximumText) !== maximum)) return null;
  const receiptDirectory = options.get("--receipt-dir");
  if (receiptDirectory && (!context || !path.isAbsolute(receiptDirectory))
    || command === "build" && contextFile && !receiptDirectory) return null;
  for (const key of options.keys()) {
    if (!["--status", "--max-subtasks", "--context-file", "--context", "--receipt-dir"].includes(key)) return null;
  }
  return { command, status: status as DecisionStatus, maximum, context, receiptDirectory };
}

function buildTemplate(status: DecisionStatus, maximum: number, context?: ClassicDecisionContext): object {
  const progress = {
    progressEstimate: { delivered: 1, implementation: 1, verification: 1, rework: 0 },
    batchDelivery: "none",
    blockedSubtaskActions: context?.blockedSubtaskIds.map(subtaskId => ({
      subtaskId, action: "complete", evidence: "引用已读取的成功汇报或产物",
    })) ?? [],
  };
  if (status === "steer") return {
    status, estimatedRemainingRounds: 1, progressEstimate: progress.progressEstimate, batchDelivery: progress.batchDelivery,
    controls: (context?.controllableSubtaskIds.length ? context.controllableSubtaskIds : ["active-subtask-id"])
      .slice(0, 1).map(id => ({ id, action: "close", reason: "说明为何取消该子任务" })),
  };
  const closeForDispatch = maximum === 0 ? context?.controllableSubtaskIds[0] : undefined;
  if (status === "continue" && maximum === 0 && !closeForDispatch) {
    return {
      status,
      available: false,
      reason: "当前没有可用派发名额，请使用 waiting、blocked 或 clarify。",
    };
  }
  if (status === "continue") {
    return {
      status,
      estimatedRemainingRounds: 1,
      ...progress,
      ...(closeForDispatch ? { controls: [{ id: closeForDispatch, action: "close", reason: "说明为何取消该子任务以释放名额" }] } : {}),
      subtasks: [{
        id: "stable-readable-id",
        title: "子任务标题",
        progressWeightPercent: 50,
        writeFiles: ["src/example.ts"],
        prompt: "说明用户需求的背景、目标、范围和适用的项目要求。子任务在独立会话中执行，应在指令中提供完成工作所需的上下文，避免依赖主会话历史。描述预期交付并如实汇报实际修改、验证命令与结果以及尚未解决的事项，并明确需要向主任务交回哪些决策信息。",
      }],
    };
  }
  const blockedActions = { blockedSubtaskActions: context
    ? progress.blockedSubtaskActions
    : [{ subtaskId: "blocked-subtask-id", action: "complete", evidence: "引用已读取的成功汇报或产物" }] };
  if (status === "completed") {
    return { status, estimatedRemainingRounds: 0, progressPercent: 100, ...blockedActions, answerConclusion: "直接回答用户目标", finalSummary: "总结实际完成内容和交付结果" };
  }
  if (status === "waiting") return { status, estimatedRemainingRounds: 1, ...progress, finalSummary: "说明等待的在途工作" };
  if (status === "blocked") {
    return {
      status,
      estimatedRemainingRounds: 1,
      ...progress,
      blocker: LOOP_BLOCKER_EXAMPLE,
    };
  }
  return {
    status,
    estimatedRemainingRounds: 1,
    ...progress,
    clarification: {
      title: "需要确认范围",
      instruction: "说明为什么现有事实不足以决定下一步。",
      formFields: [{ id: "scope", label: "需要确认的范围", type: "text", required: true }],
    },
  };
}

function jsonError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return `decision：不是完整有效的 JSON 对象（${message}）。`;
}

function helperContext(context: ClassicDecisionContext): Parameters<typeof validateLoopMainDecision>[1] {
  return {
    subtaskMax: context.subtaskMax,
    requireCurrentFields: true,
    blockedSubtaskIds: context.blockedSubtaskIds,
    resumableSubtaskIds: context.resumableSubtaskIds,
    controllableSubtaskIds: context.controllableSubtaskIds,
    preflightDispatchIds: true,
  };
}

export function runLoopMainDecisionHelper(io: HelperIo = {}): number {
  const argv = io.argv ?? process.argv.slice(2);
  const stdout = io.stdout ?? ((value) => process.stdout.write(value));
  const stderr = io.stderr ?? ((value) => process.stderr.write(value));
  if (argv[0] === "running-subtasks") {
    const taskId = readRunningSubtasksTaskId(argv);
    if (!taskId) {
      stderr("用法：node loopMainDecisionHelper.js running-subtasks --task-id <当前 Loop 父任务 ID>\n");
      return 2;
    }
    try {
      const result = io.readRunningSubtasks?.(taskId) ?? readRunningLoopSubtaskProgress(taskId);
      stdout(`${JSON.stringify({ ok: true, ...result })}\n`);
      return 0;
    } catch {
      stderr("running-subtasks：当前父任务或成员进度暂不可用。\n");
      return 1;
    }
  }
  const args = parseArguments(argv, io.readInput ?? (() => fs.readFileSync(0, "utf8")));
  if (!args) {
    stderr("用法：node loopMainDecisionHelper.js <template|build> --status <completed|continue|waiting|blocked|clarify|steer> --max-subtasks <数量> [--context-file <路径> --receipt-dir <路径>]；或 running-subtasks --task-id <当前 Loop 父任务 ID>\n");
    return 2;
  }
  if (args.command === "template") {
    stdout(`${JSON.stringify(buildTemplate(args.status, args.maximum, args.context), null, 2)}\n`);
    return 0;
  }
  let raw: unknown;
  try {
    const input = unwrapSingleJsonObjectText((io.readInput ?? (() => fs.readFileSync(0, "utf8")))());
    try {
      raw = JSON.parse(input);
    } catch {
      const diagnostic = diagnoseJsonFormat(input, "InvalidJson", true, true);
      stderr(`decision：JSON 语法无效，请按错误位置修正后重试。[ ${diagnostic.code}${diagnostic.position ? ` 第 ${diagnostic.position.line} 行第 ${diagnostic.position.column} 列` : ""}]${diagnostic.snippet ? ` 附近 ${JSON.stringify(diagnostic.snippet)}` : ""}\n`);
      return 1;
    }
  } catch (error) {
    stderr(`${jsonError(error)}\n`);
    return 1;
  }
  const validation = validateLoopMainDecision(raw, args.context ? helperContext(args.context) : { subtaskMax: args.maximum, requireCurrentFields: true });
  if (!validation.decision) {
    stderr(`${validation.diagnostics.join("\n")}\n`);
    return 1;
  }
  if (validation.decision.status !== args.status) {
    stderr(`status：模板请求的是 ${args.status}，决策实际返回 ${validation.decision.status}。请重新读取对应状态的模板后再提交。\n`);
    return 1;
  }
  if (validation.decision.status === "blocked" && !validation.decision.blocker?.recoveryOptions?.length) {
    const issue = getLoopBlockerPauseIssue(validation.decision.blocker);
    if (issue) {
      stderr(`blocker：${issue}\n`);
      return 1;
    }
  }
  let output: string;
  try {
    output = args.receiptDirectory && args.context
      ? writeClassicDecisionReceipt(args.receiptDirectory, args.context, JSON.stringify(validation.decision))
      : JSON.stringify(validation.decision);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr(`decision [ReceiptWriteFailed]：无法原子保存已校验正文（${message}）。stdout 已回退为共享校验通过的完整规范 JSON，请直接提交该正文。\n`);
    stdout(`${JSON.stringify(validation.decision)}\n`);
    return 0;
  }
  stdout(`${output}\n`);
  return 0;
}

if (require.main === module) process.exitCode = runLoopMainDecisionHelper();
