"use strict";

// macOS Extension Development Host integration probe. Build once before running.
// No VS Code/message-handler/appender mock: CDP clicks the shipped Webviews.
// Only the Responses service is synthetic; Codex executes a real gated shell tool.
// Usage: node scripts/loop_prompt_append_smoke.cjs --evidence-dir <dated-temp-dir>
// Optional: --modes coding,loop,loop_plus; CODEX_EXECUTABLE; SINITEK_VSCODE_EXE.
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const helper = require("./fixtures/loop_plus_group_continue_ui.cjs");
const { smokeSecretStorageArgs } = require("./fixtures/vscode_smoke_args.cjs");
const repo = path.resolve(__dirname, "..");
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const json = file => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
async function until(fn, label, budget = 60000) {
  const deadline = Date.now() + budget;
  while (Date.now() < deadline) { const value = await fn(); if (value) return value; await pause(100); }
  throw new Error(`Timed out: ${label}`);
}
function option(name, fallback) { const index = process.argv.indexOf(name); return index < 0 ? fallback : process.argv[index + 1]; }
function rows(file) { return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : []; }
function shellQuote(value) { return "'" + value.replaceAll("'", "'\\''") + "'"; }
function fullTask(root, task) {
  if (!task) return null;
  return json(path.join(root, "home/.sinitek_cli", task.file))?.tasks?.find(item => item.id === task.id) || null;
}
function persistence(root, task, text) {
  const stored = fullTask(root, task);
  const historyRoot = path.join(root, "home/.sinitek_cli/prompt-history");
  const histories = fs.existsSync(historyRoot) ? fs.readdirSync(historyRoot).filter(name => name.endsWith(".json")).map(name => {
    const file = path.join(historyRoot, name); return { file, items: json(file)?.items || [] };
  }) : [];
  const communicationFile = stored?.mainCommunicationFile;
  const communication = communicationFile && fs.existsSync(communicationFile) ? fs.readFileSync(communicationFile, "utf8") : "";
  return { stored, histories, communicationFile, communication, counts: {
    requirements: stored?.supplementalRequirements?.filter(item => item === text).length || 0,
    history: histories.flatMap(item => item.items).filter(item => item.prompt === text).length,
    // Count the exact submitted paragraph, excluding summaries/decisions quoting it.
    communication: communication.split(/\r?\n/).filter(line => line.trim() === text).length,
    queue: stored?.loopPlus?.userMessageQueue?.filter(item => item === text).length || 0,
  } };
}

