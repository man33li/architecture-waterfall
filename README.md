# Architecture Waterfall

A portable [Agent Skill](https://agentskills.io/) for shipping software through **Plan → Build → Verify**. One orchestrator owns the requested deliverable. A passing component test is a reason to integrate the component, not a reason to return to the developer.

**[Read the skill](SKILL.md)** · [Install](#install) · [Use it](#use-it) · [Optional Rust helper](#optional-rust-helper)

## Install

Download this repository using **Code → Download ZIP** and extract it, or clone it using the URL under **Code**. Open a terminal in the directory containing `SKILL.md` and `install.sh`. Review the files first. Run **one** of the following commands in a POSIX shell (Linux, macOS or WSL). No `sudo`, Cargo, package registry or API key is needed for the skill.

### OMP, Pi and Codex

For a personal installation shared by these agents:

```sh
sh install.sh "$HOME/.agents/skills"
```

To make the skill available only to a project, use the project's absolute path instead. For example, in the project root set `PROJECT=$PWD` before changing to this repository, then run:

```sh
sh install.sh "${PROJECT:?Set PROJECT to the target project root}/.agents/skills"
```

If you want a **host-specific** project installation instead of the shared one, use `"$PROJECT/.omp/skills"` for OMP or `"$PROJECT/.pi/skills"` for Pi. To try the skill in OMP **without installing**, run `omp --skill /absolute/path/to/architecture-waterfall` from your project, pointing at the extracted directory containing `SKILL.md`.

### Full OMP integration

The [native extension](scripts/omp) runs the same portable method with OMP's own forms, tasks, Agent Hub and session hooks, plus the Rust engine. It does not require Pi or a second memory service. Use it **instead of** loading this skill separately. From the source checkout on Linux, use an absolute path to a trusted project, plus a new private package directory **outside** the project:

```sh
cargo build --locked --release --manifest-path scripts/Cargo.toml
mkdir -p "$HOME/.local/share/architecture-waterfall"
AW_PACKAGE="$HOME/.local/share/architecture-waterfall/omp-v1"
node scripts/omp/stage.mjs "$PWD/scripts/target/release/aw" "$AW_PACKAGE" "${PROJECT:?Set PROJECT to a trusted checkout}"
cd "$PROJECT"
omp --extension "$AW_PACKAGE"
```

To load automatically on future starts, add that **package directory**, not `index.js`, to the active profile's existing `extensions:` list in `~/.omp/agent/config.yml`. Keep existing entries. Project extension lists can replace the profile list. For an isolated trial use `--extension` only. Optionally add `--config "$AW_PACKAGE/defaults.yml"` for Astra High and native task isolation without automatic patch application. The extension does not silently switch your main model. Use `task.agentModelOverrides` to map its eight `aw-` worker roles to other available models.

For automatic activation in new checkouts, explicitly trust a dedicated projects directory once. Use this **only** if its direct project folders are trusted. From the source checkout:

```sh
node scripts/omp/stage.mjs --trust-parent "$AW_PACKAGE" "$HOME/Projects"
```

Open a project root with `omp`, `omp --continue` or `omp --resume`. No workflow prompt is necessary. `omp --no-extensions` skips automatic extension loading for that session; do not also specify `-e`. Named profiles have separate settings. A separately installed skill is controlled by the host's skill settings.

Start with a normal request. `/aw-enable` still registers an individual checkout outside the automatic scope without granting worker access. `/aw-status` inspects the goal, proof, ownership and blockers, `/aw-records` shows the generated brief, `/aw-widget off|on` toggles the display, and `Alt+A` opens OMP's Agent Hub. `/aw-build` moves an agreed plan to a fresh delivery session. No command is required to start routine work. See [OMP setup, authority and tests](scripts/FACTORY.md#native-omp) before enabling writable workers or application drivers.

To update, stage a fresh directory, review its project grants, test it and point the same extension entry at it. Preserve the previous directory until its sessions and workers finish. To roll back, restore that entry and start a fresh session. Never load both releases together.

### Resume on OMP or Pi (first tier)

**OMP:** stage once as above. Supply more absolute project roots after the first to enroll them in the same build, or use `/aw-enable` in each new trusted checkout. Keep the runtime outside every enrolled project. Close the old session process before reopening its saved conversation. From the original checkout with the same profile:

```sh
omp --extension "$AW_PACKAGE" --resume                  # picker
# Or: omp --extension "$AW_PACKAGE" --resume "$SESSION_ID"
```

If the profile already loads this release omit `--extension`; if it loads a previous release, replace that entry rather than stacking versions. The new package does not inherit the previous package's delegation grants. `/aw-status` reads the current run; it is normal to see Idle in a conversation that predates Waterfall. Continue the request in that conversation, not `/aw-build` (which deliberately starts fresh). Reopen an older run only for the same goal.

**Pi:** this is an overlay for a compatible existing install. Follow [Pi staging](scripts/FACTORY.md#pi-staging-and-verification), keeping exactly one loader. Once the new release is selected, run `pi --tools +codemode --resume` from the project, `--continue` for its latest session or `--session "$SESSION_ID"` for a specific one. This does not convert OMP transcripts into Pi transcripts or vice versa.

Both native integrations expose [one typed inspection tool](scripts/USAGE.md#code-mode-and-inspection). Use native Code Mode for related reads, filtering and joins; a single lookup can call `aw_inspect` directly. Approval, worker control and proof remain with the native host. Neither integration requires an MCP server or npm dependencies from `bridge/`.

### Other harnesses: scoped MCP and Code Mode

For a client without the native integration, use the portable skill and optionally the local **stdio** bridge. From a separate trusted source checkout with Node 22.19+ and a built helper, print a configuration fragment without modifying the host:

```sh
npm ci --prefix bridge --omit=dev --ignore-scripts
node bridge/server.mjs --binary "$PWD/scripts/target/release/aw" --project "$PROJECT" --print prime-agent
```

Use `--print claude`, `--print opencode` or `--print codex` for the corresponding client format. Omitting `--print` starts the server. Add `--code` to offer `aw_code` to hosts lacking their own programmatic tool calls. Optionally bind `--run PRODUCT_ID` for current verification and `--session WORKER_SESSION_ID` for that session's claims; otherwise these views return `null`, not a fabricated empty success. The operator supplies the IDs, not the script. `[plans]` lists recent open goals without switching.

- **Prime Agent**: merge the printed `mcpServers.waterfall` entry into `settings.json` in a **dedicated project profile**. Keep that profile and its daemon separate from other projects. With that profile, use `prime-agent --skill /absolute/path/to/architecture-waterfall --resume`. In its Python REPL use `await mcp.list_tools("waterfall")`, then `view = await mcp.call_tool("waterfall", "aw_inspect", {"include":["plans","memory"]})`. Filter `view` in Python rather than printing every note. This is a [Prime MCP connection](https://github.com/PrimeIntellect-ai/prime-agent/blob/main/prime-agent-runtime/src/rlm/mcp.py), not Pi's session hooks.
- **[Claude Code](https://code.claude.com/docs/en/mcp)**: use the JSON with `--mcp-config` in this project. **[OpenCode](https://opencode.ai/docs/mcp-servers/)**: merge `mcp.servers.waterfall` into the applicable `opencode.jsonc`. **[Codex](https://developers.openai.com/codex/mcp/)**: use the TOML section in the trusted project's `.codex/config.toml`.
- **[Harness²](https://github.com/google-research/harness2/tree/6868817518876de8fd170c6a8354daca273b6191)**: this is a framework for evaluating harness candidates, not another interactive CLI session. With that upstream checkout installed or on `PYTHONPATH` (Python 3.12–3.13), run `python3 secondary/harness2/export.py --bench wb --subset code --substrate oc "$SCRATCH/candidate"`; use `cx` and a fresh destination for Codex. Pass the resulting directory as `harness_dir` to the matching benchmark adapter's `execute`. The candidate adds portable guidance to the benchmark base, **not** an executable, an MCP grant or access to project state. Isolate probe workloads separately.

Use a project-specific profile, never expose this server globally or to untrusted workers. The server always addresses the operator-selected root regardless of where its client runs. Keep that directory, the bridge, the helper and the account trusted. Ensure the same `HOME` and, when set, `XDG_STATE_HOME` reach the helper. Without native lifecycle hooks these clients get inspection, not automatic approval, evidence capture or continuation.

### Claude Code

```sh
sh install.sh "$HOME/.claude/skills"
```

For a team project use `sh install.sh "$PROJECT/.claude/skills"` instead, with `PROJECT` set to the project root. See [Claude Code skills](https://code.claude.com/docs/en/skills).

### Other coding agents and manual installation

Point `sh install.sh` at the host's **parent skills directory**, not a path ending in the skill name. The installer creates `architecture-waterfall/`, copies only `SKILL.md` and the helper sources, and refuses to overwrite an existing directory. You can also copy these files manually, including on Windows:

```text
<skills directory>/architecture-waterfall/
  SKILL.md
  scripts/           # copy this directory, excluding target/
```

For a host without skill discovery, attach `SKILL.md` to the task or give the agent its path and ask it to follow the method. This does not grant tools or permissions. Avoid installing duplicate copies in paths scanned by the same host. If a Pi extension already injects an equivalent workflow, use a clean profile for evaluation rather than stacking policies.

## Use it

Start a fresh session in the target project with skill discovery enabled. Choose the relevant invocation:

| Host | Discover or invoke |
| --- | --- |
| OMP | Run `omp skill list --json` and look for `architecture-waterfall`. In the session, ask it to read `skill://architecture-waterfall` and apply it to your task. |
| Pi | Run `/skill:architecture-waterfall` followed by the request. |
| Codex | Select the skill with `$architecture-waterfall` and add the request. See [Codex skills](https://developers.openai.com/codex/skills/). |
| Claude Code | Run `/architecture-waterfall` followed by the request. |
| Prime Agent | Use `prime-agent --skill /absolute/path/to/architecture-waterfall` and ask for the skill. |
| Harness² | Export a disposable candidate as above; do not point probes at an operator profile. |

Example request:

> Use Architecture Waterfall to add CSV export to the shipped CLI. Keep the existing JSON output unchanged. Deliver the packaged command and exercise both formats, including a field containing a comma. Keep working through routine fixes; report the artifact and what you verified.

If discovery fails, check that the path ends in `architecture-waterfall/SKILL.md` with no extra directory level, that your host trusts the project, and that skills are enabled. Installing a skill makes it available; it does not force every model to invoke it.

## What happens during a task

| Phase | Exit condition | Return path |
| --- | --- | --- |
| Plan | The intended experience, deliverable, first useful action and how to verify it are clear. | Check the facts. Resolve material choices with the developer. Revisit only affected decisions. |
| Build | An integrated candidate exists in the form requested. | Fix missing links. Replan if evidence disproves the route. |
| Verify | Current evidence supports the promised behavior on that candidate. | Return defects to Build, mistaken requirements to Plan. Missing access leaves only the dependent claim open. |

Classic Waterfall supplies phase ownership; Lean Waterfall scales coordination to the task. Classic Architecture Law informs the data-oriented design choices. Return 4 supplies the seven review questions and the risky-change proof loop: build, check invariants, run named tests and obtain non-author review. Small reversible edits stay inline. Use isolated builders only when they help; check their combined work at the actual user entry point.

Installing **only the portable skill** does not activate a runtime adapter, worker profiles, a sandbox, automatic recall or a `law.py` ledger. Use the host's existing capabilities and the project's actual acceptance procedure. If a required reviewer or runtime is unavailable, that verdict remains open.

### Start with the idea

> I want a simple Android prayer alarm that follows official local times. Remind me before, at or after each prayer. I'm unsure how shared settings should work.

[Collaborative planning](scripts/PLANNING.md) is part of Plan, not a one-time onboarding step. For example, the orchestrator can ask what should happen to a custom Fajr reminder when a shared offset changes. It should investigate platform constraints itself. You see the intended journey, tradeoffs and proposed result before the team commits to decisions you did not specify. Correct the brief or agree to it. A clear request, routine engineering choice or technical correction does not require approval.

On OMP or Pi with the planning adapter, answer in the native dialogs. Escape leaves the decision open. If you requested implementation, continue from the agreed plan in place; `/aw-build` is an optional fresh-session handoff from an idle agreed Build plan. Other hosts use their own forms or conversation. No need to write a second prompt or restart an existing project.

## Model defaults

[Default roles and reasoning effort](SKILL.md#default-roles-and-reasoning-effort) recommends Astra High for main. The skill does not override the host, start a team automatically or grant access. For a single OMP session with the model available, use `omp --model openai-codex/gpt-6.3-astra --thinking high`.

For Pi, merge the following keys into the existing `~/.pi/agent/settings.json` **only if you want this default for all new Pi sessions**. Preserve other settings. Project, session and per-model overrides may take precedence.

```json
{
  "defaultProvider": "openai-codex",
  "defaultModel": "gpt-6.3-astra",
  "defaultThinkingLevel": "high"
}
```

The Pi overlay sends the nine-role table to main only. Profiles determine actual worker models, effort and tools. `terra` and `sol` remain read-only. Use `workflow-builder` for ordinary work and [workflow-complex-builder](scripts/pi/profiles/workflow-complex-builder.md) for difficult implementation under the **same** grant. The [architectural critic](scripts/pi/profiles/workflow-critic.md) challenges disputed designs without edits or approval authority. No specialist is mandatory. Follow [Pi staging](scripts/FACTORY.md#pi-staging-and-verification) to enable both.

## Efficiency from the first implementation

**Make it work efficiently → make it right → optimize further where measurements justify it.** Start with the simplest solution that fits the workload and bounds memory use. For example, process a large export in batches instead of retaining every row. Check the actual result and failure recovery. If throughput matters, measure equivalent exports before and after tuning, including peak memory so a faster run doesn't hide an unacceptable memory cost.

This applies to main, architects, builders and reviewers. It adds no phase, routine benchmark or approval. A missed resource requirement matters; an unmeasured preference for a different data layout is not a reason to stop delivery.

## Designing for the next caller

[Codebase and API design](SKILL.md#codebase-and-api-design) starts from how the product is used. For example, if a worker can finish rendering before the display has presented the frame, represent **rendered** and **presented** separately. Let the compositor confirm presentation. Check that a late or failed presentation never reports success. A comment telling every caller to wait is a weaker safeguard.

Keep `AGENTS.md` optional and focused on project-specific guidance. Prefer a clear API and a narrow executable check over a new warning for each mistake. The skill discourages narration, not useful public contracts or safety explanations. It does not count comments, delete files or impose a generic architecture linter.

## Product tracking and shared work

The [factory tools](scripts/FACTORY.md) turn one plan into product requirements (PRD), technical requirements (TRD), decision records (ADRs), dependencies and artifact-bound check results. Parallel builders can use a project-local reader/writer coordinator for files **and** related business rules. A completed worker never closes the product.

The optional [Pi adapter](scripts/FACTORY.md#pi-staging-and-verification) adds planning dialogs, the Waterfall widget, `/aw-status`, `/aw-records` and automatic check capture to a compatible local runtime. The portable installer copies the source; it never activates a Pi extension. Other hosts can use the Rust CLI directly. They do not acquire Pi's runtime hooks by discovering the skill.

## Builder approvals

The orchestrator handles assignments, not the developer. Use an existing, valid project delegation policy for covered work without a prompt per builder. Permissions to edit, run checks and approve a result are separate. If a host supports editing but not test execution, a builder can return a patch for main to check. If delegation is unavailable, main continues work it is authorized to perform. Explicitly required delegation still needs permission.

On Pi **with the separate Architecture Waterfall builder-policy extension**, `/builder-policy` shows the current scope and `/builder-policy revoke` withdraws it for new launches. `/builders off` pauses new builder launches without revoking the policy or stopping running workers. `/builders on` does not authorize anything by itself. Other hosts use their own controls. The portable skill neither creates these commands nor changes permissions.

## Optional Rust helper

`aw` offers local, source-checked project memory and project lint commands. Skip this step if you only want the workflow. From this repository, with Rust 1.85+, Cargo and a C compiler for bundled SQLite:

```sh
cargo install --locked --path scripts
aw --help
```

Make sure Cargo's binary directory (normally `$HOME/.cargo/bin`) is on the agent's PATH. If `aw` is already taken, do not overwrite it: build with `cargo build --release --locked --manifest-path scripts/Cargo.toml` and invoke `scripts/target/release/aw` by absolute path instead.

From the **target project root**:

```sh
aw context                  # latest source-checked notes
aw context 'export format'  # search the field guide
aw lint                     # preview only
```

Only use `aw lint --run` in a trusted project: project scripts can execute arbitrary code. Memory is local, explicit and unencrypted. Never store secrets. See [helper usage](scripts/USAGE.md) for writing and retiring notes, storage limits, lint recipes and tests.

## Update or remove

The installation is a copy, not a symlink. Download the new version, move your previous `architecture-waterfall/` directory **outside all skill discovery paths** as a backup, and repeat the same installation command. Restart the host. To roll back, move the new copy out and restore the backup. To uninstall, leave the directory outside discovery. This does not remove stored notes or the optional helper. If you installed `aw` with Cargo from this repository, `cargo uninstall aw` removes that executable.
