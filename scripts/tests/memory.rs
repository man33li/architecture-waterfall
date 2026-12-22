use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use tempfile::tempdir;

fn project(home: &Path, name: &str) -> PathBuf {
    let root = home.join(name);
    fs::create_dir(&root).unwrap();
    fs::write(root.join("lib.rs"), "initial").unwrap();
    root
}

fn aw(root: &Path, args: &[&str]) -> Command {
    let home = root.parent().unwrap();
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_aw"));
    cmd.current_dir(home)
        .env("HOME", home)
        .env("XDG_STATE_HOME", home.join("state"))
        .arg("--root")
        .arg(root)
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    cmd
}

fn success(output: Output) -> Vec<u8> {
    assert!(output.status.success(), "{output:?}");
    output.stdout
}

fn run(root: &Path, args: &[&str]) {
    success(aw(root, args).output().unwrap());
}

fn reject(root: &Path, args: &[&str]) {
    let output = aw(root, args).output().unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        output.status.code().is_some_and(|c| c != 0) && !stderr.contains("panicked"),
        "{args:?}: {output:?}"
    );
}

fn remember(root: &Path, key: &str, fact: &str) {
    run(
        root,
        &["remember", key, fact, "latency", "upgrade", "lib.rs"],
    );
}

fn context(root: &Path, query: Option<&str>) -> Value {
    let bytes = success(aw(root, &["context"]).args(query).output().unwrap());
    assert!(bytes.len() <= 8192, "context emitted {} bytes", bytes.len());
    let result: Value = serde_json::from_slice(&bytes).unwrap();
    assert!(result["notes"].is_array() && result["stale"].is_array());
    result
}

#[test]
fn resumed_context_prioritizes_matches_without_reviving_obsolete_inputs() {
    let temp = tempdir().unwrap();
    let root = project(temp.path(), "repo");
    fs::write(root.join("older.rs"), "before").unwrap();
    run(
        &root,
        &["remember", "older", "driver", "why", "when", "older.rs"],
    );
    for n in 0..9 {
        remember(&root, &format!("later{n}"), "current work");
    }
    remember(&root, "both", "driver");
    let recall = || -> Value {
        serde_json::from_slice(&success(
            aw(&root, &["context", "--with-recent", "driver"])
                .output()
                .unwrap(),
        ))
        .unwrap()
    };
    let result = recall();
    assert_eq!(result["notes"][0]["key"], "both");
    assert_eq!(result["notes"][1]["key"], "older");
    assert_eq!(result["notes"][2]["key"], "later8");
    assert_eq!(
        result["notes"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|n| n["key"] == "both")
            .count(),
        1
    );
    fs::write(root.join("older.rs"), "after").unwrap();
    let changed = recall();
    assert_eq!(changed["stale"], json!(["older"]));
    assert!(
        !changed["notes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["key"] == "older")
    );
}

#[test]
fn recall_reindexes_replacements_and_forgets_only_the_exact_key() {
    let home = tempdir().unwrap();
    let root = project(home.path(), "repo");
    let empty = context(&root, None);
    assert_eq!(empty["notes"], json!([]));
    assert_eq!(empty["stale"], json!([]));

    remember(&root, "cache", "legacy reads");
    remember(&root, "caches", "remote reads");
    let recent = context(&root, None);
    assert_eq!(recent["notes"][0]["key"], "caches");
    assert_eq!(recent["notes"][1]["key"], "cache");
    let hits = context(&root, Some("READS LegAcY"));
    let notes = hits["notes"].as_array().unwrap();
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0]["key"], "cache");
    assert_eq!(notes[0]["fact"], "legacy reads");
    assert_eq!(notes[0]["why"], "latency");
    assert_eq!(notes[0]["revisit"], "upgrade");
    assert_eq!(notes[0]["files"], json!(["lib.rs"]));
    assert_eq!(context(&root, Some("legacy OR remote"))["notes"], json!([]));

    remember(&root, "cache", "local writes");
    assert_eq!(context(&root, Some("legacy"))["notes"], json!([]));
    assert_eq!(context(&root, Some("writes"))["notes"][0]["key"], "cache");
    run(&root, &["forget", "cache"]);
    assert_eq!(context(&root, Some("writes"))["notes"], json!([]));
    let remaining = context(&root, None);
    assert_eq!(remaining["notes"].as_array().unwrap().len(), 1);
    assert_eq!(remaining["notes"][0]["key"], "caches");
}