function hostSource(root, product) {
  // Wrappers observe public runner calls and native receipts, forwarding all
  // arguments and results. No readiness field or final appender is replaced.
  return `"use strict";
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vscode=require('vscode');
const root=${JSON.stringify(root)},product=${JSON.stringify(product)};
const record=(kind,value={})=>fs.appendFileSync(path.join(root,'runner.jsonl'),JSON.stringify({kind,at:Date.now(),...value})+'\\n');
exports.run=async()=>{
 if(os.homedir()!==path.join(root,'home'))throw Error('HOME isolation failed');
 await require(path.join(product,'dist/config/configService')).applyConfig('codex',{profileId:'append-controlled'});
 const Runner=require(path.join(product,'dist/interactive/codexRunnerCore')).CodexInteractiveRunner;
 const original=Runner.prototype.runStreamed, steer=Runner.prototype.steer;
 let invocation=0;
 Runner.prototype.runStreamed=async function(prompt,handlers,...rest){
  if(this.options?.cwd!==path.join(root,'workspace'))return original.call(this,prompt,handlers,...rest);
  const run=++invocation;record('run',{run,prompt,cwd:this.options?.cwd});
  const wrapped={...handlers};
  for(const name of ['onThreadId','onTurnStarted','onTurnCompleted','onEvent']){
   wrapped[name]=(...args)=>{record(name,{run,args});return handlers[name]?.(...args);};
  }
  try{const value=await original.call(this,prompt,wrapped,...rest);record('runDone',{run});return value;}
  catch(error){record('runError',{run,error:String(error.stack||error)});throw error;}
 };
 Runner.prototype.steer=async function(prompt,images,onAccepted){
  record('steer',{prompt,threadId:this.options?.threadId,turnId:this.activeOperation?.activeTurnId});
  const rejectFile=path.join(root,'reject-native.signal'),connection=this.connection,native=connection?.steerTurn;
  if(fs.existsSync(rejectFile)&&native){fs.unlinkSync(rejectFile);connection.steerTurn=function(owner,params,...rest){record('nativeRejectionRequested',{expectedTurnId:params.expectedTurnId});return native.call(this,owner,{...params,expectedTurnId:'00000000-0000-0000-0000-000000000000'},...rest);};}
  try{const value=await steer.call(this,prompt,images,()=>{record('nativeAccepted',{threadId:this.options?.threadId,turnId:this.activeOperation?.activeTurnId});onAccepted?.();});record('steerDone');return value;}
  catch(error){record('steerError',{error:String(error.stack||error)});throw error;}
  finally{if(connection&&native)connection.steerTurn=native;}
 };
 for(const name of ['stop','stopAndRebuild']){const prior=Runner.prototype[name];if(prior)Runner.prototype[name]=function(...args){record(name);return prior.apply(this,args);};}
 const extension=vscode.extensions.getExtension('sinitek.sinitek-cli-tools');await extension.activate();
 if(extension.extensionPath!==product)throw Error('candidate isolation failed');
 await vscode.commands.executeCommand('sinitek-cli-tools.openPanel');
 fs.writeFileSync(path.join(root,'ready.json'),JSON.stringify({extensionPath:extension.extensionPath,vscode:vscode.version,pid:process.pid,home:os.homedir()}));
 const end=Date.now()+240000;
 while(Date.now()<end&&!fs.existsSync(path.join(root,'finish.signal'))){
  const request=path.join(root,'open-group.json');
  if(fs.existsSync(request)){const {taskId}=JSON.parse(fs.readFileSync(request));fs.unlinkSync(request);await vscode.commands.executeCommand('sinitek-cli-tools.openLoopGroupChat',taskId);}
  const focus=path.join(root,'focus-editor.signal');
  if(fs.existsSync(focus)){fs.unlinkSync(focus);await vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup');fs.writeFileSync(path.join(root,'focus-editor.done'),JSON.stringify(vscode.window.tabGroups.all.map(group=>({active:group.isActive,tabs:group.tabs.map(tab=>({label:tab.label,active:tab.isActive}))}))));}
  await new Promise(resolve=>setTimeout(resolve,100));
 }
 await vscode.commands.executeCommand('workbench.action.quit');
};
`;
}

function prepare(root, product, port, codex) {
  for (const name of ["home/.codex/__config", "home/.sinitek_cli/workspace-settings", "workspace", "user-data/User", "extensions", "tmp"]) fs.mkdirSync(path.join(root, name), { recursive: true });
  const config = ['model = "controlled-model"', 'model_provider = "controlled"', 'model_reasoning_effort = "low"',
    'check_for_update_on_startup = false', '[features]', 'plugins = false', '[model_providers.controlled]',
    'name = "Append local test"', `base_url = "http://127.0.0.1:${port}/v1"`, 'wire_api = "responses"', 'requires_openai_auth = false'].join("\n");
  fs.writeFileSync(path.join(root, "home/.codex/config.toml"), config);
  write(path.join(root, "home/.codex/__config/append-controlled.json"), { id: "append-controlled", name: "Append local test", platform: "codex", configContent: config, authContent: "", createdAt: Date.now(), updatedAt: Date.now() });
  write(path.join(root, "home/.sinitek_cli/settings.json"), { currentCli: "codex", humanInteractionEnabled: false,
    autoCompactContextAfterRun: false, autoCompactContextBeforeRun: false, memoryAutoExtractAfterCompact: false, memoryAutoExtractAfterLoopTask: false,
    cliEnabledByName: Object.fromEntries(["codex", "claude", "opencode", "grok", "dsh", "kimi-code", "zcode"].map(cli => [cli, cli === "codex"])) });
  const workspace = path.join(root, "workspace");
  const key = "workspace_" + crypto.createHash("sha256").update(workspace).digest("hex").slice(0, 12);
  write(path.join(root, "home/.sinitek_cli/workspace-settings", key + ".json"), { currentCli: "codex", activeConfigIdByCli: { codex: "append-controlled" }, interactiveModeByCli: { codex: "coding" } });
  write(path.join(root, "user-data/User/settings.json"), { "window.title": "Append integration isolated", "window.confirmBeforeClose": "never",
    "workbench.startupEditor": "none", "security.workspace.trust.enabled": false, "extensions.autoCheckUpdates": false,
    "extensions.autoUpdate": false, "update.mode": "none", "telemetry.telemetryLevel": "off", "window.restoreWindows": "none",
    "sinitek-cli-tools.autoOpenPanel": false, "sinitek-cli-tools.defaultCli": "codex", "sinitek-cli-tools.humanInteractionNotifications": false,
    "sinitek-cli-tools.thinkingMode": "low", "sinitek-cli-tools.commands.codex": codex });
  fs.writeFileSync(path.join(root, "extension-test.cjs"), hostSource(root, product));
}

