"""Build one disposable Harness² candidate from its benchmark's unmodified base."""

from __future__ import annotations

import argparse
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from harness2.core.spec import BenchmarkAdapter

ROOT = Path(__file__).resolve().parents[2]
SKILL = "architecture-waterfall"
FILES = ("SKILL.md", "scripts/PLANNING.md", "scripts/USAGE.md", "scripts/FACTORY.md")


def waterfall_edits(substrate: str, base: dict[str, str]) -> dict[str, str]:
    """Return only the changed components, for Harness²'s omitted-is-inherited tree."""
    if substrate == "oc":
        guidance = "tool_descriptions/tool_guidance.md"
        directory = f"skills/{SKILL}"
        trigger = f"load `{SKILL}` with the `skill` tool"
    elif substrate == "cx":
        guidance = "AGENTS.md"
        directory = f".agents/skills/{SKILL}"
        trigger = f"read `{directory}/SKILL.md`"
    else:
        raise ValueError(f"Unsupported Harness² substrate: {substrate}")
    if any(path.startswith(directory + "/") for path in base):
        raise ValueError(f"Base already contains {directory}; use an unmodified base")

    previous = base.get(guidance, "")
    note = (
        f"This benchmark candidate selects Architecture Waterfall for its software project tasks; {trigger} "
        "as portable guidance for those tasks only. Use ordinary assistance otherwise. Task instructions and "
        "guardrails take precedence. Use only the tools and files allowed for this task. "
        "If Code Mode is available, prefer it to batch related reads and filter results; "
        "otherwise use ordinary task tools. Do not install or invoke Waterfall helpers, "
        "access host state, grant permissions or claim host verification.\n"
    )
    edits = {f"{directory}/{name}": (ROOT / name).read_text(encoding="utf-8") for name in FILES}
    edits[guidance] = previous + ("\n\n" if previous else "") + note
    return edits


def export_candidate(adapter: BenchmarkAdapter, destination: Path) -> Path:
    from harness2.core import context, tree

    surface = adapter.substrate.surface()
    components = tree.read_tree(surface, adapter.base_harness())
    edits = waterfall_edits(adapter.substrate.name, components)
    for path in edits:
        if not tree.is_allowed(surface, path):
            raise ValueError(f"Not an editable {surface.name} component: {path}")
    components.update(edits)
    tree.validate(
        surface, components, allow_subagents=adapter.spec.allow_subagents,
        reserved_scripts=tree.RESERVED_SCRIPTS | adapter.spec.reserved_scripts,
    )
    adapter.validate_tree(components)
    context.assert_tree_has_no_grader_verdicts(components)
    destination.mkdir(mode=0o700)
    return tree.write_tree(surface, components, destination, stubs=False)


def main() -> None:
    # Harness² resolves its run root at import, and some adapters generate their base there.
    with TemporaryDirectory(prefix="aw-harness2-") as runs:
        os.environ["HARNESS2_RUNS_DIR"] = runs
        from harness2.cli._common import add_cell_args, make_adapter

        parser = argparse.ArgumentParser(description=__doc__)
        add_cell_args(parser)
        parser.add_argument("destination", type=Path, help="New directory under a private scratch directory")
        args = parser.parse_args()
        try:
            adapter = make_adapter(args.bench, args.subset, args.substrate)
            print(export_candidate(adapter, args.destination))
        except (OSError, ValueError) as exc:
            parser.error(str(exc))


if __name__ == "__main__":
    main()
