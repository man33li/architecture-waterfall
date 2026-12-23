"""Offline checks for the editable-component delta, without a Harness² checkout."""

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from secondary.harness2.export import waterfall_edits


class CandidateEdits(unittest.TestCase):
    def test_preserves_inherited_components_and_triggers_a_portable_skill(self):
        opencode = {
            "systemprompt.md": "Write the deliverable in output/.",
            "guardrails.md": "Do not modify the input files.",
            "LongTermMEMORY.md": "Use the 2026 table.",
            "tool_descriptions/tool_guidance.md": "Use the provided reader for PDFs.\n",
        }
        codex = {"AGENTS.md": "Write to output/ only. Do not modify the input files."}
        for substrate, base, guidance, skill in [
            ("oc", opencode, "tool_descriptions/tool_guidance.md", "skills/architecture-waterfall"),
            ("cx", codex, "AGENTS.md", ".agents/skills/architecture-waterfall"),
        ]:
            with self.subTest(substrate=substrate):
                edits = waterfall_edits(substrate, base.copy())
                self.assertEqual(edits.keys() & base.keys(), {guidance})
                self.assertTrue(edits[guidance].startswith(base[guidance]))
                trigger = "`architecture-waterfall`" if substrate == "oc" else f"{skill}/SKILL.md"
                self.assertIn(trigger, edits[guidance])
                self.assertEqual(edits[f"{skill}/SKILL.md"].encode(), (ROOT / "SKILL.md").read_bytes())
                for path in edits.keys() - {guidance}:
                    self.assertTrue(path.startswith(skill + "/") and path.endswith(".md"), path)

    def test_rejects_existing_skill_instead_of_merging_its_helpers(self):
        base = {".agents/skills/architecture-waterfall/scripts/run.py": "print('unrelated')"}
        with self.assertRaisesRegex(ValueError, "already contains"):
            waterfall_edits("cx", base)


if __name__ == "__main__":
    unittest.main()