async function service(root, mode, record, marker) {
  const frame = event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
  const server = http.createServer(async (req, res) => {
    try {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      let bytes = Buffer.concat(chunks);
      if (req.headers["content-encoding"] === "gzip") bytes = zlib.gunzipSync(bytes);
      if (req.headers["content-encoding"] === "zstd") bytes = zlib.zstdDecompressSync(bytes);
      const body = JSON.parse(bytes.toString());
      const invocation = rows(path.join(root, "runner.jsonl")).filter(row => row.kind === "run").at(-1)?.run;
      record.requests.push({ path: req.url, invocation, body });
      const summary = JSON.stringify(body.input).includes("你是任务摘要器");
      const results = (body.input || []).filter(item => item.type === "function_call_output");
      const toolResult = results.some(item => String(item.output).includes("APPEND_TOOL_OK"));
      let output;
      if (summary) {
        output = [{ type: "message", role: "assistant", phase: "final_answer", id: "msg_" + crypto.randomUUID(), status: "completed", content: [{ type: "output_text", text: "隔离追加回归", annotations: [] }] }];
      } else if (!toolResult && results.length) {
        const last = String(results.at(-1).output);
        const session = last.match(/session ID[: ]+([0-9]+)/i)?.[1];
        assert.ok(session, "a yielding native tool must expose its process session");
        output = [{ type: "function_call", name: "write_stdin", call_id: "call_" + crypto.randomUUID(), arguments: JSON.stringify({ session_id: Number(session), chars: "", yield_time_ms: 1000, max_output_tokens: 1000 }), id: "fc_" + crypto.randomUUID() }];
      } else if (!toolResult) {
        const tool = (body.tools || []).find(item => ["shell_command", "exec_command", "shell"].includes(item.name));
        assert.ok(tool, "real Codex advertises its native shell tool");
        const command = `touch ${shellQuote(path.join(root, "tool-started"))}; while [ ! -f ${shellQuote(path.join(root, "release"))} ]; do sleep 0.1; done; printf APPEND_TOOL_OK`;
        const args = tool.name === "exec_command" ? { cmd: command, yield_time_ms: 10000, max_output_tokens: 1000 }
          : tool.name === "shell" ? { command: ["/bin/sh", "-c", command], timeout_ms: 120000 } : { command, timeout_ms: 120000 };
        output = [{ type: "function_call", name: tool.name, call_id: "call_" + crypto.randomUUID(), arguments: JSON.stringify(args), id: "fc_" + crypto.randomUUID() }];
      } else {
        const input = JSON.stringify(body.input);
        record.toolResult = input.includes("APPEND_TOOL_OK");
        record.markerInModelInput = input.includes(marker);
        if (invocation === 1) record.originalModelInput = { markerPresent: input.includes(marker), toolResultPresent: record.toolResult };
        if (mode !== "coding" && invocation > 1) {
          write(path.join(root, "followup-seen.json"), { invocation });
          await until(() => fs.existsSync(path.join(root, "followup-release")), "controlled follow-up observation", 30000);
        }
        let text = `${marker} APPEND_TOOL_OK`;
        if (mode === "loop") text = JSON.stringify({ status: "completed", estimatedRemainingRounds: 0, progressPercent: 100, finalSummary: text, answerConclusion: text });
        if (mode === "loop_plus") text = JSON.stringify({ status: "completed", directCompletion: true, progressEstimate: { delivered: 100, implementation: 0, verification: 0, rework: 0 }, estimatedRemainingRounds: 0, answerConclusion: text, finalSummary: text });
        output = [{ type: "message", role: "assistant", phase: "final_answer", id: "msg_" + crypto.randomUUID(), status: "completed", content: [{ type: "output_text", text, annotations: [] }] }];
      }
      const response = { id: "resp_" + crypto.randomUUID(), object: "response", model: "controlled-model", status: "completed", output, usage: { input_tokens: 50, output_tokens: 20, total_tokens: 70 } };
      const events = [{ type: "response.created", response: { ...response, status: "in_progress", output: [] } }, ...output.flatMap((item, output_index) => [
        { type: "response.output_item.added", output_index, item }, ...(item.type === "message" ? [{ type: "response.output_text.delta", output_index, content_index: 0, item_id: item.id, delta: item.content[0].text }] : []),
        { type: "response.output_item.done", output_index, item }]), { type: "response.completed", response }];
      res.writeHead(200, { "content-type": "text/event-stream" }); res.end(events.map(frame).join(""));
    } catch (error) { record.serverErrors.push(String(error.stack || error)); res.writeHead(500); res.end(String(error)); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return server;
}

async function click(browser, binding, selector) {
  const point = await binding.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e||e.disabled)throw Error('button unavailable');e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
  await browser.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...point }, binding.session.sessionId);
  await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...point }, binding.session.sessionId);
}
async function fill(binding, selector, value) {
  await binding.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
}
async function key(browser, binding, keyName, shift = false) {
  const keyCode = keyName === "Tab" ? 9 : 13;
  const params = { key: keyName, code: keyName, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers: shift ? 8 : 0 };
  await browser.send("Input.dispatchKeyEvent", { type: "keyDown", ...params }, binding.session.sessionId);
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", ...params }, binding.session.sessionId);
}
async function uiState(binding, selectors) {
  return binding.evaluate(`(()=>({width:innerWidth,height:innerHeight,overflow:document.documentElement.scrollWidth>innerWidth,focus:document.activeElement?.id,
    controls:${JSON.stringify(selectors)}.map(selector=>{const e=document.querySelector(selector),s=getComputedStyle(e);return {selector,background:s.backgroundColor,color:s.color,outline:s.outlineStyle,disabled:e.disabled};})}))()`);
}
async function foreground(browser) {
  const { targetInfos } = await browser.send("Target.getTargets");
  const target = targetInfos.find(item => item.type === "page");
  assert.ok(target, "isolated workbench target exists");
  await browser.send("Target.activateTarget", { targetId: target.targetId });
  const { sessionId } = await browser.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
  try {
    await browser.send("Page.bringToFront", {}, sessionId);
    await browser.send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
  } finally { await browser.send("Target.detachFromTarget", { sessionId }); }
}
async function bindPanel(browser, port) {
  const target = await until(async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json())).find(t => t.type === "iframe" && t.url.includes("sinitek.sinitek-cli-tools") && t.url.includes("purpose=webviewView")), "ordinary panel target");
  const session = await helper.attach(browser, target);
  return { target, session, evaluate: await helper.bindFrame(browser, session) };
}
async function screenshot(browser, binding, file) {
  // Electron rejects captureScreenshot on a Webview iframe target. Capture the
  // actual workbench top-level page, including the visible selected Webview.
  const { targetInfos } = await browser.send("Target.getTargets");
  const target = targetInfos.find(item => item.type === "page");
  assert.ok(target, "VS Code workbench page target exists");
  const { sessionId } = await browser.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
  try {
    const value = await browser.send("Page.captureScreenshot", { format: "png" }, sessionId);
    fs.writeFileSync(file, Buffer.from(value.data, "base64"));
  } finally { await browser.send("Target.detachFromTarget", { sessionId }); }
}
async function runMode(base, product, mode, codex) {
  const root = path.join(base, mode); fs.mkdirSync(root, { recursive: true });
  if (process.platform === "darwin") assert.ok(Buffer.byteLength(path.join(root, "user-data/1.14-main.sock")) <= 103,
    "macOS Unix socket path is too long; use a shorter --evidence-dir below ~/work/tmp/YYYYMMDD");
  const marker = "APPEND04_" + mode.toUpperCase() + "_" + crypto.randomUUID().replaceAll("-", "");
  const record = { mode, marker, layer: "real-extension-host-real-codex-local-responses", requests: [], serverErrors: [] };
  let server, child, browser, exit;
  try {
    server = await service(root, mode, record, marker);
    prepare(root, product, server.address().port, codex);
    const port = await helper.freePort();
    record.debugPort = port;
    const env = Object.fromEntries(["PATH", "LANG", "SHELL", "USER", "TMPDIR"].filter(key => process.env[key]).map(key => [key, process.env[key]]));
    Object.assign(env, { HOME: path.join(root, "home"), USERPROFILE: path.join(root, "home"), CODEX_HOME: path.join(root, "home/.codex"), CODEX_HOME_DIR: path.join(root, "home/.codex"), TMPDIR: path.join(root, "tmp") });
    const args = ["--new-window", "--skip-welcome", "--skip-release-notes", "--disable-updates", "--disable-telemetry", "--disable-workspace-trust", ...smokeSecretStorageArgs(), "--log=trace", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
      `--remote-debugging-port=${port}`, "--remote-debugging-address=127.0.0.1", `--remote-allow-origins=http://127.0.0.1:${port}`, `--user-data-dir=${root}/user-data`, `--extensions-dir=${root}/extensions`, `--extensionDevelopmentPath=${product}`, `--extensionTestsPath=${root}/extension-test.cjs`, `${root}/workspace`];
    record.launch = { executable: process.env.SINITEK_VSCODE_EXE || "/Applications/Visual Studio Code.app/Contents/MacOS/Code", args };
    const log = fs.openSync(path.join(root, "vscode.log"), "w");
    child = cp.spawn(record.launch.executable, args, { env, stdio: ["ignore", log, log], detached: true }); fs.closeSync(log);
    child.on("exit", (code, signal) => { exit = { code, signal }; });
    record.host = await until(() => { if (exit) throw new Error(`Extension Host exited before activation: ${JSON.stringify(exit)}`); return json(path.join(root, "ready.json")); }, "isolated host activation", 90000);
    browser = await helper.connect(port);
    await foreground(browser);
    const panel = await bindPanel(browser, port);
    await until(() => panel.evaluate("!!document.querySelector('#promptInput')"), "panel input");
    await pause(2000);
    await panel.evaluate(`(()=>{window.__appendEvents=[];window.addEventListener('message',e=>{if(['runStatus','promptAppendResult','promptAppendAvailability','appendMessage','assistantDelta'].includes(e.data?.type))window.__appendEvents.push(e.data);});const s=document.querySelector('#interactiveModeSelect');s.value=${JSON.stringify(mode)};s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
    const prompt = `APPEND04_INITIAL_${mode}: 这是隔离合成验证，只运行受控工具并正常回复。`;
    record.userInput = prompt;
    await fill(panel, "#promptInput", prompt);
    await click(browser, panel, "#sendPrompt");
    if (mode === "loop_plus") record.acceptancePlan = await helper.confirmAcceptancePlan(panel.evaluate);
    await until(() => fs.existsSync(path.join(root, "tool-started")), "real native shell tool entered wait", 90000);
    record.before = rows(path.join(root, "runner.jsonl"));
    let binding = panel;
    const supplement = `补充要求：最终结果必须包含 ${marker}。`;
    record.supplement = supplement;
    if (mode === "coding") {
      await fill(panel, "#promptInput", supplement);
      await click(browser, panel, "#sendPrompt");
      await until(() => panel.evaluate("!!document.querySelector('#appendPrompt')&&!document.querySelector('#appendPrompt').hidden&&!document.querySelector('#appendPrompt').disabled"), "native append available");
      await panel.evaluate("document.querySelector('#queuePrompt').focus()");
      await key(browser, panel, "Tab");
      assert.equal(await panel.evaluate("document.activeElement.id"), "appendPrompt");
      await key(browser, panel, "Tab");
      assert.equal(await panel.evaluate("document.activeElement.id"), "pauseAndSend");
      await key(browser, panel, "Tab", true);
      await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 }, panel.session.sessionId);
      await pause(300);
      record.ui = await uiState(panel, ["#queuePrompt", "#appendPrompt", "#pauseAndSend"]);
      assert.equal(record.ui.focus, "appendPrompt");
      assert.equal(record.ui.overflow, false);
      assert.equal(new Set(record.ui.controls.map(c => c.background)).size, 1, "all three conflict actions use the same primary background");
      await screenshot(browser, panel, path.join(root, "append-ready.png"));
      await click(browser, panel, "#appendPrompt");
    } else {
      const task = await until(() => helper.listTasks(path.join(root, "home")).find(t => t.rootPrompt.includes(`APPEND04_INITIAL_${mode}`)), "independent original Loop task");
      record.taskBefore = task;
      record.taskStoredBefore = fullTask(root, task);
      // Initial Loop+ startup also opens its panel. Let that request settle and
      // use the shipped group-chat opener instead of racing two host commands.
      await pause(1500);
      const canOpen = await panel.evaluate("(()=>{const e=document.querySelector('#openCurrentLoopGroupChat');return !!e&&!e.disabled&&e.getBoundingClientRect().width>0;})()");
      if (canOpen) await click(browser, panel, "#openCurrentLoopGroupChat");
      else fs.writeFileSync(path.join(root, "open-group.json"), JSON.stringify({ taskId: task.id }));
      fs.writeFileSync(path.join(root, "focus-editor.signal"), "focus group editor");
      record.editorFocus = await until(() => json(path.join(root, "focus-editor.done")), "group editor focus");
      await foreground(browser);
      binding = await helper.bindGroupEditor(browser, port, "sinitek.sinitek-cli-tools", task.id);
      await until(() => binding.evaluate("!!document.querySelector('[data-action=\"supplementTask\"]')"), "supplement action");
      await click(browser, binding, '[data-action="supplementTask"]');
      await until(() => binding.evaluate("document.querySelector('#continueDialogBackdrop').classList.contains('visible')"), "supplement dialog");
      record.dialogFocus = await binding.evaluate("document.activeElement?.id");
      await key(browser, binding, "Tab");
      await key(browser, binding, "Tab", true);
      assert.equal(await binding.evaluate("document.activeElement.id"), "continueDialogInput");
      record.ui = await uiState(binding, ['[data-action="supplementTask"]', "#continueDialogConfirm"]);
      assert.equal(record.ui.overflow, false);
      await fill(binding, "#continueDialogInput", supplement);
      await pause(250);
      await screenshot(browser, binding, path.join(root, "supplement-ready.png"));
      await click(browser, binding, "#continueDialogConfirm");
    }
    if (record.taskBefore) record.persistenceBeforeRelease = await until(() => {
      const saved = persistence(root, record.taskBefore, supplement);
      return saved.counts.requirements === 1 && saved.counts.history === 1 && saved.counts.communication === 1 ? saved : null;
    }, "one durable requirement, history item and communication paragraph");
    record.receipt = await until(() => rows(path.join(root, "runner.jsonl")).find(row => row.kind === "nativeAccepted"), "real turn/steer native confirmation", 20000);
    record.beforeRelease = rows(path.join(root, "runner.jsonl"));
    assert.equal(fs.existsSync(path.join(root, "release")), false);
    assert.equal(record.beforeRelease.filter(r => r.kind === "run").length, 1, "append did not start another runner call");
    assert.equal(record.beforeRelease.filter(r => ["stop", "stopAndRebuild"].includes(r.kind)).length, 0);
    assert.equal(record.beforeRelease.filter(r => r.kind === "nativeAccepted").length, 1);
    if (mode !== "coding") {
      // The native service itself rejects an intentionally wrong expectedTurnId.
      // The real appender and persistence/scheduler paths continue unchanged.
      const fallbackText = `补充要求：自动回退处理 FALLBACK_${marker}。`;
      record.fallbackText = fallbackText;
      fs.writeFileSync(path.join(root, "reject-native.signal"), "one native error");
      await click(browser, binding, '[data-action="supplementTask"]');
      await until(() => binding.evaluate("document.querySelector('#continueDialogBackdrop').classList.contains('visible')"), "second supplement dialog");
      await fill(binding, "#continueDialogInput", fallbackText);
      await click(browser, binding, "#continueDialogConfirm");
      record.nativeError = await until(() => rows(path.join(root, "runner.jsonl")).find(row => row.kind === "steerError"), "explicit native rejection", 20000);
      record.fallbackBeforeRelease = persistence(root, record.taskBefore, fallbackText);
      assert.equal(record.fallbackBeforeRelease.counts.requirements, 1);
      assert.equal(record.fallbackBeforeRelease.counts.history, 1);
      assert.equal(record.fallbackBeforeRelease.counts.communication, 1);
      assert.equal(rows(path.join(root, "runner.jsonl")).filter(r => r.kind === "run").length, 1);
      assert.equal(rows(path.join(root, "runner.jsonl")).filter(r => ["stop", "stopAndRebuild"].includes(r.kind)).length, 0);
      // An independent later message must survive the rejected FIFO occurrence.
      // Its native success cannot acknowledge the earlier failed occurrence.
      record.otherText = `补充要求：同时保留 OTHER_${marker}。`;
      await click(browser, binding, '[data-action="supplementTask"]');
      await until(() => binding.evaluate("document.querySelector('#continueDialogBackdrop').classList.contains('visible')"), "independent supplement dialog");
      await fill(binding, "#continueDialogInput", record.otherText);
      await click(browser, binding, "#continueDialogConfirm");
      await until(() => rows(path.join(root, "runner.jsonl")).filter(row => row.kind === "nativeAccepted").length === 2, "independent supplement native receipt", 20000);
      record.otherBeforeRelease = persistence(root, record.taskBefore, record.otherText);
      assert.equal(record.otherBeforeRelease.counts.requirements, 1);
      assert.equal(record.otherBeforeRelease.counts.history, 1);
      assert.equal(record.otherBeforeRelease.counts.communication, 1);
      record.allBeforeRelease = fullTask(root, record.taskBefore);
      if (mode === "loop_plus") assert.deepEqual(record.allBeforeRelease.loopPlus.userMessageQueue,
        [supplement, fallbackText, record.otherText], "native receipts never delete the durable FIFO");
    }
    fs.writeFileSync(path.join(root, "release"), "continue");
    await until(() => rows(path.join(root, "runner.jsonl")).some(row => row.kind === "onTurnCompleted"), "original native turn completed", 90000);
    await until(() => rows(path.join(root, "runner.jsonl")).some(row => row.kind === "runDone"), "original runner completed", 30000);
    if (mode !== "coding") {
      record.followup = await until(() => json(path.join(root, "followup-seen.json")), "existing scheduler follow-up main", 30000);
      record.followupTask = fullTask(root, helper.listTasks(path.join(root, "home")).find(t => t.id === record.taskBefore.id));
      if (mode === "loop_plus") assert.deepEqual(record.followupTask.loopPlus.userMessageQueue,
        [record.fallbackText, record.otherText], "only the confirmed contiguous prefix was consumed");
      fs.writeFileSync(path.join(root, "followup-release"), "continue");
      await until(() => helper.listTasks(path.join(root, "home")).find(t => t.id === record.taskBefore.id)?.status === "completed", "original task completes after fallback", 30000);
    }
    await pause(2000);
    record.runner = rows(path.join(root, "runner.jsonl"));
    record.panel = await panel.evaluate("({body:document.body.innerText.slice(-6000),draft:document.querySelector('#promptInput').value,events:window.__appendEvents})");
    if (mode !== "coding") record.taskAfter = helper.listTasks(path.join(root, "home")).find(t => t.id === record.taskBefore.id);
    const first = record.runner.filter(row => row.run === 1);
    const turns = [...new Set(first.filter(row => row.kind === "onTurnStarted").map(row => row.args[0]))];
    record.uniqueFirstTurns = turns;
    assert.equal(turns.length, 1);
    assert.equal(record.receipt.turnId, turns[0]);
    assert.equal(first.filter(row => row.kind === "onTurnCompleted").length, 1);
    assert.ok(record.originalModelInput?.markerPresent, "original turn model input contained the native supplement");
    assert.ok(record.originalModelInput?.toolResultPresent, "existing native tool result continued in the original turn");
    assert.deepEqual(record.serverErrors, []);
    if (mode === "coding") {
      assert.equal(record.panel.draft, "");
      assert.equal(record.panel.events.filter(e => e.type === "promptAppendResult" && !e.error).length, 1);
      assert.equal(record.panel.events.filter(e => e.type === "appendMessage" && e.message?.role === "user" && e.message.content === supplement).length, 1);
      assert.ok(record.panel.body.includes(marker));
    } else {
      assert.equal(record.taskAfter.id, record.taskBefore.id);
      record.persistence = persistence(root, record.taskAfter, supplement);
      assert.equal(record.persistence.counts.requirements, 1);
      assert.equal(record.persistence.counts.history, 1);
      assert.equal(record.persistence.counts.communication, 1);
      if (record.fallbackText) {
        record.fallbackPersistence = persistence(root, record.taskAfter, record.fallbackText);
        record.fallbackNextMain = record.runner.filter(row => row.kind === "run" && row.run > 1).some(row => row.prompt.includes(record.fallbackText));
        assert.equal(record.fallbackNextMain, true, "scheduler read the rejected supplement in its next existing main judgment");
        assert.equal(record.fallbackPersistence.counts.requirements, 1);
        assert.equal(record.fallbackPersistence.counts.history, 1);
        assert.equal(record.fallbackPersistence.counts.communication, 1);
        record.otherPersistence = persistence(root, record.taskAfter, record.otherText);
        assert.deepEqual(record.otherPersistence.counts, { requirements: 1, history: 1, communication: 1, queue: 0 });
        if (mode === "loop_plus") assert.deepEqual(record.persistence.stored.loopPlus.userMessageQueue, []);
        const followupPrompt = record.runner.find(row => row.kind === "run" && row.run === record.followup.invocation)?.prompt;
        assert.ok(followupPrompt.includes(record.otherText), "unrelated later message reached the existing follow-up");
        assert.equal(record.runner.filter(row => row.kind === "run").length, 2);
      }
    }
    await screenshot(browser, binding, path.join(root, "completed.png"));
    record.passed = true;
  } catch (error) {
    record.passed = false; record.error = String(error.stack || error);
    if (browser) await screenshot(browser, null, path.join(root, "failure.png")).catch(error => { record.screenshotError = String(error); });
  }
  finally {
    fs.writeFileSync(path.join(root, "release"), "cleanup");
    fs.writeFileSync(path.join(root, "followup-release"), "cleanup");
    // A missing append confirmation is a failure, but still observe the original
    // native tool/turn and durable scheduler fallback before shutting down.
    if (record.before) {
      try { await until(() => rows(path.join(root, "runner.jsonl")).some(row => row.kind === "runDone"), "original invocation drained before shutdown", 30000); await pause(1500); }
      catch (error) { record.drainError = String(error); }
      record.runner = rows(path.join(root, "runner.jsonl"));
      if (record.taskBefore) {
        record.taskAfter = helper.listTasks(path.join(root, "home")).find(t => t.id === record.taskBefore.id);
        record.persistence = persistence(root, record.taskAfter, record.supplement);
      }
    }
    browser?.close(); fs.writeFileSync(path.join(root, "finish.signal"), "done");
    if (child) {
      try { await until(() => exit, "natural Extension Host exit", 30000); record.exit = exit; assert.equal(exit.code, 0); assert.equal(exit.signal, null); }
      catch (error) {
        record.passed = false; record.cleanupError = String(error);
        // Bound the probe even if Electron fails to quit. Signal only the
        // detached process group whose live root still has our exact profile.
        const command = cp.spawnSync("ps", ["-p", String(child.pid), "-o", "command="], { encoding: "utf8" }).stdout || "";
        if (command.includes(`--user-data-dir=${root}/user-data`)) {
          record.forcedCleanup = { pid: child.pid, signal: "SIGTERM", identity: "exact isolated user-data-dir" };
          try { process.kill(-child.pid, "SIGTERM"); } catch (error) { record.forcedCleanup.error = String(error); }
          await until(() => exit, "owned process group termination", 10000).catch(error => { record.forcedCleanup.waitError = String(error); });
          record.exit = exit;
        }
      }
    }
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    write(path.join(root, "result.json"), record);
  }
  console.log(JSON.stringify({ mode, passed: record.passed, error: record.error, cleanupError: record.cleanupError, evidence: path.join(root, "result.json") }));
  return record;
}

(async () => {
  if (process.argv.includes("--help")) { console.log("Build first. node scripts/loop_prompt_append_smoke.cjs --evidence-dir <dated-temp-dir> [--modes coding,loop,loop_plus]\nRequires macOS VS Code and real Codex; uses only a local synthetic Responses service."); return; }
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date()).replaceAll("-", "");
  const base = path.resolve(option("--evidence-dir", path.join(os.homedir(), "work/tmp", date, "append-three-entry-" + Date.now())));
  fs.mkdirSync(base, { recursive: true });
  const product = path.join(base, "product");
  assert.equal(fs.existsSync(product), false, "use a fresh evidence directory per candidate run");
  const candidate = helper.copyCandidateExtension(repo, product);
  candidate.modules = Object.fromEntries(["extensionHost/loopSupplementAppend.js", "extensionHost/loopPlusRuntimeAdapter.js", "extensionHost/loopPlusOrchestration.js",
    "extensionHost/promptInteractiveRuntime.js", "interactive/codexRunnerCore.js", "webview/viewContentHtml.js", "webview/loopGroupChatPanel.js"].map(name =>
    ["dist/" + name, crypto.createHash("sha256").update(fs.readFileSync(path.join(product, "dist", name))).digest("hex")]));
  const codex = process.env.CODEX_EXECUTABLE || cp.spawnSync("which", ["codex"], { encoding: "utf8" }).stdout.trim();
  assert.ok(codex && fs.existsSync(codex), "real Codex binary required");
  write(path.join(base, "candidate.json"), { ...candidate, packageVersion: require(path.join(product, "package.json")).version, node: process.version, codex: cp.spawnSync(codex, ["--version"], { encoding: "utf8" }).stdout.trim(), platform: process.platform, arch: process.arch });
  const modes = option("--modes", "coding,loop,loop_plus").split(",");
  assert.ok(modes.every(mode => ["coding", "loop", "loop_plus"].includes(mode)));
  const results = [];
  for (const mode of modes) results.push(await runMode(base, product, mode, codex));
  write(path.join(base, "summary.json"), { passed: results.every(r => r.passed), modes: results.map(({ mode, passed, error, cleanupError, uniqueFirstTurns, marker }) => ({ mode, passed, error, cleanupError, uniqueFirstTurns, marker })) });
  if (results.some(r => !r.passed)) process.exitCode = 1;
})().catch(error => { console.error(error); process.exitCode = 1; });
