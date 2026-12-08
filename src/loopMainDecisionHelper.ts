import * as fs from "node:fs";
import { validateLoopMainDecision } from "./loopMainDecision";

const STATUSES = ["completed", "continue", "waiting", "blocked", "clarify", "steer"] as const;
type DecisionStatus = typeof STATUSES[number];

type HelperIo = {
  argv?: readonly string[];
  readInput?: () => string;
  stdout?: (value: string) => void;
  stderr?: (value: string) => void;
};

function parseArguments(argv: readonly string[]): { command: string; status: DecisionStatus; maximum: number } | null {
  const [command, statusFlag, status, maximumFlag, maximumText, ...rest] = argv;
  if ((command !== "template" && command !== "build") || statusFlag !== "--status"
    || !STATUSES.includes(status as DecisionStatus) || maximumFlag !== "--max-subtasks" || rest.length !== 0) return null;
  const maximum = Number(maximumText);
  if (!Number.isSafeInteger(maximum) || maximum < 0 || maximum > 200) return null;
  return { command, status: status as DecisionStatus, maximum };
}

function buildTemplate(status: DecisionStatus, maximum: number): object {
  const progress = {
    progressEstimate: { delivered: 1, implementation: 1, verification: 1, rework: 0 },
    batchDelivery: "none",
    blockedSubtaskActions: [],
  };
  if (status === "steer") return {
    status, estimatedRemainingRounds: 1, progressEstimate: progress.progressEstimate, batchDelivery: progress.batchDelivery,
    controls: [{ id: "active-subtask-id", action: "close", reason: "说明为何取消该子任务" }],
  };
  if (status === "continue" && maximum === 0) {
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
      subtasks: [{
        id: "stable-readable-id",
        title: "子任务标题",
        progressWeightPercent: 50,
        writeFiles: ["src/example.ts"],
        prompt: "说明用户需求的背景、目标、范围和适用的项目要求。子任务在独立会话中执行，应在指令中提供完成工作所需的上下文，避免依赖主会话历史。描述预期交付并如实汇报实际修改、验证命令与结果以及尚未解决的事项，并明确需要向主任务交回哪些决策信息。",
      }].slice(0, maximum),
    };
  }
  const blockedActions = { blockedSubtaskActions: [{ subtaskId: "blocked-subtask-id", action: "complete", evidence: "引用已读取的成功汇报或产物" }] };
  if (status === "completed") {
    return { status, estimatedRemainingRounds: 0, progressPercent: 100, ...blockedActions, answerConclusion: "直接回答用户目标", finalSummary: "总结实际完成内容和交付结果" };
  }
  if (status === "waiting") return { status, estimatedRemainingRounds: 1, ...progress, finalSummary: "说明等待的在途工作" };
  if (status === "blocked") {
    return {
      status,
      estimatedRemainingRounds: 1,
      ...progress,
      blocker: {
        kind: "recoverable",
        cause: "当前无法继续的具体原因",
        affectedRequirements: ["受影响的原始或补充要求"],
        evidence: ["支持此判断的实际证据"],
        attempts: ["已经尝试的动作"],
        nextSteps: [{ owner: "责任方", action: "需要完成的动作", verification: "确认动作已完成的具体方法" }],
        resumeCondition: "明确说明何种结果满足后可以恢复",
      },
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

export function runLoopMainDecisionHelper(io: HelperIo = {}): number {
  const argv = io.argv ?? process.argv.slice(2);
  const stdout = io.stdout ?? ((value) => process.stdout.write(value));
  const stderr = io.stderr ?? ((value) => process.stderr.write(value));
  const args = parseArguments(argv);
  if (!args) {
    stderr("用法：node loopMainDecisionHelper.js <template|build> --status <completed|continue|waiting|blocked|clarify|steer> --max-subtasks <数量>\n");
    return 2;
  }
  if (args.command === "template") {
    stdout(`${JSON.stringify(buildTemplate(args.status, args.maximum), null, 2)}\n`);
    return 0;
  }
  let raw: unknown;
  try {
    raw = JSON.parse((io.readInput ?? (() => fs.readFileSync(0, "utf8")))());
  } catch (error) {
    stderr(`${jsonError(error)}\n`);
    return 1;
  }
  const validation = validateLoopMainDecision(raw, { subtaskMax: args.maximum, requireCurrentFields: true });
  if (!validation.decision) {
    stderr(`${validation.diagnostics.join("\n")}\n`);
    return 1;
  }
  if (validation.decision.status !== args.status) {
    stderr(`status：模板请求的是 ${args.status}，决策实际返回 ${validation.decision.status}。请重新读取对应状态的模板后再提交。\n`);
    return 1;
  }
  stdout(`${JSON.stringify(validation.decision)}\n`);
  return 0;
}

if (require.main === module) process.exitCode = runLoopMainDecisionHelper();
