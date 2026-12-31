"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");
const { finalMessageCounts } = require("./vibe_cli_delegation_smoke.cjs");

test("the Vibe smoke counts each visible answer on its original user message", async t => {
  const chromium = process.env.CHROMIUM_PATH;
  const tempRoot = process.env.VIBE_SMOKE_TEST_TMP_ROOT;
  assert.ok(chromium, "Set CHROMIUM_PATH to the Chromium or Chrome executable.");
  assert.ok(path.isAbsolute(tempRoot ?? ""), "Set VIBE_SMOKE_TEST_TMP_ROOT to an absolute directory.");
  fs.mkdirSync(tempRoot, { recursive: true });
  const root = fs.mkdtempSync(path.join(tempRoot, "reply-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const binding = { evaluate: source => source };
  const expression = await finalMessageCounts(binding);
  const marker = "父回合已收到子会话结果。";
  const stoppedMarker = "父回合已收到子会话停止结果。";
  const stoppedExpression = await finalMessageCounts(binding, stoppedMarker);
  const assistant = (id, markup, attributes = "", classes = "") =>
    `<div class="message assistant ${classes}" data-message-id="${id}" ${attributes}><div class="bubble">${markup}</div></div>`;
  const answer = (message, kind = "final") =>
    `<div class="assistant-message-content assistant-message-content-${kind}">${message}</div>`;
  const html = path.join(root, "fixture.html");
  fs.writeFileSync(html, `<!doctype html><meta charset="utf-8">
    <div id="messages">
      <div class="message user" data-message-id="parent"><div class="bubble">请求</div></div>
      <div class="message user" data-message-id="continuation"><div class="bubble">Vibe 委派工具回传</div></div>
      ${assistant("thinking", '<div class="thinking-bubble"><div class="thinking-bubble-viewport">' + answer(marker, "streaming") + '</div></div>')}
      ${assistant("trace", answer(marker), "", "trace")}
      ${assistant("hidden", answer(marker), "hidden")}
      ${assistant("invisible", answer(marker), 'style="visibility: hidden"')}
      ${assistant("transparent", answer(marker), 'style="opacity: 0"')}
      ${assistant("collapsed", '<details><summary>展开</summary>' + answer(marker) + '</details>')}
      ${assistant("actions", answer("其他内容") + '<div class="message-actions"><button>' + marker + '</button>' + assistant("nested", answer(marker)) + '</div>')}
      ${assistant("hidden-inline", answer('其他内容<span hidden>' + marker + '</span>'))}
      ${assistant("reply", answer(marker))}
      ${assistant("stopped", answer(stoppedMarker))}
      <div class="message user" data-message-id="another-parent"><div class="bubble">第二个请求</div></div>
    </div>
    ${assistant("outside", answer(marker))}
    <output id="result"></output>
    <script>
      const count = () => ${expression};
      const message = id => document.querySelector("[data-message-id=" + id + "]");
      const visible = count();
      const stopped = ${stoppedExpression};
      const reply = message("reply");
      const thinking = message("thinking").querySelector(".thinking-bubble").cloneNode(true);
      reply.querySelector(".bubble").prepend(thinking);
      const thinkingInReply = count();
      thinking.remove();
      const duplicate = reply.cloneNode(true);
      duplicate.dataset.messageId = "another-reply";
      reply.after(duplicate);
      const twoIds = count();
      duplicate.dataset.messageId = "reply";
      const streaming = duplicate.querySelector(".assistant-message-content");
      streaming.classList.replace("assistant-message-content-final", "assistant-message-content-streaming");
      const sharedIdRows = count();
      reply.querySelector(".bubble").append(streaming);
      duplicate.remove();
      const sharedIdBubble = count();
      streaming.remove();
      const details = message("collapsed").querySelector("details");
      details.open = true;
      const openDetails = count();
      details.open = false;
      message("another-parent").after(reply.cloneNode(true));
      const twoParents = count();
      message("another-parent").nextElementSibling.remove();
      for (const id of ["trace", "hidden", "invisible", "transparent", "collapsed", "actions", "hidden-inline"]) {
        message(id).remove();
      }
      const thinkingAndFinal = count();
      reply.remove();
      const thinkingOnly = count();
      document.querySelector("#result").textContent = JSON.stringify({
        visible, stopped, thinkingInReply, twoIds, sharedIdRows, sharedIdBubble, openDetails, twoParents, thinkingAndFinal, thinkingOnly,
      });
    </script>`, "utf8");
  const result = spawnSync(chromium, [
    "--headless", "--no-first-run", "--disable-background-networking",
    "--use-mock-keychain", "--user-data-dir=" + path.join(root, "profile"),
    "--dump-dom", pathToFileURL(html).href,
  ], { encoding: "utf8", timeout: 30_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const observed = result.stdout.match(/<output id="result">([^<]*)<\/output>/u)?.[1];
  assert.ok(observed, "Chromium did not produce the reply counts.");
  assert.deepEqual(JSON.parse(observed), {
    visible: { parent: 1 },
    stopped: { parent: 1 },
    thinkingInReply: { parent: 1 },
    twoIds: { parent: 2 },
    sharedIdRows: { parent: 2 },
    sharedIdBubble: { parent: 1 },
    openDetails: { parent: 1 },
    twoParents: { parent: 1, "another-parent": 1 },
    thinkingAndFinal: { parent: 1 },
    thinkingOnly: {},
  });
});
