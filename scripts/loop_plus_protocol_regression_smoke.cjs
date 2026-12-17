"use strict";

/*
 * macOS Loop+ 协议回归入口。
 *
 * 确定性夹具场景在普通 Node 进程里安装与扩展宿主测试相同的 vscode 替身，
 * 再调用生产适配器 runEventDriven。这是插件的事件驱动正常入口，但不是 Extension Host 进程。
 * success-baseline-extension-host 复用部门激活烟测的隔离启动方式，在真实 Extension Host 里
 * 跑同一条成功基线。关页身份由 lp495 负责，本入口只记录关页尝试，不把它当失败。
 * group-continue-panel 只在显式 --scenario=group-continue-panel 时启动。它复制当前候选，
 * 不使用共享 dist，并在真实群聊页操作继续执行。最终候选的完整宿主验收不在本入口。
 */

const assert = require("node:assert/strict");
const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { smokeSecretStorageArgs } = require("./fixtures/vscode_smoke_args.cjs");

const product = path.resolve(__dirname, "..");
const dist = process.env.LOOP_PLUS_PROTOCOL_REGRESSION_DIST
  ? path.resolve(process.env.LOOP_PLUS_PROTOCOL_REGRESSION_DIST)
  : path.join(product, "dist");

const SCENARIOS = [
  {
    id: "success-baseline",
    lane: "deterministic-fixture",
    timeoutMs: 15000,
    input: "合成根提示经 runEventDriven 进入，fullstack 与子任务模型都设为 sub-model。主回复派发一个子任务；子任务以 end 交付；验收 progressPercent=30 且通过；收口回复 completed，并带齐默认验收与 requirementCoverage。",
    expected: "子任务实际模型是 sub-model。同一任务完成，进度 100，恰好一条 loop-plus-completed，没有协议拒绝，会话仍是夹具会话。",
    failure: "超时、任务未完成、进度不是 100、完成消息不是一条、出现协议拒绝、attempt 数不是 1，或会话被替换。",
  },
  {
    id: "empty-reply-recovery",
    lane: "deterministic-fixture",
    timeoutMs: 15000,
    input: "第一轮主回复是 status=end 的空字符串。自动续跑后的第二轮回复派发子任务 recovered。",
    expected: "先记录 format.EmptyResponse 和 continuation_requested，随后 recovered 子任务入运行，任务保持 running，并记录 protocol recovery 的 recovered。",
    failure: "超时、没有 EmptyResponse、空回复后直接暂停、没有派发 recovered，或任务不是 running。",
  },
  {
    id: "multi-failure-line-correlation",
    lane: "deterministic-fixture",
    timeoutMs: 15000,
    input: "锚点验收后，left 与 right 组成冻结批次。两行均有失败证据，先都省略 repairGuidance，再依次补上 left 和 right 的指导。",
    expected: "前两次分别定位第 0、1 行缺失的 repairGuidance，冻结顺序及 attempt 数不变。第三次提交后宿主为 left 和 right 各启动一次同 ID 返工。",
    failure: "超时、任一次部分提交、冻结顺序变化、返工 ID 或 attempt 数不符。",
  },
  {
    id: "preflight-rejection",
    lane: "deterministic-fixture",
    timeoutMs: 15000,
    input: "done 已进入首次验收且 busy 仍在运行。主回复 status=dispatch，nextStepPlan 指向原批次，子任务 overlap 写入 src/done.ts。",
    expected: "冻结验收拒绝提前派发，原因码 state.review_batch_open.dispatch_forbidden。纠正为 accept 后才启动 overlap。",
    failure: "超时、验收被抢占、overlap 提前启动、busy 被替换或纠正后未派发。",
  },
  {
    id: "accept-committed-partial-dispatch-reject",
    lane: "deterministic-fixture",
    timeoutMs: 15000,
    input: "done 的验收通过，progressPercent=33。fresh 与仍在运行的 busy 都以 independentSubtaskIds 在同一决策中派发。",
    expected: "done 已 reviewed/passed，进度 33，fresh 已启动，busy 仍只有原 attempt，原因码 state.dispatch.rejected，任务未完成。",
    failure: "超时、验收回滚、fresh 未启动、busy 被重复派发、进度丢失，或没有派发拒绝。",
  },
  {
    id: "consecutive-correction-progress",
    lane: "deterministic-fixture",
    timeoutMs: 15000,
    input: "alpha 验收先缺 progressPercent，再以 20 通过，并把 beta 列为 independentSubtaskIds 派发。beta 验收再次缺进度，随后以 45 通过。",
    expected: "两次无效纠正都不改变已保存进度。有效验收后进度依次为 20 和 45，且都小于 100。",
    failure: "超时、无效纠正改写进度、有效验收没有前移，或进度变成 100。",
  },
  {
    id: "late-event-frozen-batch",
    lane: "deterministic-fixture",
    timeoutMs: 15000,
    input: "source 的验收提示已经发出并保持冻结。此后 late 才以 end 交付。",
    expected: "活动验收仍只有 source。late 只出现在 reviewQueue。已发出的提示编号清单不含 late。",
    failure: "超时、活动验收被替换或清空、late 进入原冻结编号，或 source 不再是当前验收。",
  },
  {
    id: "protocol-unbounded-recovery",
    lane: "deterministic-fixture",
    timeoutMs: 15000,
    input: "Loop+ 主任务连续五次空回复，超过旧的四次纠错阈值；每次都自动进入下一主调用。第六次主调用仍挂起时重复请求续跑三次，再停止任务并返回空回复。",
    expected: "五次纠错都在同一任务和会话中继续，未进入 needs-review；挂起期间重复续跑不重复启动主调用，用户停止后当前空回复不触发第七次主调用。",
    failure: "超时、纠错次数仍受旧阈值限制、任务或会话身份变化、出现子任务、重复启动主调用，或停止后再次调用主任务。",
  },
  {
    id: "completion-gate",
    lane: "deterministic-fixture",
    timeoutMs: 15000,
    input: "alpha 已可验收时，beta 仍在运行。此时提交带齐通过证据的 completed。等 beta 交付并单独验收后，再提交 completed。",
    expected: "过早 completed 不完成父任务，beta 继续运行，且没有完成消息。合法收口后父任务完成，进度 100，完成消息恰好一条。",
    failure: "超时、提前完成、丢失 beta、合法收口后未完成，或完成消息不是一条。",
  },
  {
    id: "idle-supplement-extension-host",
    lane: "extension-host",
    timeoutMs: 690000,
    input: "在隔离的扩展宿主运行普通 Loop+，最后一个子任务中断后等待真实十分钟巡检。",
    expected: "主任务收到已保存的补充需求，按原逻辑 ID 续派一次，收到新报告后验收完成。",
    failure: "漏发或重复唤醒、续派身份变化、验收未完成或宿主异常退出。",
  },
  {
    id: "success-baseline-extension-host",
    lane: "extension-host",
    timeoutMs: 180000,
    input: "用隔离 HOME、user-data 和 extensions 启动已安装的 VS Code，--extensionTestsPath 指向本次生成的测试入口。入口确认产品由 onStartupFinished 激活后，执行与成功基线相同的合成输入。",
    expected: "子任务回报首次写事件遇锁，重试后只有一份执行报告。主任务准入遇锁四次，末次验收的完成写入也遇锁一次。宿主重试后进度达到 100，退出码为 0。",
    failure: "超时、退出码非 0、激活路径或 HOME 不符，或宿主内成功基线断言失败。",
  },
  {
    id: "clone-review-extension-host",
    lane: "extension-host",
    timeoutMs: 90000,
    input: "在隔离 Extension Development Host 中运行并行审核合成链：同一冻结批次三项交付、三个独立 reviewer、三份回执、主任务按原序复核提交。",
    expected: "确认开关、资格、fork 绑定检查、材料缺失/漂移/未支持回退、三份回执和主任务 FIFO 裁决；不得连接真实供应商。",
    failure: "超时、扩展未激活、未启动三个 reviewer、回执数量/顺序错误、材料漂移未拒绝或回退行为不符。",
  },
  {
    id: "group-continue-panel",
    lane: "group-continue-host",
    timeoutMs: 210000,
    input: "把当前候选复制到独立目录，用隔离 HOME、user-data、extensions 和工作区启动 macOS Extension Development Host。本地 JSON-RPC 替身把合成 Loop+ 任务停在可继续状态。在实际群聊页打开继续执行，并在同一次请求仍活跃时再次操作。",
    expected: "仍是原群聊页和原任务。群聊页数保持 1。首次请求显示正在启动续跑，主调用只增加一次。重复操作不再增加主调用。宿主插件错误为空。",
    failure: "超时、候选仍指向共享 dist、任务或群聊身份变化、页数变化、重复操作增加主调用、宿主插件报错，或进程组没有排空。",
  },
  {
    id: "classic-group-continue-empty-identity-lock",
    lane: "group-continue-host", timeoutMs: 240000,
    input: "在隔离 HOME 的身份目录中预置无人持有的 0 字节 transaction.lock，通过真实工作台 UI 创建经典 Loop，并完成一次本地 DSH 续跑。",
    expected: "扩展启动时安全回收空锁，经典 Loop 持久化成功并进入本地 DSH；活锁场景另由锁恢复单测覆盖。",
    failure: "空锁仍阻止创建、Loop 未进入本地 DSH、任务身份/群聊不稳定、插件报错或隔离进程组未排空。",
  },
  {
    id: "loop-plus-group-continue-empty-identity-lock",
    lane: "group-continue-host", timeoutMs: 240000,
    input: "在隔离 HOME 的身份目录中预置无人持有的 0 字节 transaction.lock，通过真实工作台 UI 创建 Loop+，并完成一次本地 DSH 续跑。",
    expected: "扩展启动时安全回收空锁，Loop+ 持久化成功并进入本地 DSH；活锁场景另由锁恢复单测覆盖。",
    failure: "空锁仍阻止创建、Loop+ 未进入本地 DSH、任务身份/群聊不稳定、插件报错或隔离进程组未排空。",
  },
  {
    id: "group-continue-reload",
    lane: "group-continue-host",
    timeoutMs: 210000,
    input: "在合成 Loop+ 任务的群聊里中止任务，重载 VS Code 窗口，直接在恢复的编辑器中继续执行。",
    expected: "新宿主恢复同一任务，续跑沿用原主任务标签和会话。从标签再打开时复用同一编辑器。",
    failure: "窗口重载、任务归属、续跑次数或编辑器复用断言失败。",
  },
  {
    id: "classic-group-continue-restart",
    lane: "group-continue-host",
    timeoutMs: 240000,
    input: "在经典 Loop 群聊中止任务，选中另一条对话，退出 VS Code 后重新打开原工作区。",
    expected: "直接从原群聊续跑，沿用原主会话，主任务标签打开后仍为同一群聊，重复操作只执行一次。",
    failure: "任务未恢复、续跑次数或原会话不符、重复群聊、页面异常、插件报错或宿主未自然退出。",
  },
  {
    id: "classic-group-continue-crash-auto-restore",
    lane: "group-continue-host", timeoutMs: 240000,
    input: "经典 Loop 主调用期间强制终止隔离 VS Code，重启后只观察 VS Code 对原群聊编辑器的自动恢复，不主动按任务 ID 打开群聊。",
    expected: "报告恢复路径为 vscode-auto-restore，原任务、主会话与群聊页面保持一致，恢复可继续后只发起一次原会话续跑，进程组排空。",
    failure: "自动恢复未复用原群聊、退化到要求主任务 Tab 的提示、任务/会话/页面变化、重复续跑或进程未清理。",
  },
  {
    id: "classic-group-continue-crash-task-id",
    lane: "group-continue-host", timeoutMs: 240000,
    input: "经典 Loop 主调用期间强制终止隔离 VS Code，重启后由夹具直接按持久任务 ID 打开群聊。",
    expected: "报告恢复路径为 task-id-direct，原任务、主会话与页面状态一致，点击后只发起一次原会话续跑，进程组排空。",
    failure: "任务 ID 打开失败或要求先打开主任务 Tab、任务/会话/页面变化、重复续跑或进程未清理。",
  },
  {
    id: "classic-group-continue-host-only-auto-restore",
    lane: "group-continue-host", timeoutMs: 240000,
    input: "经典 Loop 主调用期间只终止隔离工作台中的扩展宿主进程，保持 VS Code 工作台存活并等待扩展宿主自动恢复。",
    expected: "应用 PID 保持不变，扩展宿主 PID 改变，原群聊直接恢复并沿原主会话恰好续跑一次。",
    failure: "工作台退出、扩展宿主未恢复、原群聊或任务身份变化、要求先打开主任务 Tab、续跑次数或会话不符。",
  },
  {
    id: "classic-group-continue-host-only-explicit-reconnect",
    lane: "group-continue-host", timeoutMs: 240000,
    input: "经典 Loop 主调用期间只终止隔离工作台中的扩展宿主进程。保留原 iframe，等待其显示重新连接入口，以可信 Enter 显式重连后继续原任务。",
    expected: "工作台存活且无关对话保留。旧 iframe 被替换为唯一精确原任务群聊；重连前后 DSH 续跑为零，显式继续后原会话恰好续跑一次。",
    failure: "工作台/宿主交接不符、重连身份或唯一群聊断言失败、重连前发生续跑、重复操作增调、原任务/会话/账本不符或进程未清理。",
  },
  {
    id: "classic-group-continue-crash-missing-main-auto-restore",
    lane: "group-continue-host", timeoutMs: 240000,
    input: "经典 Loop 主调用期间终止隔离 VS Code。进程组排空后移除原主任务标签记录，保留原群聊、原生会话及消息。若启动时提前重建标签，从侧栏关闭该空闲标签。",
    expected: "点击前原会话确实没有标签。直接从恢复的原群聊继续，为原生会话重建唯一标签并恰好续跑一次。",
    failure: "主 Tab 未缺失、原生身份证据不完整、产生重复标签或群聊、回退要求打开主 Tab 或续跑账本不符。",
  },
  {
    id: "classic-group-continue-crash-missing-shadowed-main-auto-restore",
    lane: "group-continue-host", timeoutMs: 240000,
    input: "经典 Loop 强崩溃后移除原主标签，在同一原生会话保留原任务精确 main 标记和较新的已停止任务主标记。若启动时提前重建标签，从侧栏关闭该空闲标签。",
    expected: "点击前只有原群聊，无关对话仍选中，原生会话的标签数为零，原任务主标记早于已停止对照。继续后只重建一个原会话标签，原任务恰好续跑一次，重复操作不增调，对照仍停止。",
    failure: "主标签缺失或遮蔽证据不符、原运行环境恢复被拒绝、续跑目标或次数不符、对照状态变化、重复群聊或进程未清理。",
  },
  {
    id: "group-continue-restart",
    lane: "group-continue-host",
    timeoutMs: 210000,
    input: "在合成 Loop+ 群聊中止任务，选中另一对话，退出 VS Code，再启动相同工作区和用户配置。",
    expected: "首个应用进程正常退出。新进程从原群聊继续同一主会话，任务标签复用原群聊，重复操作只启动一次。",
    failure: "应用退出或恢复、主会话归属、续跑次数或编辑器复用断言失败。",
  },
  {
    id: "group-continue-restart-missing-main",
    lane: "group-continue-host",
    timeoutMs: 210000,
    input: "原生会话已创建且主模型还未回复。在隔离 VS Code 完全退出后移除主任务的标签记录，保留另一对话和群聊。",
    expected: "群聊恢复后等待用户继续，在原生会话重建主标签，保留原消息和另一对话，只发起一次续跑。",
    failure: "无法重建标签、借用另一标签、CLI 会话改变、消息丢失或重复续跑。",
  },
  {
    id: "group-continue-crash",
    lane: "group-continue-host",
    timeoutMs: 210000,
    input: "主调用仍在执行时强制终止已核实的隔离 VS Code 应用进程，再启动同一工作区并打开原任务群聊。",
    expected: "原任务恢复为可继续状态。点击后只向原 CLI 会话发出一次续跑。",
    failure: "原进程归属或退出未确认、其它进程仍存活、任务或会话变化、自动启动或重复派发。",
  },
  {
    id: "group-watchdog-crash", lane: "group-continue-host", timeoutMs: 750000,
    input: "隔离宿主在主调用期间退出，同一工作区保留普通执行和返工各一项，重开后等待共享巡检。",
    expected: "首个十分钟巡检将两个原 attempt 交给原主会话验收，唤醒一次，群聊中止后记录用户停止来源。",
    failure: "自动续跑次数、原会话、巡检时间或中止记录不符。",
  },
];

