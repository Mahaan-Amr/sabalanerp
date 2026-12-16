"""Offline metadata evidence only. No restore, transfer or admission capability."""
import functools
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tarfile

from docker_engine_controller import Blocked, require

DOCKER = 'var/lib/docker'
CONTAINERD = 'var/lib/containerd'
BLOBS = CONTAINERD + '/io.containerd.content.v1.content/blobs/sha256'
OVERLAY = CONTAINERD + '/io.containerd.snapshotter.v1.overlayfs'
SNAPSHOTS = OVERLAY + '/snapshots'
VOLUMES = DOCKER + '/volumes'
UNITS = ('docker.service', 'docker.socket', 'containerd.service')
ROOTS = (DOCKER, CONTAINERD, 'etc/docker', 'etc/containerd',
         'etc/default/docker', 'etc/default/containerd',
         *('etc/systemd/system/' + unit + '.d' for unit in UNITS))


def _identity(s):
    return [s.st_dev, s.st_ino, s.st_uid, s.st_gid, s.st_mode, s.st_size,
            s.st_nlink, getattr(s, 'st_rdev', None), s.st_mtime_ns, s.st_ctime_ns if os.name == 'posix' else 0]


class _Digest:
    def __init__(self, guard, destination=None):
        self.guard = guard
        self.destination = destination
        self.hash = hashlib.sha256()

    def write(self, data):
        self.guard()
        self.hash.update(data)
        if self.destination:
            require(self.destination.write(data) == len(data))


def _read_only(path):
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0)
    return os.fdopen(os.open(path, flags), 'rb')


def _render(root, ids, guard, destination=None, *, inventory):
    stream = _Digest(guard, destination)
    counts = dict(blobs=0, blob_bytes=0, snapshots=0, volumes=0)

    def visit(path):
        if len(inventory) % 512 == 0:
            guard()
        name = path.relative_to(root).as_posix()
        s = path.lstat()
        if name == VOLUMES + '/backingFsBlockDev':
            require(stat.S_ISBLK(s.st_mode) and stat.S_IMODE(s.st_mode) == 0o600
                    and s.st_uid == s.st_gid == 0 and s.st_nlink == 1
                    and s.st_rdev == path.parent.lstat().st_dev)
            inventory[name] = ['backing-device', _identity(s)]
            return
        require(stat.S_ISREG(s.st_mode) or stat.S_ISDIR(s.st_mode))
        kind = 'metadata'
        if name == BLOBS.rsplit('/', 1)[0]:
            require([child.name for child in path.iterdir()] == ['sha256'])
        if name.startswith(BLOBS + '/'):
            require(stat.S_ISREG(s.st_mode) and re.fullmatch('[a-f0-9]{64}', path.name))
            counts['blobs'] += 1
            counts['blob_bytes'] += s.st_size
            kind = 'blob'
        elif name.startswith(SNAPSHOTS + '/'):
            require(stat.S_ISDIR(s.st_mode) and re.fullmatch('[0-9]+', path.name))
            counts['snapshots'] += 1
            kind = 'snapshot'
        elif name.startswith(VOLUMES + '/') and path.name == '_data':
            require(stat.S_ISDIR(s.st_mode))
            counts['volumes'] += 1
            kind = 'volume'
        inventory[name] = [kind, _identity(s)]
        if kind != 'metadata':
            return
        info = tarfile.TarInfo(name)
        info.mode, info.uid, info.gid = stat.S_IMODE(s.st_mode), s.st_uid, s.st_gid
        info.mtime = int(s.st_mtime)
        if stat.S_ISDIR(s.st_mode):
            info.type = tarfile.DIRTYPE
            tar.addfile(info)
            for child in sorted(path.iterdir()):
                visit(child)
        else:
            info.size = s.st_size
            with _read_only(path) as source:
                require(os.path.samestat(os.fstat(source.fileno()), s))
                tar.addfile(info, source)
        require(_identity(path.lstat()) == _identity(s))

    with tarfile.open(fileobj=stream, mode='w|', bufsize=1024 * 1024) as tar:
        for name in ROOTS:
            path = root / name
            if path.exists():
                visit(path)
        containers = DOCKER + '/containers'
        require(ids and len(set(ids)) == len(ids)
                and all(re.fullmatch('[a-f0-9]{64}', cid) for cid in ids)
                and {p.name for p in (root / containers).iterdir()} == set(ids))
        mandatory = [DOCKER + '/engine-id', DOCKER + '/network/files/local-kv.db',
                     VOLUMES + '/metadata.db', OVERLAY + '/metadata.db',
                     CONTAINERD + '/io.containerd.metadata.v1.bolt/meta.db']
        for cid in ids:
            mandatory.extend(f'{containers}/{cid}/{file}'
                             for file in ('config.v2.json', 'hostconfig.json'))
        require(all(name in inventory and stat.S_ISREG(inventory[name][1][4])
                    and inventory[name][1][5] > 0 for name in mandatory))
        require(counts['blobs'] and counts['snapshots']
                and any(p.startswith(DOCKER + '/buildkit/') for p in inventory))
        data = json.dumps(inventory, sort_keys=True, separators=(',', ':')).encode()
        info = tarfile.TarInfo('inventory.json')
        info.size = len(data)
        tar.addfile(info, io.BytesIO(data))
    return dict(sha256=stream.hash.hexdigest(), complete_recovery=False, **counts)


