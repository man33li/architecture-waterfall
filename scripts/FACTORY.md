# Product tracking and parallel work

## What the developer does

Ask for the outcome in one request. The orchestrator uses the plan it already needs on a substantial job. There is no requirement to name tasks, write three documents, run `aw`, maintain locks, approve milestones or turn on a dashboard. Small work stays inline. No extra inference service reads your conversations.

With the optional **Pi adapter**, the orchestrator supplies `aw_plan` once instead of writing a separate prose plan. The following are derived from the same state:

- **PRD**: goal, delivered artifact and observable criteria.
- **TRD**: design, relevant inputs, commands, hierarchy, dependencies and shared contracts.
- **ADRs**: consequential decisions with their reasons and conditions for reconsideration. No made-up decisions if none were supplied.

These are views, not new files in the checkout. Use the current project requirements instead of writing a competing specification. The agent, not the tracker, interprets intent. Nothing infers a business requirement from a command name. Changes to the requirements must come from the owner.

The **Waterfall** widget shows phase, task progress, product checks, active session lanes, drift, next action and blockers. `/aw-status` shows details, `/aw-records` shows the records, `/aw-widget off` hides it for the session and `/aw-widget on` restores it. The view refreshes at work events, not on a timer. Stored plans resume by session; an open goal from another session can be selected with `aw_progress` (`open`, `run`). A prior goal is never silently adopted just because the directory matches.

## What is automatic

Ordinary **Bash** tool results are observed, not replayed. Match checks to exact intended commands including arguments. An intermediate `step.check` advances a ready step on success; container milestones close when their children finish unless they have a separate check. Manual or exceptional transitions use `aw_progress`. A worker exit is never the product check. After the steps finish, the host fingerprints the artifact and named inputs before an actual declared product check and records the result only on the same candidate. Changed inputs reopen Build. Pick discriminating commands that fail on wrong behavior, not just on a crash.

On a premature handback after tracked progress, Pi can resume a ready product action. This is bounded, respects aborts and queued input, and is not a watchdog, retry permission or new execution budget. It does not guarantee that the model makes the right next decision or hide all model text. Waiting, inaccessible evidence and manual checks are not successes.

**Proven means the declared checks passed, not that someone independently reviewed the implementation.** No mechanical tracker can establish the sufficiency of a test. Keep the actual risky-work review, live tester, deployment authority and existing proof runner separate. Leave an unobserved journey unverified. The host does not manufacture proof from free-form assistant messages or treat a handoff as deployment authority.

For a manual criterion with a matching approved `workflow-tester` ELF grant, the host binds the version and criterion before launch. The non-author tester submits `observations` (criterion index, verdict and evidence) with its existing `tester_ui` reset after observe → click/key → observe. A launch, an isolated screenshot, or another artifact cannot pass this way. An isolated X11 result cannot establish a physical Wayland or GPU behavior. The tester supplies judgment, not a pixel classifier. Leave unsupported or inconclusive observations open. `aw_progress` can also pin an existing candidate without running anything. Unix fingerprints include inode, mode and change time; even a harmless metadata touch can require a fresh result.

## Portable CLI for hosts and diagnostics

Use the [Rust helper](USAGE.md) from the same canonical project root, or specify `--root`. `aw plans` lists recent open runs; `aw status RUN` rechecks the selected candidate; `aw records RUN` prints the Markdown views. `aw flow` reads a single JSON request on stdin. For example:

```sh
aw flow <<'JSON'
{"op":"plan","run":"billing","goal":"Export totals with one rounding rule","artifact":"dist/report","inputs":["src/export.rs"],"criteria":["Two partial cents round once after summing"],"checks":["sh checks/export.sh"],"design":"Accumulate minor units before formatting","contracts":[{"id":"totals.rounding","files":["src/export.rs","src/billing.rs"],"rule":"Round once on the combined amount"}],"steps":[{"kind":"feature","id":"report","title":"Report export"},{"kind":"task","id":"package","parent":"report","title":"Build executable","check":"make package"}],"decisions":[{"decision":"Use integer units","why":"Avoid binary floating point drift","revisit":"Sub-cent currency support changes"}]}
JSON
aw records billing
```

Send the same shape without `op` and `run` to Pi's `aw_plan`. For a separate goal use `newObjective:true`; for a revision submit the full plan. Use empty `artifact` for source-only work with explicit file inputs. Use an empty check string for a manual criterion. Use `after` for step dependency IDs. Keep setup minimal: only list steps that could affect what main does next.

CLI event protocol (always include `run`): `step` with `id,state` (`ready`, `blocked`, `done`), `blocked`, `resume`, `fix` or `replan` (give `reason` for a failure or block); `candidate` before verification; `check` with the **returned** `candidate` token, zero-based `criterion`, `passed` boolean and `evidence`. A failed check returns to Build; a disproved design needs a revised plan. `status`, `list` and `records` read the projections. The raw CLI is a trusted-host integration interface; it accepts caller attestations, does not run commands, and must not be exposed as a grading tool to builders. New evidence requires real checks. Files outside the declared inputs, toolchains, services and runtime state need separate verification.

## Sharing without competing writes