const FIXTURE_RUNNERS = {
  "success-baseline": successBaseline,
  "empty-reply-recovery": emptyReplyRecovery,
  "multi-failure-line-correlation": multiFailureLineCorrelation,
  "preflight-rejection": preflightRejection,
  "accept-committed-partial-dispatch-reject": acceptCommittedPartialDispatchReject,
  "consecutive-correction-progress": consecutiveCorrectionProgress,
  "late-event-frozen-batch": lateEventFrozenBatch,
  "protocol-unbounded-recovery": protocolUnboundedRecovery,
  "completion-gate": completionGate,
};

let runtime;

function loadRuntime() {
  if (runtime) return runtime;
  const fixturePath = path.join(dist, "test/extensionHost/fixtures/loopPlusRuntimeFixture.js");
  if (!fs.existsSync(fixturePath) || !fs.existsSync(path.join(dist, "extension.js"))) {
    throw new Error("缺少 dist 产物。请先在仓库根目录执行 npm run build，再运行本入口。");
  }
  if (process.env.LOOP_PLUS_PROTOCOL_REGRESSION_INSIDE_HOST !== "1") {
    require(path.join(dist, "test/vscodeMock.js")).installVscodeMock();
  }
  const fixture = require(fixturePath);
  const scheduler = require(path.join(dist, "loopPlusScheduler.js"));
  const accept = require(path.join(dist, "test/loopPlusAcceptFixture.js"));
  runtime = {
    createLoopPlusRuntimeFixture: fixture.createLoopPlusRuntimeFixture,
    waitForLoopPlus: fixture.waitForLoopPlus,
    buildLoopPlusFinishEventId: scheduler.buildLoopPlusFinishEventId,
    createLoopPlusScheduler: scheduler.createLoopPlusScheduler,
    withLoopPlusAcceptReviews: accept.withLoopPlusAcceptReviews,
    loopPlusAcceptanceChecksFixture: accept.loopPlusAcceptanceChecksFixture,
  };
  return runtime;
}

