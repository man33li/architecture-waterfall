//! End-to-end, warm filesystem cache, fresh process per sample. No live project state.
use rusqlite::Connection;
use serde_json::Value;
use std::fs;
use std::process::Command;
use std::time::Instant;

fn sample(command: &mut Command, label: &str, expected_key: &str, count: usize) {
    let mut micros = Vec::with_capacity(51);
    for i in 0..52 {
        let start = Instant::now();
        let result = command.output().unwrap();
        let elapsed = start.elapsed().as_micros();
        assert!(result.status.success(), "{result:?}");
        let context: Value = serde_json::from_slice(&result.stdout).unwrap();
        assert_eq!(context["notes"][0]["key"], expected_key);
        assert_eq!(context["notes"].as_array().unwrap().len(), count);
        if i != 0 {
            micros.push(elapsed);
        }
    }
    micros.sort_unstable();
    println!(
        "{label} (51 launches): median={} us p95={} us",
        micros[25], micros[48]
    );
}

fn main() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("project");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("driver.rs"), vec![b'x'; 4096]).unwrap();
    let cli = || {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_aw"));
        cmd.current_dir(&root).env("XDG_STATE_HOME", tmp.path());
        cmd
    };
    let seed = cli()
        .args([
            "remember",
            "present",
            "wait for the completion fence",
            "do not release early",
            "driver update",
            "driver.rs",
        ])
        .output()
        .unwrap();
    assert!(seed.status.success(), "{seed:?}");
    let mut query = cli();
    query.args(["context", "completion fence"]);
    sample(&mut query, "1 note / selective", "present", 1);

    // Bulk setup uses the real index triggers and the seed's file digest; exclude it from timing.
    let path = fs::read_dir(tmp.path().join("architecture-waterfall"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let db = Connection::open(path).unwrap();
    db.execute_batch(
        "WITH RECURSIVE series(n) AS (VALUES(2) UNION ALL SELECT n+1 FROM series WHERE n<10000)
        INSERT INTO notes(key,fact,why,revisit,files,digest)
        SELECT 'note'||n, 'avoid duplicate requests', why, revisit, files, digest
        FROM notes CROSS JOIN series WHERE id=1;",
    )
    .unwrap();
    drop(db);
    sample(&mut query, "10000 notes / selective", "present", 1);
    sample(cli().arg("context"), "10000 notes / recent", "note10000", 8);
    sample(
        cli().args(["context", "requests"]),
        "10000 notes / broad",
        "note10000",
        8,
    );
}
