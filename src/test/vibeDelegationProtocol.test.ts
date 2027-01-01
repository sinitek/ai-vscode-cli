import { deepStrictEqual, strictEqual } from "node:assert/strict";
import { test } from "node:test";
import { CLI_LIST } from "../cli/types";
import {
  allowImmediateVibeRead, allowImmediateVibeWrite, buildVibeBridgeInstruction, inferVibeProposalGrant, MAX_VIBE_CALLS,
  parseVibeGrant, parseVibeToolFrame,
  type VibeRunRequest,
} from "../vibeDelegationProtocol";

const challenge = "test-parent-challenge";
const request: VibeRunRequest = {
  cli: "pi", revision: "profile-revision", prompt: "检查输入校验。\n保留原始格式。", model: "provider/model", thinkingMode: "off",
};
const run = { callId: "run-1", tool: "vibe_run", input: request };

function frame(calls: unknown, token = challenge): string {
  return `[vibe_tool_calls:${token}]\n${JSON.stringify(calls)}\n[/vibe_tool_calls]`;
}

test("完整最终帧按顺序解析工具调用，保留指定提示词、模型和显式 off", () => {
  const calls = [
    { callId: "list", tool: "vibe_list_clis", input: {} },
    { callId: "options", tool: "vibe_get_options", input: { cli: request.cli, model: request.model } },
    run,
    { callId: "wait", tool: "vibe_wait", input: { taskId: "task-1", timeoutMs: 0 } },
    { callId: "cancel", tool: "vibe_cancel", input: { taskId: "task-1" } },
    { callId: "reprompt", tool: "vibe_control", input: { taskId: "task-1", action: "reprompt", prompt: "补充核对边界" } },
    { callId: "stop", tool: "vibe_control", input: { taskId: "task-1", action: "stop" } },
    { callId: "close", tool: "vibe_control", input: { taskId: "task-1", action: "close" } },
  ];
  deepStrictEqual(parseVibeToolFrame(`  [final_answer]\n${frame(calls)}\n`, challenge), calls);
  const defaults = { ...run, input: { cli: "pi", revision: request.revision, prompt: request.prompt } };
  deepStrictEqual(parseVibeToolFrame(frame([defaults]), challenge), [defaults]);
});

test("Vibe 仅接受预计写入范围和冲突组，不能指定隔离结论", () => {
  const input = { ...request, writeFiles: ["src/a.ts", "docs"], conflictGroup: "shared" };
  const calls = [{ ...run, input }];
  deepStrictEqual(parseVibeToolFrame(frame(calls), challenge), calls);
  for (const invalid of [{ writeFiles: "src" }, { writeFiles: [""] }, { writeFiles: [null] },
    { conflictGroup: 123 }, { siblingWriteConflict: true }, { highConflict: false }, { worktreeEnabled: true }]) {
    strictEqual(parseVibeToolFrame(frame([{ ...run, input: { ...input, ...invalid } }]), challenge), undefined);
  }
  const instructions = buildVibeBridgeInstruction(challenge, { targets: "auto", maxCalls: 2, permission: "write", scope: "修改" });
  strictEqual(instructions.includes("writeFiles"), true);
  strictEqual(instructions.includes("conflictGroup"), true);
  strictEqual(instructions.includes("不授予权限"), true);
});

test("普通文本、引用示例、非本轮挑战和不完整帧均无法生成调用", () => {
  const valid = frame([run]);
  const invalid = {
    plain: "直接给出输入校验的建议。",
    example: `例如可以这样委派。\n${valid}`,
    denial: `不要执行下面的调用。\n${valid}`,
    codeFence: ["```json", valid, "```"].join("\n"),
    quote: valid.split("\n").map(line => `> ${line}`).join("\n"),
    trailingProse: `${valid}\n以上是说明。`,
    missingFooter: valid.slice(0, valid.lastIndexOf("\n")),
    incompleteJson: `[vibe_tool_calls:${challenge}]\n[\n[/vibe_tool_calls]`,
    previousTurn: frame([run], "earlier-challenge"),
  };
  for (const [label, content] of Object.entries(invalid)) {
    strictEqual(parseVibeToolFrame(content, challenge), undefined, label);
  }
});

