use std::fs;
use std::path::Path;
use std::process::Command;
use tempfile::tempdir;

fn lint(root: &Path) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_aw"));
    cmd.arg("--root").arg(root).arg("lint");
    cmd
}

#[cfg(unix)]
#[test]
fn preview_never_runs_make_and_explicit_run_reports_real_syntax_errors() {
    let project = tempdir().unwrap();
    let root = project.path();
    fs::write(
        root.join("Makefile"),
        "all:\n\t@exit 42\n.PHONY: lint\nlint:\n\t@echo checked > ran\n\t@sh -n app.sh\n",
    )
    .unwrap();
    let app = root.join("app.sh");
    fs::write(&app, "echo 'hello'\n").unwrap();
    let preview = lint(root).output().unwrap();
    assert!(preview.status.success());
    assert!(String::from_utf8_lossy(&preview.stdout).contains("make -f Makefile lint"));
    assert!(!root.join("ran").exists());

    let result = lint(root).arg("--run").output().unwrap();
    assert!(result.status.success(), "{result:?}");
    assert_eq!(fs::read_to_string(root.join("ran")).unwrap(), "checked\n");

    fs::write(app, "echo 'unterminated\n").unwrap();
    let failure = lint(root).arg("--run").output().unwrap();
    assert_eq!(failure.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&failure.stderr).contains("app.sh"));
}

#[test]
fn absent_recipe_and_missing_tool_are_not_passes() {
    let project = tempdir().unwrap();
    let root = project.path();
    let manifest = root.join("pyproject.toml");
    fs::write(&manifest, "# [tool.ruff]\n[tool.ruffle]\n").unwrap();
    assert_eq!(lint(root).output().unwrap().status.code(), Some(2));

    fs::write(manifest, "[tool.ruff.lint]\nselect = ['E']\n").unwrap();
    let result = lint(root).arg("--run").env("PATH", root).output().unwrap();
    assert_eq!(result.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&result.stderr).contains("cannot start ruff"));
}

#[test]
fn declared_manager_resolves_conflicting_locks_without_executing_the_script() {
    let project = tempdir().unwrap();
    let root = project.path();
    let package = root.join("package.json");
    fs::write(&package, r#"{"scripts":{"lint":"exit 17"}}"#).unwrap();
    fs::write(root.join("yarn.lock"), "").unwrap();
    let preview = lint(root).output().unwrap();
    assert!(String::from_utf8_lossy(&preview.stdout).contains("yarn run lint"));
    fs::write(root.join("pnpm-lock.yaml"), "").unwrap();
    assert_eq!(lint(root).output().unwrap().status.code(), Some(2));
    fs::write(
        package,
        r#"{"packageManager":"pnpm@10.0.0","scripts":{"lint":"exit 17"}}"#,
    )
    .unwrap();
    let preview = lint(root).output().unwrap();
    assert!(preview.status.success());
    assert!(String::from_utf8_lossy(&preview.stdout).contains("pnpm run lint"));
}

#[test]
fn cargo_package_checks_do_not_expand_to_workspace_roots() {
    let project = tempdir().unwrap();
    let root = project.path();
    let manifest = root.join("Cargo.toml");
    let package = "[package]\nname = 'example'\nversion = '0.1.0'\n";
    fs::write(&manifest, package).unwrap();
    let preview = lint(root).output().unwrap();
    let plan = String::from_utf8_lossy(&preview.stdout);
    assert!(plan.contains("cargo fmt --check"));
    assert!(plan.contains("cargo clippy --frozen --no-deps"));
    fs::write(manifest, format!("{package}[workspace]\n")).unwrap();
    assert_eq!(lint(root).output().unwrap().status.code(), Some(2));
}
