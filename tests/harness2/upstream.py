"""Run with google-research/harness2@6868817518876de8fd170c6a8354daca273b6191 on PYTHONPATH."""

import shutil
import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from harness2.benchmarks.jobbench import JobBenchAdapter, render_opencode_tree
from harness2.benchmarks.workbuddy import WbAdapter
from harness2.core import tree

ROOT = Path(__file__).resolve().parents[2]
EXPORT = ROOT / "secondary/harness2/export.py"


class Upstream(unittest.TestCase):
    def test_disposable_candidate_reaches_executor_layout(self):
        for adapter in (JobBenchAdapter("oc"), JobBenchAdapter("cx"), WbAdapter("code", substrate="oc")):
            mode = adapter.spec.install_mode
            with self.subTest(mode=mode), TemporaryDirectory() as tmp:
                candidate = Path(tmp) / "candidate"
                cell = ["--bench", "wb", "--subset", "code"] if mode == "home_dir_jinja" else ["--bench", "jb"]
                cmd = [sys.executable, "-B", EXPORT, *cell, "--substrate", adapter.substrate.name, candidate]
                subprocess.run(cmd, check=True)
                surface = adapter.substrate.surface()
                rejected = []
                components = tree.read_tree(surface, candidate, rejected=rejected)
                self.assertEqual(rejected, [])
                self.assertEqual(tree.skill_names(surface, components), ["architecture-waterfall"])
                self.assertTrue(all(path.endswith(".md") for path in components))
                install = adapter.substrate.materialise(candidate, adapter.spec, {})
                staged = install.staging_dir
                self.addCleanup(shutil.rmtree, staged)
                if mode == "workspace_agents_md":
                    rendered = Path(tmp) / "workspace"
                    render_opencode_tree(staged, rendered, {})
                    prompt = rendered / "AGENTS.md"
                    skills = rendered / ".opencode/skills"
                elif mode == "home_dir_jinja":
                    prompt = staged / "_composed/prompt.j2"
                    skills = staged / "skills"
                else:
                    prompt = staged / "AGENTS.md"
                    skills = staged / ".agents/skills"
                    original = adapter.base_harness() / "AGENTS.md"
                    self.assertTrue(prompt.read_bytes().startswith(original.read_bytes()))
                self.assertIn("architecture-waterfall", prompt.read_text(encoding="utf-8"))
                skill = skills / "architecture-waterfall/SKILL.md"
                self.assertEqual(skill.read_bytes(), (ROOT / "SKILL.md").read_bytes())

    def test_refuses_an_existing_destination(self):
        with TemporaryDirectory() as tmp:
            guard = Path(tmp) / "guardrails.md"
            guard.write_text("Keep root read-only.", encoding="utf-8")
            cli = subprocess.run([sys.executable, "-B", EXPORT, "--bench", "jb", tmp], capture_output=True)
            self.assertNotEqual(cli.returncode, 0)
            self.assertEqual(guard.read_text(encoding="utf-8"), "Keep root read-only.")
            self.assertEqual(list(Path(tmp).iterdir()), [guard])


if __name__ == "__main__":
    unittest.main()
