use serde::Deserialize;
use std::error::Error;
use std::fs;
use std::path::Path;
use std::process::{Command, ExitCode};

pub(crate) fn run(root: &Path, args: &[String]) -> Result<ExitCode, Box<dyn Error>> {
    let execute = match args {
        [] => false,
        [flag] if flag == "--run" => true,
        _ => return Err("usage: aw [--root PROJECT] lint [--run]".into()),
    };
    let commands = recipe(root)?;
    if !execute {
        println!("Preview only; use lint --run only if you trust this project and its tools.");
    }
    for command in commands {
        println!("$ {command}");
        if !execute {
            continue;
        }
        // Only fixed command literals below enter argv. Project scripts remain project code.
        let mut words = command.split_ascii_whitespace();
        let tool = words.next().unwrap();
        let status = Command::new(tool)
            .args(words)
            .current_dir(root)
            .env("RUSTUP_AUTO_INSTALL", "0")
            .env("COREPACK_ENABLE_NETWORK", "0")
            .env("COREPACK_ENABLE_AUTO_PIN", "0")
            .env("npm_config_offline", "true")
            .status()
            .map_err(|err| format!("cannot start {tool}: {err}"))?;
        if !status.success() {
            eprintln!("{command} failed ({status})");
            return Ok(ExitCode::FAILURE);
        }
    }
    Ok(ExitCode::SUCCESS)
}

#[derive(Deserialize)]
struct Package {
    #[serde(rename = "packageManager")]
    manager: Option<String>,
    scripts: Option<Scripts>,
}

#[derive(Deserialize)]
struct Scripts {
    lint: Option<String>,
}

fn recipe(root: &Path) -> Result<&'static [&'static str], Box<dyn Error>> {
    let makefile = root.join("Makefile");
    if makefile.is_file()
        && fs::read_to_string(makefile)?.lines().any(|line| {
            line.trim_start_matches(' ')
                .strip_prefix("lint:")
                .is_some_and(|tail| !tail.starts_with('='))
        })
    {
        return Ok(&["make -f Makefile lint"]);
    }

    let package = root.join("package.json");
    if package.is_file() {
        let package: Package = serde_json::from_str(&fs::read_to_string(package)?)
            .map_err(|err| format!("package.json: {err}"))?;
        if let Some(lint) = package.scripts.and_then(|s| s.lint) {
            if !lint.trim().is_empty() {
                let manager = match package.manager.as_deref() {
                    Some(spec) => spec.split('@').next().unwrap(),
                    None => lockfile_manager(root)?,
                };
                return match manager {
                    "npm" => Ok(&["npm run lint"]),
                    "pnpm" => Ok(&["pnpm run lint"]),
                    "yarn" => Ok(&["yarn run lint"]),
                    "bun" => Ok(&["bun --no-install run lint"]),
                    _ => Err("unsupported package.json packageManager".into()),
                };
            }
        }
    }

    let cargo = root.join("Cargo.toml");
    if cargo.is_file() {
        let manifest = fs::read_to_string(cargo)?;
        if has_table(&manifest, "workspace") {
            return Err("Cargo workspace: use --root with a member package".into());
        }
        if has_table(&manifest, "package") {
            return Ok(&["cargo fmt --check", "cargo clippy --frozen --no-deps"]);
        }
    }

    let pyproject = root.join("pyproject.toml");
    if root.join("ruff.toml").is_file()
        || root.join(".ruff.toml").is_file()
        || (pyproject.is_file() && has_table(&fs::read_to_string(pyproject)?, "tool.ruff"))
    {
        return Ok(&["ruff check --no-fix ."]);
    }
    Err("no supported lint recipe at this root".into())
}

fn lockfile_manager(root: &Path) -> Result<&'static str, Box<dyn Error>> {
    let mut manager = None;
    for (file, name) in [
        ("package-lock.json", "npm"),
        ("npm-shrinkwrap.json", "npm"),
        ("pnpm-lock.yaml", "pnpm"),
        ("yarn.lock", "yarn"),
        ("bun.lock", "bun"),
        ("bun.lockb", "bun"),
    ] {
        if root.join(file).is_file() {
            if manager.is_some_and(|previous| previous != name) {
                return Err("conflicting lockfiles: specify packageManager in package.json".into());
            }
            manager = Some(name);
        }
    }
    Ok(manager.unwrap_or("npm"))
}

// Recognize conventional table headers and their subtables, not arbitrary TOML.
fn has_table(manifest: &str, name: &str) -> bool {
    manifest.lines().any(|line| {
        let Some(header) = line.trim_start().strip_prefix('[') else {
            return false;
        };
        let Some((table, _)) = header.split_once(']') else {
            return false;
        };
        let table = table.trim();
        table == name || table.strip_prefix(name).is_some_and(|s| s.starts_with('.'))
    })
}
