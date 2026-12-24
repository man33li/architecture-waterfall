use serde_json::{Value, json};
use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::{Child, Command, Output, Stdio};
use tempfile::tempdir;

fn start(root: &Path, run: &str, mut request: Value) -> Child {
    let home = root.parent().unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_aw"))
        .current_dir(home)
        .env("HOME", home)
        .env("XDG_STATE_HOME", home.join("state"))
        .arg("--root")
        .arg(root)
        .arg("flow")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    request["run"] = json!(run);
    serde_json::to_writer(child.stdin.take().unwrap(), &request).unwrap();
    child
}

fn success(output: Output) -> Value {
    assert!(output.status.success(), "{output:?}");
    serde_json::from_slice(&output.stdout).unwrap()
}

fn flow(root: &Path, run: &str, request: Value) -> Value {
    success(start(root, run, request).wait_with_output().unwrap())
}

fn reject(root: &Path, run: &str, request: Value) {
    let out = start(root, run, request).wait_with_output().unwrap();
    assert_eq!(out.status.code(), Some(2), "{out:?}");
    assert!(out.stdout.is_empty() && !out.stderr.is_empty());
}

fn plan() -> Value {
    json!({"op":"plan", "goal":"Export a usable report", "artifact":"", "inputs":["report.rs"],
        "design":"Stream the rows", "criteria":["CSV opens", "Failure preserves the old file"]})
}

