"""Extract only regular files and directories from pinned Linux tool packages."""
import os
from pathlib import Path
import shutil
import stat
import sys
import tarfile
import zipfile


class Package:
    def __init__(self, destination):
        self.destination = Path(destination)
        self.top = None
        self.remaining = 2 * 1024**3
        self.count = 0

    def add(self, name, size, mode, stream):
        parts = name.rstrip('/').split('/')
        self.count += 1
        if (len(name) > 1024 or self.count > 100000 or not 0 <= size <= self.remaining or
                any(p in ('', '.', '..') or '\\' in p for p in parts)):
            raise ValueError('Invalid or oversized tool package')
        self.top = self.top or parts[0]
        if parts[0] != self.top or (len(parts) == 1 and stream):
            raise ValueError('Expected a single package directory')
        if not stream:
            return
        self.remaining -= size
        target = self.destination.joinpath(*parts[1:])
        target.parent.mkdir(parents=True, exist_ok=True)
        with stream, target.open('xb') as out:
            shutil.copyfileobj(stream, out, 1024 * 1024)
            if out.tell() != size:
                raise ValueError('Truncated package member')
        target.chmod(0o700 if mode & 0o111 else 0o600)


if __name__ == '__main__':
    os.umask(0o077)
    archive, destination = sys.argv[1:]
    package = Package(destination)
    if archive.endswith('.zip'):
        with zipfile.ZipFile(archive) as z:
            for entry in z.infolist():
                mode = entry.external_attr >> 16
                if stat.S_IFMT(mode) not in (0, stat.S_IFDIR, stat.S_IFREG):
                    raise ValueError('Linked or special ZIP member')
                package.add(entry.filename, entry.file_size, mode, None if entry.is_dir() else z.open(entry))
    else:
        with tarfile.open(archive, 'r|*') as t:
            for entry in t:
                if not (entry.isdir() or entry.isfile()):
                    raise ValueError('Linked or special TAR member')
                package.add(entry.name, entry.size, entry.mode, t.extractfile(entry) if entry.isfile() else None)
