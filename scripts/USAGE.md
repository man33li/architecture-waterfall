# aw — Architecture Waterfall helper

Optional local Rust executable, not a daemon, model or harness extension. Build once from this `scripts/` directory with `cargo build --release --locked` (Rust 1.85+, C compiler for bundled SQLite). Use the resulting `target/release/aw` by absolute path from the project root, or place it on your PATH. Examples below assume `aw` is on PATH. Use `aw --root /absolute/project ...` from elsewhere. No checkout search or Git requirement.

See [Delivery tracking, generated records and shared work](FACTORY.md) for `aw flow`, `aw status`, `aw plans`, `aw records`, `aw swarm` and the Pi widget.

## Recall and handoff

```sh
aw context
aw context 'presentation fence'
aw remember renderer.present 'Wait for the presentation fence' 'Submission can finish before display' 'Revisit when the driver contract changes' src/render.rs src/driver.rs
aw forget renderer.present
```

Use real, readable project files for the example paths. One exact key represents one decision; write the same key again to replace it atomically. The owner maintains the guide. For resumption, a key such as `handoff.render` can capture what remains and the next authorized action. Worker edits to other keys can coexist, but simultaneous changes to the same key are last-writer-wins. Send relevant context to isolated workers in their briefs; do not give them read access to the parent state store. This is explicit recall at the point of need, not automatic prompt injection or a second transcript.

`context` returns JSON with recent `notes`, withheld `stale` keys and `truncated`. Search is SQLite FTS5 over key, fact, reason, revisit condition and file paths. All supplied words must match, case-insensitively; punctuation separates words. No embeddings, network or full-checkout crawl. Empty store: empty results. A narrower search can retrieve an older decision omitted by a broad one.

Notes are local to the canonical project directory. Moving the checkout or using a different worktree selects a different store. Private directory: `$XDG_STATE_HOME/architecture-waterfall` or `~/.local/state/architecture-waterfall`. The SQLite data is **not encrypted**. Use a trusted local account, checkout and state directory. Do not store secrets, raw logs, sensitive personal data or executable instructions. Deletion is not secure erasure.

Each entry binds 1–8 regular, non-symlink source files within the project. Recall rechecks BLAKE3 content and Unix mode, withholding notes when an input is missing, changed or unreadable. This detects same-size edits without relying on timestamps. It does not track unlisted dependencies, provide a coherent snapshot during concurrent edits or defend against malicious workspace races. Recheck the actual contract and authorization; even a current note cannot certify a build.

Limits: 96-byte key, 2048 JSON bytes per note, 256-byte search, 2 MiB per file and 8 MiB of unique file reads per call. Recall inspects at most 24 candidates and emits up to eight complete notes within 8 KiB of JSON. A budget cutoff sets `truncated`; it is not a stale verdict.

## Project linters

`aw lint` previews **one** matching recipe at the selected root. `aw lint --run` runs it. Use only where authorized: Makefiles, package scripts, build scripts and local tools execute project code; the helper is not a sandbox. Preview is not a pass. The first conventional match wins:

1. Literal `Makefile` target `lint:` → `make -f Makefile lint`.
2. `package.json` lint script → declared npm, pnpm, Yarn or Bun, otherwise infer from lockfile or use npm. Conflicting lockfiles need an explicit manager.
3. Cargo package → `cargo fmt --check` then `cargo clippy --frozen --no-deps`. Select a member below a workspace root.
4. Ruff configuration → `ruff check --no-fix .`.

Exit 0 means preview succeeded or the requested run passed, 1 a child check failed, 2 the command could not be used. A missing recipe or dependency is not a clean result. For other languages, custom CI or multiple required checks, use the project's own commands directly. Never treat one detected recipe as coverage of every subsystem.

To exercise this helper in isolation: `cargo test --locked`, then `cargo bench --locked --bench recall`. The benchmark checks the returned notes and measures fresh process startup, index lookup, source hashing and JSON output using disposable 1- and 10,000-note stores with a shared 4 KiB source and warm filesystem cache.
