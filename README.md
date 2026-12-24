# Architecture Waterfall

**Plan → Build → Verify** for coding agents. Describe what you want to do with the finished software. One agent owns the outcome, brings you decisions that change the product, and checks the result through the command, screen or API you actually use.

| Start here | What you'll get |
| --- | --- |
| [Install manually](docs/manual-install.md) | Copy the portable skill, verify discovery, and optionally build the Rust helper. |
| [Install with a coding agent or configure a harness](docs/agent-install.md) | A copyable setup prompt, native OMP and Pi instructions, and options for other hosts. |
| [Use Architecture Waterfall](docs/usage.md) | A first task, planning examples, session recovery, permissions, and how to read verification results. |

## Try it

For a portable skill in OMP, Pi or Codex, review the checkout and run:

```sh
git clone https://github.com/man33li/architecture-waterfall.git
cd architecture-waterfall
sh install.sh "$HOME/.agents/skills"
```

This copies files, not an auto-start extension. If you already use native Waterfall, skip this step. For native project selection, see [OMP](docs/agent-install.md#omp) or [Pi](docs/agent-install.md#pi).

From your project, ask:

> Use Architecture Waterfall to add CSV export to the shipped CLI. Preserve JSON output. Run the packaged command on records containing commas and quotes, then read the CSV back and compare the fields. Don't publish it.

A passing serializer test doesn't finish that request. The agent still needs to connect the option to the CLI, package it, check the exported data and confirm that JSON still works.

## What's new

- **Project dependency setup.** Main prepares declared packages and local JDK/Android toolchains within existing host permissions. Isolated checks reuse project-scoped resources offline, including Gradle wrappers without a system Gradle install. [Setup and limits](scripts/FACTORY.md#preparing-dependencies-and-local-tools)

- **Ordinary by default.** Start `omp` or `pi` normally for documents, schoolwork or desktop help. No Waterfall setup. Inside an enabled project use `AW_MODE=ordinary omp` or `AW_MODE=ordinary pi` for a one-off session with your other extensions.
- **One project decision.** In the checkout run `/aw-enable` and choose **Waterfall + Trusted Development**, Read-only or Custom. The same host remembers the choice for that checkout; no second trust command. [Startup, upgrade and revocation](docs/usage.md#starting-the-workflow)
- **Code Mode on Pi and OMP.** One `aw_inspect` request can combine source-checked notes, worker changes, remaining checks and open plans. Filter results before sending them to the model. Keep decisions and verification in direct host calls.
- **[Adaptive swarms](docs/usage.md#adaptive-swarms).** Main shares one session budget across subsystem and verification branches. Leads propose scoped work; only main dispatches it. Small fixes stay inline.
- **Portable inspection.** A project-bound MCP server exposes the same views to other clients. An optional QuickJS sandbox supports clients without programmatic tool calls. Harness² can export a candidate without connecting to your project state.
- **Efficiency from the start.** Choose algorithms and memory use that fit the workload, get the full path correct, then optimize further where measurements justify it. Routine work needs no benchmark.

## Choose an integration

| Host | Available integration | What was exercised |
| --- | --- | --- |
| [OMP](docs/agent-install.md#omp) | First-tier native extension | OMP 19.8.11: startup, resume, opt-out, JS eval, workers and terminal controls |
| [Pi](docs/agent-install.md#pi) | First-tier native overlay **for a compatible existing runtime**; portable skill for stock Pi | Pi 1.11.0: upgrade, native Code Mode, restart, planning and isolated workers |
| [Prime Agent](docs/agent-install.md#prime-agent) | Portable skill and MCP from Python | 0.10.5 CLI registration and kernel MCP client |
| [Claude Code, Codex and OpenCode](docs/agent-install.md#other-mcp-clients) | Portable guidance and optional MCP | Configuration generation and parsing, not live end-to-end sessions |
| [Harness²](docs/agent-install.md#harness-squared) | Export for OpenCode and Codex executors | Upstream candidate validation and materialization, not benchmark scores |

Native trials use real harnesses and disposable projects with a scripted local model provider. They test integration behavior, not whether a model will always make the right decision.

## How delivery works

1. **Plan.** Clarify choices that affect the product. For a reversible detail, state a reasonable assumption and proceed. A clear small fix needs no interview.
2. **Build.** Connect the user action to the result. Delegate independent work only where useful and authorized. Integrate proposals before judging the product.
3. **Verify.** Check behavior, failure and recovery on the integrated result. Fix a defect in Build; revisit a disproved assumption in Plan. Missing access holds only the claim that needs it.

**Proven means the recorded checks passed.** It does not imply independent review, live-device testing or permission to release. Changing an artifact or tracked input can invalidate earlier checks.

## Reference

[Portable skill](SKILL.md) · [Planning with the developer](scripts/PLANNING.md) · [Roles and reasoning effort](SKILL.md#default-roles-and-reasoning-effort) · [Project memory and Code Mode](scripts/USAGE.md) · [Tracking, worker grants and verification](scripts/FACTORY.md)
