export const FINAL_ANSWER_TEXT_MARKER = "[final_answer]";

export const SVG_SUMMARY_PROMPT_INSTRUCTION = [
  "最终总结先给出文字结论和验证结果。除非用户要求纯文字或指定的输出格式不允许配图，否则按以下规则主动绘制 SVG，无需用户另行要求。",
  "前端任务直接用 SVG 展示功能增改。新增功能画出入口和操作结果，修改已有功能对比改动前后，交互变化画出关键状态和切换条件。按实际任务选一种，区分方案与已实现效果，示意图不能代替截图或验证证据。",
  "其他任务在图比文字更清楚时主动用 SVG，例如画出调用链、数据流、依赖关系或方案差异。图只会重复文字时省略。",
  "用标记为 svg 的 Markdown 代码围栏，气泡会直接显示图片。每个围栏只放一个完整的 <svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"...\">...</svg>，显式设置配色，标签简短清晰，禁止脚本、事件处理和外部资源。展示源码时使用普通代码围栏。",
].join("\n");

export function buildStructuredSvgSummaryPromptInstruction(summaryField: "finalSummary" | "finalAnswer.summary"): string {
  return [
    SVG_SUMMARY_PROMPT_INSTRUCTION,
    `仅在任务最终总结时，将文字总结及按上述规则绘制的 svg 代码围栏一起放入 ${summaryField} 字符串，按 JSON 规则转义换行、双引号和反斜杠；保持原有 JSON 协议和字段结构，不在 JSON 对象外追加图示，不新增图示字段。`,
  ].join("\n");
}

export const FINAL_ANSWER_PROMPT_INSTRUCTION =
  `Final response requirement: When you have completed the task, start your final response with exactly ${FINAL_ANSWER_TEXT_MARKER}. Do not use ${FINAL_ANSWER_TEXT_MARKER} in progress updates or other non-final messages. When an image helps explain the result, you may include it in the final response using Markdown: ![图片说明](图片地址). Use an actual image file path (prefer an absolute path or file URI; relative paths resolve from the workspace root), an accessible HTTP(S) image URL, or an image data URL, not an HTML tag. Wrap paths containing spaces in angle brackets: ![图片说明](<图片路径>). Never invent an image URL or file path. ${SVG_SUMMARY_PROMPT_INSTRUCTION} Images render inside the chat bubble and can be clicked to preview in the editor area. A download link below each image or SVG lets the user save the actual image file.`;

export function containsFinalAnswerTextMarker(value: unknown): boolean {
  return typeof value === "string" && value.includes(FINAL_ANSWER_TEXT_MARKER);
}

export function isFinalAnswerMessage(message: {
  role?: string;
  content?: string;
  loopAnswerConclusion?: boolean;
  loopFinalSummary?: boolean;
  codexFinalAnswer?: boolean;
} | null | undefined, finalAnswerMarker: string): boolean {
  return message?.role === "assistant" && (
    message.loopAnswerConclusion === true
    || message.loopFinalSummary === true
    || message.codexFinalAnswer === true
    || Boolean(finalAnswerMarker && String(message.content || "").includes(finalAnswerMarker))
  );
}

export function buildFinalAnswerMessageRuntimeSource(): string {
  return isFinalAnswerMessage.toString();
}
