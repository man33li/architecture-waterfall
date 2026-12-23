# Install Architecture Waterfall manually

[Overview](../README.md) · [Agent and harness setup](agent-install.md) · [Everyday use](usage.md)

Choose this route for the **portable skill**. It works without compiling code, running a service or changing your model. It does not automatically load the workflow, launch workers or capture test results. For those features, use the [native setup](agent-install.md) instead of installing a second copy.

## 1. Get the files

Download [the main branch ZIP](https://github.com/man33li/architecture-waterfall/archive/refs/heads/main.zip) and extract it, or clone the repository:

```sh
git clone https://github.com/man33li/architecture-waterfall.git
cd architecture-waterfall
```

For a ZIP, open a terminal in the extracted folder containing `SKILL.md`, `install.sh` and `scripts/`. Review [the skill](../SKILL.md) and [the installer](../install.sh). Use your normal user account. No `sudo` or API key is required to copy the skill.

## 2. Choose one destination

The installer takes the **parent skills directory** and creates `architecture-waterfall/` inside it. Choose one row, not every location your host scans.

| Scope | Parent skills directory |
| --- | --- |
| OMP, Pi or Codex, personal | `$HOME/.agents/skills` |
| OMP, Pi or Codex, one project | `$PROJECT/.agents/skills` |
| OMP only, one project | `$PROJECT/.omp/skills` |
| Pi only, one project | `$PROJECT/.pi/skills` |
| Claude Code, personal or one project | `$HOME/.claude/skills` or `$PROJECT/.claude/skills` |

A project install adds files to that checkout. Choose a personal install if you don't want to change it. For shared repositories, decide with the team whether to commit the skill.

### With a POSIX shell

Use Linux, macOS or WSL. For a personal installation:

```sh
SKILLS="$HOME/.agents/skills"
sh install.sh "$SKILLS"
```

Or for a single project, set `PROJECT` to its existing absolute directory. Run this from the Waterfall source directory:

```sh
PROJECT="$HOME/Projects/my-app"  # replace with your project root
SKILLS="$PROJECT/.agents/skills"
test -d "$PROJECT" && sh install.sh "$SKILLS"
```

The script copies the skill and helper sources, not built binaries, the MCP bridge or your application. It refuses to overwrite an existing installation. If it reports an existing folder, use [Update or remove](#update-or-remove) below.

### By hand, including Windows

1. Under the chosen skills directory, create a folder named exactly `architecture-waterfall`.
2. Copy `SKILL.md` and the complete `scripts/` folder into it. Do not copy `scripts/target/` from a development checkout.
3. Check that the result looks like this, with no extra ZIP directory level:

```text
skills/
└── architecture-waterfall/
    ├── SKILL.md
    └── scripts/
        ├── PLANNING.md
        ├── FACTORY.md
        ├── USAGE.md
        └── …
```

For a host without skill discovery, keep the extracted files together. Give the agent the path to `SKILL.md` and ask it to apply the workflow. If you later want the optional bridge, keep the original source checkout, too.

## 3. Verify discovery

From the Waterfall source directory, check the installed copy if you used the shell commands above:

```sh
cmp SKILL.md "$SKILLS/architecture-waterfall/SKILL.md"
test -r "$SKILLS/architecture-waterfall/scripts/PLANNING.md"
```

Both commands are silent on success. Then open a fresh agent session in the **target project**. A file on disk is not proof of discovery.

| Host | Check |
| --- | --- |
| OMP | Run `omp skill list --json` and find `architecture-waterfall`. Ask the agent to read `skill://architecture-waterfall`. |
| Pi | Run `/skill:architecture-waterfall Explain the verification step without changing files.` |
| Codex | Mention `$architecture-waterfall` and ask for a plan only. |
| Claude Code | Run `/architecture-waterfall` with a short planning request. |

If missing, verify the exact folder name, active profile, project trust and skill-discovery settings. An explicit test in OMP is `omp --skill /absolute/path/to/architecture-waterfall`. If that works but normal startup does not, check the discovery path. `/aw-status` belongs to the native extension, not this install.

## Optional Rust helper

For local project notes, lint previews and tracking, install Rust 1.85+ with Cargo and a C compiler for bundled SQLite. Build from the repository root, not your application. The initial build may download dependencies.

```sh
cargo build --locked --release --manifest-path scripts/Cargo.toml
AW="$PWD/scripts/target/release/aw"
"$AW" --help
```

If you set `CARGO_TARGET_DIR`, use its `release/aw` instead. Set `PROJECT` to the existing target root, then try a read:

```sh
"$AW" --root "${PROJECT:?Set PROJECT to your checkout}" context
```

An empty `notes` array is normal on first use. You can also install the executable on your PATH with `cargo install --locked --path scripts` if the name `aw` is free. The [helper reference](../scripts/USAGE.md) covers limits, local storage and lint commands. Building the helper alone does not activate host hooks.

## Update or remove

The skill is a copy. Move the old `architecture-waterfall/` directory to a backup **outside every scanned skills directory**. Install the new copy, restart the host and repeat the discovery check. To roll back, move the new copy aside and restore the backup. To uninstall, leave the skill outside discovery.

If you used `cargo install` for this helper, `cargo uninstall aw` removes that installation. Neither operation deletes saved project notes or plans. Do not remove a helper still used by a configured bridge.

**Next:** [Run a first task](usage.md#first-task) or [set up a native harness](agent-install.md).