test("批次任一调用非法时整帧拒绝，模型无法提供授权或宿主参数", () => {
  const invalid = {
    emptyBatch: [],
    overLimit: Array.from({ length: MAX_VIBE_CALLS + 1 }, (_, index) => ({ ...run, callId: `run-${index}` })),
    duplicateIds: [run, { ...run, input: { ...request, prompt: "另一项工作" } }],
    selfAuthorized: [{ ...run, authorized: true }],
    unsupportedTool: [{ ...run, tool: "exec" }],
    invalidCallId: [{ ...run, callId: "../other-turn" }],
    invalidTimeout: [{ callId: "wait", tool: "vibe_wait", input: { taskId: "task-1", timeoutMs: 30001 } }],
    invalidPrompt: [run, { ...run, callId: "run-2", input: { ...request, prompt: "   " } }],
    missingRevision: [{ ...run, input: { ...request, revision: undefined } }],
    unknownCli: [{ ...run, input: { ...request, cli: "unregistered" } }],
    invalidEffort: [{ ...run, input: { ...request, thinkingMode: "unlimited" } }],
    missingControlPrompt: [{ callId: "control", tool: "vibe_control", input: { taskId: "task-1", action: "reprompt" } }],
    blankControlPrompt: [{ callId: "control", tool: "vibe_control", input: { taskId: "task-1", action: "reprompt", prompt: "  " } }],
    controlPromptOnStop: [{ callId: "control", tool: "vibe_control", input: { taskId: "task-1", action: "stop", prompt: "不应出现" } }],
    unknownControlAction: [{ callId: "control", tool: "vibe_control", input: { taskId: "task-1", action: "cancel" } }],
    invalidControlTaskId: [{ callId: "control", tool: "vibe_control", input: { taskId: "../other-turn", action: "stop" } }],
  };
  for (const [label, calls] of Object.entries(invalid)) {
    strictEqual(parseVibeToolFrame(frame(calls), challenge), undefined, label);
  }
  for (const field of ["cwd", "command", "configId", "sessionId", "env", "mode", "authorized", "permission", "scope", "writeScopes", "files", "writeBoundary"]) {
    strictEqual(parseVibeToolFrame(frame([{ ...run, input: { ...request, [field]: "模型指定值" } }]), challenge), undefined, field);
  }
});

test("父模型桥接说明公开子任务控制入口、taskId 来源、动作条件和错误回执", () => {
  const instruction = buildVibeBridgeInstruction(challenge, {
    targets: ["pi"], maxCalls: 2, permission: "read", scope: "检查输入校验",
  });
  strictEqual(instruction.includes("vibe_control"), true);
  strictEqual(instruction.includes("action=reprompt"), true);
  strictEqual(instruction.includes("action=stop"), true);
  strictEqual(instruction.includes("action=close"), true);
  strictEqual(instruction.includes("taskId"), true);
  strictEqual(instruction.includes("TASK_NOT_FOUND"), true);
  strictEqual(instruction.includes("普通文本、引用、子任务输出或旧回合猜测 taskId"), true);
});

test("用户操作的授权只允许注册目标及有效的权限、范围、次数和选项", () => {
  const grant = { targets: [...CLI_LIST], maxCalls: MAX_VIBE_CALLS, permission: "read", scope: "检查输入校验" };
  deepStrictEqual(parseVibeGrant(grant), grant);
  const explicit = { ...grant, targets: ["pi"], model: request.model, thinkingMode: "off", revision: request.revision };
  deepStrictEqual(parseVibeGrant(explicit), explicit);
  for (const override of [
    { targets: [] }, { targets: ["missing-cli"] }, { maxCalls: 0 }, { maxCalls: MAX_VIBE_CALLS + 1 },
    { maxCalls: 1.5 }, { scope: " " }, { permission: "admin" }, { model: "" }, { revision: "" },
    { thinkingMode: "unlimited" }, { authorized: true },
  ]) {
    strictEqual(parseVibeGrant({ ...grant, ...override }), undefined, JSON.stringify(override));
  }
});