function child(id, files = [`src/${id}.ts`], progressWeightPercent) {
  return {
    id,
    title: id,
    taskType: "backend",
    writeFiles: files,
    ...(progressWeightPercent !== undefined ? { progressWeightPercent } : {}),
    prompt: `Implement ${id} without editing the parent task record or scheduler snapshot. Write scope: ${files.join(", ")}. Report only the attempt result.`,
  };
}

function decisionText(value) {
  return JSON.stringify(loadRuntime().withLoopPlusAcceptReviews(value));
}

function completedDecision(extra = {}) {
  return {
    status: "completed",
    answerConclusion: "synthetic completion",
    finalSummary: "synthetic final summary for the protocol regression gate",
    ...(extra.reviewEventId ? {
      acceptance: { passed: true, checks: loadRuntime().loopPlusAcceptanceChecksFixture() },
      requirementCoverage: [{ name: "synthetic scope", passed: true, detail: "covered by the fixture evidence" }],
    } : {}),
    ...extra,
  };
}

function createSession(options) {
  const fx = loadRuntime().createLoopPlusRuntimeFixture({ maxConcurrency: 5, decisionSubtaskMax: () => 5, ...options });
  const session = {
    fixture: fx,
    running: undefined,
    resumePromises: [],
    arm(label, timeoutMs) {
      let turn;
      fx.queueMain(async (input, tabId) => {
        const held = fx.holdMain();
        turn = {
          input,
          tabId,
          reply(value, content) {
            fx.publish(input, tabId, {
              status: "end",
              content: content === undefined ? decisionText(value) : content,
            });
            fx.releaseHeldMain();
          },
        };
        await held;
      });
      return () => waitUntil(() => Boolean(turn), label, timeoutMs).then(() => turn);
    },
    start(prompt = "SYNTHETIC_PROTOCOL_ROOT") {
      this.running = fx.adapter.runEventDriven({
        displayPrompt: prompt,
        modelPrompt: prompt,
        contextTags: [],
        loopMainModel: "main-model",
        loopSubtaskModel: "sub-model",
        loopSubtaskMode: "fullstack",
        loopSubtaskFullstackModel: "sub-model",
      }, { schedulingMode: "event_driven" }, fx.target);
      return this.running;
    },
    resume(prompt = "SYNTHETIC_PROTOCOL_RESUME") {
      const promise = fx.adapter.runEventDriven({
        displayPrompt: prompt,
        modelPrompt: prompt,
        contextTags: [],
      }, {
        schedulingMode: "event_driven",
        resumeTaskId: taskRecord(this).id,
        resumeRequested: true,
      }, fx.target);
      this.resumePromises.push(promise);
      return promise;
    },
  };
  return session;
}