#[test]
fn supplied_brief_is_a_project_hint_not_agreement_on_future_choices() {
    let home = tempdir().unwrap();
    let root = home.path().join("existing");
    let other = home.path().join("other");
    fs::create_dir(&root).unwrap();
    fs::create_dir(&other).unwrap();
    let list = |path| flow(path, "index", json!({"op":"list"}));
    assert_eq!(list(&root)["priorBrief"], false);
    let file = fs::read_dir(home.path().join("state/architecture-waterfall"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let db = rusqlite::Connection::open(file).unwrap();
    db.execute_batch(
        "CREATE TABLE project_inception(singleton INTEGER PRIMARY KEY, state TEXT NOT NULL);
                      INSERT INTO project_inception VALUES(1, 'supplied');",
    )
    .unwrap();
    assert_eq!(list(&root)["priorBrief"], true);
    assert_eq!(list(&other)["priorBrief"], false);
    assert_eq!(flow(&root, "clear", plan())["phase"], "Build");
    let open = flow(&root, "choice", discuss());
    assert_eq!(open["phase"], "Plan");
    assert_eq!(open["planning"]["frontier"], json!(["format", "audience"]));
    let index = list(&root);
    assert_eq!(index["plans"][0]["goal"], "Report delivery");
    assert!(!index.to_string().contains("Spreadsheet or text"));
    assert_eq!(
        flow(&other, "choice", json!({"op":"status"}))["phase"],
        "Idle"
    );
    assert!(fs::read_dir(root).unwrap().next().is_none());
}

fn discuss() -> Value {
    json!({"op":"discuss","topic":"Report delivery","expectedRevision":0,"questions":[
        {"id":"format","question":"Spreadsheet or text?","why":"Affects portability","recommendation":"CSV"},
        {"id":"separator","question":"Which delimiter?","why":"Affects import","after":["format"]},
        {"id":"audience","question":"Who is it for?","why":"Changes the included columns"}
    ]})
}

fn draft() -> Value {
    let mut d = plan();
    d["brief"] = json!({"journey":"Finance opens the report in a spreadsheet.",
        "terms":[{"term":"Report","meaning":"Current quarter only"}],
        "assumptions":["Local time"],"constraints":["No network"],"nonGoals":["Public link"],
        "avoid":["Overwriting prior exports on failure"],"alternatives":["PDF loses sortable columns"],
        "readiness":"Non-author highlighted the date boundary; quarter is now defined"});
    d["steps"] = json!([{"id":"export","kind":"feature","title":"Export all rows"}]);
    d
}

fn revised(mut request: Value, status: &Value) -> Value {
    request["expectedRevision"] = status["revision"].clone();
    request
}

#[test]
fn changing_only_builder_paths_supersedes_an_open_approval() {
    let home = tempdir().unwrap();
    let root = home.path().join("repo");
    fs::create_dir(&root).unwrap();
    let run = |req| flow(&root, "scope", req);
    let mut proposal = draft();
    proposal["builders"] = json!({"write":["src/"]});
    proposal["expectedRevision"] = json!(0);
    let broad = run(proposal.clone());
    proposal["builders"] = json!({"write":["src/export.rs"]});
    let narrow = run(revised(proposal, &broad));
    let approve = json!({"op":"approve"});
    reject(&root, "scope", revised(approve.clone(), &broad));
    assert_eq!(
        narrow["planning"]["builders"]["write"],
        json!(["src/export.rs"])
    );
    let plain = run(revised(draft(), &narrow));
    reject(&root, "scope", revised(approve.clone(), &narrow));
    let agreed = run(revised(approve, &plain));
    assert_eq!(agreed["planning"]["state"], "agreed");
    assert!(agreed["planning"].get("builders").is_none());
}

#[test]
fn answer_correction_reopens_only_dependents_and_stale_agreement_cannot_commit() {
    let home = tempdir().unwrap();
    let root = home.path().join("repo");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("report.rs"), "source").unwrap();
    let run = |req| flow(&root, "design", req);
    let deny = |req| reject(&root, "design", req);
    let answer = |id: &str, value: &str| json!({"op":"answer","id":id,"answer":value});
    let mut status = run(discuss());
    deny(revised(answer("separator", "comma"), &status));
    deny(revised(plan(), &status));
    deny(revised(draft(), &status));
    deny(json!({"op":"resume"}));
    deny(json!({"op":"candidate"}));
    for (key, value) in [
        ("format", "CSV"),
        ("audience", "Finance"),
        ("separator", "comma"),
    ] {
        status = run(revised(answer(key, value), &status));
    }
    let displayed = run(revised(draft(), &status));
    assert_eq!(displayed["phase"], "Plan");
    assert_eq!(displayed["planning"]["state"], "proposed");
    assert_eq!(
        displayed["planning"]["draft"]["brief"]["assumptions"],
        json!(["Local time"])
    );
    let approve = json!({"op":"approve"});
    deny(approve.clone());
    let change = run(revised(answer("format", "Delimited text"), &displayed));
    assert_eq!(change["planning"]["frontier"], json!(["separator"]));
    assert_eq!(
        change["planning"]["dialogue"]["questions"][2]["answer"],
        "Finance"
    );
    deny(revised(approve.clone(), &displayed));
    deny(revised(approve.clone(), &change));
    let settled = run(revised(answer("separator", "semicolon"), &change));
    let proposed = run(revised(draft(), &settled));
    let feedback = run(revised(
        json!({"op":"revise","reason":"Show the delimiter"}),
        &proposed,
    ));
    deny(revised(approve.clone(), &proposed));
    deny(revised(approve.clone(), &feedback));
    deny(revised(draft(), &feedback));
    let mut corrected = draft();
    corrected["criteria"][0] = json!("Semicolon-separated CSV opens");
    let draft = run(revised(corrected.clone(), &feedback));
    let agreed = run(revised(approve.clone(), &draft));
    assert_eq!(agreed["phase"], "Build");
    assert_eq!(agreed["planning"]["state"], "agreed");
    assert!(agreed["candidate"].is_null());
    assert_eq!(agreed["criteria"], corrected["criteria"]);
    deny(revised(approve, &draft));
    deny(revised(plan(), &agreed));
    let records = run(json!({"op":"records"}));
    let markdown = records["markdown"].as_str().unwrap();
    for item in [
        "Finance",
        "Current quarter only",
        "Semicolon-separated",
        "No network",
        "PDF loses",
        "Non-author highlighted",
    ] {
        assert!(markdown.contains(item), "{markdown}");
    }
    let old = run(json!({"op":"candidate"}));
    run(check(&old["candidate"], 0, true));
    let unchanged = run(revised(corrected.clone(), &agreed));
    assert_eq!(unchanged["passed"], json!([0]));
    let mut technical = corrected;
    technical.as_object_mut().unwrap().remove("brief");
    technical["design"] = json!("Write a temp file before replacement");
    let replanned = run(revised(technical, &agreed));
    assert_eq!(replanned["phase"], "Build");
    assert_eq!(replanned["brief"], agreed["brief"]);
    assert_eq!(replanned["passed"], json!([]));
    deny(check(&old["candidate"], 0, true));
    let reopened = run(revised(answer("audience", "Audit"), &replanned));
    assert_eq!(reopened["phase"], "Plan");
    deny(revised(plan(), &reopened));
}

fn check(token: &Value, criterion: usize, passed: bool) -> Value {
    json!({"op":"check", "candidate":token, "criterion":criterion, "passed":passed, "evidence":"export test log"})
}

fn step(id: &str, state: &str) -> Value {
    json!({"op":"step", "id":id, "state":state})
}

#[test]
fn empty_project_can_plan_before_sources_exist_but_cannot_prove_nothing() {
    let home = tempdir().unwrap();
    let root = home.path().join("blank");
    fs::create_dir(&root).unwrap();
    let run = |req| flow(&root, "inline", req);
    let idle = run(json!({"op":"status"}));
    assert_eq!(idle["phase"], "Idle");
    assert!(idle["candidate"].is_null());
    assert_eq!(run(json!({"op":"list"}))["plans"], json!([]));
    reject(&root, "inline", json!({"op":"candidate"}));
    for (key, value) in [
        ("criteria", json!([])),
        ("inputs", json!([])),
        ("checks", json!(["test"])),
        ("goal", json!(" ")),
        ("inputs", json!(["../outside"])),
    ] {
        let mut invalid = plan();
        invalid[key] = value;
        reject(&root, "inline", invalid);
    }
    assert_eq!(run(plan())["phase"], "Build");
    reject(&root, "inline", json!({"op":"candidate"}));
    assert!(fs::read_dir(&root).unwrap().next().is_none());
    fs::write(root.join("report.rs"), "source").unwrap();
    run(json!({"op":"blocked", "reason":"Need a device for the second check"}));
    let pin = run(json!({"op":"candidate"}));
    assert_eq!(pin["phase"], "Verify");
    assert_eq!(pin["checks"], json!(["", ""]));
    let token = &pin["candidate"];
    reject(&root, "inline", check(token, 2, true));
    let mut empty = check(token, 0, true);
    empty["evidence"] = json!(" ");
    reject(&root, "inline", empty);
    assert_eq!(run(check(token, 0, true))["phase"], "Verify");
    assert_eq!(run(check(token, 0, true))["passed"], json!([0]));
    assert_eq!(run(json!({"op":"resume"}))["phase"], "Verify");
    let failure = run(check(token, 1, false));
    assert_eq!(failure["phase"], "Build");
    assert_eq!(failure["passed"], json!([]));
    assert_eq!(failure["receipts"][0]["passed"], false);
    reject(&root, "inline", check(token, 1, true));
    let token = &run(json!({"op":"candidate"}))["candidate"];
    assert_eq!(run(check(token, 1, true))["passed"], json!([1]));
    assert_eq!(run(check(token, 0, true))["phase"], "Proven");
    assert_eq!(
        run(json!({"op":"blocked", "reason":"Review export license"}))["phase"],
        "Verify"
    );
    assert_eq!(run(json!({"op":"resume"}))["phase"], "Proven");
    let fix = run(json!({"op":"fix", "reason":"Header mismatch"}));
    assert_eq!(fix["phase"], "Build");
    assert!(fix["candidate"].is_null());
    let replan = run(json!({"op":"replan", "reason":"Need a different format"}));
    assert_eq!(replan["phase"], "Plan");
    reject(&root, "inline", json!({"op":"candidate"}));
    reject(
        &root,
        "inline",
        json!({"op":"fix", "reason":"Skip planning"}),
    );
    assert_eq!(run(plan())["phase"], "Build");
}

#[test]
fn blocked_subtree_leaves_independent_work_ready_and_only_proof_closes_product() {
    let home = tempdir().unwrap();
    let root = home.path().join("repo");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("report.rs"), "source").unwrap();
    let run = |req| flow(&root, "tree", req);
    let mut spec = plan();
    spec["steps"] = json!([
        {"id":"release", "title":"Release", "kind":"milestone", "check":"test integration"},
        {"id":"csv", "title":"CSV export", "kind":"feature", "parent":"release", "after":["api"]},
        {"id":"rows", "title":"Render rows", "kind":"task", "parent":"csv"},
        {"id":"api", "title":"Schema", "kind":"task"},
        {"id":"help", "title":"Help", "kind":"task", "parent":"release"},
        {"id":"ship", "title":"Package", "kind":"task", "after":["release"]}
    ]);
    let initial = run(spec.clone());
    assert_eq!(initial["steps"][2]["state"], "waiting");
    for (i, key, value) in [
        (1, "after", json!(["rows"])),
        (3, "after", json!(["release"])),
        (3, "parent", json!("missing")),
        (0, "parent", json!("csv")),
        (1, "after", json!(["missing"])),
        (2, "id", json!("api")),
    ] {
        let mut invalid = spec.clone();
        invalid["steps"][i][key] = value;
        reject(&root, "tree", invalid);
    }
    assert_eq!(run(json!({"op":"status"})), initial);
    reject(&root, "tree", step("rows", "done"));
    reject(&root, "tree", step("release", "done"));
    run(step("api", "blocked"));
    let blocked = run(json!({"op":"blocked", "reason":"Need a schema"}));
    assert!(blocked["next"].as_str().unwrap().contains("help"));
    run(step("help", "done"));
    assert_eq!(run(json!({"op":"candidate"}))["phase"], "Build");
    run(json!({"op":"resume"}));
    assert_eq!(run(step("api", "done"))["steps"][2]["state"], "ready");
    let progress = run(step("rows", "done"));
    assert_eq!(progress["steps"][1]["state"], "done");
    assert_eq!(progress["steps"][0]["state"], "ready");
    assert_eq!(progress["steps"][0]["check"], "test integration");
    run(step("release", "done"));
    assert_eq!(run(step("ship", "done"))["phase"], "Verify");
    let token = &run(json!({"op":"candidate"}))["candidate"];
    run(check(token, 0, true));
    let reopened = run(step("api", "ready"));
    assert!(reopened["candidate"].is_null());
    assert_eq!(reopened["steps"][4]["state"], "done");
    for i in [0, 1, 2, 5] {
        assert_eq!(reopened["steps"][i]["state"], "waiting");
    }
    assert_eq!(run(step("api", "done"))["steps"][2]["state"], "ready");
}

