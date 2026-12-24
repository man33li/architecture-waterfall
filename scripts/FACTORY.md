# Product tracking and parallel work

## What the developer does

For everyday assistance, start the host normally. In a project, use `/aw-enable` and choose access once per checkout and host. A saved choice or resumed project conversation restores Waterfall. `AW_MODE=ordinary omp` and `AW_MODE=ordinary pi` keep the rest of the host available for a one-off task. Portable clients select the skill explicitly and use their own permissions.

Ask for the outcome in one request. The orchestrator uses the plan it already needs on a substantial job. There is no requirement to name tasks, write three documents, run `aw`, maintain locks, approve milestones or turn on a dashboard. Small work stays inline. No extra inference service reads your conversations.

With the **OMP or Pi adapter**, the orchestrator uses `aw_plan` instead of writing a separate prose plan. For ambiguous product decisions you can answer questions and correct the proposed result in the host. The following are derived from the same state:

- **PRD**: goal, delivered artifact and observable criteria.
- **TRD**: design, relevant inputs, commands, hierarchy, dependencies and shared contracts.
- **ADRs**: consequential decisions with their reasons and conditions for reconsideration. No made-up decisions if none were supplied.

These are views, not new files in the checkout. Use the current project requirements instead of writing a competing specification. The agent, not the tracker, interprets intent. Nothing infers a business requirement from a command name. Changes to the requirements must come from the owner.

The main terminal always shows `/aw-enable` for this session and `/aw-trust` for the workspace, including during ordinary assistance. Saved access changes refresh idle windows on the same host, without activating project work. The **Waterfall** progress widget shows phase, task progress, product checks, active session lanes, drift, next action and blockers. `/aw-status` shows details, `/aw-records` shows the records, `/aw-widget off` hides only progress and `/aw-widget on` restores it. Progress refreshes at work events, not on a timer. Stored plans resume by session; an open goal from another session can be selected with `aw_progress` (`open`, `run`). A prior goal is never silently adopted just because the directory matches.

## Collaborative planning

Use the [planning guide](PLANNING.md) for a gist, material ambiguity, changed product direction or a requested design discussion. It is not injected wholesale. A legacy supplied/completed marker is just a hint to look for an existing brief. It cannot answer a new question. Neither an existing project nor a new session forces an interview.

- `aw_discuss` starts or updates one topic. Each question has `id`, `question`, `why`, optional `recommendation` and `after` (prerequisite IDs). Only the current round is presented. Decide later, type your own answer or use a recommendation. Escape defers the round. Main checks facts and adapts before asking the next round. `revisit` selects one answered ID; changing it clears dependent answers only. `remove` retires obsolete questions. Do not store sensitive data. The helper allows 32 questions, 1 KiB per question field, 32 KiB total text.
- `aw_plan` with `brief` proposes a plan, not a second document. Use `journey`, and where meaningful `nonGoals`, `avoid`, `constraints`, `assumptions`, `alternatives` (lists), `terms` (term/meaning pairs) and `readiness` (what a builder or self-check found and how it was resolved). Put failure cases in `criteria`, capabilities in feature steps, and shared decisions in contracts and ADRs. The developer can request changes, agree to the displayed revision or defer. Agreement installs the same plan and its contracts together. No UI, an aborted dialog or a stale revision cannot grant agreement. The model has no approval operation in the Pi planning tools.
- `aw_progress` with `op:brief` retrieves the current brief on demand; an optional `run` reads another objective without switching. `op:open` selects a run, `op:review` presents a deferred draft. With an agreed plan, a technical amendment can omit `brief` while retaining goal, artifact and criteria. Changed product terms require a new proposal. A plain plan on a clear, unnegotiated run remains direct.
- Continue in the current session when implementation was requested. `/aw-build` is an optional **developer command** to start a fresh session from an idle agreed Build run without active builder lanes. The host transfers a run reference and a short delivery summary, not the interview. A discussion stays local to its run. The helper protects plan and proof transitions; Main must recognize ambiguity and avoid premature dependent edits. There is no checkout-wide edit lock for unanswered questions.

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

