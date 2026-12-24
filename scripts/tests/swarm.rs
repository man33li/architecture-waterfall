use serde_json::{Value, json};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use tempfile::tempdir;

fn project(home: &Path, name: &str) -> PathBuf {
    let root = home.join(name);
    fs::create_dir(&root).unwrap();
    fs::write(root.join("api"), "private source bytes").unwrap();
    fs::write(root.join("model"), "old").unwrap();
    root
}

fn start(root: &Path, command: &str) -> Child {
    let home = root.parent().unwrap();
    Command::new(env!("CARGO_BIN_EXE_aw"))
        .current_dir(home)
        .env("HOME", home)
        .env("XDG_STATE_HOME", home.join("state"))
        .arg("--root")
        .arg(root)
        .arg(command)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap()
}

// Start every process before allowing any of them to consume a complete request.
fn concurrent(root: &Path, requests: &[Value]) -> Vec<Output> {
    let mut children: Vec<_> = requests.iter().map(|_| start(root, "swarm")).collect();
    for (child, request) in children.iter_mut().zip(requests) {
        child
            .stdin
            .as_mut()
            .unwrap()
            .write_all(request.to_string().as_bytes())
            .unwrap();
    }
    for child in &mut children {
        drop(child.stdin.take());
    }
    children
        .into_iter()
        .map(|c| c.wait_with_output().unwrap())
        .collect()
}

fn success(output: Output) -> Value {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(output.stderr.is_empty());
    serde_json::from_slice(&output.stdout).unwrap()
}

fn call(root: &Path, input: Value) -> Value {
    success(concurrent(root, &[input]).pop().unwrap())
}

