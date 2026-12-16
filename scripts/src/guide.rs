use rusqlite::{Connection, OpenFlags, TransactionBehavior, params};
use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;
use std::{env, fs};

const OUTPUT_LIMIT: usize = 8191; // CLI adds a newline.
const NOTE_LIMIT: usize = 2048;
const MAX_NOTES: usize = 8;
const MAX_FILE: u64 = 2 * 1024 * 1024;
const MAX_INPUT: u64 = 8 * 1024 * 1024;
type Result<T, E = Box<dyn std::error::Error>> = std::result::Result<T, E>;

const SCHEMA: &str = "
CREATE TABLE notes (
    id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, fact TEXT NOT NULL,
    why TEXT NOT NULL, revisit TEXT NOT NULL, files TEXT NOT NULL, digest TEXT NOT NULL
);
CREATE VIRTUAL TABLE terms USING fts5(key, fact, why, revisit, files, content='notes', content_rowid='id');
CREATE TRIGGER added AFTER INSERT ON notes BEGIN
    INSERT INTO terms(rowid,key,fact,why,revisit,files)
    VALUES(new.id,new.key,new.fact,new.why,new.revisit,new.files);
END;
CREATE TRIGGER removed AFTER DELETE ON notes BEGIN
    INSERT INTO terms(terms,rowid,key,fact,why,revisit,files)
    VALUES('delete',old.id,old.key,old.fact,old.why,old.revisit,old.files);
END;
PRAGMA user_version=1;";

fn database(root: &Path) -> Result<PathBuf> {
    let state = env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .or_else(|| env::var_os("HOME").map(|p| PathBuf::from(p).join(".local/state")))
        .filter(|dir| dir.is_absolute())
        .ok_or("set HOME or XDG_STATE_HOME to an absolute private directory")?;
    let id = blake3::hash(root.as_os_str().as_encoded_bytes());
    Ok(state
        .join("architecture-waterfall")
        .join(format!("{id}.db")))
}

fn connect(path: &Path, flags: OpenFlags) -> Result<Connection> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let dir = path.parent().unwrap().symlink_metadata()?;
        if !dir.is_dir() || dir.permissions().mode() & 0o077 != 0 {
            return Err("field guide requires a private state directory (0700)".into());
        }
    }
    let db = Connection::open_with_flags(path, flags | OpenFlags::SQLITE_OPEN_NOFOLLOW)?;
    db.busy_timeout(Duration::from_secs(2))?;
    Ok(db)
}

fn write_note(root: &Path, key: &str, note: Option<&Note>, digest: &str) -> Result<()> {
    let path = database(root)?;
    let mut flags = OpenFlags::SQLITE_OPEN_READ_WRITE;
    if note.is_some() {
        let mut dir = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            dir.mode(0o700);
        }
        dir.recursive(true).create(path.parent().unwrap())?;
        flags |= OpenFlags::SQLITE_OPEN_CREATE;
    } else if !path.try_exists()? {
        return Ok(());
    }
    let mut db = connect(&path, flags)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    match tx.query_row("PRAGMA user_version", [], |row| row.get::<_, u32>(0))? {
        0 => tx.execute_batch(SCHEMA)?,
        1 => (),
        _ => return Err("unsupported field guide version".into()),
    }
    // Reinsert to keep newest-first lookup on the rowid index, including corrected advice.
    tx.execute("DELETE FROM notes WHERE key=?", [key])?;
    if let Some(n) = note {
        tx.execute(
            "INSERT INTO notes(key,fact,why,revisit,files,digest) VALUES(?,?,?,?,?,?)",
            params![
                key,
                n.fact,
                n.why,
                n.revisit,
                serde_json::to_string(&n.files)?,
                digest
            ],
        )?;
    }
    tx.commit()?;
    Ok(())
}

fn hash_file(root: &Path, name: &str, bytes: &mut u64) -> Result<Option<blake3::Hash>> {
    let relative = Path::new(name);
    if !relative
        .components()
        .all(|part| matches!(part, Component::Normal(_)))
    {
        return Err("expected a project-relative file without traversal".into());
    }
    let path = root.join(relative);
    if path.canonicalize()? != path || !path.symlink_metadata()?.is_file() {
        return Err("expected a regular project file without symlinks".into());
    }
    let file = fs::File::open(path)?;
    let metadata = file.metadata()?;
    if metadata.len() > MAX_FILE {
        return Err("source exceeds 2 MiB; bind a smaller source or decision record".into());
    }
    if metadata.len() > MAX_INPUT - *bytes {
        return Ok(None);
    }
    *bytes += metadata.len();
    let mut hash = blake3::Hasher::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        hash.update(&metadata.permissions().mode().to_le_bytes());
    }
    let mut reader = file.take(MAX_FILE + 1);
    hash.update_reader(&mut reader)?;
    if MAX_FILE + 1 - reader.limit() != metadata.len() {
        return Err("source changed during read".into());
    }
    Ok(Some(hash.finalize()))
}