#[test]
fn records_survive_revision_and_contract_files_are_proof_inputs() {
    let home = tempdir().unwrap();
    let root = home.path().join("repo");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("report.rs"), "source").unwrap();
    let run = |req| flow(&root, "export", req);
    let mut spec = plan();
    spec["checks"] = json!(["test export", ""]);
    spec["contracts"] = json!([{"id":"schema", "files":["columns.txt"], "rule":"Date is UTC"}]);
    spec["decisions"] =
        json!([{"decision":"Quote all columns", "why":"Embedded commas", "revisit":"New reader"}]);
    spec["design"] = json!("Stream rows\n# Fake heading");
    let initial = run(spec.clone());
    reject(&root, "export", json!({"op":"candidate"}));
    fs::write(root.join("columns.txt"), "UTC").unwrap();
    let token = &run(json!({"op":"candidate"}))["candidate"];
    run(check(token, 0, true));
    spec.as_object_mut().unwrap().remove("decisions");
    assert_eq!(run(spec.clone())["passed"], json!([0]));
    spec["checks"][0] = json!("test read");
    let changed = run(spec.clone());
    assert_ne!(changed["revision"], initial["revision"]);
    assert!(changed["candidate"].is_null());
    reject(&root, "export", check(token, 1, true));
    let records = run(json!({"op":"records"}));
    let md = records["markdown"].as_str().unwrap();
    for part in [
        "# PRD",
        "CSV opens",
        "# TRD",
        "Stream rows",
        "test read",
        "schema",
        "Date is UTC",
        "columns.txt",
        "# ADR",
        "Quote all columns",
        "Embedded commas",
        "New reader",
    ] {
        assert!(md.contains(part), "missing {part}");
    }
    assert!(!md.contains("\n# Fake heading"));
    let token = &run(json!({"op":"candidate"}))["candidate"];
    fs::write(root.join("columns.txt"), "GMT").unwrap();
    reject(&root, "export", check(token, 0, true));
    fs::write(root.join("columns.txt"), "UTC").unwrap();
    assert!(run(json!({"op":"status"}))["candidate"].is_null());
    let token = &run(json!({"op":"candidate"}))["candidate"];
    spec["contracts"][0]["rule"] = json!("Date includes offset");
    assert_eq!(run(spec)["phase"], "Build");
    reject(&root, "export", check(token, 1, true));
}

