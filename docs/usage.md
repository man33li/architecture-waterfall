# Use Architecture Waterfall

[Overview](../README.md) · [Manual installation](manual-install.md) · [Agent and harness setup](agent-install.md)

Start `omp` or `pi` normally for everyday help. Editing a spreadsheet, troubleshooting the desktop or working on homework needs no project or Waterfall setup. For project delivery, select the workflow below, then ask for the outcome in ordinary language.

## First task

Try this in a project with a CLI that already exports JSON:

> Add CSV export to the packaged command. Keep the current JSON behavior, including when no format is specified. A field can contain commas, quotes or newlines. Show the output from the packaged CLI, not just a unit-test result. Don't release it.

A useful request names the **entry point**, what must **stay true**, how to **observe success**, and any **limits on action**. If the repository already specifies those details, let the agent find them.

| Phase | What you should see in this example |
| --- | --- |
| Plan | The agent finds the command and existing options. It asks about a public format choice only if the contract leaves it open. |
| Build | It connects the option to the exporter and packages the command. For large exports it considers streaming rows rather than retaining the entire file. |
| Verify | It runs the packaged CLI, reads CSV back with an independent parser, compares exact values and checks the old JSON path. A command that exits successfully but loses a quoted field fails. |

The final answer should tell you **what you can run**, where to find it, which checks passed and what remains unverified. If you asked for a performance improvement, look for comparable measurements of equivalent work, not just a faster-looking algorithm.

## Starting the workflow

Native OMP and Pi always show `/aw-enable` (ON or OFF for this session) and `/aw-trust` (the saved workspace choice) in the main terminal. `Not set` means no workspace choice; existing explicit grants still apply. An ordinary launch can show OFF alongside Trusted Development. Displaying status never enables the workflow or grants access.

Access changes in another window of the same host update the status line even when idle. `Unavailable` means the saved policy cannot be validated. `Checkout changed` means the directory identity no longer matches. Neither grants access. `/aw-widget off` works even if the tracking helper is unavailable.

| Installation | What to do |
| --- | --- |
| Native OMP or Pi | In the trusted checkout, run `/aw-enable` and choose **Waterfall + Trusted Development**, Read-only or Custom. `/aw-status` shows the current goal or Idle. |
| Portable OMP | Ask it to read `skill://architecture-waterfall` and apply it to your request. |
| Portable Pi | `/skill:architecture-waterfall` followed by the task |
| Codex | Mention `$architecture-waterfall` in your request. |
| Claude Code | `/architecture-waterfall` followed by the task |
| Prime Agent, OpenCode or another host | Explicitly select Architecture Waterfall for the project and load the skill using the [host setup guide](agent-install.md), or give it the path to `SKILL.md`. |

A portable skill gives instructions. It does not install slash commands for tracking, approve workers or collect results automatically. MCP adds inspection only.

**Returning to work:** A saved access choice applies to that checkout on that host. A fresh conversation there starts Waterfall but does not select another conversation's goal. Resuming a tracked conversation restores its goal. The host's own trust and tool restrictions still apply.

**One ordinary launch:** Use `AW_MODE=ordinary omp` or `AW_MODE=ordinary pi` even inside a selected project. This skips the workflow, not your other extensions or existing restrictions. Start a fresh chat to avoid bringing along earlier conversation history. The next normal launch uses the saved choice again. Don't export `AW_MODE` globally.

**Upgrading:** Existing explicit workspace choices remain in effect. Installation, a parent rule, an old registration or a worker grant alone no longer starts Waterfall. Use `/aw-enable` to select a project. For one project launch using only existing permissions, use `AW_MODE=project pi` or `AW_MODE=project omp` (OMP requires a registered checkout or eligible parent). Neither launch override grants access. An excluded or replaced OMP checkout needs operator reconciliation. Do not re-register it over an existing policy.

## Choose how much planning you need

### A small fix

> Correct the misspelled option in the CLI help. Don't rename the option. Check the actual help output.

Expect a direct change and a focused check. There is no requirement to open a tracked plan for routine work.

### An idea that needs decisions

> Plan only. I want a prayer alarm that supports reminders before or after each prayer. I haven't decided how a shared offset should interact with custom reminders. Show me alternatives and failure cases. Don't edit files yet.

A useful question is: **If I change the shared offset, should a custom Fajr reminder move too?** That changes what the app does. The agent should investigate platform facts itself and recommend a choice with a concrete tradeoff. Review the resulting brief, correct it or defer. A deferred choice does not authorize implementation. See [collaborative planning](../scripts/PLANNING.md).

