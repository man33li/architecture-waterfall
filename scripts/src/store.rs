use rusqlite::{Connection, OpenFlags};
use std::path::{Path, PathBuf};
use std::time::Duration;
use std::{env, fs};

type Result<T, E = Box<dyn std::error::Error>> = std::result::Result<T, E>;

pub(crate) fn database(root: &Path) -> Result<PathBuf> {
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

pub(crate) fn connect(path: &Path, flags: OpenFlags) -> Result<Connection> {
    let parent = path.parent().ok_or("missing database directory")?;
    if flags.contains(OpenFlags::SQLITE_OPEN_CREATE) {
        let mut dir = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            dir.mode(0o700);
        }
        dir.recursive(true).create(parent)?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let dir = parent.symlink_metadata()?;
        if !dir.is_dir() || dir.permissions().mode() & 0o077 != 0 {
            return Err("field guide requires a private state directory (0700)".into());
        }
    }
    let db = Connection::open_with_flags(path, flags | OpenFlags::SQLITE_OPEN_NOFOLLOW)?;
    db.busy_timeout(Duration::from_secs(2))?;
    Ok(db)
}

pub(crate) fn open(root: &Path) -> Result<Connection> {
    let path = database(root)?.with_extension("factory.db");
    connect(
        &path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
    )
}