#[test]
fn proof_rejects_repin_source_changes_and_replaced_or_missing_package() {
    let home = tempdir().unwrap();
    let root = home.path().join("repo");
    fs::create_dir(&root).unwrap();
    let source = root.join("report.rs");
    let package = root.join("export.bin");
    fs::write(&source, "code").unwrap();
    let run = |req| flow(&root, "build", req);
    let mut spec = plan();
    spec["artifact"] = json!("export.bin");
    run(spec);
    reject(&root, "build", json!({"op":"candidate"}));
    fs::File::create(&package)
        .unwrap()
        .set_len(3 * 1024 * 1024)
        .unwrap();
    let old = &run(json!({"op":"candidate"}))["candidate"];
    let token = &run(json!({"op":"candidate"}))["candidate"];
    reject(&root, "build", check(old, 0, true));
    run(check(token, 0, true));
    assert_eq!(run(check(token, 1, true))["phase"], "Proven");
    let modified = package.metadata().unwrap().modified().unwrap();
    let mut file = fs::OpenOptions::new().write(true).open(&package).unwrap();
    file.write_all(b"x").unwrap();
    file.set_modified(modified).unwrap();
    let stale = run(json!({"op":"status"}));
    assert_eq!(stale["phase"], "Build");
    assert_eq!(stale["passed"], json!([]));
    let token = &run(json!({"op":"candidate"}))["candidate"];
    fs::write(source, "edit").unwrap();
    reject(&root, "build", check(token, 0, true));
    run(json!({"op":"candidate"}));
    fs::remove_file(package).unwrap();
    assert!(run(json!({"op":"status"}))["candidate"].is_null());
}