#[test]
fn any_changed_or_missing_source_excludes_the_note() {
    let home = tempdir().unwrap();
    let root = project(home.path(), "repo");
    let path = root.join("extra.rs");
    fs::write(&path, "before").unwrap();
    let mtime = path.metadata().unwrap().modified().unwrap();
    let args = [
        "remember", "api", "stable", "users", "release", "lib.rs", "extra.rs",
    ];
    run(&root, &args);
    assert_eq!(context(&root, None)["notes"][0]["key"], "api");

    fs::write(&path, "edited").unwrap();
    fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(mtime)
        .unwrap();
    let changed = context(&root, Some("stable"));
    assert_eq!(changed["notes"], json!([]));
    assert_eq!(changed["stale"], json!(["api"]));

    run(&root, &args);
    assert_eq!(context(&root, None)["stale"], json!([]));
    fs::remove_file(path).unwrap();
    let missing = context(&root, None);
    assert_eq!(missing["notes"], json!([]));
    assert_eq!(missing["stale"], json!(["api"]));
}

#[test]
fn concurrent_writers_do_not_lose_notes_or_cross_projects() {
    let home = tempdir().unwrap();
    let root = project(home.path(), "repo");
    let other = project(home.path(), "other");
    let writers = ["one", "two", "three"].map(|key| {
        aw(&root, &["remember", key, key, "cost", "release", "lib.rs"])
            .spawn()
            .unwrap()
    });
    for writer in writers {
        success(writer.wait_with_output().unwrap());
    }
    assert_eq!(context(&other, None)["notes"], json!([]));
    remember(&other, "one", "unrelated");
    for key in ["one", "two", "three"] {
        assert_eq!(context(&root, Some(key))["notes"][0]["fact"], key);
    }
}

#[test]
fn bad_input_and_unsafe_evidence_cannot_replace_a_valid_note() {
    let home = tempdir().unwrap();
    let root = project(home.path(), "repo");
    fs::write(home.path().join("outside"), "private").unwrap();
    fs::create_dir(root.join("dir")).unwrap();
    remember(&root, "api", "original");
    reject(&root, &["context", "two", "queries"]);
    reject(&root, &["forget"]);
    let mut args = vec!["remember", "api", "replacement", "cost", "release"];
    reject(&root, &args);
    for file in ["../outside", "dir", "missing"] {
        args.push(file);
        reject(&root, &args);
        args.pop();
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("lib.rs", root.join("alias")).unwrap();
        args.push("alias");
        reject(&root, &args);
        args.pop();
    }
    let files: [String; 9] = std::array::from_fn(|i| format!("file{i}.rs"));
    for file in &files {
        fs::write(root.join(file), "source").unwrap();
        args.push(file);
    }
    reject(&root, &args);
    assert_eq!(context(&root, None)["notes"][0]["fact"], "original");
    args.pop();
    run(&root, &args);
    fs::remove_file(root.join("lib.rs")).unwrap();
    let updated = context(&root, None);
    assert_eq!(updated["notes"][0]["files"].as_array().unwrap().len(), 8);
}

#[test]
fn output_budget_counts_json_escaping_and_keeps_complete_notes() {
    let home = tempdir().unwrap();
    let root = project(home.path(), "repo");
    let text = format!("escaped {}", "\"".repeat(170));
    for i in 0..10 {
        let key = format!("note{i}");
        run(&root, &["remember", &key, &text, &text, &text, "lib.rs"]);
    }
    let recent = context(&root, None);
    assert_eq!(recent["notes"][0]["key"], "note9");
    assert_eq!(recent["truncated"], true);
    for note in recent["notes"].as_array().unwrap() {
        assert_eq!(note["fact"], text);
        assert_eq!(note["why"], text);
        assert_eq!(note["revisit"], text);
    }
}

#[test]
fn bounded_reads_distinguish_skipped_evidence_from_stale_evidence() {
    let home = tempdir().unwrap();
    let root = project(home.path(), "repo");
    for i in 0..5 {
        let key = format!("source{i}");
        let file = fs::File::create(root.join(&key)).unwrap();
        file.set_len(2 * 1024 * 1024).unwrap();
        run(&root, &["remember", &key, "fact", "why", "when", &key]);
    }
    let recent = context(&root, None);
    assert_eq!(recent["notes"].as_array().unwrap().len(), 4);
    assert_eq!(recent["stale"], json!([]));
    assert_eq!(recent["truncated"], true);
    assert_eq!(
        context(&root, Some("source0"))["notes"][0]["key"],
        "source0"
    );
}
