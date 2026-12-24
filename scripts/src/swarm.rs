//! Host-only coordination. The trusted host chooses identities, keeps tokens private,
//! enforces the granted view in isolated workers, and confirms retirement before release.
//! Names are not authentication; workers must never have CLI or state-store access.

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::fs::File;
use std::io::{ErrorKind, Read};
use std::path::Path;

type Result<T, E = Box<dyn std::error::Error>> = std::result::Result<T, E>;
type Digest = [u8; 32];

const SCHEMA: &str = "
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS swarm_tokens (
    digest BLOB PRIMARY KEY
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS swarm_workers (
    reservation TEXT PRIMARY KEY NOT NULL,
    run TEXT NOT NULL, worker TEXT NOT NULL,
    token_hash BLOB NOT NULL REFERENCES swarm_tokens(digest),
    UNIQUE(run, worker)
);
CREATE TABLE IF NOT EXISTS swarm_claims (
    reservation TEXT NOT NULL REFERENCES swarm_workers(reservation) ON DELETE CASCADE,
    file INTEGER NOT NULL, name TEXT NOT NULL,
    reading INTEGER NOT NULL, writing INTEGER NOT NULL,
    fingerprint BLOB, note TEXT,
    PRIMARY KEY (reservation, file, name)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS swarm_resources ON swarm_claims(file, name);
CREATE TABLE IF NOT EXISTS swarm_contracts (
    run TEXT NOT NULL, id TEXT NOT NULL, path TEXT NOT NULL, rule_hash BLOB NOT NULL,
    PRIMARY KEY (run,id,path)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS swarm_membership ON swarm_contracts(path,id);
CREATE TABLE IF NOT EXISTS swarm_findings (
    seq INTEGER PRIMARY KEY, run TEXT NOT NULL, role TEXT NOT NULL,
    path TEXT NOT NULL, line INTEGER NOT NULL, kind TEXT NOT NULL,
    note TEXT NOT NULL, fingerprint BLOB NOT NULL,
    UNIQUE(run,role,path,line,kind)
);
CREATE INDEX IF NOT EXISTS swarm_recent ON swarm_findings(run,seq);";

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    Acquire {
        run: String,
        worker: String,
        token: Option<String>,
        read: Vec<String>,
        write: Vec<String>,
        #[serde(default)]
        uses: Vec<String>,
        #[serde(default)]
        defines: Vec<String>,
        #[serde(default)]
        capture_contracts: bool,
    },
    Probe {
        run: String,
        read: Vec<String>,
        write: Vec<String>,
        #[serde(default)]
        uses: Vec<String>,
        #[serde(default)]
        defines: Vec<String>,
    },
    Publish {
        run: String,
        worker: String,
        token: String,
        path: String,
        text: String,
    },
    Inbox {
        run: String,
        worker: String,
        token: String,
    },
    Find {
        run: String,
        role: String,
        path: String,
        line: usize,
        kind: String,
        note: String,
        version: String,
    },
    Board {
        run: String,
        files: Vec<String>,
    },
    Release {
        run: String,
        worker: String,
        token: String,
    },
    Cancel {
        run: String,
        worker: String,
        token: String,
    },
    Status {
        run: String,
    },
    Reservations {},
    ContractStamp {
        files: Vec<String>,
    },
}

fn id(name: &str) -> Result<()> {
    if !(1..=96).contains(&name.len())
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
        || matches!(name, "." | "..")
    {
        return Err(
            "expected a 1-96 byte run, worker or contract ID using A-Z a-z 0-9 _ . -".into(),
        );
    }
    Ok(())
}

fn file_name(name: &str) -> Result<()> {
    if name == "*"
        || !(1..=4096).contains(&name.len())
        || name.contains('\\')
        || name.chars().any(char::is_control)
        || (cfg!(windows) && name.contains(':'))
        || name
            .split('/')
            .any(|part| matches!(part, "" | "." | "..") || part.len() > 255)
    {
        return Err("expected a canonical project-relative file path".into());
    }
    Ok(())
}

fn open(root: &Path, name: &str) -> Result<Option<File>> {
    file_name(name)?;
    let mut path = root.to_path_buf();
    let mut parts = name.split('/').peekable();
    while let Some(part) = parts.next() {
        path.push(part);
        let meta = match path.symlink_metadata() {
            Ok(meta) => meta,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        if parts.peek().is_some() {
            if !meta.is_dir() {
                return Err("file parents must be real project directories".into());
            }
        } else if !meta.is_file() {
            return Err("expected a regular file, not a directory, link or device".into());
        }
    }
    let file = File::open(&path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || path.canonicalize()? != path {
        return Err("file changed while checking the grant".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let current = path.symlink_metadata()?;
        if meta.nlink() != 1 || meta.dev() != current.dev() || meta.ino() != current.ino() {
            return Err("cannot reserve an aliased or replaced file".into());
        }
    }
    Ok(Some(file))
}

fn fingerprint(file: File) -> Result<Digest> {
    let before = file.metadata()?;
    let mut hash = blake3::Hasher::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        hash.update(&before.permissions().mode().to_le_bytes());
    }
    let mut input = file.take(before.len().saturating_add(1));
    hash.update_reader(&mut input)?;
    let after = input.get_ref().metadata()?;
    if input.limit() != 1
        || before.modified()? != after.modified()?
        || before.permissions() != after.permissions()
    {
        return Err("file changed while reading the grant".into());
    }
    Ok(*hash.finalize().as_bytes())
}

// A missing creation target has a real baseline (None). An unsafe or unreadable
// path is never equivalent to that baseline. Hash each shared input once per call.
#[derive(Default)]
struct Snapshot(HashMap<String, Result<Option<Digest>>>);

impl Snapshot {
    fn matches(&mut self, root: &Path, name: &str, prior: Option<Digest>) -> bool {
        if !self.0.contains_key(name) {
            let now = open(root, name).and_then(|file| file.map(fingerprint).transpose());
            self.0.insert(name.to_owned(), now);
        }
        self.0[name].as_ref().is_ok_and(|now| *now == prior)
    }
}

// Invoked inside flow's plan transaction. Another run may contribute the
// same link; only changes to the effective project-wide union need a barrier.
pub(crate) fn set_contracts<'a>(
    db: &Connection,
    run: &str,
    links: impl IntoIterator<Item = (&'a str, &'a str, &'a str)>,
) -> Result<()> {
    db.execute_batch(SCHEMA)?;
    let mut additions = BTreeMap::new();
    for (path, name, rule) in links {
        let (_, paths) = additions.entry(name).or_insert_with(|| {
            (
                *blake3::hash(rule.as_bytes()).as_bytes(),
                std::collections::BTreeSet::new(),
            )
        });
        paths.insert(path);
    }

    let mut busy = db.prepare(
        "SELECT (EXISTS(SELECT 1 FROM swarm_claims WHERE file=0 AND name=?2)
              OR EXISTS(SELECT 1 FROM swarm_claims WHERE file=1 AND name=?3))
            AND NOT EXISTS(SELECT 1 FROM swarm_contracts
                           WHERE run<>?1 AND id=?2 AND path=?3 AND rule_hash=?4)",
    )?;
    let mut check = |name: &str, path: &str, digest: Digest| -> Result<()> {
        if busy.query_row(params![run, name, path, digest], |row| {
            row.get::<_, bool>(0)
        })? {
            return Err("cannot change a contract or file held by an active reservation".into());
        }
        Ok(())
    };
    let mut previous = db.prepare("SELECT id,path,rule_hash FROM swarm_contracts WHERE run=?")?;
    let mut rows = previous.query([run])?;
    let mut removals = Vec::new();
    while let Some(row) = rows.next()? {
        let name = row.get_ref(0)?.as_str()?;
        let path = row.get_ref(1)?.as_str()?;
        let digest: Digest = row.get(2)?;
        let unchanged = additions
            .get_mut(name)
            .is_some_and(|(next, paths)| *next == digest && paths.remove(path));
        if !unchanged {
            check(name, path, digest)?;
            removals.push((name.to_owned(), path.to_owned()));
        }
    }
    additions.retain(|_, (_, paths)| !paths.is_empty());
    for (&name, (digest, paths)) in &additions {
        for path in paths {
            check(name, path, *digest)?;
        }
    }
    if !removals.is_empty() {
        let mut delete =
            db.prepare("DELETE FROM swarm_contracts WHERE run=? AND id=? AND path=?")?;
        for (name, path) in removals {
            delete.execute(params![run, name, path])?;
        }
    }
    if !additions.is_empty() {
        let mut insert =
            db.prepare("INSERT INTO swarm_contracts(run,id,path,rule_hash) VALUES(?,?,?,?)")?;
        for (name, (digest, paths)) in additions {
            for path in paths {
                insert.execute(params![run, name, path, digest])?;
            }
        }
    }
    Ok(())
}

#[derive(Default)]
struct Mode {
    read: bool,
    write: bool,
}

type Grants = BTreeMap<String, Mode>;

fn grants(reads: Vec<String>, writes: Vec<String>) -> Result<Grants> {
    if reads.len() > 256 || writes.len() > 256 {
        return Err("too many resources in grant".into());
    }
    let mut requested = Grants::new();
    for (names, write) in [(reads, false), (writes, true)] {
        for name in names {
            let mode = requested.entry(name).or_default();
            let flag = if write {
                &mut mode.write
            } else {
                &mut mode.read
            };
            if *flag {
                return Err("duplicate resource in grant".into());
            }
            *flag = true;
        }
    }
    if requested.len() > 256 {
        return Err("grant exceeds 256 distinct paths or contract IDs".into());
    }
    Ok(requested)
}

fn add_linked_contracts(db: &Connection, files: &Grants, contracts: &mut Grants) -> Result<()> {
    // Explicit claims may extend this set, but no caller can omit a dependency
    // by starting a session without a plan or downgrading a write to a use.
    let mut links = db.prepare("SELECT DISTINCT id FROM swarm_contracts WHERE path=?")?;
    for (path, file) in files {
        file_name(path)?;
        let mut rows = links.query([path])?;
        while let Some(row) = rows.next()? {
            let mode = contracts.entry(row.get(0)?).or_default();
            mode.write |= file.write;
            mode.read = !mode.write;
            if contracts.len() > 256 {
                return Err("grant exceeds 256 business contracts".into());
            }
        }
    }
    Ok(())
}

// The stamp covers the effective rules and all members of each linked
// contract, not just visible files or links from the caller's own plan.
fn contract_stamp(db: &Connection, contracts: &Grants) -> Result<Option<String>> {
    let mut query = db.prepare(
        "SELECT DISTINCT path,rule_hash FROM swarm_contracts WHERE id=? ORDER BY path,rule_hash",
    )?;
    let mut hash = blake3::Hasher::new();
    hash.update(b"architecture-waterfall/contract-stamp/v1\0");
    let mut count = 0;
    for name in contracts.keys() {
        let mut rows = query.query([name])?;
        while let Some(row) = rows.next()? {
            count += 1;
            if count > 4096 {
                return Err("too many business-contract links to certify handoff".into());
            }
            let path = row.get_ref(0)?.as_str()?.as_bytes();
            let rule: Digest = row.get(1)?;
            for field in [name.as_bytes(), path] {
                hash.update(&(field.len() as u64).to_le_bytes());
                hash.update(field);
            }
            hash.update(&rule);
        }
    }
    Ok((count != 0).then(|| hash.finalize().to_string()))
}

fn claim(
    db: &Connection,
    root: &Path,
    reservation: Option<&str>,
    files: Grants,
    mut contracts: Grants,
) -> Result<Grants> {
    add_linked_contracts(db, &files, &mut contracts)?;
    reserve(db, root, reservation, true, &files)?;
    reserve(db, root, reservation, false, &contracts)?;
    Ok(contracts)
}

fn reserve(
    db: &Connection,
    root: &Path,
    reservation: Option<&str>,
    file: bool,
    requested: &Grants,
) -> Result<()> {
    if requested.is_empty() {
        return Ok(());
    }
    // Absent files can also collide as ancestor/descendant, e.g. lib vs lib/api.
    let mut conflict = db.prepare(
        "SELECT EXISTS(SELECT 1 FROM swarm_claims WHERE file=?1 AND (
            (name=?2 AND (writing OR ?3)) OR
            (?1 AND (instr(name, ?2||'/')=1 OR instr(?2, name||'/')=1))))",
    )?;
    let mut shared = db.prepare(
        "SELECT fingerprint FROM swarm_claims WHERE file=1 AND name=? AND NOT writing LIMIT 1",
    )?;
    let mut insert = db.prepare(
        "INSERT INTO swarm_claims(reservation,file,name,reading,writing,fingerprint)
         VALUES (?,?,?,?,?,?)",
    )?;
    for (name, mode) in requested {
        if !file {
            id(name)?;
        } else if name
            .match_indices('/')
            .any(|(i, _)| requested.contains_key(&name[..i]))
        {
            return Err("a file cannot also be a directory in the grant".into());
        }
        let busy: bool = conflict.query_row(params![file, name, mode.write], |r| r.get(0))?;
        if busy {
            return Err("file or business contract conflicts with an active reservation".into());
        }
        let source = if file { open(root, name)? } else { None };
        if file && source.is_none() && !mode.write {
            return Err("read-only grant requires an existing file".into());
        }
        // A second reader may join the exact same snapshot, never a new
        // version of a still-reserved input changed outside the coordinator.
        let prior: Option<Digest> = if file && !mode.write {
            shared.query_row([name], |r| r.get(0)).optional()?
        } else {
            None
        };
        if reservation.is_some() || prior.is_some() {
            let digest = source.map(fingerprint).transpose()?;
            if prior.is_some() && prior != digest {
                return Err("shared input changed since reservation".into());
            }
            if let Some(key) = reservation {
                insert.execute(params![key, file, name, mode.read, mode.write, digest])?;
            }
        }
    }
    Ok(())
}

fn token_hash(token: &str) -> Result<Digest> {
    if token.len() != 64
        || !token
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err("expected a private 32-byte lowercase hex token".into());
    }
    Ok(*blake3::hash(token.as_bytes()).as_bytes())
}

