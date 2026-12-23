"""Single-use physical copy owned by the protected overlap caller. No CLI."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
import re
import secrets
import shutil
import stat
import subprocess
import tarfile
import time

from docker_engine_controller import Blocked, require
from native_handoff import digest
import native_postgres as pg
from native_source import DockerSource, _docker


# docker exec can outlive its CLI. Have the source shell wait for this exact
# invocation and publish a private receipt only once the bounded child exits.
_CAPTURE = """
set -eu
umask 077
dir=/tmp/$PGAPPNAME
mkdir "$dir"
status=0
/usr/bin/timeout -s KILL 1790 "$@" || status=$?
mkdir "$dir/exited"
exit "$status"
"""

_CONFIRM = """
set -eu
dir=/tmp/$1
for i in 1 2 3 4 5; do
    [ ! -L "$dir" ] && [ -d "$dir/exited" ] && break
    sleep 1
done
[ ! -L "$dir" ] && [ "$(stat -c '%u:%g:%a' "$dir")" = 0:0:700 ]
[ ! -L "$dir/exited" ] && [ "$(stat -c '%u:%g:%a' "$dir/exited")" = 0:0:700 ]
rmdir "$dir/exited" "$dir"
"""


def _private_gid():
    import grp
    return grp.getgrnam(pg.ACCOUNT).gr_gid


def _sync(directory):
    fd = os.open(directory, os.O_DIRECTORY | os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _run(command, check, seconds, consume=None):
    """Keep checking the owner even when stdout stalls or the child hangs."""
    deadline = time.monotonic() + seconds
    with ThreadPoolExecutor(max_workers=1) as pool:
        child = subprocess.Popen(command, stdin=subprocess.DEVNULL,
                                 stdout=subprocess.PIPE if consume else subprocess.DEVNULL,
                                 stderr=subprocess.DEVNULL, env={'PATH': '/usr/bin:/bin'})
        try:
            if consume:
                task = pool.submit(consume, child.stdout)
                while not task.done():
                    require(time.monotonic() < deadline)
                    try:
                        task.result(timeout=3)
                    except TimeoutError:
                        check()
                task.result()
            while True:
                require(time.monotonic() < deadline)
                try:
                    require(child.wait(timeout=2) == 0)
                    break
                except subprocess.TimeoutExpired:
                    check()
        except BaseException:
            child.kill()
            child.wait(timeout=5)
            raise
        finally:
            if consume:
                child.stdout.close()
    check()


def _extract(stream, data, cap, uid, gid):
    # PG15 emits simple tar records. Reject extensions before tarfile can
    # allocate a payload for an extended header or apply path overrides.
    seen = set()
    budget = cap
    directories = {data}
    # Charge directories and round files to at least a 4 KiB block, separately
    # from the wire cap. The storage review also reserves filesystem overhead.
    block_size = max(4096, getattr(data.stat(), 'st_blksize', 4096))
    allocated = 2 * block_size

    def read(count):
        nonlocal budget
        budget -= count
        require(budget >= 0)
        block = stream.read(count)
        require(len(block) == count)
        return block

    while True:
        header = read(512)
        if not any(header):
            require(not any(read(512)))
            while block := stream.read(512):
                budget -= len(block)
                require(len(block) == 512 and budget >= 0 and not any(block))
            break
        item = tarfile.TarInfo.frombuf(header, 'utf8', 'strict')
        name = item.name.removeprefix('./')
        parts = name.split('/')
        require(item.type in (tarfile.REGTYPE, tarfile.AREGTYPE, tarfile.DIRTYPE)
                and parts[0] not in ('standby.signal', 'recovery.signal', 'postmaster.pid')
                and (parts[0] != 'tablespace_map' or
                     (name == 'tablespace_map' and item.isfile() and item.size == 0))
                and (name != 'PG_VERSION' or item.size == 3)
                and not item.linkname and name not in seen and len(seen) < 250000
                and len(parts) <= 64 and all(part not in ('', '.', '..') for part in parts)
                and '\\' not in name and ':' not in name and 0 <= item.size <= budget)
        seen.add(name)
        path = data / name
        parent = data
        for part in parts if item.isdir() else parts[:-1]:
            parent /= part
            if parent not in directories:
                allocated += block_size
                require(allocated <= cap)
                parent.mkdir(mode=0o700)
                directories.add(parent)
        if item.isdir():
            require(not item.size)
            continue
        allocated += (item.size + block_size - 1) // block_size * block_size
        require(allocated <= cap)
        if name == 'backup_manifest':
            require(item.size <= 32 << 20)
        with path.open('xb') as output:
            remaining = item.size
            while remaining:
                chunk = read(min(remaining, 1 << 20))
                output.write(chunk)
                remaining -= len(chunk)
            output.flush()
            path.chmod(0o600)
            os.chown(path, uid, gid)
            os.fsync(output.fileno())
        read(-item.size % 512)  # PG15 does not always zero the unused bytes.
    require({'PG_VERSION', 'backup_manifest', 'backup_label', 'global/pg_control'} <= seen
            and (data / 'PG_VERSION').read_bytes() == b'15\n')
    for directory in directories:
        directory.chmod(0o700)
        os.chown(directory, uid, gid)
        _sync(directory)


def _snapshot(data, check):
    """Pin the verified tree until startup. Only the root is renamed."""
    records = {}
    next_check = time.monotonic() + 2

    def visit(directory):
        nonlocal next_check
        with os.scandir(directory) as entries:
            for entry in entries:
                if time.monotonic() >= next_check:
                    check()
                    next_check = time.monotonic() + 2
                info = os.lstat(entry.path)
                require(stat.S_ISDIR(info.st_mode) or
                        (stat.S_ISREG(info.st_mode) and info.st_nlink == 1))
                records[os.path.relpath(entry.path, data)] = (
                    info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_gid,
                    info.st_size, info.st_ctime_ns, info.st_mtime_ns)
                if stat.S_ISDIR(info.st_mode):
                    visit(entry.path)

    root = data.lstat()
    require(stat.S_ISDIR(root.st_mode))
    visit(data)
    records['.'] = root.st_dev, root.st_ino, root.st_uid, root.st_gid, root.st_mode
    return records


def _manifest(data):
    raw = (data / 'backup_manifest').read_bytes()
    value = json.loads(raw)
    require(value['PostgreSQL-Backup-Manifest-Version'] == 1 and value['Files']
            and all(entry.get('Checksum-Algorithm') == 'SHA256' for entry in value['Files']))
    wal, = value['WAL-Ranges']

    def lsn(key):
        value = wal[key]
        require(re.fullmatch('[0-9A-F]{1,8}/[0-9A-F]{1,8}', value))
        high, low = value.split('/')
        return (int(high, 16) << 32) + int(low, 16)

    require(0 < wal['Timeline'] <= 0xffffffff and lsn('End-LSN') > lsn('Start-LSN'))
    return hashlib.sha256(raw).hexdigest()


def _verify(data):
    properties = [f'RootImage={pg.IMAGE}', f'BindReadOnlyPaths={data}:{pg.GUEST}',
                  f'BindReadOnlyPaths={pg.CONFIG}/passwd:/etc/passwd',
                  f'BindReadOnlyPaths={pg.CONFIG}/group:/etc/group',
                  f'User={pg.ACCOUNT}', f'Group={pg.ACCOUNT}', 'PrivateNetwork=yes',
                  'ProtectSystem=strict', 'PrivateDevices=yes', 'ProtectHome=yes',
                  'PrivateTmp=yes', 'NoNewPrivileges=yes', 'CapabilityBoundingSet=',
                  'RestrictAddressFamilies=AF_UNIX', 'MountAPIVFS=yes',
                  'RuntimeMaxSec=25', 'KillMode=control-group']
    return ['/usr/bin/systemd-run', '--quiet', '--wait', '--collect', '--service-type=exec',
            *['--property=' + prop for prop in properties],
            '/usr/local/bin/pg_verifybackup', '--quiet', pg.GUEST]


class PhysicalBackup:
    def __init__(self, source, maximum_bytes):
        require(type(source) is DockerSource and type(maximum_bytes) is int and maximum_bytes > 0)
        self.source = source
        self.owner = source._owner
        self.pin = source._pin.copy()
        self.container = source._containers['postgres'][0]
        self.cap = maximum_bytes
        self.stage = pg.DATA.parent / ('.physical-' + self.owner[2])
        self.data = self.stage / 'data'
        self.state = 'fresh'

    def capture(self, original, checkpoint, check):
        require(self.state == 'fresh' and original == self.owner)
        self.state = 'quarantined'
        self.checkpoint = digest(checkpoint)
        check()
        require(pg.DATA.parent.resolve(strict=True) == pg.DATA.parent)
        pin, uid, _ = pg.preflight(before_capture=True)
        pg.check_identity(self.pin, pin)
        gid = _private_gid()
        require(shutil.disk_usage(pg.DATA.parent).free >= self.cap)
        self.source._inspect()
        self.stage.mkdir(mode=0o700)
        _sync(self.stage.parent)
        self.data.mkdir(mode=0o700)
        name = 'sabalan-copy-' + secrets.token_hex(16)
        cmd = ['/usr/bin/docker', '--host=unix:///var/run/docker.sock', 'exec', self.container,
               '/usr/bin/env', '-i', 'PATH=/usr/local/bin:/usr/bin:/bin', 'PGCONNECT_TIMEOUT=3',
               'PGAPPNAME=' + name, '/bin/sh', '-c', _CAPTURE, 'capture',
               '/usr/local/bin/pg_basebackup', '-w', '-h', '/var/run/postgresql', '-p', '5432',
               '-U', pin['operator'], '-Ft', '-D', '-', '-X', 'fetch', '--checkpoint=fast',
               '--manifest-checksums=SHA256']
        check()
        try:
            _run(cmd, check, 1800, lambda stream: _extract(stream, self.data, self.cap, uid, gid))
        finally:
            try:
                _docker('exec', self.container, '/usr/bin/env', '-i', 'PATH=/usr/bin:/bin',
                        '/bin/sh', '-c', _CONFIRM, 'confirm', name)
            except Exception as error:
                raise Blocked(f'source exit unconfirmed: {name}') from error
        self.source._inspect()
        _sync(self.stage)
        self.manifest = _manifest(self.data)
        self.state = 'captured'
        return self.manifest

    def verify_backup(self, original, checkpoint, manifest, check):
        require(self.state == 'captured')
        self.state = 'quarantined'
        require(original == self.owner and checkpoint == self.checkpoint
                and manifest == self.manifest == _manifest(self.data))
        self.snapshot = _snapshot(self.data, check)
        check()
        _run(_verify(self.data), check, 25)
        require(_manifest(self.data) == manifest and not os.path.lexists(pg.DATA))
        # PG15 may emit an empty map for a cluster without tablespaces.
        # Verify it in place, then omit only that empty file from startup.
        mapping = self.data / 'tablespace_map'
        if os.path.lexists(mapping):
            info = mapping.lstat()
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size == 0)
            check()
            mapping.unlink()
            self.snapshot.pop('tablespace_map')
            _sync(self.data)
        check()
        self.data.rename(pg.DATA)
        _sync(self.stage)
        _sync(pg.DATA.parent)
        self.state = 'verified'
        return manifest

    def revalidate(self, original, manifest, check):
        check()
        require(self.state == 'verified' and original == self.owner
                and _snapshot(pg.DATA, check) == self.snapshot
                and manifest == self.manifest == _manifest(pg.DATA))
        check()
        return manifest
