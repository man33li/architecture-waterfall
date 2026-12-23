mod flow;
mod guide;
mod inspect;
mod lint;
mod store;
mod swarm;

use std::io::{self, Read};

use std::{env, fs, process::ExitCode};

const USAGE: &str = "aw [--root PROJECT] COMMAND
  context [\"term ...\"]                     recent matching notes, checked against source
  context --with-recent \"term ...\"          include recent notes after matches
  inspect                                  selected memory, workers, verification, plans (JSON stdin)
  flow | swarm                             trusted host operations (JSON stdin)
  status RUN | records RUN                 objective status or generated PRD/TRD/ADRs
  plans                                    find open discussions and delivery plans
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
            print_json(&guide::context(&root, query, false)?)?;
        }
        [cmd, mode, query] if cmd == "context" && mode == "--with-recent" => {
            print_json(&guide::context(&root, Some(query), true)?)?;
        }
        [cmd] if matches!(cmd.as_str(), "flow" | "swarm" | "inspect") => {
            const LIMIT: u64 = 128 * 1024;
            let mut input = Vec::new();
            io::stdin().take(LIMIT + 1).read_to_end(&mut input)?;
            if input.len() > LIMIT as usize {
                return Err("request exceeds 128 KiB".into());
            }
            if cmd == "inspect" {
                print_json(&inspect::read(&root, &input)?)?;
            } else {
                let request = serde_json::from_slice(&input)?;
                let mut db = store::open(&root)?;
                let result = if cmd == "flow" {
                    flow::run(&root, &mut db, request)?
                } else {
                    swarm::run(&root, &mut db, request)?
                };
                println!("{result}");
            }
        }
        [cmd, id] if cmd == "status" || cmd == "records" => {
            let request = serde_json::json!({"op": cmd, "run": id});
            let response = flow::run(&root, &mut store::open(&root)?, request)?;
            if cmd == "records" {
                println!(
                    "{}",
                    response["markdown"]
                        .as_str()
                        .ok_or("no records for this objective")?
                );
            } else {
                println!("{response}");
            }
        }
        [cmd] if cmd == "plans" => {
            let request = serde_json::json!({"op":"list","run":"index"});
            println!("{}", flow::run(&root, &mut store::open(&root)?, request)?);
        }
        [cmd, key, fact, why, revisit, files @ ..] if cmd == "remember" => {
            guide::remember(&root, key, fact, why, revisit, files)?;
        }
        [cmd, key] if cmd == "forget" => guide::forget(&root, key)?,
        _ => return Err(USAGE.into()),
    }
    Ok(ExitCode::SUCCESS)
}

fn print_json(value: &impl serde::Serialize) -> Result<(), Box<dyn std::error::Error>> {
    use std::io::Write;
    let mut out = io::BufWriter::new(io::stdout().lock());
    serde_json::to_writer(&mut out, value)?;
    writeln!(out)?;
    out.flush()?;
    Ok(())
}

fn main() -> ExitCode {
    run().unwrap_or_else(|error| {
        eprintln!("aw: {error}");
        ExitCode::from(2)
    })
}