fn register(db: &Connection, run: &str, worker: &str, token: &str) -> Result<String> {
    id(run)?;
    id(worker)?;
    let digest = token_hash(token)?;
    // Only the digest survives release: a persisted host capability can never
    // be reused for a new generation, even under a different run or worker.
    if db.execute(
        "INSERT INTO swarm_tokens VALUES (?) ON CONFLICT DO NOTHING",
        [digest],
    )? == 0
    {
        return Err("reservation token was already used".into());
    }
    db.query_row(
        "INSERT INTO swarm_workers(reservation,run,worker,token_hash)
         VALUES(lower(hex(randomblob(16))),?,?,?) ON CONFLICT(run,worker) DO NOTHING
         RETURNING reservation",
        params![run, worker, digest],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(|| "worker already has an active reservation".into())
}

fn authorize(db: &Connection, run: &str, worker: &str, token: &str) -> Result<String> {
    id(run)?;
    id(worker)?;
    db.query_row(
        "SELECT reservation FROM swarm_workers WHERE run=? AND worker=? AND token_hash=?",
        params![run, worker, token_hash(token)?],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(|| "no matching active reservation".into())
}

// The host has positively ruled out dispatch. Either remove the exact
// registration, or fence its secret before a delayed acquire can commit.
fn cancel(db: &Connection, run: &str, worker: &str, token: &str) -> Result<()> {
    id(run)?;
    id(worker)?;
    let digest = token_hash(token)?;
    let removed = db.execute(
        "DELETE FROM swarm_workers WHERE run=? AND worker=? AND token_hash=?",
        params![run, worker, digest],
    )?;
    if removed == 0 {
        let mismatch: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM swarm_workers WHERE (run=? AND worker=?) OR token_hash=?)",
            params![run, worker, digest],
            |row| row.get(0),
        )?;
        if mismatch {
            return Err("cannot cancel a different active reservation".into());
        }
        db.execute(
            "INSERT INTO swarm_tokens VALUES (?) ON CONFLICT DO NOTHING",
            [digest],
        )?;
    }
    Ok(())
}