Send the same shape without `op` and `run` to `aw_plan` on OMP or Pi. For a separate goal use `newObjective:true`; for a revision submit the full plan. Use empty `artifact` for source-only work with explicit file inputs. Use an empty check string for a manual criterion. Use `after` for step dependency IDs. Keep setup minimal: only list steps that could affect what main does next.

CLI event protocol (always include `run`): `step` with `id,state` (`ready`, `blocked`, `done`), `blocked`, `resume`, `fix` or `replan` (give `reason` for a failure or block); `candidate` before verification; `check` with the **returned** `candidate` token, zero-based `criterion`, `passed` boolean and `evidence`. A failed check returns to Build; a disproved design needs a revised plan. `status`, `list` and `records` read the projections. The raw CLI is a trusted-host integration interface; it accepts caller attestations, does not run commands, and must not be exposed as a grading tool to builders. New evidence requires real checks. Files outside the declared inputs, toolchains, services and runtime state need separate verification.

For collaborative planning, a trusted host sends `op:discuss` with `topic` and `questions`, then `op:answer` with `id` and the developer's `answer`. Read `planning.frontier` for the next answerable IDs. Send `op:plan` with `brief` when settled. Present `planning.draft` to the developer, then send `op:revise` with their `reason` or `op:approve` for the exact version shown. These mutations require `expectedRevision` from the last response (0 for a new run). Refresh after a conflict; never replay approval against a newer revision. A correction or changed answer invalidates old proof. The CLI trusts the caller to attest to human input; do not treat its state as a permission boundary against same-user shell access.

## Sharing without competing writes

