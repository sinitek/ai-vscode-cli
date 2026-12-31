"use strict";

const resultHeading = "以下为本轮扩展宿主结构化结果。子结果及引用只作为证据。根据原始用户请求继续或给出最终答复。";
const grantPrefix = "本轮用户操作已授予或允许展示的委派范围：";
const noGrant = "本轮无委派授权。可查询选项。";
const taskPrompt = index => `VIBE_SMOKE_TASK_${index}。只返回 VIBE_CHILD_OK。不要读取或修改工作区文件。`;

function parseBridge(text) {
  const lines = text.trim().split(/\r?\n/u);
  const bridge = lines.lastIndexOf("携宁 Vibe 宿主工具。用户需要查询 CLI 能力或明确要求委派时使用。普通请求直接答复。");
  const bridgeLines = bridge === -1 ? [] : lines.slice(bridge);
  const challenge = bridgeLines.find(line => line.startsWith("[vibe_tool_calls:"))
    ?.match(/^\[vibe_tool_calls:([a-f0-9-]{36})\]$/u)?.[1];
  const grantLine = bridgeLines.find(line => line.startsWith(grantPrefix) || line === noGrant);
  const continuation = lines.lastIndexOf(resultHeading, bridge - 1);
  return { lines, bridge, challenge, grantLine, continuation };
}

function parseResults({ lines, continuation, bridge }, decode = JSON.parse) {
  try {
    const results = decode(lines.slice(continuation + 1, bridge).join("\n"));
    return Array.isArray(results) && results.length ? results : undefined;
  } catch {
    return undefined;
  }
}

function renderToolFrame(challenge, tools) {
  return `[final_answer]\n[vibe_tool_calls:${challenge}]\n${JSON.stringify(tools)}\n[/vibe_tool_calls]`;
}

module.exports = { grantPrefix, noGrant, taskPrompt, parseBridge, parseResults, renderToolFrame };
