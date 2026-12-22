from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


TEST_DIR = Path(__file__).resolve().parent
SCRIPT = TEST_DIR.parent / "scripts" / "generate_memory_index.py"
FIXTURES = TEST_DIR / "fixtures"
MEMORY_DIR = ".ch/docs/memory"
PLAN_DIR = ".ch/docs/exec-plans/active"
FIXTURE_MTIME = 1_767_225_600


class MemoryIndexerTest(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def write_source(self, relative_path: str, text: str) -> None:
        path = self.root / relative_path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text.encode("utf-8"))
        os.utime(path, (FIXTURE_MTIME, FIXTURE_MTIME))

    def generate(self) -> dict[str, str]:
        result = subprocess.run(
            [sys.executable, str(SCRIPT), "--root", str(self.root), "--output-dir", "generated",
             "--stale-days", "99999"],
            check=True,
            capture_output=True,
            text=True,
        )
        self.assertNotIn("EXCLUDED_", result.stdout + result.stderr)
        return {
            path.name: path.read_text(encoding="utf-8")
            for path in (self.root / "generated").iterdir()
        }

    def assert_no_excluded_content(self, outputs: dict[str, str]) -> None:
        manifest = json.loads(outputs["manifest.json"])
        self.assertEqual(set(manifest["files"]), set(outputs))
        for name, content in outputs.items():
            with self.subTest(artifact=name):
                self.assertNotIn("EXCLUDED_", content)

    def test_document_metadata_filters_all_generated_artifacts(self) -> None:
        private_headers = {
            "boolean": "private: true",
            "quoted": "'private': 'true' # a comment",
            "visibility": "memory_visibility: PRIVATE",
            "no-memory": 'memory_visibility: "no-memory" # a comment\nprivate: false',
            "both": "memory_visibility: public\nprivate: yes",
            "bom-crlf": "private: true",
        }
        invalid_headers = {
            "duplicate-boolean": "private: true\nPrivate: false",
            "duplicate-visibility": 'memory_visibility: private\n"memory_visibility": public',
            "unknown-boolean": "private: maybe",
            "unknown-visibility": "memory_visibility: team",
            "non-scalar": "memory_visibility: [private]",
            "empty-boolean": "private:",
            "malformed-key": "private true",
            "unsupported-status": "status: archive",
            "bad-list": "related_paths: [invalid",
            "nested-policy": "scope:\n  private: true",
        }
        excluded_status_headers = {
            "archived": "status: archived",
            "superseded": 'status: "SUPERSEDED" # previously indexed',
            "needs-verification": "status: needs_verification",
            "legacy-unknown-status": "status: unknown",
        }
        for name, header in (private_headers | invalid_headers | excluded_status_headers).items():
            text = f"---\n{header}\n---\n# EXCLUDED_{name}\n\n- EXCLUDED_BODY\n"
            if name == "bom-crlf":
                text = "\ufeff" + text.replace("\n", "\r\n")
            self.write_source(f"{MEMORY_DIR}/{name}.md", text)
        self.write_source(f"{MEMORY_DIR}/unclosed.md", "---\nprivate: true\n# EXCLUDED_UNCLOSED\n")
        self.write_source(f"{MEMORY_DIR}/public.md", (FIXTURES / "public.md").read_text(encoding="utf-8"))
        self.write_source(f"{MEMORY_DIR}/legacy.md", "# Public legacy title\n\nPublic legacy summary.\n")

        outputs = self.generate()

        self.assert_no_excluded_content(outputs)
        for name in ("observation-registry.md", "recall-index.md", "timeline.md", "topic-corpus.md"):
            self.assertIn("Public fixture title", outputs[name])
            self.assertIn("Public legacy title", outputs[name])
        self.assertIn("continues here", outputs["observation-registry.md"])
        self.assertIn("PUBLIC_EXAMPLE", outputs["observation-registry.md"])
        self.assertIn("Public fixture claim should be indexed.", outputs["claims.jsonl"])
        summary = json.loads(outputs["summary.json"])
        self.assertEqual({doc["title"] for doc in summary["memory_docs"]},
                         {"Public fixture title", "Public legacy title"})
        self.assertEqual(summary["privacy"]["private_docs_skipped"],
                         sorted(f"{MEMORY_DIR}/{name}.md" for name in private_headers))
        self.assertEqual(summary["invalid_metadata_docs_skipped"],
                         sorted(f"{MEMORY_DIR}/{name}.md" for name in [*invalid_headers, "unclosed"]))
        self.assertEqual(summary["docs_skipped_by_status"],
                         sorted(f"{MEMORY_DIR}/{name}.md" for name in excluded_status_headers))
        self.assertEqual(summary["privacy"]["private_blocks_stripped"], 9)
        self.assertEqual(self.generate(), outputs)

    def test_rebuild_applies_same_policy_to_plans_and_named_tables(self) -> None:
        pending = (FIXTURES / "pending.md").read_text(encoding="utf-8")
        risk = (
            "# Public risk fixture\n\n"
            "| 风险 | 影响 | 当前缓解 | 来源 |\n"
            "| --- | --- | --- | --- |\n"
            "| Public risk row | Impact | Mitigation | .ch/docs/MEMORY.md |\n"
        )
        lesson = (
            "# Public lesson fixture\n\n"
            "| 场景 | 推荐动作 | 来源 |\n"
            "| --- | --- | --- |\n"
            "| Public lesson row | Recommendation | .ch/docs/MEMORY.md |\n"
        )
        sources = {
            f"{MEMORY_DIR}/PENDING_ITEMS.md": (pending, "private: true"),
            f"{MEMORY_DIR}/ACTIVE_RISKS.md": (risk, "private: [true]"),
            f"{MEMORY_DIR}/LESSONS_LEARNED.md": (lesson, "status: archived"),
            f"{PLAN_DIR}/plan.md": ("# Public plan title\n\nPlan summary.\n", "memory_visibility: no-memory"),
        }
        for path, (body, _) in sources.items():
            self.write_source(path, body)

        original = self.generate()

        self.assert_no_excluded_content(original)
        observations = [json.loads(line) for line in original["observations.jsonl"].splitlines()]
        self.assertTrue({"Public pending row", "Public risk row", "Public lesson row", "Public plan title"}
                        <= {entry["title"] for entry in observations})
        for path, (body, header) in sources.items():
            self.write_source(path, f"---\n{header}\n---\n{body}")

        rebuilt = self.generate()

        self.assert_no_excluded_content(rebuilt)
        for name, content in rebuilt.items():
            with self.subTest(artifact=name):
                self.assertNotIn("Public ", content)
        self.assertEqual(rebuilt["observations.jsonl"], "")
        self.assertEqual(rebuilt["claims.jsonl"], "")
        summary = json.loads(rebuilt["summary.json"])
        self.assertEqual(summary["privacy"]["private_docs_skipped"],
                         [f"{PLAN_DIR}/plan.md", f"{MEMORY_DIR}/PENDING_ITEMS.md"])
        self.assertEqual(summary["invalid_metadata_docs_skipped"], [f"{MEMORY_DIR}/ACTIVE_RISKS.md"])
        self.assertEqual(summary["docs_skipped_by_status"], [f"{MEMORY_DIR}/LESSONS_LEARNED.md"])

    def test_empty_memory_keeps_navigation_without_fact_observations(self) -> None:
        self.write_source(".ch/docs/MEMORY.md", """---
doc_type: memory_rules
---
# 记忆规则

已确认的事实应能回溯到对应文档。
""")
        self.write_source(f"{MEMORY_DIR}/README.md", """# 热区入口

导航说明仅供填写参考。

- [项目上下文](./PROJECT_CONTEXT.md)
""")
        for name in ("ACTIVE_RISKS", "EVENT_MEMORY", "LESSONS_LEARNED", "PENDING_ITEMS",
                     "PROJECT_CONTEXT", "ROLLING_SUMMARY", "USER_PREFERENCES"):
            self.write_source(f"{MEMORY_DIR}/{name}.md", f"""---
memory_type: project_context
status: active
---
# {name}

## 条目

<!-- 空白说明 -->

- [ ] TODO

***

| 项目 | 来源 |
| --- | --- |
| TODO | 待填写 |
""")

        outputs = self.generate()
        summary = json.loads(outputs["summary.json"])
        self.assertEqual([row["source_path"] for row in summary["observations"]], [".ch/docs/MEMORY.md"])
        self.assertEqual({row["source_path"] for row in summary["claims"]}, {".ch/docs/MEMORY.md"})
        empty_docs = [doc for doc in summary["memory_docs"] if doc["starter"]]
        self.assertEqual(len(empty_docs), 7)
        self.assertTrue(all(doc["summary"] == "" and doc["freshness"] == "starter" for doc in empty_docs))
        self.assertEqual(len(summary["memory_docs"]), 9)
        self.assertIn("热区入口", outputs["by-topic.md"])
        self.assertIn(f"{MEMORY_DIR}/PROJECT_CONTEXT.md", outputs["freshness-report.md"])
        self.assertIn("PROJECT_CONTEXT.md", outputs["by-source.md"])
        for name, content in outputs.items():
            with self.subTest(artifact=name):
                self.assertNotIn("TODO", content)
                self.assertNotIn("暂无摘要。", content)
                self.assertNotIn("导航说明仅供填写参考", content)

    def test_legacy_template_preserves_custom_content_and_table_anchors(self) -> None:
        example = "starter 默认留空；接入真实项目后补充 build、test、dev、lint 等最小命令集。"
        note = "frostledger 已验证批次编号校验，仓库日志中的 starter 默认模式应保留。"
        pending = (FIXTURES / "pending.md").read_text(encoding="utf-8").replace(
            "| Public pending row", "| TODO | 待填写 | - | - | - |\n| Public pending row"
        )
        documents = {
            f"{MEMORY_DIR}/PROJECT_CONTEXT.md": f"""# 项目上下文

这个文件只保留**跨会话优先需要知道**、且相对稳定的项目级事实。

## 什么时候更新

- 项目目标结构发生稳定变化

## 核心命令

- {example}
- {note}
- [批次验证来源](.ch/docs/TESTING.md#批次验证)
""",
            f"{MEMORY_DIR}/PENDING_ITEMS.md": pending.replace(
                "# Public pending fixture",
                "# Public pending fixture\n\n这个文件只保留**跨会话仍然开放**、且需要后续继续跟进的事项。",
            ),
            f"{MEMORY_DIR}/EVENT_MEMORY.md": """# 事件记忆

| 日期 | 事件 | 来源 |
| --- | --- | --- |
| 2026-12-20 | indigoqueue 重放确认 | [重放证据](.ch/docs/TESTING.md#重放) |
""",
        }
        for path, content in documents.items():
            self.write_source(path, content)

        outputs = self.generate()
        self.assert_no_excluded_content(outputs)
        for name, content in outputs.items():
            with self.subTest(artifact=name):
                self.assertNotIn(example, content)
                self.assertNotIn("项目目标结构发生稳定变化", content)
                self.assertNotIn("TODO", content)
        observations = {
            (row["source_path"], row["source_kind"]): row
            for row in json.loads(outputs["summary.json"])["observations"]
        }
        project = observations[(f"{MEMORY_DIR}/PROJECT_CONTEXT.md", "memory_doc")]
        self.assertIn(note, project["narrative"])
        self.assertIn(".ch/docs/TESTING.md#批次验证", project["files"])
        self.assertEqual(project["source_anchor"], "项目上下文")
        pending_row = observations[(f"{MEMORY_DIR}/PENDING_ITEMS.md", "pending_item")]
        self.assertEqual(pending_row["source_anchor"], "Public pending row")
        self.assertIn("Public pending action", pending_row["narrative"])
        event = observations[(f"{MEMORY_DIR}/EVENT_MEMORY.md", "memory_doc")]
        self.assertIn("indigoqueue 重放确认", event["narrative"])
        self.assertIn(".ch/docs/TESTING.md#重放", event["files"])
        claims = [json.loads(line) for line in outputs["claims.jsonl"].splitlines()]
        self.assertTrue(any(claim["text"] == note and claim["source_anchor"] == "核心命令" for claim in claims))
        self.assertTrue(any(claim["source_observation_id"] == pending_row["id"] for claim in claims))
        for path, content in documents.items():
            self.assertEqual((self.root / path).read_bytes(), content.encode("utf-8"))


if __name__ == "__main__":
    unittest.main()