Keep product review separate from authorization. Use `intent:"deliver"` for implementation or `intent:"plan"` for planning only. Reuse the [workspace decision](../docs/usage.md#control-delegated-work); only use the older `builders` field for an explicitly requested limited edit proposal without a workspace decision. Plan checks grant no authority.

Maintain a single source checkout for coordination, with private worker copies. Use a shared contract ID across all affected assignments. The orchestrator supplies the invariant and paths once in the plan. Pi derives the claims from actual granted files before publishing each builder. Several readers may share an immutable file or consume a contract, but any writer needs exclusivity. Changing a contract excludes simultaneous readers and writers even in different files. Parallel work on unrelated resources proceeds. A returned patch with source drift is not safe to apply automatically.

`aw swarm` takes JSON on stdin for trusted host adapters. `acquire` takes `run,worker,read,write,uses,defines` (the latter two are contract IDs). Project-wide file and contract claims are one SQLite transaction, not separate check-then-write steps. No partial reservations on conflict. A token belongs to one reservation; persist a private random 32-byte lowercase hex `token` before acquiring if crash recovery is needed. `status` takes `run`, `reservations` lists active ownership without secrets. `probe` tests a proposed set but is not a lock. `publish` takes `run,worker,token,path,text`; `inbox` and `release` take `run,worker,token`. Publish only bounded untrusted observations. Never let worker prompts choose identities, tokens or recipients. Never expire a live writer on elapsed time alone.

The Pi bridge shares compact signals between active builders in the same session only through unchanged files that both may read and neither may write. Host-generated usage and read signals appear on the next model request. A builder can highlight a line of that shared input with `builder_read`'s optional `highlight` number. No raw sibling files, private check outcomes, credentials or database handles are passed. Main alone selects durable lessons for `aw remember`. A native close or verified child shutdown releases a lane. On restart the bridge reconciles known retired writers. An ambiguous launch or crash without retirement evidence remains reserved until a trusted operator establishes termination and releases the exact claim. `cancel` with the exact original private token fences an unpublished attempt, including a lost reply. Never copy that token into chat.

Pi's ordinary `edit` and `write` tools hold a reservation through the operation. Concurrent plans at the same root use the same contract index. File membership is derived transactionally even for a different session; use stable IDs and update obsolete mappings by revising the owning plan. A missing helper with no live registry participants permits ordinary inline work, not an uncoordinated new builder.

This is cooperative concurrency control, **not OS-wide locking**. Unmanaged shells, editors, other registry roots and processes outside this adapter do not participate. Keep one canonical checkout and state location. Never route around a conflict. Unlisted dependencies or business rules cannot be inferred; exercise the integrated behavior even after a clean merge. Keep the private SQLite state (next to the field guide) and lane registry outside the checkout. Same-user processes and installed extensions are trusted. State is local and unencrypted.

## Engineering access

Use `/aw-trust` to change or revoke the saved decision. Trusted Development permits isolated recipes for main, builders, reviewers and assigned testers. Other workers can use navigation and shared findings, not build commands. Use `aw_work scope` to inspect current inputs and commands. Automatic private lanes can omit command lists and infer local JS/TS and C imports from write targets. Include extra test inputs where needed. Use `line` to page large scopes and `path` to narrow a check. A snapshot is limited to 256 files and 16 MiB. A partial snapshot is not a full-project check.

Automatic inspection follows eligible source and test files inside the selected root, including nested repositories and nonstandard directories. It skips hidden paths, dependency and build outputs, links and sensitive names, and screens content before returning it. Use an exact path or a directory ending in `/` to narrow discovery before the 8,192-entry traversal limit. The wider inspection scope does not widen private builder assignments or automatic checks. Those still use conventional development directories and project-level source and manifests.

### Preparing dependencies and local tools

Main owns setup. An empty recipe list does not prohibit normal authorized development. Use the project's wrapper and lockfiles. Reuse existing approved tools and caches, or put verified tools in a project-local or temporary directory. Never change system defaults, accept licenses, publish, use signing material or incur charges on the strength of a workspace choice. Reuse existing network authority rather than asking again; if it is missing, continue offline or independent work. Ordinary shell operations remain subject to host controls.

For automatic Trusted Development projects, `aw_work` with `op: "scope"` returns `preparation.program`, `host`, and per-stack availability to **main only**. Run that installed program from the project root in the ordinary authorized main shell, not from a worker or an inspection tool. Set `PREP` to its absolute path and `HOST` to `omp` or `pi`. The command defaults to offline. Only add `--online` for authorized downloads. No new `/aw-trust` step. A restricted or manual grant remains restricted; it cannot import resources through this route.

```sh
node "$PREP" --help
node "$PREP" "$HOST" npm --online
node "$PREP" "$HOST" npm --cache "$APPROVED_NPM_CACHE"
node "$PREP" "$HOST" python --cache "$APPROVED_WHEELHOUSE"
node "$PREP" "$HOST" gradle --jdk "$JDK" --sdk "$SDK" --platform 35 --build-tools 35.0.0 \
  --distribution "$GRADLE_ZIP" --distribution-sha256 "$GRADLE_SHA256" \
  --wrapper-sha256 "$WRAPPER_JAR_SHA256" --cache "$PROJECT_GRADLE_CACHES"
```

- npm imports only public registry tarballs matching SHA-512 entries in a v2/v3 lockfile. `--cache` points to the parent of `_cacache`. No install scripts run during preparation. Python uses wheels from a dedicated wheelhouse or `--online` with ordinary package requirements; use a trusted uv or pip installation.
- Gradle requires `gradlew`, `gradle/wrapper/gradle-wrapper.jar` and an official distribution in `gradle-wrapper.properties`. No system Gradle is needed. Supply the official wrapper JAR checksum and the pinned distribution ZIP, or allow `--online` to retrieve missing inputs and official checksums. Use `--jdk-archive` and `--jdk-sha256` instead of `--jdk` to install a verified tarball. Use `--platform-zip`, `--platform-sha256`, `--tools-zip` and `--tools-sha256` instead of `--sdk` for approved Android archives. Archive inputs may be local files or authorized HTTPS URLs. Use only licensed SDK packages and matching versions. Only the selected SDK platform and build tools are shared. The project wrapper runs offline in a disposable copy with a local verified distribution and selected nonsecret Android properties, not the host Gradle home.
- For Gradle pass a **dedicated project** `caches` directory containing `modules-2`, not a whole user cache. Alternatively main can use `--online --resolve` **instead of** `--cache` for trusted build logic authorized to contact Maven Central, Google Maven and Gradle repositories. The isolated CONNECT proxy limits destination names and port (443), not tunnel contents, HTTP paths or TLS validation. Gradle handles TLS. Do not enable resolution for code you do not trust with this access. `--task` selects `assembleDebug` (default), `test` or `lint`. Only dependency modules are retained. This is not worker access. Automatic builds use eligible text only: projects requiring binary assets, custom build roots or unavailable inputs need a separate authorized main build. Do not count a partial snapshot as a complete application check.
- For Cargo, Go and Dart/Flutter use the approved package manager in main to populate a fresh project-only cache from declarations; pass `cargo --cache "$CARGO_HOME"`, `go --cache "$GOMODCACHE"` or `pub --cache "$PUB_CACHE"`. These import registry, module downloads or hosted package data. The selected subtrees must be approved in full, free of links, user configuration and credentials. Never point at a shared store. Caches copied to scratch are limited to 1 GiB.
- Prepared resources are private to that host, checkout, access generation and stack, outside the source tree. Preparation publishes only completed bundles. A check mounts its bundle read-only, uses disposable writable scratch and has no network or host home. Include the matching declarations in the assignment. A changed manifest, replaced resource or changed permission requires fresh preparation. The helper uses Linux `flock` to retire superseded bundles after their last active check. Preparation is not proof: rerun the intended check and verify its outputs. Never give a worker a host shell or silently run a failed isolated recipe outside the sandbox.

**Advanced operator policies only.** Existing explicit engineering policies override discovery, including omitted roles and revocations. Application drivers require their own assignment. Without a workspace decision or an explicit engineering policy, private builders retain only their existing grants.

For each desired host, an **operator** can supply a reviewed owner-only JSON file (0600, outside the project and `/usr`). Do not run this setup on the strength of a model suggestion. Use the canonical project root and include only appropriate sources. Each `approve` replaces that host's engineering policy, not the existing builder grant. Example for a small TypeScript project:

```json
{
  "root": "/srv/projects/example",
  "roles": {
    "main": {"read":["src/"]},
    "scout": {"read":["src/"]},
    "builder": {
      "read":["src/"],
      "language":{"protocol":"tsserver","argv":["/usr/bin/tsserver","--disableAutomaticTypingAcquisition"]},
      "commands":{"compile":{"kind":"build","argv":["/usr/bin/tsc","--noEmit","src/app.ts"],"seconds":60}}
    },
    "reviewer": {
      "read":["src/"],
      "commands":{"compile":{"kind":"build","argv":["/usr/bin/tsc","--noEmit","src/app.ts"],"seconds":60}}
    }
  }
}
```

```sh
node scripts/workbench/policy.mjs approve omp "$PROJECT" "$PRIVATE_POLICY"
node scripts/workbench/policy.mjs approve pi "$PROJECT" "$PRIVATE_POLICY"
```

Use `revoke omp "$PROJECT"` or `revoke pi "$PROJECT"` instead of `approve …` to withdraw engineering access. These settings live outside releases in the host user's private state directory. Keep the same `XDG_STATE_HOME`. A directory replacement or grant change invalidates previous assignments' engineering rights. Revocation suppresses in-flight results, not an immediate process kill. Use native cancellation for that. The operator, main and installed extensions remain trusted; this is not protection against same-user shell access.

- Roles: `main`, `architect`, `scout`, `researcher`, `critic`, `builder`, `complex-builder`, `reviewer`, `tester`. Each has its own entry. A `read` list defines that role's workbench inputs; it does not change native read-only tools. Only share files suitable for every recipient. Worker posts are location and kind, not raw text. Main can add a short nonsecret note; the session board is local, unencrypted and bounded. Matching excerpts are re-read from the authorized file. Host, project and parent session must match. For durable decisions use the existing project guide.
- Main assigns exact writes and creates. Supply directory prefixes in OMP `aw_scope` read or Pi `options.builderLane.files`. `discovery:"tree"` selects eligible source text beneath those prefixes; `discovery:"imports"` follows literal local JS/TS imports, require calls and quoted includes from entry files. It is not a build-system resolver. Supply manifests and generated inputs explicitly. Keep each isolated snapshot within 256 files, 1 MiB per text file and 16 MiB of initial inputs. Oversized sets fail before dispatch; narrow the subtree rather than silently dropping dependencies. Shared readers and exclusive writers still reserve exact files and business contracts.
- On both hosts add `commands:["compile"]` to the builder assignment. A command must be both approved for the role and assigned by main. Existing `tests` are separate. Use `aw_work` with `op:"scope"`, `search`, `read`, `edit`, `share`, `memory`, `diagnostics`, `definition`, `references`, `run`, `log` or `document`. Positions are one-based, columns in UTF-16. An edit matches one exact literal. No free-form process arguments. Supply an approved `build`, `test` or `debug` recipe by ID. For a generic stdio language server use `protocol:"lsp"` plus `languageId` and fixed `argv`. Optional `documents` maps IDs to fixed public HTTPS text URLs without credentials, queries or redirects (not scout or tester). The host fetches those resources; the build sandbox has no network.
- Linux engineering commands require a systemd user manager, bubblewrap, prlimit and approved system executables in `/usr/bin`. Scope limits are 64 tasks and 2 GiB per command (192 tasks and 4 GiB for Gradle including its toolchain and scratch). Fixed timeouts are 1–900 seconds, bounded further by the native task lifetime. Language queries get 30 seconds. System binaries, libraries, includes and Node modules are read-only. For additional required runtime modules use `assets`, e.g. `["/usr/share/cmake-4.3"]` for that version. Use only trusted runtime directories, never a checkout. Build into `/tmp` in the sandbox, not the frozen `/work` snapshot. Scratch space scales with input bytes; prepared checks have up to 1.5 GiB scratch (3 GiB for Gradle). Output is limited to 1 MiB; long results show a preview and builders can read the latest full private log by ID. No fallback to a host shell. Only the normal integrated verification paths can earn acceptance.
- To exercise the controlled workload with installed TypeScript tools, run `node --test tests/workbench.mjs` (also requires CMake), `python3 -B tests/omp/engineering_trial.py` and `python3 -B tests/pi/engineering_trial.py` with the helper and Pi base below. The paired trials measure wall time, repeated literal searches, check setup and the offline `o200k_base` size of serialized worker messages and schemas, not provider billing or model quality.

## Native OMP

Use [the staged extension](https://github.com/man33li/architecture-waterfall/blob/main/docs/agent-install.md#omp) in a trusted checkout with OMP 19.8.11. The staged directory contains the helper, skill, guides, eight task-agent profiles and the extension. Main is the ninth role. Use one extension directory per OMP configuration. Explicit project registration uses the canonical directory and its filesystem identity; do not infer authorization from `isProjectTrusted()` (always true in OMP). Unregistered checkouts do not receive the workflow or project recall. Registration does not delegate writes. Treat the operator, installed extensions, main, the state directory and project-local OMP configuration as trusted; OMP itself loads project configuration without a trust prompt.

- Automatic context is ephemeral. Main gets the current objective or a short index and bounded, revalidated project notes. `aw_remember`, `aw_recall` and `aw_forget` update or focus the guide. Subagents receive role guidance, not main's history. OMP owns conversation compaction. No external embedding, summarization or polling service is required by this extension.
- Use `intent: "plan"` on `aw_discuss` or `aw_plan` for a plan-only request. Timeouts, cancellation and headless mode leave decisions unresolved. Use `aw_progress` with `op: "open"` and `intent: "deliver"` only when implementation is requested. A resumed session reopens its selected run; a fresh session does not guess.
- Native todos describe work, not evidence. The widget reads them after tool results. For edits via OMP's todo UI, optionally select `todo.backend: architecture-waterfall` if no other backend owns that setting. The backend mirrors counts, never vetoes updates. Agent Hub remains the worker dashboard.
- Only a matching, completed foreground `bash` result can earn a command check. Never treat a launched service, background job, nested call or model assertion as an exit receipt. Use a foreground verification command when an asynchronous build completes. A bounded advisory stop hook can redirect an early handback after progress; it is not a perpetual loop or a replacement for the developer's authority.
- For scoped builders, request edit-only delegation once through `aw_delegate` when wanted. `/aw-builders` shows the standing grant; `off` pauses new launches, `on` enables eligible launches and `revoke` removes the grant. A denied or missing grant leaves authorized inline work available. Use `aw_scope` with `lanes:[{name,read,write,create,tests}]`, then native `task` with those names and `aw-builder` or `aw-complex-builder`. The extension copies only assigned files into private proposal directories. Do not add a second `isolated` checkout. Child tools are `aw_read`, `aw_write`, optionally `aw_test`, and `yield`. No shell. `aw_handoff` fences each worker, checks drift and returns proposals; inspect and integrate only current results. `discard:true` retires an abandoned lane. Unmanaged shell edits, third-party agents and external programs are not locked. Private copies are not full OS sandboxes.
- Operator-approved tests run fixed system argv with Linux bubblewrap, the private copy mounted read-only, no host checkout, credentials or network. Lack of isolation never expands execution rights. Tests are optional. Use a read-only `aw-reviewer` independent of the author to judge risky work. An `aw-tester` can operate a version-bound artifact through a separate operator-approved driver. Its `aw_observe` steps must include observation, action and re-observation before `aw_verdict`. The driver is trusted code running on the host, **not** a builder sandbox. Use a disposable target. No automatic device, network, credential or deployment grant. Observe the actual user-facing behavior; a CLI pass cannot certify an untested GUI.

### Operator setup

`node scripts/omp/stage.mjs --trust-parent "$AW_PACKAGE" "$HOME/Projects"` allows registration on an explicit `AW_MODE=project omp` launch in an eligible direct child. It no longer activates ordinary launches. Both directories must be user-owned and not group- or other-writable. Hidden children, nested folders, outside symlink targets, exclusions and replaced checkouts do not qualify. This grants no builder or tester rights. Reconcile exclusions and replacements with the operator before registering again.

To add a checkout or replace its policy, from the source directory run `node scripts/omp/stage.mjs --project "$AW_PACKAGE" "$PROJECT"` (no worker grants) or append the absolute path to an owner-only 0600 JSON policy outside the checkout. Use `--remove "$AW_PACKAGE" "$PROJECT"` instead to unregister. Reopen the session after a registration change. A policy names the exact canonical `root` and optional `builders` and `tester` sections. Use file paths or directory prefixes ending in `/` for standing grants; assignments themselves use exact paths. Keep credentials, private data and acceptance oracles out of writable scopes.

```json
{
  "root": "/srv/projects/example",
  "builders": {
    "read": ["src/contract.txt"],
    "write": ["src/parser.sh"],
    "create": ["src/format.sh"],
    "tests": {"syntax": ["/bin/sh", "-n", "src/parser.sh"]}
  },
  "tester": {
    "artifact": "dist/example",
    "actions": {
      "inspect": {"kind": "observe", "argv": ["/opt/example-test/driver", "inspect"]},
      "apply": {"kind": "act", "argv": ["/opt/example-test/driver", "apply"]}
    }
  }
}
```

The driver receives the absolute `AW_ARTIFACT` and the checkout as working directory. Return text or a PNG on stdout and exit nonzero on error. Do not let the worker select executable paths, arguments, display sessions or secrets.

### Adaptive dispatch on OMP and Pi

`aw_swarm` is a main-only scheduler, distinct from the private `aw swarm` reservation protocol. [Sizing and controls](../docs/usage.md#adaptive-swarms). For example:

```json
{"op":"start","size":"large","limit":4,"jobs":[
  {"name":"Storage","role":"architect","lead":true,"task":"Split the persistence work"},
  {"name":"UI","role":"architect","lead":true,"task":"Split the user interface work"},
  {"name":"Recovery","role":"reviewer","lead":true,"task":"Plan independent recovery checks","after":["Storage","UI"]}
]}
```

Launch the returned `ready` entries with the exact task including its tag. Translate role to native profile; on OMP also use the exact name. Prepare builder lanes separately. A lead returns a single `AW_SPLIT` line using its supplied identifier and a JSON list of leaf jobs. Inspect `{"op":"status"}` after native notifications. `{"op":"accept","name":"Storage"}` admits its validated proposal, not its tool permissions. Use `reject` for an unsuitable split or an unavailable queued assignment. Sibling `after` dependencies require explicit acceptance. Do not accept implementation work until integrated and checked. `{"op":"close"}` drops an idle queue, including unstarted jobs. Replan if the objective revision changed. Never include secrets in briefs; native session history stores the queue.

### Disposable OMP trials

The OMP and Pi terminal trials use Python's PyGObject bindings with GTK 4 and VTE 3.91. On a headless Linux system prefix the terminal commands with `xvfb-run -a env GDK_BACKEND=x11`. With both trial environments configured, `python3 -B tests/widget.py` exercises both hosts, including two concurrent windows.

From the source checkout, after building the helper:

```sh
export AW_BINARY="$PWD/scripts/target/release/aw"
python3 -B tests/omp/automatic.py
python3 -B tests/omp/routing.py
python3 -B tests/omp/journey.py
python3 -B tests/omp/grants.py
python3 -B tests/omp/workers.py
node --test tests/fanout.mjs
python3 -B tests/omp/swarm.py
python3 -B tests/omp/terminal.py
```

The transport uses the real standalone `omp`, disposable homes and a loopback model. It neither installs the extension globally nor evaluates model judgment. On other harnesses, keep the [same CLI protocol](#portable-cli-for-hosts-and-diagnostics). Use a native plugin or hooks for session context, tool outcomes and UI, or an MCP server exposing typed, role-scoped operations. Never expose raw `flow`, `swarm` or arbitrary shell execution to a child. A host without interception or stop hooks gets tool-assisted planning, not automatic receipt capture or continuation. Use its own concurrency, approval and test facilities; never emulate a grant the host cannot enforce.

## Pi staging and verification

For a compatible Pi 1.11.0 efficiency, Code Mode, 641e8c81f8 routing, 6b9d4720ad native, c5feed0b02 swarm, abb6f5f085 engineering, 92b05b7ddb trust, 1bf2f846e7 projects, 70adfca273 discovery, 5d9ce95dcd review, 1dff1e3776 widget or 88fa40c72c status release, resolve the current loader's release directory as `ACTIVE_RELEASE`. From this source checkout, set `DEST` to a fresh private sibling path outside discovery. Use the existing profile, not a second workflow. Build, stage and exercise against disposable state:

```sh
cargo build --locked --release --manifest-path scripts/Cargo.toml
export AW_BINARY="$PWD/scripts/target/release/aw" AW_EFFICIENCY_BASE="$ACTIVE_RELEASE"
node scripts/pi/stage.mjs --codemode "$ACTIVE_RELEASE" "$AW_BINARY" "$DEST"
python3 -B tests/pi/activation_trial.py
python3 -B tests/pi/trust_trial.py
python3 -B tests/pi/codemode_trial.py
python3 -B tests/pi/routing_trial.py
python3 -B tests/pi/swarm_trial.py
python3 -B tests/pi/grants_trial.py
node tests/pi/boundaries.mjs
```

`--codemode` checks the previous host and replaces the monitor and helper together. It does not modify the active loader. Use the cutover and rollback precautions below. Enable Pi Code Mode with `pi --tools +codemode --resume`. Keep the ordinary tool declarations available for direct verification; Code Mode alone is insufficient for native proof. Use `--upgrade` only for the older guidance/role changes below, not this capability update.

For a **planning-enabled release**, use `node scripts/pi/stage.mjs --upgrade "$ACTIVE_RELEASE" "$DEST"` from the new source to refresh the workflow and shared design guidance. Use an unused sibling directory. This reuses the installed Rust helper, host hooks, role profiles and permissions. It checks the generated guidance against the previous portable copy and points the new Plan at the staged guides. If you customized those sections, reconcile them on a private copy rather than forcing the upgrade. This command stages a candidate only.

For a compatible **nine-role release on Pi 1.11.0**, rebuild the helper and use `node scripts/pi/stage.mjs --planning "$ACTIVE_RELEASE" "$AW_BINARY" "$DEST"` instead of the standing-base command below. Choose an unused sibling directory. Set `AW_ROLES_BASE="$ACTIVE_RELEASE"` in the test environment to exercise this upgrade. It retains deployed path resolution, writer cleanup, contract stamps, the preview policy and role routing. A different base or incompatible helper requires reconciliation on a private copy, not a forced patch. No profile changes are needed for this upgrade.

On a **pre-planning design release**, `--upgrade DESIGN_RELEASE DEST` adds specialist roles and updates the shared guidance but does **not** enable collaborative planning. For either `--upgrade` path set `AW_DESIGN_BASE="$ACTIVE_RELEASE"` for worker and reviewer trials. For initial role setup only, back up existing same-named profiles before copying the two Markdown profiles from `$DEST/profiles/` into Pi's user agent directory. Roll back profiles with the loader. Do not widen any role grants.

Staging takes the **Codebase and API design** section from the portable `SKILL.md` and sends it alongside Return 4's seven questions to main and fresh native workers. Workers do not receive main's dispatch procedure. On `pi-subagents` 0.91.0 the host sets top-level `context: "fresh"` for builders, testers and reviewers, even if the package default prefers a fork. Omission and explicit `fresh` are equivalent. A fork, nested launch or execution override is rejected before consuming a grant. This isolates chat history, not the agent profile's own project settings.

The installer ships **source**, not Pi runtime hooks. The native bridge is an overlay for the user's compatible Linux `standing-delegation-v1` Pi runtime with `pi-subagents` and its existing scoped worker profiles. It is not a standalone Pi extension or portable sandbox. Requires Node, GNU patch, a C compiler, Rust and the existing host. From a clean source checkout:

```sh
cargo build --release --locked --manifest-path scripts/Cargo.toml
export AW_BINARY="$PWD/scripts/target/release/aw"
BASE="$HOME/.local/share/pi-architecture-waterfall/releases/standing-delegation-v1"
node scripts/pi/stage.mjs "$BASE" "$AW_BINARY" "$(mktemp -d)/candidate"
python3 tests/pi/journey_trial.py
python3 tests/pi/planning_trial.py
python3 tests/pi/worker_trial.py
python3 tests/pi/reviewer_trial.py
python3 tests/pi/reviewer_trial.py --with-blackhole  # optional, requires pi-blackhole
python3 tests/pi/reviewer_trial.py --critic
node tests/pi/boundaries.mjs
python3 tests/pi/tester_trial.py    # Linux Xvfb, bubblewrap, X11 headers and libraries
```

`stage.mjs` creates only a fresh directory and refuses to overlay an existing one. The trials use disposable homes, real native Pi sessions and a deterministic local model transport, not paid model decisions. Neither switches your discovery entry. Stage a new version, verify coexistence and the existing permission controls, keep the previous release, drain incompatible workers before switching, and replace only the existing loader atomically. Do not run two workflow extensions at once. Restore the saved loader on a failed startup. Do not turn off isolation, retire unknown writers or delete application files for rollback.
