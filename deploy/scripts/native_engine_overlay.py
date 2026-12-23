"""Read-only discovery and offline writable-layer evidence. No restore or admission."""
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import select

from docker_engine_controller import Blocked, require
from native_engine_cold import DOCKER, SNAPSHOTS, _identity, _offline, _protected, _read_only, _Digest

KEY = r'[A-Za-z0-9][A-Za-z0-9._:-]*'
BASE = '/' + re.escape(SNAPSHOTS)
LOWER = BASE + r'/[1-9][0-9]*/fs'
MOUNT = (r'mount -t overlay overlay /nonexistent -o workdir=' + BASE +
         r'/([1-9][0-9]*)/work,upperdir=' + BASE + r'/\1/fs,lowerdir=' +
         LOWER + r'(?::' + LOWER + r')*(?:,index=off)?')


def _sha(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def _ids(container_ids):
    ids = sorted(container_ids)
    require(len(ids) == len(set(ids)) == 6 and all(re.fullmatch('[a-f0-9]{64}', i) for i in ids))
    return ids


def _directory_pin(path):
    require(path.resolve(strict=True) == path)
    s = path.lstat()
    require(stat.S_ISDIR(s.st_mode))
    return [s.st_dev, s.st_ino]


def _snapshot_pins(root, guard):
    base = root / SNAPSHOTS
    pins = {}
    for index, path in enumerate(base.iterdir()):
        if index % 128 == 0:
            guard()
        require(re.fullmatch('[1-9][0-9]*', path.name))
        pins[path.name] = [_directory_pin(path), _directory_pin(path / 'fs')]
    return pins


def discover_writable(*, guard, container_ids, root=Path('/')):
    """Before stop, bind the caller's six project IDs and every other Active key."""
    def ctr(*args):
        guard()
        result = subprocess.run(['/usr/bin/ctr', '-n', 'moby', 'snapshots', *args],
                                stdin=subprocess.DEVNULL, capture_output=True,
                                timeout=10, env={'LC_ALL': 'C'})
        require(result.returncode == 0 and not result.stderr)
        return result.stdout.decode('ascii').strip()

    def sample():
        ids = _ids(container_ids)
        pins = _snapshot_pins(root, guard)
        rows = ctr('ls').splitlines()
        require(rows and rows[0].split() == ['KEY', 'PARENT', 'KIND'])
        entries = {}
        seen = set()
        for row in rows[1:]:
            fields = row.split()
            require(len(fields) in (2, 3) and fields[-1] in ('Active', 'View', 'Committed'))
            key = fields[0]
            require(key not in seen)
            seen.add(key)
            if fields[-1] != 'Active':
                continue
            require(re.fullmatch(KEY, key))
            description = ctr('mounts', '/nonexistent', key)
            match = re.fullmatch(MOUNT, description)
            require(match)
            number = match[1]
            require(number in pins)
            entries[key] = dict(parent=fields[1:-1], number=number, mount=_sha(description),
                                pin=pins[number][1])
        require(set(ids) <= entries.keys())
        require(len({tuple(e['pin']) for e in entries.values()}) == len(entries))
        return dict(ids=ids, entries=entries, snapshots=pins)

    try:
        inventory = sample()
        require(inventory == sample())
        guard()
        return dict(**inventory, sha256=_sha(inventory))
    except (OSError, ValueError, subprocess.SubprocessError):
        raise Blocked('Writable inventory unavailable') from None


def _scan(root, inventory, ids, guard):
    require(isinstance(inventory, dict))
    entries = inventory.get('entries')
    pins = _snapshot_pins(root, guard)
    require(isinstance(entries, dict) and inventory.get('ids') == _ids(ids)
            and inventory.get('snapshots') == pins
            and inventory.get('sha256') == _sha(dict(ids=inventory['ids'], entries=entries, snapshots=pins))
            and set(ids) <= entries.keys())
    containers = root / DOCKER / 'containers'
    require(containers.resolve(strict=True) == containers
            and {p.name for p in containers.iterdir()} == set(ids))
    files = {}
    roots = []

    def visit(path):
        if len(files) % 512 == 0:
            guard()
        s = path.lstat()
        files[path.relative_to(root).as_posix()] = _identity(s)
        if stat.S_ISDIR(s.st_mode):
            for child in path.iterdir():
                visit(child)
        else:
            require(stat.S_ISREG(s.st_mode))
            links[s.st_dev, s.st_ino, s.st_nlink] += 1

    for key, entry in sorted(entries.items()):
        require(re.fullmatch(KEY, key) and isinstance(entry, dict))
        number = entry.get('number')
        require(isinstance(number, str) and re.fullmatch('[1-9][0-9]*', number)
                and number in pins and pins[number][1] == entry.get('pin'))
        name = f'{SNAPSHOTS}/{number}/fs'
        require(name not in roots)
        roots.append(name)
        links = Counter()
        visit(root / name)
        require(all(count == nlink for (_, _, nlink), count in links.items()))
    return roots, _sha(files)


def _render(root, inventory, container_ids, guard, destination=None):
    roots, source = _scan(root, inventory, container_ids, guard)
    stream = _Digest(guard, destination)
    # PAX retains ns timestamps. Remove unstable access/change times and PID header names.
    args = ['/usr/bin/tar', '--create', '--file=-', '--format=pax', '--numeric-owner',
            '--sort=name', '--xattrs', '--xattrs-include=*',
            '--pax-option=exthdr.name=%d/PaxHeaders/%f,delete=atime,delete=ctime', '--', *roots]
    with subprocess.Popen(args, cwd=root, env={'LC_ALL': 'C'}, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
        try:
            pipes = [proc.stdout, proc.stderr]
            while pipes:
                guard()
                for pipe in select.select(pipes, [], [], 1)[0]:
                    chunk = os.read(pipe.fileno(), 1024 * 1024)
                    if not chunk:
                        pipes.remove(pipe)
                    else:
                        require(pipe is proc.stdout)
                        stream.write(chunk)
            while proc.poll() is None:
                guard()
                try:
                    proc.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    continue
            require(proc.returncode == 0)
        finally:
            if proc.poll() is None:
                proc.kill()
    return dict(sha256=stream.hash.hexdigest(), source=source, inventory=inventory['sha256'],
                active_snapshots=len(roots), complete_recovery=False)


@_protected
def capture_writable(directory, *, inventory, guard, container_ids, root=Path('/')):
    """Keep the original inventory digest pinned by the supervised owner throughout."""
    _offline(root, guard)
    path = directory / 'writable.tar'
    with os.fdopen(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'wb') as out:
        receipt = _render(root, inventory, container_ids, guard, out)
        out.flush()
        os.fsync(out.fileno())
        receipt['archive'] = _identity(os.fstat(out.fileno()))
    fd = os.open(directory, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)
    return verify_writable(directory, receipt, inventory=inventory, guard=guard,
                           container_ids=container_ids, root=root)


@_protected
def verify_writable(directory, evidence, *, inventory, guard, container_ids, root=Path('/')):
    _offline(root, guard)
    path = directory / 'writable.tar'
    s = path.lstat()
    require(stat.S_ISREG(s.st_mode) and s.st_nlink == 1 and s.st_uid == os.geteuid()
            and stat.S_IMODE(s.st_mode) == 0o600)
    actual = _render(root, inventory, container_ids, guard)
    actual['archive'] = _identity(s)
    require(actual == evidence)
    digest = _Digest(guard)
    with _read_only(path) as source:
        require(os.path.samestat(s, os.fstat(source.fileno())))
        while chunk := source.read(1024 * 1024):
            digest.write(chunk)
    require(digest.hash.hexdigest() == actual['sha256'])
    _offline(root, guard)
    require(_scan(root, inventory, container_ids, guard)[1] == actual['source'])
    require(actual['archive'] == _identity(path.lstat()))
    return actual
