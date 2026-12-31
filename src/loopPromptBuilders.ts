export const LOOP_SUBTASK_PROMPT_MIN_LENGTH = 80;

export function appendLoopPeerCapabilityPrompt(
  modelPrompt: string, tool: string,
): string {
  return [
    modelPrompt,
    "",
    "本次执行可使用成员通信和静默业务进度。仅与同一工作区、同一父任务下当前有效的执行成员交换事实。",
    `使用成员通信工具 ${tool}，参数为以下 JSON 对象。`,
    '用 {"op":"list"} 取得当前可用成员。向成员提问用 {"op":"question","to":"成员ID","requestId":"本次唯一ID","text":"问题"}。通知相关成员接口或发现变化时用 {"op":"notify","to":["成员ID"],"requestId":"本次唯一ID","text":"通知"}。',
    '在开始工作、跨阶段和提交报告前，用 {"op":"inbox"} 检查收件箱。回复用 {"op":"reply","questionId":"问题消息ID","requestId":"本次唯一ID","text":"回复"}。处理完按顺序确认到最后一条已处理消息 {"op":"ack","throughMessageId":"消息ID"}，若返回 more 则继续读取。',
    "收到查收提醒后调用收件箱。",
    '仅在业务进展实际变化时用 {"op":"progress","requestId":"本次唯一ID","text":"一行简短事实"}，供群聊展示。重试相同操作沿用原 requestId。正式交付继续写入本次报告。',
    "提问后继续可独立推进的工作，不循环等回复。技术争议、授权、需求变更、调度和验收按原路径交主任务。",
  ].join("\n");
}

export function normalizeLoopContinuePromptForPrompt(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function formatLoopEstimatedRemainingRounds(value?: number): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  return String(Math.max(0, Math.round(value)));
}
