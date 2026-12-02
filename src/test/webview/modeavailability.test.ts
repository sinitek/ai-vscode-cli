import test = require("node:test");
import assert = require("node:assert/strict");
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();
const { getWebviewHtml } = require("../../webview/viewContent") as typeof import("../../webview/viewContent");

test("tool settings expose only the supported modes and Loop+ clone review preference", () => {
  const html = getWebviewHtml({ cspSource: "self" });
  const aiTaskPanel = html.slice(html.indexOf('id="toolSettingsAiTaskPanel"'), html.indexOf('id="toolSettingsWorkspacePanel"'));
  const aiTaskCards = Array.from(aiTaskPanel.matchAll(/<section\b[^>]*>[\s\S]*?<\/section>/gu), ([card]) => card);
  assert.match(aiTaskCards[0], /id="taskModesCard"/u);
  assert.doesNotMatch(aiTaskCards[0], /data-mode-requirement/u);
  assert.deepEqual(aiTaskCards.slice(0, 6).map(card => Array.from(card.matchAll(/<(?:input|select)\b[^>]*\bid="([^"]+)"/gu), match => match[1])), [
    ["loopEnabled", "loopPlusEnabled"], ["loopPlusCloneReviewEnabled"], ["newTaskInteractiveMode"],
    ["loopGroupChatMessageLimit"], ["loopPlusDecisionSubtaskMax"], ["humanInteractionEnabled"],
  ]);
  assert.match(html, /<div id="toolSettingsGeneralPanel" class="tool-settings-panel active" role="tabpanel" aria-labelledby="toolSettingsGeneralTab">[\s\S]*?<\/section>\s*<\/div>\s*<div id="toolSettingsAiTaskPanel"/u);
  for (const [id, label] of [["loopEnabled", "开启 Loop"], ["loopPlusEnabled", "开启 Loop+"]]) {
    assert.equal(html.match(new RegExp(`<label [^>]*for="${id}">([^<]+)</label>`))?.[1], label);
    assert.match(html, new RegExp(`id="${id}"`));
  }
  const cardContaining = (id: string) => {
    const inputIndex = html.indexOf(`id="${id}"`);
    const cardStart = html.lastIndexOf("<section", inputIndex);
    const cardEnd = html.indexOf("</section>", inputIndex) + "</section>".length;
    return html.slice(cardStart, cardEnd);
  };
  assert.match(html, /id="loopPlusCloneReviewEnabled" checked/u);
  assert.match(html, /仅在支持并行验收的 CLI 中生效/u);
  assert.match(cardContaining("loopPlusCloneReviewEnabled"), /for="loopPlusCloneReviewEnabled">并行验收<\/label>/u);
  assert.doesNotMatch(html, /department|产研部|部门员工|总监|部门组长/u);
  for (const id of ["newTaskInteractiveMode", "loopGroupChatMessageLimit", "loopPlusDecisionSubtaskMax", "workspaceLoopPlusDecisionSubtaskMax"]) {
    assert.match(cardContaining(id), /data-mode-requirement="loop-or-loop-plus"/);
  }
});