#[cfg(unix)]
#[test]
fn permissions_and_symlinks_cannot_substitute_a_different_deliverable() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let home = tempdir().unwrap();
    let root = home.path().join("repo");
    fs::create_dir(&root).unwrap();
    let package = root.join("report.rs");
    fs::write(&package, "code").unwrap();
    fs::set_permissions(&package, fs::Permissions::from_mode(0o755)).unwrap();
    let run = |req| flow(&root, "unix", req);
    run(plan());
    run(json!({"op":"candidate"}));
    fs::set_permissions(&package, fs::Permissions::from_mode(0o644)).unwrap();
    assert_eq!(run(json!({"op":"status"}))["phase"], "Build");
    let token = &run(json!({"op":"candidate"}))["candidate"];
    let outside = home.path().join("outside");
    fs::rename(&package, &outside).unwrap();
    symlink(outside, package).unwrap();
    reject(&root, "unix", check(token, 0, true));
    reject(&root, "unix", json!({"op":"candidate"}));
    symlink(home.path(), root.join("link")).unwrap();
    let mut invalid = plan();
    invalid["inputs"] = json!(["link/outside"]);
    reject(&root, "unix", invalid);
}

#[test]
fn concurrent_receipts_merge_only_for_their_own_run_and_project() {
    let home = tempdir().unwrap();
    let root = home.path().join("repo");
    let other = home.path().join("other");
    for path in [&root, &other] {
        fs::create_dir(path).unwrap();
        fs::write(path.join("report.rs"), "code").unwrap();
    }
    let run = |name, req| flow(&root, name, req);
    run("a", plan());
    run("b", plan());
    let pinned = run("a", json!({"op":"candidate"}));
    let token = &pinned["candidate"];
    run("b", json!({"op":"candidate"}));
    reject(&root, "b", check(token, 0, true));
    let submit = |criterion| {
        let mut req = check(token, criterion, true);
        req["expectedRevision"] = pinned["revision"].clone();
        start(&root, "a", req)
    };
    let a = submit(0);
    let b = submit(1);
    success(a.wait_with_output().unwrap());
    success(b.wait_with_output().unwrap());
    assert_eq!(run("a", json!({"op":"status"}))["phase"], "Proven");
    assert_eq!(run("b", json!({"op":"status"}))["passed"], json!([]));
    assert_eq!(flow(&other, "a", json!({"op":"status"}))["phase"], "Idle");
    let list = run("fresh", json!({"op":"list"}));
    assert_eq!(list["plans"].as_array().unwrap().len(), 1);
    assert_eq!(list["plans"][0]["run"], "b");
    assert!(list["plans"][0].get("candidate").is_none());
    assert_eq!(list["lastProven"][0]["run"], "a");
    assert!(list["lastProven"][0].get("candidate").is_none());
    for n in 0..9 {
        flow(&root, &format!("run-{n}"), plan());
    }
    let recent = run("new", json!({"op":"list"}));
    assert_eq!(recent["plans"].as_array().unwrap().len(), 8);
    assert_eq!(recent["plans"][0]["run"], "run-8");
}