Maintain a single source checkout for coordination, with private worker copies. Use a shared contract ID across all affected assignments. The orchestrator supplies the invariant and paths once in the plan. Pi derives the claims from actual granted files before publishing each builder. Several readers may share an immutable file or consume a contract, but any writer needs exclusivity. Changing a contract excludes simultaneous readers and writers even in different files. Parallel work on unrelated resources proceeds. A returned patch with source drift is not safe to apply automatically.

`aw swarm` takes JSON on stdin for trusted host adapters. `acquire` takes `run,worker,read,write,uses,defines` (the latter two are contract IDs). Project-wide file and contract claims are one SQLite transaction, not separate check-then-write steps. No partial reservations on conflict. A token belongs to one reservation; persist a private random 32-byte lowercase hex `token` before acquiring if crash recovery is needed. `status` takes `run`, `reservations` lists active ownership without secrets. `probe` tests a proposed set but is not a lock. `publish` takes `run,worker,token,path,text`; `inbox` and `release` take `run,worker,token`. Publish only bounded untrusted observations. Never let worker prompts choose identities, tokens or recipients. Never expire a live writer on elapsed time alone.

The Pi bridge shares compact signals between active builders in the same session only through unchanged files that both may read and neither may write. Host-generated usage and read signals appear on the next model request. A builder can highlight a line of that shared input with `builder_read`'s optional `highlight` number. No raw sibling files, private check outcomes, credentials or database handles are passed. Main alone selects durable lessons for `aw remember`. A native close or verified child shutdown releases a lane. On restart the bridge reconciles known retired writers. An ambiguous launch or crash without retirement evidence remains reserved until a trusted operator establishes termination and releases the exact claim. `cancel` with the exact original private token fences an unpublished attempt, including a lost reply. Never copy that token into chat.

Pi's ordinary `edit` and `write` tools hold a reservation through the operation. Concurrent plans at the same root use the same contract index. File membership is derived transactionally even for a different session; use stable IDs and update obsolete mappings by revising the owning plan. A missing helper with no live registry participants permits ordinary inline work, not an uncoordinated new builder.

This is cooperative concurrency control, **not OS-wide locking**. Unmanaged shells, editors, other registry roots and processes outside this adapter do not participate. Keep one canonical checkout and state location. Never route around a conflict. Unlisted dependencies or business rules cannot be inferred; exercise the integrated behavior even after a clean merge. Keep the private SQLite state (next to the field guide) and lane registry outside the checkout. Same-user processes and installed extensions are trusted. State is local and unencrypted.

## Pi staging and verification

For an existing compatible design release use `node scripts/pi/stage.mjs --upgrade "$ACTIVE_RELEASE" "$DEST"` instead of rebuilding from the older base. Choose an unused sibling directory. This preserves the active helper, contract stamps and host fixes. For the two worker trials set `AW_DESIGN_BASE="$ACTIVE_RELEASE"` in the environment to exercise that path. Staging never changes global settings or worker profiles. Before activation, back up any existing same-named files and copy the two Markdown profiles from `$DEST/profiles/` to the Pi user agent directory (normally `~/.pi/agent/agents/`). Roll back the profiles with the loader. Keep the existing role grants unchanged.

Staging takes the **Codebase and API design** section from the portable `SKILL.md` and sends it alongside Return 4's seven questions to main and fresh native workers. Workers do not receive main's dispatch procedure. On `pi-subagents` 0.91.0 the host sets top-level `context: "fresh"` for builders, testers and reviewers, even if the package default prefers a fork. Omission and explicit `fresh` are equivalent. A fork, nested launch or execution override is rejected before consuming a grant. This isolates chat history, not the agent profile's own project settings.

The installer ships **source**, not Pi runtime hooks. The native bridge is an overlay for the user's compatible Linux `standing-delegation-v1` Pi runtime with `pi-subagents` and its existing scoped worker profiles. It is not a standalone Pi extension or portable sandbox. Requires Node, GNU patch, a C compiler, Rust and the existing host. From a clean source checkout:

```sh
cargo build --release --locked --manifest-path scripts/Cargo.toml
export AW_BINARY="$PWD/scripts/target/release/aw"
BASE="$HOME/.local/share/pi-architecture-waterfall/releases/standing-delegation-v1"
node scripts/pi/stage.mjs "$BASE" "$AW_BINARY" "$(mktemp -d)/candidate"
python3 tests/pi/journey_trial.py
python3 tests/pi/worker_trial.py
python3 tests/pi/reviewer_trial.py
python3 tests/pi/reviewer_trial.py --with-blackhole  # optional, requires pi-blackhole
python3 tests/pi/reviewer_trial.py --critic
node tests/pi/boundaries.mjs
python3 tests/pi/tester_trial.py    # Linux Xvfb, bubblewrap, X11 headers and libraries
```

`stage.mjs` creates only a fresh directory and refuses to overlay an existing one. The trials use disposable homes, real native Pi sessions and a deterministic local model transport, not paid model decisions. Neither switches your discovery entry. Stage a new version, verify coexistence and the existing permission controls, keep the previous release, drain incompatible workers before switching, and replace only the existing loader atomically. Do not run two workflow extensions at once. Restore the saved loader on a failed startup. Do not turn off isolation, retire unknown writers or delete application files for rollback.