fn publish(db: &Connection, root: &Path, key: &str, path: &str, text: &str) -> Result<usize> {
    if text.trim().is_empty() || text.len() > 2048 || text.contains('\0') {
        return Err("expected a nonempty report of at most 2048 bytes".into());
    }
    let mut query = db.prepare(
        "SELECT name,fingerprint FROM swarm_claims WHERE reservation=?1 AND file AND reading
         AND NOT writing AND (?2='*' OR name=?2)",
    )?;
    let mut rows = query.query([key, path])?;
    let mut names = Vec::new();
    while let Some(row) = rows.next()? {
        let name = row.get_ref(0)?.as_str()?;
        let prior: Digest = row.get(1)?;
        let now = open(root, name).and_then(|file| file.map(fingerprint).transpose());
        if now.is_ok_and(|digest| digest == Some(prior)) {
            names.push(name.to_owned());
        }
    }
    if path != "*" && names.is_empty() {
        return Err("reports require a current read-only grant".into());
    }
    let mut update =
        db.prepare("UPDATE swarm_claims SET note=? WHERE reservation=? AND file AND name=?")?;
    for name in &names {
        update.execute([text, key, name])?;
    }
    Ok(names.len())
}

fn inbox(db: &Connection, root: &Path, run: &str, key: &str) -> Result<Value> {
    let mut query = db.prepare(
        "SELECT w.worker, src.name, src.note, src.fingerprint FROM swarm_claims src
         JOIN swarm_workers w ON w.reservation=src.reservation
         JOIN swarm_claims dst ON dst.name=src.name AND dst.fingerprint=src.fingerprint
         WHERE w.run=?1 AND src.reservation<>?2 AND dst.reservation=?2
           AND src.file AND src.reading AND NOT src.writing AND src.note IS NOT NULL
           AND dst.file AND dst.reading AND NOT dst.writing
         ORDER BY w.worker, src.name",
    )?;
    let mut rows = query.query(params![run, key])?;
    let mut snapshot = Snapshot::default();
    let mut notes = Vec::new();
    let mut encoded = Vec::new();
    let mut remaining = 64 * 1024 - 64; // Leave room for the envelope and newline.
    let mut truncated = false;
    while let Some(row) = rows.next()? {
        let path = row.get_ref(1)?.as_str()?;
        if !snapshot.matches(root, path, Some(row.get(3)?)) {
            continue;
        }
        let note = json!({"worker": row.get_ref(0)?.as_str()?, "path": path,
                          "text": row.get_ref(2)?.as_str()?});
        encoded.clear();
        serde_json::to_writer(&mut encoded, &note)?;
        if notes.len() == 32 || encoded.len() + 1 > remaining {
            truncated = true;
            break;
        }
        remaining -= encoded.len() + 1;
        notes.push(note);
    }
    let mut result = json!({"truncated":truncated});
    result["notes"] = Value::Array(notes);
    Ok(result)
}