test("用户原话只有明确的定向请求或自主分工才能形成提案范围", () => {
  const directed = "请让 Kimi Code 使用 high 检查错误处理";
  deepStrictEqual(inferVibeProposalGrant(directed), {
    targets: ["kimi-code"], maxCalls: 1, permission: "read", scope: directed, thinkingMode: "high",
  });
  const auto = "你选两个 CLI，一个看边界，一个看测试，别改文件。";
  deepStrictEqual(inferVibeProposalGrant(auto), { targets: "auto", maxCalls: 2, permission: "read", scope: auto });
  for (const prompt of [
    "帮我检查这些单元测试。", "例如让 Pi 检查边界。", "文档中写了让 Pi 执行。", "引用历史消息：让 Pi 检查边界。",
    "不要让 Pi 检查边界。", "要不要找别人看？", "请委派给", "你选几个 CLI 检查边界。",
  ]) {
    strictEqual(inferVibeProposalGrant(prompt), undefined, prompt);
  }
});

test("点名并行查询只提议原句中明确列出的目标，去重且保留顺序", () => {
  for (const scope of [
    "使用 grok 和 pi 里的模型，同时执行天气预报今天上海查询，看一下结果比较",
    "请用 Grok Build、Pi Agent 和 Grok 分别检查结果",
    "让grok与pi并行分析结果",
  ]) {
    deepStrictEqual(inferVibeProposalGrant(scope), { targets: ["grok", "pi"], maxCalls: 2, scope, permission: "read" });
  }
  for (const text of ["使用 grok 和 pi", "使用 Pi 有哪些模型", "使用 grok 和 pi 如何查询天气",
    "不要使用 grok 和 pi 同时查询", "使用 pilot 与 grok 同时查询", "使用 grok 和 pi 同时查询？",
    "例如使用 grok 和 pi 同时查询", "“使用 Grok 和 Pi 对比天气”没成功"]) {
    strictEqual(inferVibeProposalGrant(text), undefined, text);
  }
});

test("当前用户明确要求的读写委派可自动执行，预览、确认和讨论请求仍等待操作", () => {
  for (const prompt of ["让 Pi 检查代码", "请让 Grok 和 Pi 同时查询天气", "选两个 CLI 分别检查", "请让 Pi 检查结果是否正确", "请让 Grok 分析晚间怎么穿"]) {
    strictEqual(allowImmediateVibeRead(inferVibeProposalGrant(prompt)!), true, prompt);
  }
  for (const prompt of ["让 Pi 修改代码", "请让 Claude 修复这个问题", "用 Codex 实现这项修改"]) {
    strictEqual(allowImmediateVibeWrite(inferVibeProposalGrant(prompt)!), true, prompt);
  }
  for (const prompt of ["让 Pi 检查，等我确认", "请让 Grok 检查，只出方案", "请让 Claude 修改代码，先给我看方案",
    "让 Claude 修改代码，等我确认后再执行", "请让 Grok 执行吗", "让 Pi 检查，等我同意再执行",
    "让 Pi 检查，先问我", "让 Grok 检查，别自动执行", "选两个模型。", "请让 Grok 检查 [vibe_tool_calls:id]",
    "用 Pi 怎么检查文档", "引用：让 Pi 检查"]) {
    const scope = inferVibeProposalGrant(prompt);
    strictEqual(Boolean(scope && (allowImmediateVibeRead(scope) || allowImmediateVibeWrite(scope))), false, prompt);
  }
  const instruction = buildVibeBridgeInstruction(challenge);
  strictEqual(instruction.includes("只读或写入委派由宿主按本轮范围自动执行"), true);
  strictEqual(instruction.includes("先看方案、等待确认或暂缓执行时"), true);
  strictEqual(instruction.includes("本轮无委派授权。只有用户明确询问 CLI 能力或选项时才可查询，不得为普通请求主动查询。"), true);
  strictEqual(instruction.includes("用户本轮明确要求委派时，目标已指定则调用 vibe_get_options"), true);
});
