import test = require("node:test");
import type { TestContext } from "node:test";
import assert = require("node:assert/strict");
import * as fs from "node:fs";
import * as path from "node:path";
import {
  activePromptRuleDelivery, configurePromptRuleIndex, inlineSingleSendRules,
  promptRuleSupplement, readPromptRuleLibrary, renderPromptRuleIndex,
} from "../../promptRuleIndex";

const root = path.resolve(__dirname, "../../..");
const retired = ["department/director", "department/leader", "department/employee", "department/continuity",
  "department/collaboration", "examples/coordination"];

function copyInstall(testContext: TestContext): string {
  const tempRoot = path.join(root, ".tmp");
  fs.mkdirSync(tempRoot, { recursive: true });
  const install = fs.mkdtempSync(path.join(tempRoot, "规则 库 "));
  testContext.after(() => fs.rmSync(install, { recursive: true, force: true }));
  fs.cpSync(path.join(root, "media/prompt-rules"), path.join(install, "media/prompt-rules"), { recursive: true });
  fs.mkdirSync(path.join(install, "dist"));
  fs.copyFileSync(path.join(root, "dist/prompt-rule-version.json"), path.join(install, "dist/prompt-rule-version.json"));
  return install;
}

test.afterEach(() => { configurePromptRuleIndex(root, "full"); });

test("清单、规则正文和安装摘要一致，不保留已退役的选择项", () => {
  const library = readPromptRuleLibrary(root);
  const bodyIds = fs.readdirSync(library.root, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    .flatMap(({ name }) => fs.readdirSync(path.join(library.root, name)).filter((file) => file.endsWith(".md"))
      .map((file) => `${name}/${file.slice(0, -3)}`));
  assert.deepEqual(bodyIds.sort(), [...library.rules.keys()].sort());
  assert.match(library.rules.get("loop/main")!.body, /尽量补满宿主给出的当前可派名额/u);
  assert.match(library.rules.get("loop/dispatch")!.body, /工作足够时用满宿主给出的当前可派名额/u);
  assert.match(library.rules.get("vibe/delegation")!.body, /或为执行本轮明确要求的委派而需要核验目标时/u);
  assert.match(library.rules.get("vibe/delegation")!.body, /复杂、需要调查或验证.*都不构成本轮授权/u);
  assert.ok([...library.rules.keys()].every((id) => !id.startsWith("department/")));
  assert.equal(configurePromptRuleIndex(root, "indexed"), true);
  assert.match(renderPromptRuleIndex("经典 Loop", ["loop/main"], ["loop/blocked"])!, /按需 loop\/blocked\.md — 经典 Loop 主任务/);
  assert.match(renderPromptRuleIndex("混合验收", ["loop-plus/review"], ["examples/mixed-review"])!, /按需 examples\/mixed-review\.md/);
  assert.match(renderPromptRuleIndex("Vibe", ["vibe/delegation"], [])!, /必读 vibe\/delegation\.md/);
  for (const id of retired) {
    assert.equal(library.rules.has(id), false);
    assert.equal(fs.existsSync(path.join(library.root, `${id}.md`)), false);
    assert.equal(renderPromptRuleIndex("执行", ["loop-plus/attempt"], [id]), null);
  }
});

test("只补发本轮所选正文；普通内联保留执行与阻塞协议", () => {
  const requiredVerificationEvidence = /用户、项目或派单明确要求本项执行验证时，记录实际命令、观察结果和未覆盖项/u;
  assert.equal(configurePromptRuleIndex(root, "indexed"), true);
  const prompt = renderPromptRuleIndex("执行", ["loop-plus/attempt"], ["loop-plus/attempt"])!;
  const marker = prompt.match(/RULES_UNREADABLE:[a-f0-9]+/)![0];
  assert.equal(prompt.match(/loop-plus\/attempt\.md/g)?.length, 1);
  assert.match(promptRuleSupplement(prompt, marker)!, requiredVerificationEvidence);
  assert.equal(promptRuleSupplement("用户提供的路径", marker), null);
  assert.equal(promptRuleSupplement(prompt, `${marker}\n../其它文件`), null);
  assert.doesNotMatch(inlineSingleSendRules(prompt), /先只回 RULES_UNREADABLE/);

  assert.equal(configurePromptRuleIndex(root, "inline"), true);
  const inline = renderPromptRuleIndex("执行", ["loop-plus/attempt"], [])!;
  assert.match(inline, requiredVerificationEvidence);
  assert.doesNotMatch(inline, /规则根目录|RULES_UNREADABLE/);
  const blocked = renderPromptRuleIndex("经典 Loop", ["loop/blocked"], [])!;
  assert.match(blocked, /status=blocked.*finalSummary/);
  assert.match(blocked, /kind=recoverable 或 impossible/);
  assert.match(blocked, /blocker\.nextSteps/);
});

test("含空格与中文的安装根可用，摘要不符或缺件回退完整模式", (testContext) => {
  const install = copyInstall(testContext);
  assert.equal(configurePromptRuleIndex(install, "indexed"), true);
  assert.ok(renderPromptRuleIndex("执行", ["loop-plus/attempt"], [])!.includes("规则 库 "));
  const rule = path.join(install, "media/prompt-rules/loop-plus/attempt.md");
  fs.appendFileSync(rule, "extra");
  assert.equal(configurePromptRuleIndex(install, "indexed"), false);
  assert.equal(activePromptRuleDelivery(), "full");
  assert.equal(renderPromptRuleIndex("执行", ["loop-plus/attempt"], []), null);
  fs.unlinkSync(rule);
  assert.equal(configurePromptRuleIndex(install, "inline"), false);
  assert.equal(activePromptRuleDelivery(), "full");
});

test("清单拒绝非法路径和循环依赖", (testContext) => {
  const install = copyInstall(testContext);
  const manifest = path.join(install, "media/prompt-rules/manifest.json");
  for (const [id, error] of [["../outside", /规则条目无效/], ["common/direct", /规则依赖无效/]] as const) {
    fs.writeFileSync(manifest, JSON.stringify({ version: 1, rules: [{ id, when: "测试", needs: [id] }] }));
    assert.throws(() => readPromptRuleLibrary(install), error);
  }
});