fn source_version(file: &File) -> Result<String> {
    let s = file.metadata()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Ok(format!(
            "{}:{}:{}:{}",
            s.dev(),
            s.ino(),
            s.ctime(),
            s.ctime_nsec()
        ))
    }
    #[cfg(not(unix))]
    {
        Ok(format!("{:?}:{}", s.modified()?, s.len()))
    }
}

// Session findings survive a handoff, unlike the live reader-to-reader inbox.
// Only main can supply prose. Workers share typed source locations, not payloads.
fn board(db: &Connection, root: &Path, run: &str, files: Vec<String>) -> Result<Value> {
    id(run)?;
    let allowed = grants(files, vec![])?;
    let mut query = db.prepare(
        "SELECT role,path,line,kind,note,fingerprint FROM swarm_findings
         WHERE run=? ORDER BY seq DESC",
    )?;
    let mut rows = query.query([run])?;
    let mut out = Vec::new();
    let mut versions = HashMap::new();
    while let Some(row) = rows.next()? {
        let path = row.get_ref(1)?.as_str()?;
        if !allowed.contains_key(path) {
            continue;
        }
        if !versions.contains_key(path) {
            let current = open(root, path).ok().flatten().and_then(|f| {
                let version = source_version(&f).ok()?;
                Some((version, fingerprint(f).ok()?))
            });
            versions.insert(path.to_owned(), current);
        }
        let Some((version, hash)) = &versions[path] else {
            continue;
        };
        if *hash == row.get::<_, Digest>(5)? {
            out.push(json!({
                "role":row.get_ref(0)?.as_str()?, "path":path, "version":version,
                "line":row.get::<_,usize>(2)?, "kind":row.get_ref(3)?.as_str()?,
                "note":row.get_ref(4)?.as_str()?
            }));
            if out.len() == 24 {
                break;
            }
        }
    }
    Ok(json!({"findings":out}))
}