def _under_root(path):
    return any(path == '/' + prefix or path.startswith('/' + prefix + '/') for prefix in ROOTS)


def _offline(root, guard):
    guard()
    proc = root / 'proc'
    require((proc / '1').is_dir())
    for unit in UNITS:
        result = subprocess.run(
            ['/usr/bin/systemctl', 'show', '-p', 'LoadState,ActiveState,SubState', unit],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            timeout=5, env={'LC_ALL': 'C'})
        require(result.returncode == 0 and set(result.stdout.splitlines()) ==
                {b'LoadState=masked', b'ActiveState=inactive', b'SubState=dead'})
    mounts = (proc / 'self/mountinfo').read_text(errors='replace').splitlines()
    require(mounts and all(len(row.split()) >= 5 and not _under_root(row.split()[4])
                           for row in mounts))
    for index, process in enumerate(proc.iterdir()):
        if index % 128 == 0:
            guard()
        if not process.name.isdecimal():
            continue
        try:
            name = (process / 'comm').read_text(errors='replace').strip()
            require(not name.startswith(('dockerd', 'containerd', 'docker-proxy')))
            with (process / 'maps').open(errors='replace') as maps:
                for line in maps:
                    fields = line.split(maxsplit=5)
                    if len(fields) == 6 and fields[1].endswith('w-s'):
                        require(not _under_root(fields[5].strip()))
            for fd in (process / 'fd').iterdir():
                try:
                    if _under_root(os.readlink(fd)):
                        flags = (process / 'fdinfo' / fd.name).read_text()
                        match = re.search(r'^flags:\s+([0-7]+)$', flags, re.M)
                        require(match and int(match[1], 8) & os.O_ACCMODE == os.O_RDONLY)
                except FileNotFoundError:
                    require(not fd.is_symlink())
        except FileNotFoundError:
            require(not process.exists())
    guard()


def _protected(fn):
    @functools.wraps(fn)
    def checked(directory, *args, **kwargs):
        try:
            root = kwargs.get('root', Path('/'))
            require(directory.is_absolute() and directory.resolve(strict=True) == directory)
            require(root.is_absolute() and root.resolve(strict=True) == root)
            for name in ROOTS:
                source = root / name
                require(source.resolve() == source and not directory.is_relative_to(source))
            if os.name == 'posix':
                s = directory.lstat()
                require(s.st_uid == os.geteuid() and stat.S_IMODE(s.st_mode) == 0o700)
                if root == Path('/'):
                    require(os.geteuid() == 0)
                    for parent in directory.parents:
                        p = parent.lstat()
                        require(p.st_uid == 0 and not p.st_mode & 0o022)
            return fn(directory, *args, **kwargs)
        except (OSError, ValueError, tarfile.TarError):
            raise Blocked('Cold evidence unavailable') from None
    return checked


@_protected
def capture_cold(directory, *, guard, container_ids, root=Path('/')):
    """guard must reassert original supervised owner, live journal, deadline and drained writers."""
    _offline(root, guard)
    path = directory / 'cold.tar'
    with os.fdopen(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'wb') as out:
        receipt = _render(root, container_ids, guard, out, inventory={})
        out.flush()
        os.fsync(out.fileno())
        created = os.fstat(out.fileno())
    if os.name == 'posix':
        fd = os.open(directory, os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    require(os.path.samestat(created, path.lstat()))
    receipt['archive'] = _identity(path.lstat())
    return verify_cold(directory, receipt, guard=guard, container_ids=container_ids, root=root)


@_protected
def verify_cold(directory, evidence, *, guard, container_ids, root=Path('/')):
    """Recompare unchanged offline sources and read back the pinned private archive."""
    _offline(root, guard)
    path = directory / 'cold.tar'
    s = path.lstat()
    require(stat.S_ISREG(s.st_mode) and s.st_nlink == 1)
    if os.name == 'posix':
        require(s.st_uid == os.geteuid() and stat.S_IMODE(s.st_mode) == 0o600)
    inventory = {}
    actual = _render(root, container_ids, guard, inventory=inventory)
    with _read_only(path) as source:
        require(os.path.samestat(os.fstat(source.fileno()), s))
        actual['archive'] = _identity(s)
        digest = hashlib.sha256()
        while chunk := source.read(1024 * 1024):
            guard()
            digest.update(chunk)
    require(actual == evidence and actual['sha256'] == digest.hexdigest())
    require(actual['archive'] == _identity(path.lstat()))
    _offline(root, guard)
    for name in ROOTS:
        require((root / name).exists() == (name in inventory))
    for index, (name, (_, identity)) in enumerate(inventory.items()):
        if index % 512 == 0:
            guard()
        require(_identity((root / name).lstat()) == identity)
    require(actual['archive'] == _identity(path.lstat()))
    return actual