#[test]
fn independent_checks_survive_forward_progress_but_never_close_open_claims() {
    let home = tempdir().unwrap();
    let root = home.path().join("repo");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("report.rs"), "source").unwrap();
    let run = |req| flow(&root, "partial", req);
    let mut spec = plan();
    spec["checks"] = json!(["", "verify rollback"]);
    spec["steps"] = json!([{"id":"access", "kind":"task", "title":"Obtain a reader"}]);
    run(spec);
    run(step("access", "blocked"));
    run(json!({"op":"blocked", "reason":"No device"}));
    let pin = run(json!({"op":"candidate"}));
    assert_eq!(pin["phase"], "Build");
    assert!(pin["next"].as_str().unwrap().contains("Failure preserves"));
    let token = &pin["candidate"];
    let partial = run(check(token, 1, true));
    assert_eq!(partial["phase"], "Build");
    assert_eq!(partial["passed"], json!([1]));
    run(json!({"op":"resume"}));
    let ready = run(step("access", "done"));
    assert_eq!(ready["phase"], "Verify");
    assert_eq!(ready["candidate"], *token);
    assert_eq!(ready["passed"], json!([1]));
    assert!(ready["next"].as_str().unwrap().contains("Manual"));
    assert_eq!(run(check(token, 0, true))["phase"], "Proven");
    run(step("access", "ready"));
    let pin = run(json!({"op":"candidate"}));
    run(check(&pin["candidate"], 0, true));
    assert_eq!(run(check(&pin["candidate"], 1, true))["phase"], "Build");
}

