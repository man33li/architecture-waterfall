# Install with a coding agent or configure a harness

[Overview](../README.md) · [Manual skill installation](manual-install.md) · [Everyday use](usage.md)

**Choose one primary path.** OMP has a standalone native extension. Pi's native integration upgrades a compatible existing Waterfall runtime; use the portable skill on stock Pi. Other hosts can use the skill and, where supported, a project-bound MCP connection. Native OMP and Pi do not need MCP.

[Setup prompt](#ask-an-agent-to-install-it) · [OMP](#omp) · [Pi](#pi) · [Prime Agent](#prime-agent) · [Other MCP clients](#other-mcp-clients) · [Harness²](#harness-squared)

## Ask an agent to install it

Paste this into your coding agent **from the target project**. The default scope is one project. For automatic startup, identify the profile. For example: “Use my default OMP profile and enable this project only.”

```text
Set up Architecture Waterfall for this project and the coding harness I'm using.
Use https://github.com/man33li/architecture-waterfall as the source. Inspect
existing installations first. Read README.md and docs/agent-install.md in a
separate checkout. Record the revision. Do not change application code.

Prefer native OMP or an upgrade of a supported Pi Waterfall runtime. Otherwise
install the portable skill in the project's supported skills directory. Tell me
which features that route provides. Don't install a second workflow copy.

Use the current project's canonical root. Preserve unrelated settings, model
choices, credentials, saved sessions and existing grants. Do not enable global
trust, grant workers access, start an MCP server for every project, or publish.
If persistent startup is requested, back up the affected settings first, merge
only the required entry and keep the previous release for rollback.

Test in disposable state before changing a live profile. Verify discovery and
a simple request, then restart and resume the same test conversation. Check
that another project cannot see its notes. For a native setup, verify one
workflow, /aw-status, aw_inspect, and the opt-out. Do not run a native upgrade
against an incompatible base or silently report a portable install as native.
Report the installed path, what you tested, how I resume and how I undo it.
```

## Prepare a native build

For the native and MCP examples, use a **separate trusted checkout outside the application**. Run these commands in the same shell. Replace the example project path before running them. These native recipes target Linux. Use a recent Node.js (22.19+ for the bridge), Rust 1.85+, Cargo and a C compiler. Pi migration also requires GNU `patch` and the installed Pi components described below.

```sh
git clone https://github.com/man33li/architecture-waterfall.git
cd architecture-waterfall
SOURCE="$PWD"
PROJECT="$HOME/Projects/my-app"  # replace this
cargo build --locked --release --manifest-path scripts/Cargo.toml
AW_BINARY="$SOURCE/scripts/target/release/aw"
"$AW_BINARY" --root "$PROJECT" context
```

If `CARGO_TARGET_DIR` is set, adjust `AW_BINARY` accordingly. An empty context is valid. Do not proceed on a build or path error.

## OMP

Tested with OMP 19.8.11. The extension includes the Rust helper, planning forms and eight worker profiles. Main is the ninth role. Rebuild the helper from this release and use Linux `flock` from util-linux for policy updates. Staging registers a project but **does not grant workers permission to write or run tests**.

### Stage and try it

From the source checkout, after the build above:

```sh
mkdir -p "$HOME/.local/share/architecture-waterfall"
AW_PACKAGE="$HOME/.local/share/architecture-waterfall/omp-$(git rev-parse --short HEAD)"
node scripts/omp/stage.mjs "$AW_BINARY" "$AW_PACKAGE" "$PROJECT"
(cd "$PROJECT" && omp --extension "$AW_PACKAGE" --config "$AW_PACKAGE/defaults.yml")
```

For a ZIP without Git metadata, set `AW_PACKAGE` to a fresh absolute directory under the same parent, for example `"$HOME/.local/share/architecture-waterfall/omp-v1"`. Staging creates the final directory and refuses an existing one. Additional exact project roots can follow `"$PROJECT"`. The package must be outside **all** enrolled roots.

Start with ordinary assistance. Use `/aw-enable` in the target project and select access; then `/aw-status` shows **Idle** before you have a tracked plan. Ask the agent to inspect open plans without creating one. If you see “Cannot find module”, check that staging succeeded and `"$AW_PACKAGE/index.js"` exists. Don't point OMP at the unstaged source folder.

### Load the extension without forcing project mode

1. Exit the trial. Back up the active profile's `config.yml` outside discovery. Print the exact path with `printf '%s\n' "$AW_PACKAGE"`.
2. Add that **package directory** to the existing `extensions` list in `~/.omp/agent/config.yml`. Use the actual printed path, not the literal variable. Keep unrelated entries. A named profile uses `~/.omp/profiles/<name>/agent/config.yml`.

```yaml
extensions:
  - /absolute/path/to/your/staged/omp-package
```

3. Keep your normal models and presets. Merge only the `aw_` role entries from the [Waterfall preset](../scripts/omp/preset.json) into `modelRoles` for project work. Optionally add the named preset under `modelPresets` and select it with `omp --preset architecture-waterfall` for project launches. JSON values are valid YAML. Preserve customized roles and fallback chains when upgrading. The preset uses the `anthropic` provider: sign in with `/login` or set `ANTHROPIC_API_KEY`. The trial overlay `defaults.yml` also sets task isolation and the parent effort cap; **omit that overlay for ordinary use**.
4. From the selected project root, run `omp`, then `/aw-status`. Use `/modelpreset switch architecture-waterfall` in older sessions that have another preset. If a project config replaces the extension list, reconcile that list. `AW_MODE=ordinary omp` skips Waterfall for one launch, keeping other extensions. Native model settings are independent of extension loading.

**Use only one release.** After configuring startup, remove any earlier `-e` from your launch command or alias. Two different releases can both try to reserve the same edit. If you see a reservation conflict, first check live workers. Never delete a live claim. Once work has stopped, reopen with `omp --resume` and no extra extension path.

**Loading is not trust.** For another trusted project, run `/aw-enable` there once. To enroll a specific path non-interactively, see [operator setup](../scripts/FACTORY.md#operator-setup). Registering an existing project without a policy replaces its grants, so do not repeat registration as a startup step.

Optionally allow `AW_MODE=project omp` to register an eligible direct child of a trusted parent. Normal launches no longer register or activate children automatically:

```sh
node "$SOURCE/scripts/omp/stage.mjs" --trust-parent "$AW_PACKAGE" "$HOME/Projects"
```

The parent and eligible children must be user-owned with no group or other write permission. Hidden children, nested directories and outside symlink targets are not covered. A replaced directory does not inherit an old registration. To exclude a project, use `node "$SOURCE/scripts/omp/stage.mjs" --remove "$AW_PACKAGE" "$PROJECT"`. Keep unrelated or untrusted checkouts outside an approved parent.

**Models and delegation:** use [native role settings](usage.md#native-model-routing) for model and effort changes. OMP normally caps child effort at the parent's level. If appropriate, set `capEffortAtParent: false` under `task` to let the critic request XHigh under a High parent. This affects all children in that configuration. Use [operator grants](../scripts/FACTORY.md#native-omp) only when required; tests and application drivers are separate permissions. Builder tests require Linux bubblewrap.

**Upgrade or roll back:** with policy changes paused, run `node scripts/omp/stage.mjs --upgrade "$OLD_PACKAGE" "$AW_BINARY" "$NEW_PACKAGE"` from the new checkout. This copies registrations, exclusions and standing grants into a fresh package without reauthorizing replaced directories. Verify the `projects/` directories still match immediately before switching. Keep profile settings and replace only the old extension entry. Never load both. If rolling back, reconcile current grants and revocations first; an old snapshot may predate a revocation.

On both hosts `/aw-enable` offers **Waterfall + Trusted Development** and narrower choices in one dialog. The developer selects access, not the installing agent. `/aw-trust` remains available for inspection, changes and revocation. A prior OMP exclusion or changed checkout identity needs separate operator reconciliation.

## Pi

**Stock Pi:** use the [portable skill](manual-install.md) and invoke `/skill:architecture-waterfall`. The native overlay is not a self-contained Pi package. A stock install cannot be converted by pointing `pi -e` at `scripts/pi/`.

**Existing native Waterfall:** resolve the existing loader's target to identify the active release. This migration supports **Pi 1.11.0 efficiency, Code Mode, 641e8c81f8 routing, 6b9d4720ad native, c5feed0b02 swarm, abb6f5f085 engineering, 92b05b7ddb trust, 1bf2f846e7 projects, 70adfca273 discovery, 5d9ce95dcd review, 1dff1e3776 widget or 88fa40c72c status releases** with the managed install, `pi-subagents` 0.91.0 and profiles. Keep the existing workflow lane registry and custom loader logic; change only the import path. For earlier bases see [Pi staging and verification](../scripts/FACTORY.md#pi-staging-and-verification). Staging rejects customized workbench files, routing and role guidance. Reconcile changes on a private copy; never bypass compatibility checks. The terminal trials require PyGObject, GTK 4 and VTE 3.91.

```sh
cd "$SOURCE"
ACTIVE_RELEASE=/absolute/path/to/your/active/efficiency-release
DEST="$(dirname "$ACTIVE_RELEASE")/waterfall-dependencies-v1"
export AW_BINARY AW_EFFICIENCY_BASE="$ACTIVE_RELEASE"
node scripts/pi/stage.mjs --codemode "$ACTIVE_RELEASE" "$AW_BINARY" "$DEST"
python3 -B tests/pi/activation_trial.py
python3 -B tests/pi/trust_trial.py
python3 -B tests/pi/codemode_trial.py
python3 -B tests/pi/routing_trial.py
python3 -B tests/pi/swarm_trial.py
python3 -B tests/pi/grants_trial.py
node tests/pi/boundaries.mjs
node scripts/pi/profiles.mjs "$HOME/.pi/agent/agents" "$DEST/updated-profiles"
```

The trials use disposable state and stage their own test copies. Check the exact `DEST` separately before cutover. `--upgrade` alone is a guidance update, not this migration.

For the [engineering workbench](../scripts/FACTORY.md#engineering-access), rebuild the helper and review the eight files under `updated-profiles`. The profile command writes a new directory, preserving model and effort choices. Back up and replace only the corresponding user profiles at cutover, adding `aw_work` to their tool lists. Restore the profiles together with the loader on rollback. Never grant the tool to unrelated profiles. OMP stages its own role profiles automatically. Existing builder grants remain separate from engineering execution.

1. Back up the existing loader and settings outside discovery. Keep the old release. Wait for incompatible workers to finish; don't delete reservations.
2. Switch the **single** existing loader atomically to the new `extension.mjs`. For a loader that re-exports a default function, its content is `export { default } from "/absolute/path/to/new-release/extension.mjs";`. Preserve any other required host setup.
3. Try `pi --tools +codemode --resume` in your trusted project. For automatic Code Mode, merge `+codemode` into `defaultTools` in the active Pi agent settings, normally `~/.pi/agent/settings.json`. If unset, the fragment is `{"defaultTools":["+codemode"]}`. Preserve existing tools and trust choices. Keep direct tools available; don't use Code Mode only.
4. Check an ordinary chat first. In the checkout, use `/aw-enable` unless already selected. Check `/workflow-status`, `/aw-status` and a filtered [Code Mode read](../scripts/USAGE.md#code-mode-and-inspection). Resume with `pi --resume` and confirm the selected goal. `AW_MODE=ordinary pi` skips Waterfall alone. Restore both backups if startup or permissions regress.

## Optional MCP bridge

Use this only for a trusted client that needs **inspection**, not automatic native hooks. After the [native build](#prepare-a-native-build), run from the source checkout:

```sh
cd "$SOURCE"
npm ci --prefix bridge --omit=dev --ignore-scripts
node bridge/server.mjs --binary "$AW_BINARY" --project "$PROJECT" --print prime-agent
```

`--print` generates a configuration fragment without editing settings. Substitute the client name below. Without `--print`, the command is a stdio server for an MCP client to launch. The client must be able to read the source checkout and executable at their configured absolute paths.

Use a **project-specific profile**. The server stays bound to the configured directory even if the client changes working directories. Do not share it with other projects or untrusted workers. Preserve the same `HOME` and, if set, `XDG_STATE_HOME` as the helper. Add `--run PRODUCT_ID` and `--session WORKER_SESSION_ID` only for bindings the operator knows. Unbound views return `null`. Adding `--code` exposes an optional QuickJS tool, `aw_code`, which can call only `aw_inspect`.

### Prime Agent

Use `--print prime-agent`. Merge `mcpServers.waterfall` into the dedicated profile's `settings.json`. With that profile and its own daemon selected, start `prime-agent --skill "$SOURCE" --resume` from the project. In the [Python REPL](https://github.com/PrimeIntellect-ai/prime-agent/blob/main/prime-agent-runtime/src/rlm/mcp.py):

```python
await mcp.list_tools("waterfall")
view = await mcp.call_tool("waterfall", "aw_inspect", {"include": ["plans", "memory"]})
print([p["goal"] for p in view["plans"]])
```

### Other MCP clients

| Client | `--print` value | Where the fragment goes |
| --- | --- | --- |
| [Claude Code](https://code.claude.com/docs/en/mcp) | `claude` | A dedicated JSON file passed with `--mcp-config` for this project |
| [Codex](https://developers.openai.com/codex/mcp/) | `codex` | `[mcp_servers.waterfall]` in the trusted project's `.codex/config.toml` |
| [OpenCode](https://opencode.ai/docs/mcp-servers/) | `opencode` | `mcp.servers.waterfall` in the applicable `opencode.jsonc` |

Restart the client, list its MCP tools and ask it to call `aw_inspect` with `{"include":["plans"]}`. An empty list is valid. If a tool is missing, check the active profile, paths, project permissions and client approval. To remove the connection, delete only its configuration entry and restart. The bridge does not add native planning dialogs, worker grants, check capture or automatic continuation.

## Harness Squared

[Harness²](https://github.com/google-research/harness2/tree/6868817518876de8fd170c6a8354daca273b6191) evaluates alternative agent setups. Export a **candidate**, not a live installation. Use Python 3.12–3.13 and the linked upstream checkout installed or on `PYTHONPATH`. From this repository root:

```sh
SCRATCH=$(mktemp -d)
python3 secondary/harness2/export.py --bench wb --subset code --substrate oc "$SCRATCH/opencode"
python3 secondary/harness2/export.py --bench wb --subset code --substrate cx "$SCRATCH/codex"
```

Pass each new directory as `harness_dir` to the matching benchmark adapter's `execute`. The exporter preserves the benchmark base and adds portable guidance, not a helper binary or access to your real project state. Run probes in isolation. Successful export is not a benchmark score.

**Next:** [Use Architecture Waterfall](usage.md).
