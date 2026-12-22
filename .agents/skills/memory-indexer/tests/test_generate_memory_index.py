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


class MemoryIndexerPrivacyTest(unittest.TestCase):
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


if __name__ == "__main__":
    unittest.main()