#[test]
fn plan_revision_guards_reused_ids_and_supersedes_only_keyed_decisions() {
    let home = tempdir().unwrap();
    let root = home.path().join("repo");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("report.rs"), "source").unwrap();
    let run = |req| flow(&root, "branch", req);
    let mut spec = plan();
    spec["expectedRevision"] = json!(0);
    spec["steps"] =
        json!([{"id":"export", "kind":"task", "title":"Export", "check":"old command"}]);
    spec["decisions"] = json!([
        {"id":"store","decision":"Use SQLite","why":"Embedded","revisit":"Multiple hosts"},
        {"decision":"Use CSV","why":"Portable","revisit":"New reader"}
    ]);
    let initial = run(spec.clone());
    let old = &initial["revision"];
    reject(&root, "branch", spec.clone());
    spec["expectedRevision"] = old.clone();
    assert_eq!(run(spec.clone())["revision"], *old);
    spec["steps"][0]["check"] = json!("new command");
    spec["decisions"] =
        json!([{"id":"store","decision":"Use Postgres","why":"Replication","revisit":"Offline"}]);
    let current = run(spec.clone());
    assert_ne!(current["revision"], *old);
    assert_eq!(current["decisions"][0]["decision"], "Use Postgres");
    assert_eq!(current["decisions"][1]["decision"], "Use CSV");
    let records = run(json!({"op":"records"}));
    let markdown = records["markdown"].as_str().unwrap();
    assert!(markdown.contains("store") && markdown.contains("Use Postgres"));
    assert!(!markdown.contains("Use SQLite"));
    let pin = run(json!({"op":"candidate","expectedRevision":current["revision"]}));
    for mut stale in [
        spec,
        step("export", "done"),
        check(&pin["candidate"], 0, true),
        json!({"op":"candidate"}),
        json!({"op":"replan","reason":"Old requirement"}),
        json!({"op":"fix","reason":"Old design"}),
        json!({"op":"blocked","reason":"Old obstacle"}),
        json!({"op":"resume"}),
    ] {
        stale["expectedRevision"] = old.clone();
        reject(&root, "branch", stale);
    }
    assert_eq!(run(json!({"op":"status"})), pin);
}

#[test]
fn rejected_changes_commit_only_observed_drift_even_if_original_files_return() {
    let home = tempdir().unwrap();
    let root = home.path().join("repo");
    let source = root.join("src");
    let moved = root.join("aside");
    fs::create_dir_all(&source).unwrap();
    fs::write(source.join("report.rs"), "source").unwrap();
    let run = |req| flow(&root, "proof", req);
    let mut spec = plan();
    spec["inputs"] = json!(["src/report.rs"]);
    let initial = run(spec.clone());
    spec["decisions"] =
        json!([{"id":"leak","decision":"Must not persist","why":"invalid","revisit":"never"}]);
    spec["steps"] = json!([{"id":"loop","kind":"task","title":"Loop","after":["loop"]}]);
    for rejected in [
        step("unknown", "done"),
        spec,
        json!({"op":"candidate"}),
        json!({"op":"fix","reason":"Outdated","expectedRevision":0}),
    ] {
        let token = &run(json!({"op":"candidate"}))["candidate"];
        run(check(token, 0, true));
        assert_eq!(run(check(token, 1, true))["phase"], "Proven");
        // Rename the parent, not the file. Restoring it preserves even the file's ctime.
        fs::rename(&source, &moved).unwrap();
        reject(&root, "proof", rejected);
        fs::rename(&moved, &source).unwrap();
        let status = run(json!({"op":"status"}));
        assert_eq!(status["phase"], "Build");
        assert_eq!(status["revision"], initial["revision"]);
        assert_eq!(status["passed"], json!([]));
        assert_eq!(status["decisions"], json!([]));
        assert!(status["candidate"].is_null());
    }
}

#[cfg(unix)]
#[test]
fn restored_bytes_and_mtime_do_not_authorize_a_receipt_for_another_execution() {
    let home = tempdir().unwrap();
    let root = home.path().join("repo");
    fs::create_dir(&root).unwrap();
    let file = root.join("report.rs");
    fs::write(&file, "source").unwrap();
    let modified = file.metadata().unwrap().modified().unwrap();
    let run = |req| flow(&root, "restore", req);
    run(plan());
    let token = &run(json!({"op":"candidate"}))["candidate"];
    fs::write(&file, "substitute").unwrap();
    fs::write(&file, "source").unwrap();
    fs::File::open(&file)
        .unwrap()
        .set_modified(modified)
        .unwrap();
    reject(&root, "restore", check(token, 0, true));
    assert_eq!(run(json!({"op":"status"}))["phase"], "Build");
}
