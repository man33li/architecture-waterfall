mod guide;
mod lint;

use std::{env, fs, process::ExitCode};

const USAGE: &str = "aw [--root PROJECT] COMMAND
  context [\"term ...\"]                     recent matching notes, checked against source
  remember KEY FACT WHY REVISIT FILE...     replace a decision; 1-8 project-relative files
  forget KEY                               remove one decision
  lint [--run]                             preview or run project lint checks";

fn run() -> Result<ExitCode, Box<dyn std::error::Error>> {
    let args: Vec<_> = env::args().skip(1).collect();
    let (root, command) = match args.as_slice() {
        [flag, root, rest @ ..] if flag == "--root" => (root.as_str(), rest),
        _ => (".", args.as_slice()),
    };
    if matches!(command, [cmd] if cmd == "--help" || cmd == "-h") {
        println!("{USAGE}");
        return Ok(ExitCode::SUCCESS);
    }
    let root = fs::canonicalize(root)?;
    if !root.is_dir() {
        return Err("expected a project directory".into());
    }
    match command {
        [cmd, rest @ ..] if cmd == "lint" => return lint::run(&root, rest),
        [cmd, rest @ ..] if cmd == "context" && rest.len() <= 1 => {
            let query = rest.first().map(String::as_str);
            println!("{}", guide::context(&root, query)?);
        }
        [cmd, key, fact, why, revisit, files @ ..] if cmd == "remember" => {
            guide::remember(&root, key, fact, why, revisit, files)?;
        }
        [cmd, key] if cmd == "forget" => guide::forget(&root, key)?,
        _ => return Err(USAGE.into()),
    }
    Ok(ExitCode::SUCCESS)
}

fn main() -> ExitCode {
    run().unwrap_or_else(|error| {
        eprintln!("aw: {error}");
        ExitCode::from(2)
    })
}