### From an agreed plan to delivery

> Implement the agreed plan in this session. Keep custom reminders unchanged when the shared offset changes. Check the prior behavior after a failed save. Build the package, but do not install it on my device.

If a device is unavailable, packaging and permitted automated checks can still proceed. Notification behavior on a real device remains open. If a proposed design proves wrong, revisit that decision rather than repeating the whole interview.

## Follow progress and resume

Native OMP and Pi expose these commands:

| Command | Use it when… |
| --- | --- |
| `/aw-status` | You want the current goal, next action, workers, blockers and recorded checks. |
| `/aw-records` | You want to read the product requirements, technical plan and decisions derived from that goal. |
| `/aw-widget off` or `/aw-widget on` | Hide or restore project progress. The `/aw-enable` and `/aw-trust` status line stays visible. |
| `/aw-build` | You deliberately want a **new** delivery conversation from an agreed Build plan. Finish active worker assignments first. |

To **keep the same chat**, close the old process, return to the same project and profile, and use a normal resume command instead:

| Intent | OMP | Pi |
| --- | --- | --- |
| Continue the latest session | `omp --continue` | `pi --continue` |
| Select a saved conversation | `omp --resume` | `pi --resume` |
| Open a known session | `omp --resume ID` | `pi --session ID` |
| Start once without discovered extensions | `omp --no-extensions` | `pi --no-extensions` |

These assume you configured automatic loading. Don't combine an opt-out with an explicit extension path. OMP and Pi do not exchange chat transcripts. A new chat may list open goals from earlier sessions in the same checkout without selecting one. If `/aw-status` shows Idle, try:

> Show the open Waterfall goals in this checkout. Reopen only the one for CSV export. Recheck the current artifact and continue from the first unmet requirement. If none matches, tell me before starting a different goal.

## Read the evidence

- **Idle:** no selected run. Normal for a small fix or a chat that predates tracking.
- **Plan:** a choice, correction or design question is open.
- **Build:** work remains, or the candidate needs to be assembled or pinned again.
- **Verify:** check the integrated result. Missing access or a missing observation is not a pass.
- **Proven:** the recorded checks passed for the tracked candidate. Check that they cover the actual request. This label does **not** grant release authority or establish independent review.

If the implementation fails a check, the agent should fix it and recheck. If a changed input invalidates proof, expect Build again. For risky work, ask which non-author reviewed the candidate and which assertion would fail for a plausible bug.

## Use memory and Code Mode

> Remember that old clients depend on JSON being the default. Bind that decision to the CLI option definition and its compatibility test. Revisit it if the public contract changes.

The helper stores notes locally by canonical project directory, not in a shared transcript. Changed evidence files cause notes to be withheld. Keep secrets and personal information out of the unencrypted store.

> Show only the unresolved manual checks and workers whose inputs changed. Don't paste the full plan.

