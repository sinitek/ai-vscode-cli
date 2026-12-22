from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "build_recall_pack.py"
RECALL_FILES = ("recall-pack.md", "recall-summary.json", "retrieval-debug.md")
MEMORY_DIR = ".ch/docs/memory"
SENTINEL = "EXCLUDED_SENTINEL"


class RecallVisibilityTest(unittest.TestCase):
    def setUp(self) -> None:
        day_dir = Path.home() / "work" / "tmp" / date.today().strftime("%Y%m%d")
        day_dir.mkdir(parents=True, exist_ok=True)
        self.addCleanup(self.remove_empty_dir, day_dir)
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(
            dir=day_dir, prefix="memory-recall 合成项目 ",
        )))
        self.output = self.root / ".ch/docs/generated/memory-index/.local"

    @staticmethod
    def remove_empty_dir(path: Path) -> None:
        try:
            path.rmdir()
        except OSError:
            # The dated directory can also contain other tasks' fixtures.
            pass

    def write(self, relative_path: str, text: str) -> None:
        path = self.root / relative_path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text.encode("utf-8"))

    def recall(
        self, focus: str, anchor: str = "", *, expect_public_only: bool = True,
    ) -> tuple[dict[str, str], dict[str, object]]:
        result = subprocess.run(
            [sys.executable, "-B", str(SCRIPT), "--root", str(self.root),
             "--focus", focus, "--anchor-id", anchor, "--index-limit", "1"],
            check=True,
            capture_output=True,
            text=True,
            env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"},
        )
        outputs = {
            name: (self.output / name).read_text(encoding="utf-8") for name in RECALL_FILES
        }
        if expect_public_only:
            for name, content in {"stdout": result.stdout, "stderr": result.stderr, **outputs}.items():
                with self.subTest(output=name):
                    self.assertNotIn(SENTINEL, content)
        return outputs, json.loads(outputs["recall-summary.json"])

    def test_rebuild_ignores_legacy_derived_content_during_focus_and_fallback(self) -> None:
        transitions = {
            f"{MEMORY_DIR}/PROJECT_CONTEXT.md": "private: true",
            f"{MEMORY_DIR}/USER_PREFERENCES.md": "memory_visibility: no-memory",
            f"{MEMORY_DIR}/EVENT_MEMORY.md": "status: archived",
            ".ch/docs/exec-plans/active/old.md": "status: superseded",
        }
        for index, path in enumerate(transitions):
            self.write(path, f"# Rotation previous{index} {SENTINEL}\n\n- Rotation {SENTINEL}.\n")
        public_path = f"{MEMORY_DIR}/public.md"
        self.write(public_path, "# Rotation public run\n\n- Rotation runs each Monday.\n")
        self.recall("rotation", expect_public_only=False)
        old_index = json.loads((self.output / "summary.json").read_text(encoding="utf-8"))
        prior_observations = {item["source_path"]: item for item in old_index["observations"]}
        self.assertTrue(transitions.keys() <= prior_observations.keys())
        self.assertTrue(any(SENTINEL in item["text"] for item in old_index["claims"]))
        old_anchor = prior_observations[next(iter(transitions))]["id"]
        public_anchor = prior_observations[public_path]["id"]
        for index, (path, metadata) in enumerate(transitions.items()):
            self.write(path, f"---\n{metadata}\n---\n# Rotation previous{index} {SENTINEL}\n\n- Rotation {SENTINEL}.\n")
        stale_summary = self.output / "consolidation-summary.json"
        stale_report = self.output / "consolidation-report.md"
        stale_summary.write_text(json.dumps({"coverage_gaps": [SENTINEL]}), encoding="utf-8")
        stale_report.write_text(SENTINEL, encoding="utf-8")

        outputs, summary = self.recall("rotation", public_anchor)

        self.assertEqual(summary["selected_source_paths"], [public_path])
        self.assertEqual(summary["timeline_window"][0]["id"], public_anchor)
        self.assertTrue(summary["selected_claim_ids"])
        self.assertIn("Rotation runs each Monday.", outputs["recall-pack.md"])
        self.assertNotIn("consolidation-report.md", outputs["recall-pack.md"])
        self.assertEqual(json.loads(stale_summary.read_text(encoding="utf-8"))["coverage_gaps"], [SENTINEL])
        self.assertEqual(stale_report.read_text(encoding="utf-8"), SENTINEL)

        _, summary = self.recall("unmatched", old_anchor)

        self.assertEqual(summary["selection_mode"], "baseline-fallback")
        self.assertEqual(summary["selected_source_paths"], [public_path])
        self.assertEqual(summary["timeline_window"], [])

    def test_failed_index_rebuild_stops_before_reading_existing_index(self) -> None:
        self.write(f"{MEMORY_DIR}/public.md", "# Rotation public run\n\n- Rotation runs each Monday.\n")
        previous, _ = self.recall("rotation")
        (self.root / MEMORY_DIR / "unreadable.md").mkdir()
        (self.output / "consolidation-summary.json").write_text(
            json.dumps({"coverage_gaps": [SENTINEL]}), encoding="utf-8",
        )

        with self.assertRaises(subprocess.CalledProcessError) as failure:
            self.recall("rotation")

        self.assertNotIn(SENTINEL, failure.exception.stdout + failure.exception.stderr)
        for name, content in previous.items():
            self.assertEqual((self.output / name).read_text(encoding="utf-8"), content)

    def test_related_docs_use_current_source_policy(self) -> None:
        headers = {
            "private": "'private': 'true' # retain only in the source",
            "no-memory": 'memory_visibility: "no-memory"',
            "archived": "status: archived",
            "superseded": "status: superseded",
            "unverified": "status: needs_verification",
            "ambiguous": "private: true\nPrivate: false",
            "invalid": "memory_visibility: [public]",
        }
        for folder in (".ch/docs/design-docs", ".ch/docs/runbooks"):
            for name, header in headers.items():
                content = f"---\n{header}\n---\n# Rotation {SENTINEL}\n\n{SENTINEL}.\n"
                if name == "private":
                    content = "\ufeff" + content.replace("\n", "\r\n")
                self.write(f"{folder}/{name}.md", content)
            self.write(f"{folder}/unclosed.md", f"---\nprivate: true\n# Rotation {SENTINEL}\n")
            self.write(f"{folder}/public.md", f"# Rotation public\n\n<private>{SENTINEL}\n  `example`\n</private>\n\nRotation is validated locally.\n")
        self.write(".ch/docs/runbooks/PITFALLS.md", f"---\nstatus: archived\n---\n# Rotation {SENTINEL}\n")

        outputs, summary = self.recall("rotation")

        self.assertEqual([doc["path"] for doc in summary["design_docs"]], [".ch/docs/design-docs/public.md"])
        self.assertEqual([doc["path"] for doc in summary["runbooks"]], [".ch/docs/runbooks/public.md"])
        self.assertIn("Rotation is validated locally.", outputs["recall-pack.md"])


if __name__ == "__main__":
    unittest.main()
