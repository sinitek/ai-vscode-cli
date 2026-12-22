import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { getMemoryHotFilePath, type MemoryHotFileId } from "../../memory/memoryFiles";
import { resolveWorkspaceMemoryPaths } from "../../memory/memoryPaths";
import { buildLongTermMemoryPromptBlock } from "../../memory/memoryPrompt";
import { buildWorkspaceMemoryRecallPack, type BuildMemoryRecallPackOptions } from "../../memory/memoryRecall";

type MemoryFixture = Partial<Record<MemoryHotFileId, ReadonlyArray<readonly [string, string]>>>;

function withRecall(fixtures: MemoryFixture, run: (
  recall: (prompt: string, options?: Omit<BuildMemoryRecallPackOptions, "prompt">) => ReturnType<typeof buildWorkspaceMemoryRecallPack>,
) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-memory-recall-cjk-"));
  try {
    const paths = resolveWorkspaceMemoryPaths(path.join(root, "workspace"), { runtimeDataDir: path.join(root, "runtime") });
    assert.ok(paths);
    fs.mkdirSync(paths.memoryDir, { recursive: true });
    for (const [fileId, sections] of Object.entries(fixtures)) {
      const markdown = sections.map(([title, body]) => "## " + title + "\n" + body).join("\n\n");
      fs.writeFileSync(getMemoryHotFilePath(paths, fileId as MemoryHotFileId), markdown);
    }
    run((prompt, options) => buildWorkspaceMemoryRecallPack(paths, { ...options, prompt }));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function recalledTitles(pack: ReturnType<typeof buildWorkspaceMemoryRecallPack>): string[] {
  return pack.sections.flatMap((section) => section.items.map((item) => item.title));
}

test("recalls short CJK topics in a short query and inside a longer query", () => {
  withRecall({
    projectContext: [
      ["续租", "同一节点负责延长有效期"],
      ["热更新", "客户端按需刷新资源"],
    ],
  }, (recall) => {
    assert.deepEqual(recalledTitles(recall("续租")), ["续租"]);
    assert.deepEqual(recalledTitles(recall("请帮我确认续租是否已经完成")), ["续租"]);
    assert.deepEqual(recalledTitles(recall("热更新")), ["热更新"]);
    assert.deepEqual(recalledTitles(recall("请帮我确认热更新是否已经完成")), ["热更新"]);
  });
  withRecall({ projectContext: [["租约操作", "服务即将续租以延长有效期"]] }, (recall) => {
    assert.deepEqual(recalledTitles(recall("续租")), ["租约操作"]);
  });
});

test("recalls a shared phrase in two natural sentences and excludes nearby or unrelated topics", () => {
  withRecall({
    projectContext: [
      ["缓存更新规则", "边缘缓存刷新依赖版本推进"],
      ["缓存刷写规则", "边缘缓存刷写由后台任务执行"],
      ["证书规则", "证书轮换必须保存审计结果"],
    ],
  }, (recall) => {
    const pack = recall("请核对缓存刷新为何一直没有触发");
    assert.deepEqual(recalledTitles(pack), ["缓存更新规则"]);
    assert.match(buildLongTermMemoryPromptBlock(pack), /边缘缓存刷新依赖版本推进/);
  });
});

test("matches a whole case-insensitive identifier adjacent to Chinese text", () => {
  withRecall({
    projectContext: [
      ["生成摘要", "运行memory_index-v2生成摘要"],
      ["旧版本", "运行legacy_memory_index-v2生成摘要"],
      ["下一版本", "运行memory_index-v20生成摘要"],
    ],
  }, (recall) => {
    assert.deepEqual(recalledTitles(recall("请检查MEMORY_INDEX-v2是否可复用")), ["生成摘要"]);
    assert.deepEqual(recalledTitles(recall("请检查 MEMORY_INDEX-v2 是否可复用")), ["生成摘要"]);
  });
});

test("treats separators, hints and observation fields as Han run boundaries", () => {
  withRecall({
    projectContext: [
      ["有效记录", "服务续租完成"],
      ["标点", "服务续、租完成"],
      ["连字符", "服务续-租完成"],
      ["下划线", "服务续_租完成"],
      ["续", "租完成"],
    ],
  }, (recall) => {
    assert.deepEqual(recalledTitles(recall("续租")), ["有效记录"]);
    for (const prompt of ["续、租", "续-租", "续_租", "续 租"]) {
      assert.ok(!recalledTitles(recall(prompt)).includes("有效记录"), prompt);
    }
    assert.ok(!recalledTitles(recall("续", { focusHints: ["租"] })).includes("有效记录"));
    assert.deepEqual(recalledTitles(recall("请核对", { focusHints: ["续租"] })), ["有效记录"]);
  });
});

test("keeps English keyword strength, source priorities, and the selected observation limits", () => {
  withRecall({
    projectContext: Array.from({ length: 7 }, (_, index) => ["Project " + index, "MEMORY_INDEX-v2"]),
    eventMemory: [["Recent event", "memory_index-v2 recovery"]],
  }, (recall) => {
    const best = recall("MEMORY_INDEX-v2", { maxObservations: 1 });
    assert.deepEqual(recalledTitles(best), ["Project 0"]);
    assert.equal(best.sections[0].items[0].score, 22);

    const stronger = recall("MEMORY_INDEX-v2 recovery", { maxObservations: 1 });
    assert.deepEqual(recalledTitles(stronger), ["Recent event"]);
    assert.equal(stronger.sections[0].items[0].score, 27);

    const limited = recall("MEMORY_INDEX-v2");
    assert.equal(limited.observationIds.length, 6);
    assert.deepEqual(recalledTitles(limited), ["Project 0", "Project 1", "Project 2", "Project 3", "Project 4", "Project 5"]);
  });
});

test("emits an empty pack and no prompt block for unrelated or filtered focus", () => {
  withRecall({ projectContext: [["续租安排", "需要续租并确认当前使用者"]] }, (recall) => {
    for (const prompt of ["", "无关主题", "当前需要相关", "<private>续租</private>", "missing-identifier"]) {
      const pack = recall(prompt);
      assert.deepEqual(pack.observationIds, [], prompt);
      assert.deepEqual(pack.sections, [], prompt);
      assert.equal(buildLongTermMemoryPromptBlock(pack), "", prompt);
    }
  });
});