#[derive(Default, Serialize)]
struct Worker {
    worker: String,
    reservation: String,
    read: Vec<String>,
    write: Vec<String>,
    uses: Vec<String>,
    defines: Vec<String>,
    drift: Vec<String>,
}

fn status(db: &Connection, root: &Path, run: &str) -> Result<Value> {
    id(run)?;
    let mut snapshot = Snapshot::default();
    let mut owners =
        db.prepare("SELECT worker,reservation FROM swarm_workers WHERE run=? ORDER BY worker")?;
    let mut grants = db.prepare(
        "SELECT file,name,reading,writing,fingerprint FROM swarm_claims
         WHERE reservation=? ORDER BY name",
    )?;
    let mut workers = Vec::new();
    let mut owners = owners.query([run])?;
    while let Some(row) = owners.next()? {
        let mut worker = Worker {
            worker: row.get(0)?,
            reservation: row.get(1)?,
            ..Worker::default()
        };
        let mut claims = grants.query([&worker.reservation])?;
        while let Some(row) = claims.next()? {
            let name = row.get_ref(1)?.as_str()?;
            let (reads, writes) = if row.get::<_, bool>(0)? {
                if !snapshot.matches(root, name, row.get(4)?) {
                    worker.drift.push(name.into());
                }
                (&mut worker.read, &mut worker.write)
            } else {
                (&mut worker.uses, &mut worker.defines)
            };
            if row.get(2)? {
                reads.push(name.into());
            }
            if row.get(3)? {
                writes.push(name.into());
            }
        }
        workers.push(worker);
    }
    Ok(json!({"workers":workers}))
}