fn reject(root: &Path, input: Value) {
    let out = concurrent(root, std::slice::from_ref(&input))
        .pop()
        .unwrap();
    assert_eq!(
        out.status.code(),
        Some(2),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(out.stdout.is_empty());
    if let Some(token) = input["token"].as_str() {
        assert!(!String::from_utf8_lossy(&out.stderr).contains(token));
    }
}

#[cfg(unix)]
#[test]
fn cross_role_board_filters_unassigned_stale_and_other_session_evidence() {
    use std::os::unix::fs::MetadataExt;
    let home = tempdir().unwrap();
    let root = project(home.path(), "repo");
    let version = |name: &str| {
        let s = fs::metadata(root.join(name)).unwrap();
        format!("{}:{}:{}:{}", s.dev(), s.ino(), s.ctime(), s.ctime_nsec())
    };
    let mut post = json!({"op":"find","run":"s","role":"scout","path":"api",
        "line":1,"kind":"caller","note":"private transcript","version":version("api")});
    reject(&root, post.clone());
    post["note"] = json!("");
    call(&root, post.clone());
    call(&root, post.clone());
    let board = |run: &str, path: &str| {
        call(&root, json!({"op":"board","run":run,"files":[path]}))["findings"].clone()
    };
    assert_eq!(board("other", "api"), json!([]));
    assert_eq!(board("s", "model"), json!([]));
    assert_eq!(
        board("s", "api"),
        json!([{"role":"scout","path":"api","line":1,"kind":"caller","note":"","version":version("api")}])
    );
    fs::write(root.join("api"), "different").unwrap();
    reject(&root, post);
    assert_eq!(board("s", "api"), json!([]));
}

fn acquire(run: &str, worker: &str, read: &[&str], write: &[&str]) -> Value {
    json!({"op":"acquire", "run":run, "worker":worker, "read":read, "write":write})
}

fn authorized(grant: &Value, op: &str, run: &str, worker: &str) -> Value {
    json!({"op":op, "run":run, "worker":worker, "token":grant["token"]})
}

fn publish(grant: &Value, path: &str, text: &str) -> Value {
    let mut request = authorized(grant, "publish", "r", "writer");
    request["path"] = json!(path);
    request["text"] = json!(text);
    request
}

fn status(root: &Path, run: &str) -> Value {
    call(root, json!({"op":"status","run":run}))["workers"].take()
}

#[test]
fn inspection_can_neither_mutate_claims_nor_disclose_reservations() {
    let home = tempdir().unwrap();
    let root = project(home.path(), "app");
    let inspect = |request: Value| {
        let mut child = start(&root, "inspect");
        serde_json::to_writer(child.stdin.take().unwrap(), &request).unwrap();
        child.wait_with_output().unwrap()
    };
    let owner = call(&root, acquire("one", "builder", &["api"], &["model"]));
    call(&root, acquire("two", "reviewer", &["api"], &[]));
    fs::write(root.join("api"), "new source").unwrap();
    for request in [
        json!({"include":[]}),
        json!({"include":["workers","workers"]}),
        json!({"include":["plans"],"query":"rate"}),
        json!({"include":["workers"],"op":"release","session":"one","token":owner["token"]}),
        json!({"include":["verification"],"op":"check","run":"one","passed":true}),
    ] {
        let out = inspect(request);
        assert_eq!(out.status.code(), Some(2));
        assert!(out.stdout.is_empty());
        assert!(!String::from_utf8_lossy(&out.stderr).contains(owner["token"].as_str().unwrap()));
    }
    let view = success(inspect(
        json!({"include":["workers","verification"],"session":"one"}),
    ));
    assert_eq!(
        view,
        json!({"verification":null,"workers":[{"worker":"builder",
        "read":["api"],"write":["model"],"uses":[],"defines":[],"drift":["api"]}]})
    );
    assert_eq!(status(&root, "one")[0]["reservation"], owner["reservation"]);
    assert_eq!(
        success(inspect(json!({"include":["workers"]}))),
        json!({"workers":null})
    );
}

#[test]
fn separate_processes_share_reads_but_only_one_project_writer_can_win() {
    let home = tempdir().unwrap();
    let root = project(home.path(), "first");
    let other = project(home.path(), "second");
    let requests: Vec<_> = (0..6)
        .map(|n| {
            acquire(
                &format!("run-{n}"),
                "worker",
                &["api"],
                &[&format!("a{n}"), "new/file"],
            )
        })
        .collect();
    let outputs = concurrent(&root, &requests);
    let winners: Vec<_> = outputs
        .iter()
        .enumerate()
        .filter(|(_, out)| out.status.success())
        .collect();
    assert_eq!(winners.len(), 1);
    let winner = winners[0].0;
    for (i, out) in outputs.iter().enumerate() {
        if i != winner {
            assert!(String::from_utf8_lossy(&out.stderr).contains("conflict"));
            assert_eq!(status(&root, &format!("run-{i}")), json!([]));
        }
    }
    call(&other, requests[winner].clone());
    reject(
        &root,
        json!({"op":"probe", "run":"main", "read":[], "write":["new/file"]}),
    );
    reject(&root, acquire("other", "lane", &[], &["api"]));
    let disjoint: Vec<_> = (0..6)
        .filter(|n| *n != winner)
        .map(|n| {
            acquire(
                "next",
                &format!("w-{n}"),
                &["api"],
                &[&format!("a{n}"), &format!("new/part{n}")],
            )
        })
        .collect();
    for out in concurrent(&root, &disjoint) {
        success(out);
    }
    assert_eq!(
        status(&root, "next").as_array().unwrap().len(),
        disjoint.len()
    );
    reject(&root, acquire("next", "other", &["model"], &["new"]));
    reject(&root, acquire("other", "lane", &[], &["new/file/subfile"]));
}

#[test]
fn contract_conflicts_are_atomic_even_for_disjoint_files() {
    let home = tempdir().unwrap();
    let root = project(home.path(), "repo");
    let mut first = acquire("a", "w", &[], &["a"]);
    first["defines"] = json!(["billing.refund"]);
    let mut second = acquire("b", "w", &[], &["b"]);
    second["defines"] = first["defines"].clone();
    let outputs = concurrent(&root, &[first, second]);
    assert_eq!(outputs.iter().filter(|out| out.status.success()).count(), 1);
    let (winner, loser) = if outputs[0].status.success() {
        ("a", "b")
    } else {
        ("b", "a")
    };
    let grant: Value = serde_json::from_slice(&outputs[usize::from(winner == "b")].stdout).unwrap();
    let mut use_api = acquire(loser, "w", &[], &[loser]);
    use_api["uses"] = json!(["billing.refund"]);
    reject(&root, use_api.clone());
    let mut probe =
        json!({"op":"probe", "run":"main", "read":[], "write":[loser], "uses":["billing.refund"]});
    reject(&root, probe.clone());
    probe["uses"] = json!(["billing.review"]);
    call(&root, probe);
    call(&root, authorized(&grant, "release", winner, "w"));
    call(&root, use_api);
    call(
        &root,
        json!({"op":"acquire", "run":"rx", "worker":"two", "read":["api"], "write":[], "uses":["billing.refund"]}),
    );
    reject(
        &root,
        json!({"op":"probe", "run":"a", "read":[], "write":[], "defines":["billing.refund"]}),
    );
    reject(
        &root,
        json!({"op":"acquire", "run":"rx", "worker":"three", "read":[], "write":["x"], "defines":["billing.refund"]}),
    );
    assert_eq!(status(&root, loser)[0]["uses"], json!(["billing.refund"]));
}

fn flow(root: &Path, request: Value) -> Output {
    let mut cmd = start(root, "flow");
    serde_json::to_writer(cmd.stdin.take().unwrap(), &request).unwrap();
    cmd.wait_with_output().unwrap()
}

fn plan(run: &str) -> Value {
    json!({"op":"plan", "run":run, "goal":"Bill correctly", "artifact":"",
        "design":"One source of prices", "criteria":["Total equals line items"], "inputs":["model"],
        "contracts":[{"id":"prices", "files":["model","api"], "rule":"No rounding until checkout"}]})
}

#[test]
fn every_session_inherits_contract_claims_from_other_runs_even_without_a_plan() {
    let home = tempdir().unwrap();
    let root = project(home.path(), "repo");
    success(flow(&root, plan("owner")));
    let mut writer = acquire("unplanned", "w", &[], &["api"]);
    writer["uses"] = json!(["prices"]);
    let writer = call(&root, writer);
    assert_eq!(status(&root, "unplanned")[0]["defines"], json!(["prices"]));
    reject(&root, acquire("other", "w", &[], &["model"]));
    reject(&root, acquire("other", "w", &["model"], &[]));
    reject(
        &root,
        json!({"op":"probe","run":"main","read":[],"write":["model"]}),
    );
    call(&root, acquire("other", "w", &[], &["unrelated"]));
    call(&root, authorized(&writer, "release", "unplanned", "w"));
    call(&root, acquire("a", "r", &["api"], &[]));
    call(&root, acquire("b", "r", &["model"], &[]));
    assert_eq!(status(&root, "b")[0]["uses"], json!(["prices"]));
    reject(
        &root,
        json!({"op":"probe","run":"main","read":[],"write":[],"defines":["prices"]}),
    );
}

#[test]
fn plan_changes_cannot_rebind_a_live_file_or_remove_a_live_dependency() {
    let home = tempdir().unwrap();
    let root = project(home.path(), "repo");
    let early = call(&root, acquire("independent", "w", &[], &["model"]));
    assert_eq!(flow(&root, plan("owner")).status.code(), Some(2));
    call(&root, authorized(&early, "release", "independent", "w"));
    success(flow(&root, plan("owner")));

    let lane = call(&root, acquire("another", "w", &[], &["api"]));
    let mut changed = plan("owner");
    changed["goal"] = json!("Reconcile invoices");
    success(flow(&root, changed.clone()));
    changed["contracts"][0]["rule"] = json!("Round every line");
    assert_eq!(flow(&root, changed).status.code(), Some(2));
    let mut remove_one = plan("owner");
    remove_one["contracts"][0]["files"] = json!(["api"]);
    assert_eq!(flow(&root, remove_one).status.code(), Some(2));
    let prior = success(flow(&root, json!({"op":"status","run":"owner"})));
    assert_eq!(prior["contracts"], plan("owner")["contracts"]);
    assert_eq!(prior["goal"], "Reconcile invoices");

    // The same mapping can have multiple owners without changing its effective scope.
    success(flow(&root, plan("duplicate")));
    let mut remove = plan("owner");
    remove["contracts"] = json!([]);
    success(flow(&root, remove.clone()));
    remove["run"] = json!("duplicate");
    assert_eq!(flow(&root, remove.clone()).status.code(), Some(2));
    reject(&root, acquire("other", "w", &[], &["model"]));
    call(&root, authorized(&lane, "release", "another", "w"));
    success(flow(&root, remove));
    call(&root, acquire("x", "one", &[], &["model"]));
    call(&root, acquire("x", "two", &[], &["api"]));
}

#[test]
fn agreeing_to_a_changed_contract_cannot_displace_a_live_owner() {
    let home = tempdir().unwrap();
    let root = project(home.path(), "repo");
    let original = success(flow(&root, plan("billing")));
    let stamp =
        || call(&root, json!({"op":"contract_stamp","files":["api"]}))["contractStamp"].clone();
    let initial = stamp();
    let mut proposed = plan("billing");
    proposed["contracts"][0]["rule"] = json!("Use tax-inclusive line prices");
    proposed["brief"] = json!({"journey":"See the final price before checkout"});
    proposed["expectedRevision"] = original["revision"].clone();
    let draft = success(flow(&root, proposed));
    assert_eq!(draft["phase"], "Plan");
    assert_eq!(stamp(), initial);
    let approve = json!({"op":"approve","run":"billing","expectedRevision":draft["revision"]});
    let lane = call(&root, acquire("another", "reader", &["api"], &[]));
    assert_eq!(flow(&root, approve.clone()).status.code(), Some(2));
    assert_eq!(stamp(), initial);
    assert_eq!(
        success(flow(&root, json!({"op":"status","run":"billing"}))),
        draft
    );
    call(&root, acquire("other", "writer", &[], &["help"]));
    call(&root, authorized(&lane, "release", "another", "reader"));
    assert_eq!(success(flow(&root, approve))["phase"], "Build");
    assert_ne!(stamp(), initial);
    call(&root, acquire("next", "reader", &["api"], &[]));
    reject(&root, acquire("other", "writer2", &[], &["model"]));
}

#[test]
fn handoff_stamp_tracks_effective_contracts_across_runs_after_release() {
    let home = tempdir().unwrap();
    let root = project(home.path(), "repo");
    let stamp =
        || call(&root, json!({"op":"contract_stamp", "files":["api"]}))["contractStamp"].clone();
    assert!(stamp().is_null());
    success(flow(&root, plan("owner")));
    let mut request = acquire("unplanned", "worker", &[], &["api"]);
    request["capture_contracts"] = json!(true);
    let lease = call(&root, request);
    let original = lease["contractStamp"].clone();
    assert!(original.is_string());
    assert_eq!(original, stamp());
    success(flow(&root, plan("duplicate")));
    assert_eq!(
        original,
        stamp(),
        "identical links from a second run are not drift"
    );
    let mut expanded = plan("duplicate");
    expanded["contracts"][0]["files"] = json!(["model", "api", "not-assigned"]);
    assert_eq!(flow(&root, expanded.clone()).status.code(), Some(2));
    assert_eq!(original, stamp());
    call(&root, authorized(&lease, "release", "unplanned", "worker"));
    success(flow(&root, expanded));
    assert_ne!(
        original,
        stamp(),
        "changed contract membership outside the lane is drift"
    );
    success(flow(&root, plan("duplicate")));
    assert_eq!(original, stamp());
    let mut new_rule = plan("owner");
    new_rule["contracts"][0]["rule"] = json!("Round before checkout");
    success(flow(&root, new_rule));
    assert_ne!(
        original,
        stamp(),
        "a rule change in another run is drift even when files match"
    );
}

#[test]
fn cancel_fences_unpublished_acquisitions_before_or_after_commit() {
    let home = tempdir().unwrap();
    let root = project(home.path(), "repo");
    let mut request = acquire("r", "w", &[], &["api"]);
    request["token"] = json!("0a".repeat(32));
    let cancel = authorized(&request, "cancel", "r", "w");
    call(&root, cancel.clone());
    call(&root, cancel.clone());
    reject(&root, request.clone());

    request["token"] = json!("1b".repeat(32));
    assert!(
        concurrent(&root, std::slice::from_ref(&request))[0]
            .status
            .success()
    );
    reject(&root, cancel);
    reject(&root, authorized(&request, "cancel", "another", "w"));
    reject(&root, acquire("other", "worker", &[], &["api"]));
    let after = authorized(&request, "cancel", "r", "w");
    call(&root, after.clone());
    call(&root, after);
    reject(&root, request.clone());

    request["token"] = json!("2c".repeat(32));
    let cancel = authorized(&request, "cancel", "r", "w");
    let results = concurrent(&root, &[request.clone(), cancel]);
    assert!(results[1].status.success());
    reject(&root, request);
    call(&root, acquire("new", "worker", &[], &["api"]));
}

#[test]
fn reports_require_both_live_readers_in_one_run_and_a_current_fingerprint() {
    let home = tempdir().unwrap();
    let root = project(home.path(), "repo");
    let a = call(
        &root,
        acquire("r", "writer", &["api", "model", "own"], &["own"]),
    );
    let b = call(&root, acquire("r", "reader", &["api"], &[]));
    let c = call(&root, acquire("different", "reader", &["api"], &[]));
    let d = call(&root, acquire("r", "unrelated", &["model"], &[]));
    let inbox = authorized(&b, "inbox", "r", "reader");
    reject(&root, authorized(&c, "inbox", "r", "reader"));
    reject(&root, authorized(&a, "inbox", "r", "reader"));
    reject(&root, publish(&a, "own", "private"));
    reject(&root, publish(&a, "missing", "ungranted"));
    reject(&root, publish(&a, "api", &"x".repeat(2049)));
    assert_eq!(call(&root, publish(&a, "*", "started"))["published"], 2);
    call(&root, publish(&a, "api", "revised"));
    assert_eq!(
        call(&root, inbox.clone()),
        json!({"notes":[{"worker":"writer","path":"api","text":"revised"}],"truncated":false})
    );
    assert_eq!(
        call(&root, authorized(&d, "inbox", "r", "unrelated"))["notes"],
        json!([{"worker":"writer","path":"model","text":"started"}])
    );
    for request in [
        authorized(&a, "inbox", "r", "writer"),
        authorized(&c, "inbox", "different", "reader"),
    ] {
        assert_eq!(call(&root, request)["notes"], json!([]));
    }
    fs::write(root.join("api"), "edited").unwrap();
    assert_eq!(call(&root, inbox.clone())["notes"], json!([]));
    reject(&root, acquire("new", "worker", &["api"], &[]));
    reject(
        &root,
        json!({"op":"probe","run":"main","read":["api"],"write":[]}),
    );
    call(&root, acquire("new", "independent", &["model"], &[]));
    reject(&root, publish(&a, "api", "stale"));
    assert_eq!(call(&root, publish(&a, "*", "active"))["published"], 1);
    fs::remove_file(root.join("model")).unwrap();
    assert_eq!(call(&root, publish(&a, "*", "retiring"))["published"], 0);
    fs::write(root.join("api"), "private source bytes").unwrap();
    call(&root, authorized(&a, "release", "r", "writer"));
    let replacement = call(&root, acquire("r", "writer", &["api"], &[]));
    reject(&root, publish(&a, "api", "late"));
    assert_eq!(call(&root, inbox.clone())["notes"], json!([]));
    call(&root, publish(&replacement, "api", "new generation"));
    assert_eq!(call(&root, inbox)["notes"][0]["text"], "new generation");
}

#[test]
fn host_can_recover_from_a_lost_response_without_token_disclosure_or_replay() {
    let home = tempdir().unwrap();
    let root = project(home.path(), "repo");
    let mut saved = acquire("r", "worker", &["api"], &["model", "dir/new"]);
    saved["token"] = json!("a5".repeat(32));
    // Host durably recorded the secret before starting the process; lose its response.
    assert!(
        concurrent(&root, std::slice::from_ref(&saved))[0]
            .status
            .success()
    );
    let active = status(&root, "r");
    assert_eq!(active[0]["drift"], json!([]));
    assert_eq!(active[0]["write"], json!(["dir/new", "model"]));
    assert!(
        !active
            .to_string()
            .contains(saved["token"].as_str().unwrap())
    );
    let listing = call(&root, json!({"op":"reservations"}));
    assert_eq!(
        listing,
        json!({"workers":[{"run":"r", "worker":"worker", "reservation":active[0]["reservation"]}]})
    );
    reject(&root, acquire("r", "worker", &[], &["different"]));
    let mut replay = acquire("other", "other", &[], &["different"]);
    replay["token"] = saved["token"].clone();
    reject(&root, replay.clone());
    reject(&root, authorized(&saved, "release", "r", "other"));
    reject(&root, authorized(&saved, "release", "other", "worker"));
    reject(
        &root,
        json!({"op":"release","run":"r","worker":"worker","token":active[0]["reservation"]}),
    );
    fs::create_dir(root.join("dir")).unwrap();
    fs::write(root.join("dir/new"), "first handoff").unwrap();
    fs::remove_file(root.join("api")).unwrap();
    fs::write(root.join("model"), "new").unwrap();
    assert_eq!(
        status(&root, "r")[0]["drift"],
        json!(["api", "dir/new", "model"])
    );
    reject(&root, acquire("new-session", "worker", &["model"], &[]));
    let release = authorized(&saved, "release", "r", "worker");
    call(&root, release.clone());
    reject(&root, replay);
    let current = call(&root, acquire("r", "worker", &[], &["model"]));
    assert_ne!(current["reservation"], active[0]["reservation"]);
    reject(&root, release);
    reject(&root, acquire("other", "owner", &[], &["model"]));
    call(&root, authorized(&current, "release", "r", "worker"));
    assert_eq!(
        call(&root, json!({"op":"reservations"}))["workers"],
        json!([])
    );
}

#[test]
fn unsafe_or_ambiguous_grants_never_partially_register() {
    let home = tempdir().unwrap();
    let root = project(home.path(), "repo");
    fs::create_dir(root.join("dir")).unwrap();
    for name in [
        "",
        "/abs",
        "./api",
        "../x",
        "dir/../api",
        "dir//x",
        "dir/",
        "dir",
        "dir\\file",
        "api/child",
        "*",
        "a\n",
    ] {
        reject(&root, acquire("r", "lane", &[], &[name]));
    }
    reject(&root, acquire("r", "lane", &["missing"], &[]));
    reject(&root, acquire("r", "lane", &[], &["x", "x/y"]));
    reject(&root, acquire("r", "lane", &[], &["api", "api"]));
    reject(&root, acquire("r", "../worker", &[], &["api"]));
    reject(&root, acquire(&"r".repeat(97), "lane", &[], &["api"]));
    reject(
        &root,
        json!({"op":"acquire", "run":"r", "worker":"w", "read":[], "write":["x"], "defines":["not safe"]}),
    );
    reject(
        &root,
        json!({"op":"acquire", "run":"r", "worker":"w", "read":[], "write":["x"], "token":"not-a-token"}),
    );
    reject(
        &root,
        json!({"op":"acquire", "run":"r", "worker":"w", "read":[], "write":["x"], "definess":["pricing"]}),
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        symlink("api", root.join("alias")).unwrap();
        symlink(home.path(), root.join("outside")).unwrap();
        symlink("missing", root.join("dangling")).unwrap();
        fs::hard_link(root.join("api"), root.join("hard")).unwrap();
        for name in ["alias", "outside/new", "dangling", "hard", "api"] {
            reject(&root, acquire("r", "lane", &[], &[name]));
        }
    }
    assert_eq!(status(&root, "r"), json!([]));
    call(&root, acquire("r", "lane", &[], &["x"]));
}

#[test]
fn inbox_budgets_whole_reports_including_json_escaping() {
    let home = tempdir().unwrap();
    let root = project(home.path(), "repo");
    let paths: Vec<_> = (0..35).map(|i| format!("file-{i}")).collect();
    for path in &paths {
        fs::write(root.join(path), "bytes").unwrap();
    }
    let paths: Vec<_> = paths.iter().map(String::as_str).collect();
    let a = call(&root, acquire("r", "writer", &paths, &[]));
    let b = call(&root, acquire("r", "reader", &paths, &[]));
    for text in ["small".to_owned(), format!("{}!", "\n".repeat(2047))] {
        call(&root, publish(&a, "*", &text));
        let result = call(&root, authorized(&b, "inbox", "r", "reader"));
        assert_eq!(result["truncated"], true);
        assert!(result.to_string().len() < 64 * 1024);
        let notes = result["notes"].as_array().unwrap();
        assert!(!notes.is_empty() && notes.len() <= 32);
        assert!(notes.iter().all(|note| note["text"] == text));
    }
}