async function waitUntil(predicate, label, timeoutMs = 8000) {
  const budgetAt = Date.now() + timeoutMs;
  let last = new Error(`timed out: ${label}`);
  while (Date.now() < budgetAt) {
    if (predicate()) return;
    try {
      await loadRuntime().waitForLoopPlus(predicate, label);
      return;
    } catch (error) {
      last = error;
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
  }
  throw last;
}

function taskRecord(session) {
  const id = session.fixture.createdTaskIds[0];
  const record = id ? session.fixture.readTask(id) : null;
  assert.ok(record, "the original task must remain readable");
  return record;
}

function snapshotOf(session) {
  return loadRuntime().createLoopPlusScheduler({ snapshot: taskRecord(session).loopPlus }).snapshot();
}

function activeReviews(session) {
  return session.fixture.adapter.host().getActiveReviewEventIds(taskRecord(session).id);
}

function protocolMisses(session) {
  return session.fixture.logs
    .filter((item) => item.event === "loop-plus-protocol-miss")
    .map((item) => item.detail);
}

function recoveryResults(session) {
  return session.fixture.logs
    .filter((item) => item.event === "loop-plus-protocol-recovery")
    .map((item) => item.detail.result);
}

function captureFinish(session, subtaskId) {
  const parked = session.fixture.peekParked(subtaskId);
  assert.ok(parked, `parked attempt for ${subtaskId}`);
  const attemptId = parked.input.loopAttemptId;
  assert.ok(attemptId, `attempt id for ${subtaskId}`);
  return { attemptId, eventId: loadRuntime().buildLoopPlusFinishEventId(subtaskId, attemptId) };
}

function finishDelivery(session, subtaskId) {
  const captured = captureFinish(session, subtaskId);
  session.fixture.finishParked(subtaskId, { status: "end", content: `SYNTHETIC_DELIVERY ${subtaskId}` });
  return captured;
}

async function waitParked(session, ids) {
  await waitUntil(() => ids.every((id) => session.fixture.peekParked(id)), `parked ${ids.join(",")}`);
}

async function successBaseline(session, blockFirstReview, finishInReview = false) {
  const initial = session.arm("success initial");
  const running = session.start();
  const first = await initial();
  if (blockFirstReview) session.fixture.queueMain(blockFirstReview);
  const review = session.arm("success review");
  first.reply({ status: "dispatch", subtasks: [child("baseline")] });
  await waitParked(session, ["baseline"]);
  assert.deepEqual(session.fixture.attemptCalls.map((call) => call.model), ["sub-model"]);
  const delivery = finishDelivery(session, "baseline");
  const reviewTurn = await review();
  const compactBatch = /^冻结验收（按序） (\[.*\])$/mu.exec(reviewTurn.input.modelPrompt);
  if (compactBatch) assert.deepEqual(JSON.parse(compactBatch[1]).map(item => item.eventId), [delivery.eventId]);
  else assert.match(reviewTurn.input.modelPrompt, new RegExp(`\\n1\\. ${escapeRegExp(delivery.eventId)}\\n`));
  if (finishInReview) {
    reviewTurn.reply(completedDecision({ reviewEventId: delivery.eventId }));
  } else {
    const closeout = session.arm("success closeout");
    reviewTurn.reply({
      status: "accept",
      reviewEventId: delivery.eventId,
      progressPercent: 30,
      reviews: [{ reviewEventId: delivery.eventId, acceptance: "passed", reason: "基线交付与证据符合要求" }],
    });
    const closeTurn = await closeout();
    closeTurn.reply(completedDecision());
  }
  await running;
  const task = taskRecord(session);
  assert.equal(task.status, "completed");
  assert.equal(task.loopPlusProgressPercent, 100);
  assert.equal(task.sessionId, session.fixture.target.sessionId);
  assert.equal(session.fixture.hostMessages.filter((message) => message === "loop-plus-completed").length, 1);
  assert.deepEqual(protocolMisses(session), []);
  assert.equal(session.fixture.createdTaskIds.length, 1);
  assert.equal(session.fixture.attemptCalls.length, 1);
}

async function emptyReplyRecovery(session) {
  session.fixture.queueMain(async (input, tabId) => {
    session.fixture.publish(input, tabId, { status: "end", content: "" });
  });
  const recovered = session.arm("empty recovery dispatch");
  session.start();
  const turn = await recovered();
  assert.equal(protocolMisses(session).at(-1)?.reasonCode, "format.EmptyResponse");
  assert.equal(recoveryResults(session).at(-1), "continuation_requested");
  turn.reply({ status: "dispatch", subtasks: [child("recovered")] });
  await waitParked(session, ["recovered"]);
  assert.equal(taskRecord(session).status, "running");
  assert.equal(recoveryResults(session).at(-1), "recovered");
  assert.equal(session.fixture.createdTaskIds.length, 1);
}

async function multiFailureLineCorrelation(session) {
  const initial = session.arm("correlation initial");
  session.start();
  const first = await initial();
  const anchorReview = session.arm("correlation anchor");
  first.reply({ status: "dispatch", subtasks: [child("anchor"), child("left"), child("right")] });
  await waitParked(session, ["anchor", "left", "right"]);
  const anchor = finishDelivery(session, "anchor");
  const anchorTurn = await anchorReview();
  const left = finishDelivery(session, "left");
  const right = finishDelivery(session, "right");
  await waitUntil(() => {
    const queued = snapshotOf(session).reviewQueue.map((item) => item.subtaskId);
    return queued.includes("left") && queued.includes("right");
  }, "left and right queued behind anchor");
  const batchWait = session.arm("correlation batch");
  anchorTurn.reply({
    status: "accept",
    reviewEventId: anchor.eventId,
    progressPercent: 10,
    reviews: [{ reviewEventId: anchor.eventId, acceptance: "passed", reason: "锚点证据符合要求" }],
  });
  const batch = await batchWait();
  const frozen = [left.eventId, right.eventId];
  assert.deepEqual(activeReviews(session), frozen);
  const missingBoth = session.arm("correlation missing both");
  const failedBatch = {
    status: "accept",
    reviewEventIds: frozen,
    progressEstimate: { delivered: 1, implementation: 0, verification: 1, rework: 2 },
    reviews: frozen.map(reviewEventId => ({
      reviewEventId, acceptance: "failed", reason: "交付报告缺少复验结果",
      checks: loadRuntime().loopPlusAcceptanceChecksFixture({
        "dispatched work": { passed: false, detail: `${reviewEventId} 报告中缺少该交付要求的复验结果` },
      }),
      acceptancePlanResults: [],
    })),
  };
  for (const review of failedBatch.reviews) {
    assert.ok(
      review.checks.some(check => !check.passed
        && check.criteria.some(criterion => criterion.priority === "high" && !criterion.passed)),
      `${review.reviewEventId} must contain failed high-priority evidence`,
    );
  }
  // Send the wire JSON directly. The shared fixture fills missing repairGuidance.
  batch.reply(undefined, JSON.stringify(failedBatch));
  const second = await missingBoth();
  assert.equal(protocolMisses(session).at(-1)?.reasonCode, "validation.accept.failed_repair_missing");
  assert.equal(protocolMisses(session).at(-1)?.fieldPath, "accept.reviews[0].repairGuidance");
  assert.deepEqual(activeReviews(session), frozen);
  assert.equal(session.fixture.attemptCalls.length, 3);
  const missingRight = session.arm("correlation missing right");
  failedBatch.reviews[0].repairGuidance = "重新运行 left 的回归检查并记录结果。";
  second.reply(undefined, JSON.stringify(failedBatch));
  await waitUntil(() => protocolMisses(session).length === 2, "第二行缺少返工指导");
  session.fixture.adapter.host().checkWaitingMainTasks();
  const third = await missingRight();
  assert.equal(protocolMisses(session).at(-1)?.reasonCode, "validation.accept.failed_repair_missing");
  assert.equal(protocolMisses(session).at(-1)?.fieldPath, "accept.reviews[1].repairGuidance");
  assert.deepEqual(activeReviews(session), frozen);
  assert.equal(session.fixture.attemptCalls.length, 3);
  failedBatch.reviews[1].repairGuidance = "重新运行 right 的回归检查并记录结果。";
  third.reply(undefined, JSON.stringify(failedBatch));
  await waitParked(session, ["left", "right"]);
  assert.equal(protocolMisses(session).length, 2);
  assert.equal(session.fixture.attemptCalls.length, 5);
  assert.notEqual(session.fixture.peekParked("left").input.loopAttemptId, left.attemptId);
  assert.notEqual(session.fixture.peekParked("right").input.loopAttemptId, right.attemptId);
  assert.deepEqual(activeReviews(session), []);
  assert.equal(taskRecord(session).status, "running");
}

async function preflightRejection(session) {
  const initial = session.arm("preflight initial");
  session.start();
  const first = await initial();
  const review = session.arm("preflight review");
  first.reply({ status: "dispatch", subtasks: [child("done", ["src/done.ts"]), child("busy", ["src/busy.ts"])] });
  await waitParked(session, ["done", "busy"]);
  const done = finishDelivery(session, "done");
  const busyAttempt = session.fixture.peekParked("busy").input.loopAttemptId;
  const reviewTurn = await review();
  const correction = session.arm("preflight correction");
  reviewTurn.reply({
    status: "dispatch",
    nextStepPlan: { objective: "验收后处理下一项" },
    subtasks: [child("overlap", ["src/done.ts"])],
  });
  const retry = await correction();
  const miss = protocolMisses(session).at(-1);
  assert.equal(miss?.reasonCode, "state.review_batch_open.dispatch_forbidden");
  assert.equal(miss?.dispatchWindow, "closed");
  assert.deepEqual(activeReviews(session), [done.eventId]);
  assert.equal(snapshotOf(session).currentReview?.eventId, done.eventId);
  assert.equal(session.fixture.peekParked("overlap"), null);
  assert.equal(session.fixture.peekParked("busy").input.loopAttemptId, busyAttempt);
  assert.equal(taskRecord(session).status, "running");
  retry.reply({ status: "accept", reviewEventId: done.eventId, progressPercent: 25,
    reviews: [{ reviewEventId: done.eventId, acceptance: "passed", reason: "已检查交付" }],
    independentSubtaskIds: ["overlap"], subtasks: [child("overlap", ["src/done.ts"])] });
  await waitParked(session, ["overlap"]);
  assert.equal(snapshotOf(session).seenAttempts.find(row => row.attemptId === done.attemptId)?.acceptance, "passed");
}

async function acceptCommittedPartialDispatchReject(session) {
  const initial = session.arm("partial initial");
  session.start();
  const first = await initial();
  const review = session.arm("partial review");
  first.reply({ status: "dispatch", subtasks: [child("done", ["src/done.ts"], 1), child("busy", ["src/busy.ts"])] });
  await waitParked(session, ["done", "busy"]);
  const done = finishDelivery(session, "done");
  const busyAttempt = session.fixture.peekParked("busy").input.loopAttemptId;
  const reviewTurn = await review();
  const correction = session.arm("partial correction");
  reviewTurn.reply({
    status: "accept",
    reviewEventId: done.eventId,
    progressPercent: 33,
    reviews: [{ reviewEventId: done.eventId, acceptance: "passed", reason: "done 的证据符合要求" }],
    independentSubtaskIds: ["fresh", "busy"],
    subtasks: [child("fresh", ["src/fresh.ts"], 1), child("busy", ["src/busy.ts"])],
  });
  await correction();
  const snap = snapshotOf(session);
  const reviewed = snap.seenAttempts.find((item) => item.subtaskId === "done" && item.disposition === "reviewed");
  assert.equal(reviewed?.acceptance, "passed");
  assert.equal(taskRecord(session).loopPlusProgressPercent, 33);
  assert.ok(session.fixture.peekParked("fresh"), "fresh must start");
  assert.equal(snap.seenAttempts.filter((item) => item.subtaskId === "busy").length, 1);
  assert.equal(session.fixture.peekParked("busy").input.loopAttemptId, busyAttempt);
  assert.equal(protocolMisses(session).at(-1)?.reasonCode, "state.dispatch.rejected");
  assert.equal(taskRecord(session).status, "running");
  assert.equal(session.fixture.hostMessages.includes("loop-plus-completed"), false);
}

async function consecutiveCorrectionProgress(session) {
  const initial = session.arm("progress initial");
  session.start();
  const first = await initial();
  const alphaReview = session.arm("progress alpha");
  first.reply({ status: "dispatch", subtasks: [child("alpha", undefined, 1)] });
  await waitParked(session, ["alpha"]);
  assert.equal(taskRecord(session).loopPlusProgressPercent, 0);
  const alpha = finishDelivery(session, "alpha");
  const alphaTurn = await alphaReview();
  const alphaRetry = session.arm("progress alpha retry");
  alphaTurn.reply(null, JSON.stringify({
    status: "accept",
    reviewEventId: alpha.eventId,
    reviews: [{ reviewEventId: alpha.eventId, acceptance: "passed", reason: "alpha 证据符合要求" }],
  }));
  const alphaRetryTurn = await alphaRetry();
  assert.match(alphaRetryTurn.input.modelPrompt, /progressEstimate/);
  assert.equal(taskRecord(session).loopPlusProgressPercent, 0);
  alphaRetryTurn.reply({
    status: "accept",
    reviewEventId: alpha.eventId,
    progressPercent: 20,
    reviews: [{ reviewEventId: alpha.eventId, acceptance: "passed", reason: "alpha 证据符合要求" }],
    independentSubtaskIds: ["beta"],
    subtasks: [child("beta", ["src/beta.ts"], 1)],
  });
  await waitParked(session, ["beta"]);
  assert.equal(taskRecord(session).loopPlusProgressPercent, 20);
  const betaReview = session.arm("progress beta");
  const beta = finishDelivery(session, "beta");
  const betaTurn = await betaReview();
  const betaRetry = session.arm("progress beta retry");
  betaTurn.reply(null, JSON.stringify({
    status: "accept",
    reviewEventId: beta.eventId,
    reviews: [{ reviewEventId: beta.eventId, acceptance: "passed", reason: "beta 证据符合要求" }],
  }));
  const betaRetryTurn = await betaRetry();
  assert.equal(taskRecord(session).loopPlusProgressPercent, 20);
  const closeout = session.arm("progress closeout");
  betaRetryTurn.reply({
    status: "accept",
    reviewEventId: beta.eventId,
    progressPercent: 45,
    reviews: [{ reviewEventId: beta.eventId, acceptance: "passed", reason: "beta 证据符合要求" }],
  });
  await closeout();
  assert.equal(taskRecord(session).loopPlusProgressPercent, 45);
  assert.ok(taskRecord(session).loopPlusProgressPercent < 100);
}

async function lateEventFrozenBatch(session) {
  const initial = session.arm("late initial");
  session.start();
  const first = await initial();
  const anchorReview = session.arm("late anchor");
  first.reply({ status: "dispatch", subtasks: [child("anchor"), child("source"), child("late")] });
  await waitParked(session, ["anchor", "source", "late"]);
  const anchor = finishDelivery(session, "anchor");
  const anchorTurn = await anchorReview();
  const source = finishDelivery(session, "source");
  await waitUntil(() => snapshotOf(session).reviewQueue.some((item) => item.subtaskId === "source"), "source queued");
  const frozenWait = session.arm("late frozen");
  anchorTurn.reply({
    status: "accept",
    reviewEventId: anchor.eventId,
    progressPercent: 15,
    reviews: [{ reviewEventId: anchor.eventId, acceptance: "passed", reason: "锚点证据符合要求" }],
  });
  const frozenTurn = await frozenWait();
  assert.deepEqual(activeReviews(session), [source.eventId]);
  const late = finishDelivery(session, "late");
  await waitUntil(() => snapshotOf(session).reviewQueue.some((item) => item.eventId === late.eventId), "late queued behind frozen batch");
  assert.deepEqual(activeReviews(session), [source.eventId]);
  assert.match(frozenTurn.input.modelPrompt, new RegExp(`\\n1\\. ${escapeRegExp(source.eventId)}\\n`));
  assert.doesNotMatch(frozenTurn.input.modelPrompt, new RegExp(`\\n\\d+\\. ${escapeRegExp(late.eventId)}\\n`));
  assert.equal(snapshotOf(session).currentReview?.eventId, source.eventId);
}

async function protocolUnboundedRecovery(session) {
  const initial = session.arm("recovery initial");
  session.start();
  let turn = await initial();
  const originalId = taskRecord(session).id;
  for (let correctionNumber = 1; correctionNumber <= 5; correctionNumber += 1) {
    const retry = session.arm(`recovery correction ${correctionNumber}`);
    assert.equal(turn.input.loopTaskId, originalId);
    assert.equal(turn.tabId, session.fixture.target.tabId);
    turn.reply(undefined, "");
    if (correctionNumber > 1) {
      await waitUntil(() => protocolMisses(session).length === correctionNumber, "连续协议失败进入巡检等待");
      session.fixture.adapter.host().checkWaitingMainTasks();
    }
    turn = await retry();
    assert.equal(session.fixture.mainCalls.length, correctionNumber + 1);
    assert.equal(session.fixture.createdTaskIds.length, 1);
    assert.equal(taskRecord(session).id, originalId);
    assert.equal(taskRecord(session).sessionId, session.fixture.target.sessionId);
    assert.equal(taskRecord(session).status, "running");
    assert.equal(protocolMisses(session).length, correctionNumber);
    assert.equal(session.fixture.attemptCalls.length, 0);
  }
  assert.equal(turn.input.loopTaskId, originalId);
  assert.equal(turn.tabId, session.fixture.target.tabId);
  session.resume();
  session.resume();
  session.resume();
  const duplicateResumeHoldUntil = Date.now() + 300;
  while (Date.now() < duplicateResumeHoldUntil) {
    assert.equal(session.fixture.mainCalls.length, 6);
    assert.equal(session.fixture.attemptCalls.length, 0);
    assert.equal(taskRecord(session).id, originalId);
    await new Promise((resolve) => setImmediate(resolve));
  }
  session.fixture.adapter.host().stopParent(originalId);
  await waitUntil(() => taskRecord(session).status === "stopped", "user stop during recovery");
  turn.reply(undefined, "");
  await Promise.all(session.resumePromises.map((promise) => promise.catch(() => undefined)));
  await session.running;
  assert.equal(session.fixture.mainCalls.length, 6);
  assert.equal(session.fixture.createdTaskIds.length, 1);
  assert.equal(taskRecord(session).id, originalId);
  assert.equal(taskRecord(session).sessionId, session.fixture.target.sessionId);
  assert.equal(taskRecord(session).status, "stopped");
  assert.equal(session.fixture.attemptCalls.length, 0);
}

async function completionGate(session) {
  const initial = session.arm("gate initial");
  session.start();
  const first = await initial();
  const alphaReview = session.arm("gate alpha review");
  first.reply({ status: "dispatch", subtasks: [child("alpha"), child("beta")] });
  await waitParked(session, ["alpha", "beta"]);
  const alpha = finishDelivery(session, "alpha");
  const alphaTurn = await alphaReview();
  alphaTurn.reply(completedDecision({ reviewEventId: alpha.eventId }));
  await waitUntil(() => {
    const snap = snapshotOf(session);
    return snap.seenAttempts.some((item) => item.attemptId === alpha.attemptId && item.disposition === "reviewed")
      && session.fixture.peekParked("beta");
  }, "early completion consumed only alpha");
  assert.equal(taskRecord(session).status, "running");
  assert.notEqual(taskRecord(session).loopPlusProgressPercent, 100);
  assert.equal(session.fixture.hostMessages.includes("loop-plus-completed"), false);
  const betaReview = session.arm("gate beta review");
  const beta = finishDelivery(session, "beta");
  const betaTurn = await betaReview();
  const closeout = session.arm("gate closeout");
  betaTurn.reply({
    status: "accept",
    reviewEventId: beta.eventId,
    progressPercent: 70,
    reviews: [{ reviewEventId: beta.eventId, acceptance: "passed", reason: "beta 证据符合要求" }],
  });
  const closeTurn = await closeout();
  const running = session.running;
  closeTurn.reply(completedDecision());
  await running;
  assert.equal(taskRecord(session).status, "completed");
  assert.equal(taskRecord(session).loopPlusProgressPercent, 100);
  assert.equal(session.fixture.hostMessages.filter((message) => message === "loop-plus-completed").length, 1);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function settle(session) {
  const observation = {
    tabCloseAttempts: session.fixture.closeSubtaskTabAttempts.length,
    closedTabs: session.fixture.closedSubtaskTabs.length,
    fixtureRoot: session.fixture.rootDir,
  };
  const id = session.fixture.createdTaskIds[0];
  if (id) {
    try { session.fixture.adapter.host().stopParent(id); } catch { /* 收口只负责释放本次夹具。 */ }
  }
  session.fixture.releaseHeldMain();
  for (const subtaskId of session.fixture.parkedSubtaskIds()) session.fixture.releaseParkedIfPresent(subtaskId);
  const pending = [session.running, ...session.resumePromises].filter(Boolean);
  await Promise.all(pending.map((promise) => Promise.resolve(promise).catch(() => undefined)));
  session.fixture.dispose();
  observation.fixtureRootRemoved = !fs.existsSync(observation.fixtureRoot);
  return observation;
}

function printCatalog() {
  for (const scenario of SCENARIOS) {
    console.log([
      `scenario=${scenario.id}`,
      `lane=${scenario.lane}`,
      `timeoutMs=${scenario.timeoutMs}`,
      `input=${scenario.input}`,
      `expected=${scenario.expected}`,
      `failure=${scenario.failure}`,
    ].join("\n"));
    console.log("");
  }
}

function selectedScenarios(options) {
  return SCENARIOS.filter((scenario) => {
    if (options.ids.size > 0 && !options.ids.has(scenario.id)) return false;
    if (scenario.lane === "group-continue-host" && !options.ids.has(scenario.id)) return false;
    if (options.fixtureOnly && scenario.lane !== "deterministic-fixture") return false;
    if (options.extensionHostOnly && scenario.lane !== "extension-host") return false;
    if (!options.extensionHostOnly && !options.includeExtensionHost && scenario.lane === "extension-host") return false;
    return true;
  });
}

async function runFixtureScenario(scenario) {
  const started = Date.now();
  console.log(`[loop-plus-protocol-regression] START scenario=${scenario.id} lane=${scenario.lane} timeoutMs=${scenario.timeoutMs}`);
  let session;
  let timer;
  const result = { id: scenario.id, lane: scenario.lane, result: "pass", elapsedMs: 0 };
  try {
    session = createSession();
    await Promise.race([
      FIXTURE_RUNNERS[scenario.id](session),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timeout ${scenario.timeoutMs}ms`)), scenario.timeoutMs);
      }),
    ]);
  } catch (error) {
    const elapsedMs = Date.now() - started;
    console.error(`[loop-plus-protocol-regression] FAIL scenario=${scenario.id} lane=${scenario.lane} timeoutMs=${scenario.timeoutMs} elapsedMs=${elapsedMs}`);
    console.error(`[loop-plus-protocol-regression] failureCriterion=${scenario.failure}`);
    console.error(error && error.stack ? error.stack : String(error));
    result.result = "fail";
    result.error = error && error.stack ? error.stack : String(error);
    try {
      result.recentProtocolMisses = session ? protocolMisses(session).slice(-4) : [];
      console.error(`[loop-plus-protocol-regression] scenario=${scenario.id} recentProtocolMisses=${JSON.stringify(result.recentProtocolMisses)}`);
    } catch { /* 失败输出保持场景 ID，不因诊断读取再次掩盖原始错误。 */ }
  } finally {
    clearTimeout(timer);
    if (session) {
      try {
        result.observation = await settle(session);
      } catch (error) {
        result.result = "fail";
        result.settleError = error && error.stack ? error.stack : String(error);
        console.error(`[loop-plus-protocol-regression] FAIL scenario=${scenario.id} cleanup=${result.settleError}`);
      }
    }
    result.elapsedMs = Date.now() - started;
  }
  if (result.result === "pass") {
    console.log(`[loop-plus-protocol-regression] PASS scenario=${scenario.id} lane=${scenario.lane} elapsedMs=${result.elapsedMs}`);
  }
  return result;
}

function vscodeExecutable() {
  if (process.env.SINITEK_VSCODE_EXE) return process.env.SINITEK_VSCODE_EXE;
  if (process.platform === "darwin") return "/Applications/Visual Studio Code.app/Contents/MacOS/Code";
  if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA || "", "Programs/Microsoft VS Code/Code.exe");
  return "/usr/share/code/code";
}

function processesFor(token, pid) {
  if (process.platform === "win32") {
    const result = cp.spawnSync("powershell.exe", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress"], { encoding: "utf8" });
    if (result.status !== 0) return [];
    const parsed = JSON.parse(result.stdout || "[]");
    const processes = Array.isArray(parsed) ? parsed : [parsed];
    return processes.filter((item) => item.CommandLine?.includes(token) || item.ParentProcessId === pid || item.ProcessId === pid);
  }
  const result = cp.spawnSync("ps", ["-axo", "pid=,pgid=,stat=,command="], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`无法核对本次进程：${result.stderr}`);
  return result.stdout.split("\n").filter((line) => {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    return match && !match[3].includes("Z") && (Number(match[2]) === pid || match[4].includes(token));
  });
}

async function launchExtensionHost(scenario, smoke = { script: __filename }) {
  const started = Date.now();
  console.log(`[loop-plus-protocol-regression] START scenario=${scenario.id} lane=${scenario.lane} timeoutMs=${scenario.timeoutMs}`);
  const token = `sinitek-lp-protocol-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  const root = fs.mkdtempSync(path.join(process.platform === "darwin" ? "/tmp" : os.tmpdir(), `${token}-`));
  const home = path.join(root, "home");
  const code = vscodeExecutable();
  let child;
  let exited = false;
  let forced = false;
  const report = { id: scenario.id, lane: scenario.lane, root, token };
  try {
    assert.equal(process.platform === "win32" || fs.existsSync(code), true, `未找到 VS Code：${code}`);
    assert.ok(fs.existsSync(code), `未找到 VS Code：${code}`);
    const manifest = JSON.parse(fs.readFileSync(path.join(product, "package.json"), "utf8"));
    for (const dir of [home, path.join(home, ".sinitek_cli"), path.join(root, "user-data/User"), path.join(root, "extensions"), path.join(root, "workspace")]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const clis = ["codex", "claude", "opencode", "grok", "dsh", "kimi-code", "zcode"];
    fs.writeFileSync(path.join(home, ".sinitek_cli/settings.json"), JSON.stringify({
      humanInteractionEnabled: false,
      autoCompactContextAfterRun: false,
      memoryAutoExtractAfterCompact: false,
      memoryAutoExtractAfterLoopTask: false,
      cliEnabledByName: Object.fromEntries(clis.map((cli) => [cli, false])),
    }));
    fs.writeFileSync(path.join(root, "user-data/User/settings.json"), JSON.stringify({
      "window.title": "Sinitek isolated Loop+ protocol regression",
      "workbench.startupEditor": "none",
      "security.workspace.trust.enabled": false,
      "extensions.autoCheckUpdates": false,
      "extensions.autoUpdate": false,
      "update.mode": "none",
      "telemetry.telemetryLevel": "off",
      "window.restoreWindows": "none",
      "sinitek-cli-tools.autoOpenPanel": false,
      "sinitek-cli-tools.humanInteractionNotifications": false,
      ...Object.fromEntries(clis.map((cli) => [`sinitek-cli-tools.commands.${cli}`, process.execPath])),
    }));
    const testEntry = path.join(root, "extension-test.js");
    fs.writeFileSync(testEntry, `"use strict";
const fs = require("fs");
const os = require("os");
const vscode = require("vscode");
exports.run = async () => {
  const resultPath = process.env.LOOP_PLUS_PROTOCOL_RESULT;
  const write = (value) => fs.writeFileSync(resultPath, JSON.stringify(value, null, 2));
  try {
    const id = process.env.LOOP_PLUS_PROTOCOL_EXTENSION_ID;
    const until = Date.now() + Number(process.env.LOOP_PLUS_PROTOCOL_ACTIVATION_BUDGET_MS || 60000);
    let extension;
    while (Date.now() < until) {
      extension = vscode.extensions.getExtension(id);
      if (extension && extension.isActive) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!extension || !extension.isActive) throw new Error("onStartupFinished did not activate the product");
    if (fs.realpathSync(extension.extensionPath) !== fs.realpathSync(process.env.LOOP_PLUS_PROTOCOL_PRODUCT)) {
      throw new Error("activated extension path is not the product under test");
    }
    if (fs.realpathSync(os.homedir()) !== fs.realpathSync(process.env.LOOP_PLUS_PROTOCOL_HOME)) {
      throw new Error("Extension Host HOME was not isolated");
    }
    const smoke = require(process.env.LOOP_PLUS_PROTOCOL_SMOKE);
    const scenarioResult = await smoke.runExtensionHostScenario(${JSON.stringify(scenario.id)});
    write({ ok: true, scenario: scenarioResult, vscode: vscode.version, extensionPath: extension.extensionPath });
  } catch (error) {
    write({ ok: false, error: error && error.stack ? error.stack : String(error) });
    throw error;
  }
};
`);
    const env = Object.fromEntries(["SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "PATH", "TEMP", "TMP", "TMPDIR", "LANG", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR"]
      .filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
    Object.assign(env, {
      HOME: home,
      USERPROFILE: home,
      APPDATA: path.join(home, "AppData/Roaming"),
      LOCALAPPDATA: path.join(home, "AppData/Local"),
      CODEX_HOME: path.join(home, ".codex"),
      LOOP_PLUS_PROTOCOL_REGRESSION_INSIDE_HOST: "1",
      LOOP_PLUS_PROTOCOL_SMOKE: smoke.script,
      ...(smoke.codexExecutable ? { CODEX_REVIEW_TEST_EXECUTABLE: smoke.codexExecutable } : {}),
      LOOP_PLUS_PROTOCOL_RESULT: path.join(root, "scenario-result.json"),
      ...(process.env.LOOP_PLUS_CLONE_REVIEW_EVIDENCE_FILE
        ? { LOOP_PLUS_CLONE_REVIEW_EVIDENCE_FILE: process.env.LOOP_PLUS_CLONE_REVIEW_EVIDENCE_FILE } : {}),
      LOOP_PLUS_PROTOCOL_EXTENSION_ID: `${manifest.publisher}.${manifest.name}`,
      LOOP_PLUS_PROTOCOL_ACTIVATION_BUDGET_MS: "60000",
      LOOP_PLUS_PROTOCOL_PRODUCT: product,
      LOOP_PLUS_PROTOCOL_HOME: home,
      LOOP_PLUS_PROTOCOL_REGRESSION_DIST: dist,
    });
    const args = ["--new-window", "--skip-welcome", "--skip-release-notes", "--disable-updates", "--disable-telemetry", "--disable-workspace-trust", ...smokeSecretStorageArgs(),
      `--user-data-dir=${path.join(root, "user-data")}`, `--extensions-dir=${path.join(root, "extensions")}`,
      `--extensionDevelopmentPath=${product}`, `--extensionTestsPath=${testEntry}`, path.join(root, "workspace")];
    if (smoke.codexExecutable && scenario.id === "clone-review-extension-host") {
      const { freePort, debugAllowOrigin } = require("./fixtures/loop_plus_group_continue_ui.cjs");
      const port = await freePort();
      args.unshift(`--remote-debugging-port=${port}`, "--remote-debugging-address=127.0.0.1", `--remote-allow-origins=${debugAllowOrigin(port)}`);
      env.LOOP_PLUS_REVIEW_UI_PORT = String(port);
    }
    const output = fs.openSync(path.join(root, "vscode.log"), "w");
    child = cp.spawn(code, args, { env, detached: process.platform !== "win32", windowsHide: true, stdio: ["ignore", output, output] });
    fs.closeSync(output);
    child.once("exit", (exitCode, signal) => { exited = true; report.exit = { exitCode, signal }; });
    child.once("error", (error) => { exited = true; report.spawnError = error.message; });
    const deadline = Date.now() + scenario.timeoutMs;
    while (!exited && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
    if (!exited) throw new Error(`timeout ${scenario.timeoutMs}ms`);
    const resultPath = path.join(root, "scenario-result.json");
    if (fs.existsSync(resultPath)) report.scenario = JSON.parse(fs.readFileSync(resultPath, "utf8"));
    if (report.exit?.exitCode !== 0 || report.scenario?.ok !== true) {
      throw new Error(report.scenario?.error || JSON.stringify(report.exit || report.spawnError));
    }
    const elapsedMs = Date.now() - started;
    report.result = "pass";
    report.elapsedMs = elapsedMs;
    report.outcome = { id: scenario.id, lane: scenario.lane, result: "pass", elapsedMs, extensionHost: report.scenario };
  } catch (error) {
    const elapsedMs = Date.now() - started;
    console.error(`[loop-plus-protocol-regression] FAIL scenario=${scenario.id} lane=${scenario.lane} timeoutMs=${scenario.timeoutMs} elapsedMs=${elapsedMs}`);
    console.error(`[loop-plus-protocol-regression] failureCriterion=${scenario.failure}`);
    console.error(error && error.stack ? error.stack : String(error));
    if (fs.existsSync(path.join(root, "vscode.log"))) {
      console.error(fs.readFileSync(path.join(root, "vscode.log"), "utf8").slice(-4000));
    }
    report.result = "fail";
    report.elapsedMs = elapsedMs;
    report.error = error && error.stack ? error.stack : String(error);
    report.outcome = { id: scenario.id, lane: scenario.lane, result: "fail", elapsedMs, error: report.error };
  } finally {
    if (child?.pid) {
      try {
        let remaining = exited ? processesFor(token, child.pid) : [`pid ${child.pid}`];
        if (!exited || remaining.length) {
          forced = true;
          if (process.platform === "win32") cp.spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"]);
          else {
            try { process.kill(-child.pid, "SIGTERM"); } catch { /* 进程组可能已经退出。 */ }
          }
          for (let index = 0; index < 50 && processesFor(token, child.pid).length; index += 1) {
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          if (process.platform !== "win32" && processesFor(token, child.pid).length) {
            try { process.kill(-child.pid, "SIGKILL"); } catch { /* 只作用于本次进程组。 */ }
          }
        }
        report.remaining = processesFor(token, child.pid);
      } catch (error) {
        report.cleanupError = String(error);
      }
    }
    report.forcedCleanup = forced;
    if (report.remaining?.length) {
      report.result = "fail";
      report.outcome = {
        id: scenario.id,
        lane: scenario.lane,
        result: "fail",
        elapsedMs: report.elapsedMs ?? Date.now() - started,
        error: `本次创建的进程仍在运行：${report.remaining.join(" | ")}`,
      };
      console.error(`[loop-plus-protocol-regression] FAIL scenario=${scenario.id} lane=${scenario.lane} timeoutMs=${scenario.timeoutMs} remaining=${report.remaining.length}`);
    } else if (report.result === "pass") {
      console.log(`[loop-plus-protocol-regression] PASS scenario=${scenario.id} lane=${scenario.lane} elapsedMs=${report.elapsedMs}`);
    }
    const evidence = path.join(product, ".tmp/loop-plus-protocol-regression");
    fs.mkdirSync(evidence, { recursive: true });
    if (!report.remaining?.length) {
      fs.rmSync(root, { recursive: true, force: true });
      report.rootRemoved = !fs.existsSync(root);
    } else {
      report.rootRemoved = false;
    }
    fs.writeFileSync(path.join(evidence, "extension-host-last.json"), `${JSON.stringify(report, null, 2)}\n`);
  }
  return report.outcome;
}

async function launchGroupContinueHost(scenario) {
  const started = Date.now();
  console.log(`[loop-plus-protocol-regression] START scenario=${scenario.id} lane=${scenario.lane} timeoutMs=${scenario.timeoutMs}`);
  const { runGroupContinueHost } = require("./fixtures/loop_plus_group_continue_ui.cjs");
  const hostOnly = scenario.id === "classic-group-continue-host-only-auto-restore";
  const explicitReconnectAfterHostCrash = scenario.id === "classic-group-continue-host-only-explicit-reconnect";
  const shadowMissingMain = scenario.id === "classic-group-continue-crash-missing-shadowed-main-auto-restore";
  const classicMissingMain = shadowMissingMain || scenario.id === "classic-group-continue-crash-missing-main-auto-restore";
  let report;
  try {
    report = await runGroupContinueHost({
      product,
      reloadWindow: scenario.id === "group-continue-reload",
      classicLoop: scenario.id.startsWith("classic-group-continue-"),
      restartApplication: classicMissingMain || ["classic-group-continue-restart", "classic-group-continue-crash-auto-restore", "classic-group-continue-crash-task-id", "group-continue-restart", "group-continue-restart-missing-main", "group-continue-crash", "group-watchdog-crash"].includes(scenario.id),
      crashApplication: classicMissingMain || ["classic-group-continue-crash-auto-restore", "classic-group-continue-crash-task-id", "group-continue-crash", "group-watchdog-crash"].includes(scenario.id),
      crashExtensionHostOnly: hostOnly || explicitReconnectAfterHostCrash,
      explicitReconnectAfterHostCrash,
      recoveryMode: scenario.id.endsWith("auto-restore") || explicitReconnectAfterHostCrash ? "auto-restore" : "task-id",
      scenarioName: scenario.id,
      seedUnownedEmptyIdentityLock: scenario.id.endsWith("empty-identity-lock"),
      automaticWake: scenario.id === "group-watchdog-crash",
      dropMainTab: classicMissingMain || scenario.id === "group-continue-restart-missing-main",
      shadowMissingMain,
      timeoutMs: scenario.timeoutMs,
      evidenceDir: process.env.SINITEK_LOOP_CONTINUE_EVIDENCE_DIR || path.join(product, ".tmp/loop-plus-protocol-regression"),
    });
    if (!report.ok) throw new Error(report.error || report.pluginError || report.cleanup?.reason || "group continue observation failed");
    const elapsedMs = Date.now() - started;
    console.log(`[loop-plus-protocol-regression] PASS scenario=${scenario.id} lane=${scenario.lane} elapsedMs=${elapsedMs} sha256=${report.fingerprint?.sha256 || ""} exit=${report.exit?.exitCode}`);
    return {
      id: scenario.id,
      lane: scenario.lane,
      result: "pass",
      elapsedMs,
      fingerprint: report.fingerprint,
      exit: report.exit,
      assertions: report.assertions,
      recoveryPath: report.recoveryPath,
      host: report.host,
      cli: report.cli,
    };
  } catch (error) {
    const elapsedMs = Date.now() - started;
    console.error(`[loop-plus-protocol-regression] FAIL scenario=${scenario.id} lane=${scenario.lane} timeoutMs=${scenario.timeoutMs} elapsedMs=${elapsedMs}`);
    console.error(`[loop-plus-protocol-regression] failureCriterion=${scenario.failure}`);
    console.error(error && error.stack ? error.stack : String(error));
    if (report?.problems?.length) console.error(`[loop-plus-protocol-regression] problems=${JSON.stringify(report.problems)}`);
    return { id: scenario.id, lane: scenario.lane, result: "fail", elapsedMs, error: error && error.stack ? error.stack : String(error) };
  }
}

async function verifyIdleSupplement(session) {
  const host = session.fixture.adapter.host();
  const initial = session.arm("首次拆分");
  const running = session.start();
  (await initial()).reply({ status: "dispatch", subtasks: [child("delivery")] });
  await waitParked(session, ["delivery"]);
  const original = captureFinish(session, "delivery");
  session.fixture.finishParked("delivery", { status: "stopped", content: "已中断，准备续跑" });
  await waitUntil(() => taskRecord(session).subTasks[0]?.status === "blocked", "中断已保存");
  const supplement = session.arm("分钟补充需求");
  const { startLoopWaitWatchdog } = require(path.join(dist, "loopWaitWatchdog.js"));
  let dispose;
  try {
    await new Promise((resolve, reject) => {
      dispose = startLoopWaitWatchdog([
        host.checkWaitingTasks,
        host.checkInterruptedMainTasks,
        () => {
          host.checkWaitingMainTasks();
          resolve();
        },
      ], reject);
    });
  } finally { dispose?.(); }
  const turn = await supplement();
  const parent = taskRecord(session);
  const text = snapshotOf(session).userMessageQueue[0];
  assert.ok(text.includes(original.attemptId) && text.includes("controls.reprompt"));
  assert.match(text, /主任务须主动处置的异常/);
  assert.ok(text.includes("controls.close") && text.includes("接替"));
  assert.ok(turn.input.modelPrompt.includes(text));
  assert.deepEqual(parent.supplementalRequirements, [text]);
  host.checkWaitingMainTasks();
  assert.equal(session.fixture.mainCalls.length, 2);
  const review = session.arm("续派结果验收");
  turn.reply({ status: "steer", controls: [{ id: "delivery", action: "reprompt", title: "续写交付报告", prompt: child("delivery").prompt }] });
  await waitParked(session, ["delivery"]);
  const resumed = finishDelivery(session, "delivery");
  assert.notEqual(resumed.attemptId, original.attemptId);
  (await review()).reply(completedDecision({ reviewEventId: resumed.eventId }));
  await running;
  assert.equal(taskRecord(session).status, "completed");
  assert.equal(session.fixture.attemptCalls.length, 2);
  assert.equal(session.fixture.mainCalls.length, 3);
  return { id: "idle-supplement-extension-host", lane: "extension-host", result: "pass", mainTurns: 3, attempts: 2, supplements: 1 };
}

async function runExtensionHostScenario(scenarioId = "success-baseline-extension-host") {
  assert.equal(process.env.LOOP_PLUS_PROTOCOL_REGRESSION_INSIDE_HOST, "1");
  assert.equal(fs.realpathSync(os.homedir()), fs.realpathSync(process.env.LOOP_PLUS_PROTOCOL_HOME));
  const store = require(path.join(dist, "loopTaskStore.js"));
  const lock = path.join(os.homedir(), ".sinitek_cli", "loop-task-identities", "transaction.lock");
  const marker = `synthetic-${process.pid}`;
  let deniedReads = 0;
  let finishWrites = 0;
  let completionWrites = 0;
  let frozenPrompt;
  const release = () => {
    assert.equal(fs.readFileSync(lock, "utf8"), marker);
    fs.unlinkSync(lock);
  };
  const session = createSession({ commitOrdinaryRun: (parent, patch, retainedStatus) => {
    const finishing = parent.loopPlus.running.some(item => item.subtaskId === "baseline")
      && patch.loopPlus?.seenAttempts.some(item => item.subtaskId === "baseline" && item.outcome === "completed");
    if (scenarioId === "success-baseline-extension-host" && ((finishing && ++finishWrites === 1) || (patch.status === "completed" && ++completionWrites === 1))) {
      fs.writeFileSync(lock, marker, { flag: "wx" });
    }
    try {
      return store.updateLoopTaskRecord(parent.id, patch, { expectedOrdinaryRun: { ...parent, retainedStatus }, throwOnIdentityLock: true });
    } catch (error) {
      assert.ok(error instanceof store.OrdinaryUpdateIdentityLockBusy);
      release();
      throw error;
    }
  }, taskPersistence: {
    create: (task) => {
      const file = store.buildLoopTaskStoreFile(task.cli, task.workspaceKey, task.sessionId, task.id);
      store.appendLoopTaskRecord(file, { ...task, taskStoreFile: file });
      return store.readLoopTaskRecord(task.id);
    },
    read: (id, options) => store.readLoopTaskRecord(id, { ...options, onUnavailable: (reason) => {
      if (options?.onUnavailable && reason === "identity-lock-present") {
        options.onUnavailable(reason);
        if (++deniedReads === 4) release();
      } else options?.onUnavailable?.(reason);
    } }),
    update: store.updateLoopTaskRecord,
    save: (task) => store.updateLoopTaskRecord(task.id, task),
  } });
  try {
    if (scenarioId === "idle-supplement-extension-host") return await verifyIdleSupplement(session);
    await successBaseline(session, (input) => {
      frozenPrompt = input.modelPrompt;
      fs.writeFileSync(lock, marker, { flag: "wx" });
      assert.equal(input.loopPlusMainAdmission.isParentInactive(), true);
    }, true);
    assert.equal(deniedReads, 4);
    assert.equal(finishWrites, 2);
    assert.equal(completionWrites, 2);
    const finishLog = session.fixture.logs.filter(item => item.event === "loop-plus-finish-contention");
    assert.deepEqual(finishLog.map(({ detail }) => [detail.stage, detail.result]), [["event-write", "retry"], ["event-write", "committed"]]);
    const reportFile = taskRecord(session).subTasks.find(item => item.id === "baseline").communicationFile;
    const reports = fs.readFileSync(reportFile, "utf8").match(/^## Attempt result$/gm) || [];
    assert.equal(reports.length, 1);
    assert.equal(session.fixture.mainCalls.filter((input) => input.modelPrompt === frozenPrompt).length, 2);
    return {
      id: "success-baseline-extension-host",
      lane: "extension-host",
      result: "pass",
      deniedReads,
      finishWrites,
      attemptReports: reports.length,
      completionWrites,
      completedProgress: taskRecord(session).loopPlusProgressPercent,
      tabCloseAttempts: session.fixture.closeSubtaskTabAttempts.length,
      closedTabs: session.fixture.closedSubtaskTabs.length,
      tabCloseOwnedBy: "lp495",
    };
  } finally {
    if (fs.existsSync(lock) && fs.readFileSync(lock, "utf8") === marker) release();
    await settle(session);
  }
}

function parseArgs(argv) {
  const options = { list: false, fixtureOnly: false, extensionHostOnly: false, includeExtensionHost: process.platform === "darwin", ids: new Set() };
  for (const arg of argv) {
    if (arg === "--list") options.list = true;
    else if (arg === "--fixture-only") options.fixtureOnly = true;
    else if (arg === "--extension-host-only") options.extensionHostOnly = true;
    else if (arg === "--extension-host") options.includeExtensionHost = true;
    else if (arg.startsWith("--scenario=")) options.ids.add(arg.slice("--scenario=".length));
    else throw new Error(`未知参数：${arg}`);
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.list) {
    printCatalog();
    return;
  }
  const chosen = selectedScenarios(options);
  if (chosen.length === 0) throw new Error("没有选中的场景。");
  const results = [];
  for (const scenario of chosen) {
    if (scenario.lane === "group-continue-host") results.push(await launchGroupContinueHost(scenario));
    else if (scenario.id === "clone-review-extension-host") {
      results.push(await launchExtensionHost(scenario, {
        ...require("./loop_plus_clone_review_smoke.cjs"),
        script: path.join(__dirname, "loop_plus_clone_review_smoke.cjs"),
        codexExecutable: cp.spawnSync("which", ["codex"], { encoding: "utf8" }).stdout.trim(),
      }));
    }
    else if (scenario.lane === "extension-host") results.push(await launchExtensionHost(scenario));
    else {
      const result = await runFixtureScenario(scenario);
      results.push(result);
    }
  }
  const failed = results.filter((result) => result.result !== "pass").map((result) => result.id);
  const summary = {
    ok: failed.length === 0,
    platform: `${process.platform}/${process.arch}`,
    node: process.version,
    dist,
    failed,
    results: results.map(({ id, lane, result, elapsedMs, recoveryPath, error, recentProtocolMisses, observation, settleError }) => ({
      id, lane, result, elapsedMs,
      ...(recoveryPath ? { recoveryPath } : {}),
      ...(error ? { error } : {}),
      ...(recentProtocolMisses ? { recentProtocolMisses } : {}),
      ...(observation ? { observation } : {}),
      ...(settleError ? { settleError } : {}),
    })),
    tabCloseOwnedBy: "lp495 round-495-loopplus-noaccept-tab-identity-20261127",
    finalCandidateHostVerification: "separately assigned",
  };
  const evidence = process.env.SINITEK_LOOP_CONTINUE_EVIDENCE_DIR || path.join(product, ".tmp/loop-plus-protocol-regression");
  fs.mkdirSync(evidence, { recursive: true });
  fs.writeFileSync(path.join(evidence, "latest-report.json"), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`[loop-plus-protocol-regression] SUMMARY ${JSON.stringify(summary)}`);
  if (!summary.ok) process.exitCode = 1;
}

module.exports = { SCENARIOS, selectedScenarios, runExtensionHostScenario, launchExtensionHost,
  createSession, child, waitParked, finishDelivery, waitUntil, snapshotOf, activeReviews, taskRecord, settle };

if (require.main === module) {
  main().catch((error) => {
    console.error(error && error.stack ? error.stack : String(error));
    process.exitCode = 1;
  });
}