fn reservations(db: &Connection) -> Result<Value> {
    let mut query =
        db.prepare("SELECT run,worker,reservation FROM swarm_workers ORDER BY run,worker")?;
    let workers = query
        .query_map([], |row| {
            Ok(json!({
                "run": row.get_ref(0)?.as_str()?, "worker": row.get_ref(1)?.as_str()?,
                "reservation": row.get_ref(2)?.as_str()?
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"workers":workers}))
}

pub(crate) fn run(root: &Path, db: &mut Connection, request: Value) -> Result<Value> {
    let request: Request =
        serde_json::from_value(request).map_err(|_| "invalid swarm request fields")?;
    db.execute_batch(SCHEMA)?;
    let behavior = match request {
        Request::Acquire { .. }
        | Request::Publish { .. }
        | Request::Find { .. }
        | Request::Release { .. }
        | Request::Cancel { .. } => TransactionBehavior::Immediate,
        _ => TransactionBehavior::Deferred,
    };
    let tx = db.transaction_with_behavior(behavior)?;
    let result = match request {
        Request::Acquire {
            run,
            worker,
            token,
            read,
            write,
            uses,
            defines,
            capture_contracts,
        } => {
            let token = match token {
                Some(token) => token,
                None => {
                    let mut secret = [0; 32];
                    File::open("/dev/urandom")?.read_exact(&mut secret)?;
                    blake3::Hash::from(secret).to_string()
                }
            };
            let key = register(&tx, &run, &worker, &token)?;
            let claims = claim(
                &tx,
                root,
                Some(&key),
                grants(read, write)?,
                grants(uses, defines)?,
            )?;
            let mut reply = json!({"token": token, "reservation": key});
            if capture_contracts {
                reply["contractStamp"] = json!(contract_stamp(&tx, &claims)?);
            }
            reply
        }
        Request::Probe {
            run,
            read,
            write,
            uses,
            defines,
        } => {
            id(&run)?;
            claim(
                &tx,
                root,
                None,
                grants(read, write)?,
                grants(uses, defines)?,
            )?;
            json!({"ok":true})
        }
        Request::Publish {
            run,
            worker,
            token,
            path,
            text,
        } => {
            let key = authorize(&tx, &run, &worker, &token)?;
            let published = publish(&tx, root, &key, &path, &text)?;
            json!({"ok":true, "published":published})
        }
        Request::Find {
            run,
            role,
            path,
            line,
            kind,
            note,
            version,
        } => {
            id(&run)?;
            id(&role)?;
            id(&kind)?;
            if !(1..=1_048_576).contains(&line)
                || (role != "main" && !note.is_empty())
                || note.len() > 512
                || note.chars().any(char::is_control)
            {
                return Err("invalid shared finding".into());
            }
            let file = open(root, &path)?.ok_or("missing evidence")?;
            if version != source_version(&file)? {
                return Err("finding source changed before publication".into());
            }
            let hash = fingerprint(file)?;
            if source_version(&open(root, &path)?.ok_or("missing evidence")?)? != version {
                return Err("finding source changed during publication".into());
            }
            tx.execute(
                "INSERT OR REPLACE INTO swarm_findings(run,role,path,line,kind,note,fingerprint)
                 VALUES(?,?,?,?,?,?,?)",
                params![run, role, path, line, kind, note, hash],
            )?;
            tx.execute(
                "DELETE FROM swarm_findings WHERE seq <=
                 (SELECT seq FROM swarm_findings ORDER BY seq DESC LIMIT 1 OFFSET 2048)",
                [],
            )?;
            json!({"posted":true})
        }
        Request::Board { run, files } => board(&tx, root, &run, files)?,
        Request::Inbox { run, worker, token } => {
            let key = authorize(&tx, &run, &worker, &token)?;
            inbox(&tx, root, &run, &key)?
        }
        Request::Release { run, worker, token } => {
            let key = authorize(&tx, &run, &worker, &token)?;
            tx.execute("DELETE FROM swarm_workers WHERE reservation=?", [&key])?;
            json!({"ok":true})
        }
        Request::Cancel { run, worker, token } => {
            cancel(&tx, &run, &worker, &token)?;
            json!({"ok":true})
        }
        Request::Status { run } => status(&tx, root, &run)?,
        Request::Reservations {} => reservations(&tx)?,
        Request::ContractStamp { files } => {
            let mut linked = Grants::new();
            add_linked_contracts(&tx, &grants(files, vec![])?, &mut linked)?;
            json!({"contractStamp": contract_stamp(&tx, &linked)?})
        }
    };
    tx.commit()?;
    Ok(result)
}