Native Pi Code Mode or OMP JS eval can filter one `aw_inspect` response. Without a code runtime, use the direct tool. No binding (`null`) is different from a checked empty list. Use direct host operations for approvals, assignments and acceptance checks. [Code examples and limits](../scripts/USAGE.md#code-mode-and-inspection)

## Native model routing

In active Waterfall projects, main plus eight workers are the available roles. Use the host's direct task tool with an explicit worker. Old profiles remain installed for sessions without Waterfall. A portable skill by itself cannot enforce these rules.

| Responsibility | OMP | Pi | Preferred model and effort |
| --- | --- | --- | --- |
| Main | Current session | Current session | Fable 5.2 High |
| Architecture | `aw-architect` | `astra` | Fable 5.2 High |
| Scout | `aw-scout` | `luna` | Haiku 5.5 Low |
| Research and independent cross-checks | `aw-researcher` | `terra` | Sonnet 5.6 Medium; prefix the task with `[hard]` for Opus 5.6 High |
| Implementation | `aw-builder` | `workflow-builder` | Sonnet 5.6 Medium |
| Difficult implementation | `aw-complex-builder` | `workflow-complex-builder` | Opus 5.6 High |
| Independent review | `aw-reviewer` | `sol` | Opus 5.6 High; prefer Fable after an Opus implementation |
| Application testing | `aw-tester` | `workflow-tester` | Opus 5.6 Medium |
| Architectural challenge | `aw-critic` | `workflow-critic` | Opus 5.6 XHigh, subject to host limits |

These are starting assignments. **The host owns the model and effort**; the extension does not switch main or force a provider at startup.

**OMP:** open `/models` → **Roles**. Main is `default`; each worker uses the matching role with underscores, e.g. `aw_scout` or `aw_complex_builder`. Select a row to change its model, or press `t` to change thinking. While on a preset, edits are session-local until you save them (`s` in Roles or `/modelpreset save my-waterfall`). Use `/modelpreset switch my-waterfall` to select the saved version. Saved sessions can retain their own preset or explicit main model. `task.agentModelOverrides` keyed by the hyphenated agent name takes precedence over its ordinary role alias. Keep the eight `aw_` roles in any preset used for Waterfall work, or provide them in base `modelRoles`. `/modelpreset clear` returns to the underlying configuration. `--no-extensions` turns off Waterfall enforcement, not the host's preset.

**Pi:** use `/model` for main, and the installed `pi-subagents` profiles or `subagents.agentOverrides` in Pi settings for workers. Provider-specific `agentOverridesByProvider` can take precedence. For example, `{"subagents":{"agentOverrides":{"terra":{"model":"provider/model-id","thinking":"high"}}}}` changes research without changing write permissions. Replace the example selector and merge into existing settings. Restart to load changed profiles.

Only the complex builder and critic profiles ship with this repository, already set to Claude Opus 5.6. The other names, such as `terra`, are your existing profiles. To run them on Claude, merge:

```json
{"subagents":{"agentOverrides":{
  "astra":{"model":"anthropic/claude-fable-5-2","thinking":"high"},
  "luna":{"model":"anthropic/claude-haiku-5-5","thinking":"low"},
  "terra":{"model":"anthropic/claude-sonnet-5-6","thinking":"medium"},
  "sol":{"model":"anthropic/claude-opus-5-6","thinking":"high"},
  "workflow-builder":{"model":"anthropic/claude-sonnet-5-6","thinking":"medium"},
  "workflow-tester":{"model":"anthropic/claude-opus-5-6","thinking":"medium"}
}}}
```

**Dynamic assignments:** `[hard]` on a research task borrows the complex builder role's native selector, never its tools. A review uses the configured reviewer unless unavailable or among the recorded authors, then tries the architect and researcher settings. OMP borrows `aw_complex_builder`, `aw_architect` and `aw_researcher` from Roles, not per-agent exceptions for another worker. Change a role, not `task.agentModelOverrides`, to affect both ordinary and borrowed assignments. Pi uses effective native profile settings. For earlier work or external edits, prefix the review with `[author:MODEL_ID]` using the model ID without its provider, or a family name such as `opus`. A different model is preferred, but a fresh non-author is always required. Host budgets, availability, project settings and retry policies still apply.

## Adaptive swarms

With the native swarm release active, try:

> Split the importer and the CLI into separate branches. Keep at most four workers active across both. Have an independent lead plan recovery checks. Review the integrated result before signing off.

Main picks a size by complexity and the number of independent outcomes. It can lower the limit for a smaller budget. These are admission ceilings, not targets or measured throughput.

| Scope | OMP | Pi |
| --- | ---: | ---: |
| Trivial, inline | 0 | 0 |
| Small feature | 3 | 3 |
| Medium feature | 6 | 6 |
| Large subsystem | 12 | 12 |
| Application | 20 | 20 |
| Read-only investigation | 32 | 20 |

`/aw-status` shows active slots and returns awaiting review. Main uses `aw_swarm` to start one queue per native session, inspect readiness, accept or reject individual returns, and close when idle. Direct work without a queue uses a six-slot ceiling. Stricter native settings still apply. Other sessions and hosts have separate budgets.

A subsystem architect or verification lead can propose one level of leaves. Main reviews the split and launches the exact ready tasks through OMP `task` or individual Pi `subagent` calls. No recursive tool access. All branches, including their leads, share the limit and a maximum of 64 planned jobs. A dependency on a lead waits for its leaves too. Read-only investigations omit leads and writers. An approved split does not grant a builder lane, test driver or release permission.

A failed or rejected assignment leaves its dependents waiting. Continue unrelated work. Close an idle queue and replan rather than repeating a denial. Closing is not cancellation: use native job controls and wait for termination. Unknown retirement holds the affected slot; check Agent Hub or Pi Fleet and reconcile worker ownership before reassigning. A scheduling decision never proves a product criterion.

## Shared worker memory and engineering

Ask for the result, not a worker roster. For example: “Trace how the import handles a missing price, fix it, then have a non-author verify the original failure and the corrected output.” Main can assign a scout to locate the caller, a builder to fix it privately, and a reviewer to check the integrated result. No worker can start another pool.

The native `aw_work` tool gives builders ranged reads, literal search and unique targeted edits within their private assignments. With [operator-approved engineering access](../scripts/FACTORY.md#engineering-access), workers can also use a session board, language services, named checks and selected documentation. `scope` lists the effective files and tools. `share` records a typed location such as a dependency or failure. `memory` retrieves current findings; matching locations also appear automatically in worker context. Only main can add a short vetted explanation. A finding outlives the publishing worker, not its source version. It is never approval or proof. Use `aw_remember` for enduring project decisions.

Reviewers can inspect eligible source and tests in nested checkouts and nonstandard folders under the selected root. No extra `/aw-trust` step. For a large tree use `aw_work` with `{"op":"scope","path":"work/my-app/"}` or read an exact path. Discovery does not add builder writes, executable inputs or commands. Hidden, generated, linked and credential-like inputs remain excluded; narrower grants still apply.

Use an exact path or subtree for targeted reads and searches even under explicit policies. Language queries need the complete authorized source snapshot: above 256 files, narrow the project scope while retaining dependencies. A change in access requires a fresh reviewer assignment. If the checkout is replaced while Pi is open, restart in the intended checkout before using project tools again.

`heavy:true` jobs share a smaller CPU and free-memory allowance inside the normal swarm ceiling. Light jobs can continue while a compiler slot is occupied. Job `elapsedMs` includes scheduling and delivery, not just model time. Engineering results include workspace size, setup and elapsed time. A timed-out check or missing runtime is not success. Continue other authorized work; don't grant new permissions to fix a failed check.

## Prepare a development environment

In Trusted Development, main should set up declared dependencies, local tools and authorized caches as part of delivery, without asking you to administer workers. Existing host permissions still apply. Missing automatic recipes are not a ban on main's authorized shell. For example, ask: “Use the Gradle wrapper, prepare the declared Android dependencies locally and run the debug build. Don't change system defaults or sign a release.”

Both native hosts expose [main-only preparation and offline reuse](../scripts/FACTORY.md#preparing-dependencies-and-local-tools) through `aw_work scope`. Worker checks stay offline. System installation, license acceptance, signing, publication and unapproved network access are separate decisions.

## Control delegated work

Confirm the project path and access together in **`/aw-enable`**. Cancel keeps current access. No second command is required. `/aw-trust status` shows the decision; use `/aw-trust` to change it or revoke workspace access. A replacement checkout does not inherit development authority. Registration, opening a folder, planning and ordinary agreement grant nothing.

- **Read-only:** explore, share findings and plan. No builders or execution.
- **Trusted Development:** recommended for a project whose code you trust. Main chooses the workers, reserves inputs, reviews private proposals, integrates them and arranges independent checks. The workbench discovers eligible source, tools and offline recipes, including project scripts. No per-worker permissions or manifests.
- **Custom:** allow private proposals without execution or allow isolated checks without builders. Neither allows native checkout edits through managed calls.

Revocation disables workspace access, including earlier grants while revoked. It does not erase prior policies or undo completed work. Existing narrower grants, explicit denials and pauses take precedence. The controls below are for existing operator policies, not setup steps. If optional delegation is unavailable, continue other authorized work.

Only the scoped engineering runner is sandboxed. This decision does not grant or contain an operator's separate host access, an external shell or other extensions. Never use it to authorize credentials, paid services, deployment, publication, production access, destructive actions or system changes. A real device or privileged application driver still needs its own authority.

| Action | OMP | Pi with the native worker policy |
| --- | --- | --- |
| Inspect worker controls | `/aw-builders` and `Alt+A` | `/workflow-status` and `/builder-policy` |
| Pause new builder launches | `/aw-builders off` | `/builders off` |
| Resume eligible launches | `/aw-builders on` | `/builders on` |
| Revoke the standing builder grant | `/aw-builders revoke` | `/builder-policy revoke` |

Pausing persists for this project on that host across restarts and does not terminate running workers. Enabling launches does not create a grant. OMP can authorize creation without editing existing files. Pi requires creation inside writable paths. Application drivers and permission to publish are separate. See [tracking and permissions](../scripts/FACTORY.md) before granting either edits or test execution.