#[derive(Default)]
struct Sources {
    hashes: HashMap<String, blake3::Hash>,
    bytes: u64,
}

impl Sources {
    fn digest(&mut self, root: &Path, files: &[String]) -> Result<Option<String>> {
        let mut combined = blake3::Hasher::new();
        for name in files {
            let hash = match self.hashes.get(name) {
                Some(h) => *h,
                None => {
                    let Some(h) = hash_file(root, name, &mut self.bytes)? else {
                        return Ok(None);
                    };
                    self.hashes.insert(name.clone(), h);
                    h
                }
            };
            combined.update(hash.as_bytes());
        }
        Ok(Some(combined.finalize().to_hex().to_string()))
    }
}

#[derive(Serialize)]
struct Note {
    key: String,
    fact: String,
    why: String,
    revisit: String,
    files: Vec<String>,
}

pub(crate) fn remember(
    root: &Path,
    key: &str,
    fact: &str,
    why: &str,
    revisit: &str,
    files: &[String],
) -> Result<()> {
    if !(1..=8).contains(&files.len())
        || [key, fact, why, revisit]
            .iter()
            .any(|s| s.trim().is_empty())
    {
        return Err("give a key, fact, reason, revisit condition and 1-8 evidence files".into());
    }
    let note = Note {
        key: key.into(),
        fact: fact.into(),
        why: why.into(),
        revisit: revisit.into(),
        files: files.to_vec(),
    };
    if key.len() > 96 || serde_json::to_vec(&note)?.len() > NOTE_LIMIT {
        return Err("use a key up to 96 bytes and a note up to 2048 JSON bytes".into());
    }
    let digest = Sources::default()
        .digest(root, files)?
        .ok_or("source files exceed 8 MiB")?;
    write_note(root, key, Some(&note), &digest)
}

pub(crate) fn forget(root: &Path, key: &str) -> Result<()> {
    write_note(root, key, None, "")
}

fn literal_terms(text: &str) -> Result<String> {
    if text.len() > 256 {
        return Err("query exceeds 256 bytes".into());
    }
    let terms: Vec<_> = text
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(|word| format!("\"{word}\""))
        .collect();
    if terms.is_empty() {
        return Err("provide search words or omit the query".into());
    }
    Ok(terms.join(" AND "))
}

#[derive(Default, Serialize)]
struct Context {
    notes: Vec<Note>,
    stale: Vec<String>,
    truncated: bool,
}

pub(crate) fn context(root: &Path, query: Option<&str>) -> Result<String> {
    let terms = query.map(literal_terms).transpose()?;
    let path = database(root)?;
    let mut out = Context::default();
    if !path.try_exists()? {
        return Ok(serde_json::to_string(&out)?);
    }
    let db = connect(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let mut stmt = db.prepare(if terms.is_some() {
        "SELECT key,fact,why,revisit,files,digest FROM notes WHERE id IN
         (SELECT rowid FROM terms WHERE terms MATCH ? ORDER BY rowid DESC LIMIT 25)
         ORDER BY id DESC"
    } else {
        "SELECT key,fact,why,revisit,files,digest FROM notes ORDER BY id DESC LIMIT 25"
    })?;
    let mut rows = stmt.query(rusqlite::params_from_iter(terms.iter()))?;
    let mut sources = Sources::default();
    let mut bytes = serde_json::to_vec(&out)?.len();
    while let Some(row) = rows.next()? {
        if out.notes.len() == MAX_NOTES || out.notes.len() + out.stale.len() == 24 {
            out.truncated = true;
            break;
        }
        let note = Note {
            key: row.get(0)?,
            fact: row.get(1)?,
            why: row.get(2)?,
            revisit: row.get(3)?,
            files: serde_json::from_str(row.get_ref(4)?.as_str()?)?,
        };
        let digest: String = row.get(5)?;
        let fresh = match sources.digest(root, &note.files) {
            Ok(Some(current)) => current == digest,
            Ok(None) => {
                out.truncated = true;
                break;
            }
            Err(_) => false,
        };
        bytes += 1 + if fresh {
            serde_json::to_vec(&note)?.len()
        } else {
            serde_json::to_vec(&note.key)?.len()
        };
        if bytes > OUTPUT_LIMIT {
            out.truncated = true;
            break;
        }
        if fresh {
            out.notes.push(note);
        } else {
            out.stale.push(note.key);
        }
    }
    Ok(serde_json::to_string(&out)?)
}
