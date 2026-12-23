"""Private offline reverse scratch only. Never installs, promotes or starts services."""
from collections import Counter
from contextlib import ExitStack
from copy import deepcopy
from decimal import Decimal
import json
import os
from pathlib import Path
import re
import stat
import tarfile

from docker_engine_controller import Blocked, require
from native_engine_cold import (BLOBS, CONTAINERD, DOCKER, OVERLAY, ROOTS, SNAPSHOTS,
                                VOLUMES, _Digest, _identity, _read_only)
from native_engine_overlay import _ids, _sha
from native_engine_pack import _private


def _attributes(info):
    timestamp = Decimal(info.pax_headers.get('mtime', str(info.mtime))) * 10**9
    attrs = {key.removeprefix('SCHILY.xattr.'): os.fsencode(value)
             for key, value in info.pax_headers.items() if key.startswith('SCHILY.xattr.')}
    return info.uid, info.gid, info.mode, int(timestamp), attrs


def _copy(source, guard, destination=None):
    digest = _Digest(guard, destination)
    while chunk := source.read(1024 * 1024):
        digest.write(chunk)
    return digest.hash.hexdigest()


def _check_bundle(archives, cold, inventory, roots, guard):
    metadata, writable = archives
    for archive in archives:
        for info in archive:
            guard()
            require(info.type in (tarfile.REGTYPE, tarfile.DIRTYPE, tarfile.LNKTYPE)
                    and (info.isreg() or info.size == 0))
            for key in info.pax_headers:
                require(key in ('path', 'linkpath', 'mtime', 'uid', 'gid', 'size', 'hdrcharset')
                        or (archive is writable and key.startswith('SCHILY.xattr.')))
        archive.fileobj.seek(archive.offset)
        padding = archive.fileobj.read(tarfile.RECORDSIZE + 1025)
        require(1024 <= len(padding) < tarfile.RECORDSIZE + 1024 and not any(padding)
                and archive.fileobj.tell() % tarfile.RECORDSIZE == 0)
    require(metadata.members[-1].name == 'inventory.json' and metadata.members[-1].isreg())
    records = json.load(metadata.extractfile(metadata.members[-1]))
    files = {m.name: m for m in metadata.members[:-1]}
    require(len(files) == len(metadata.members) - 1
            and set(files) == {n for n, (kind, _) in records.items() if kind == 'metadata'})
    containers = DOCKER + '/containers/'
    mandatory = [DOCKER + '/engine-id', DOCKER + '/network/files/local-kv.db',
                 VOLUMES + '/metadata.db', OVERLAY + '/metadata.db',
                 CONTAINERD + '/io.containerd.metadata.v1.bolt/meta.db']
    for cid in inventory['ids']:
        mandatory.extend(containers + cid + '/' + f for f in ('config.v2.json', 'hostconfig.json'))
    require(all(files[n].isreg() and files[n].size for n in mandatory)
            and {n[len(containers):].split('/')[0] for n in files if n.startswith(containers)}
            == set(inventory['ids']) and any(n.startswith(DOCKER + '/buildkit/') for n in files))
    bulk = {}
    counts = dict(blobs=0, blob_bytes=0, snapshots=0, volumes=0)
    snapshots = inventory['snapshots']
    for name, (kind, identity) in records.items():
        path = Path(name)
        require(name == path.as_posix() and '..' not in path.parts)
        mode = identity[4]
        if name.startswith(BLOBS + '/'):
            require(kind == 'blob' and stat.S_ISREG(mode)
                    and re.fullmatch(re.escape(BLOBS) + '/[a-f0-9]{64}', name))
            counts['blobs'] += 1
            counts['blob_bytes'] += identity[5]
        elif name.startswith(SNAPSHOTS + '/'):
            require(kind == 'snapshot' and stat.S_ISDIR(mode)
                    and re.fullmatch(re.escape(SNAPSHOTS) + '/[1-9][0-9]*', name)
                    and snapshots[path.name][0] == identity[:2])
            counts['snapshots'] += 1
        elif name.startswith(VOLUMES + '/') and path.name == '_data':
            require(kind == 'volume' and stat.S_ISDIR(mode))
            counts['volumes'] += 1
        elif name == VOLUMES + '/backingFsBlockDev':
            require(kind == 'backing-device' and stat.S_ISBLK(mode))
        else:
            require(kind == 'metadata')
            m = files[name]
            require((m.uid, m.gid, m.mode) == (*identity[2:4], stat.S_IMODE(mode))
                    and ((m.isdir() and stat.S_ISDIR(mode))
                         or (m.isreg() and stat.S_ISREG(mode) and m.size == identity[5])))
            continue
        require(files[str(path.parent)].isdir())
        bulk[name] = [kind, identity]
    require(counts['blobs'] and counts['snapshots'] == len(snapshots)
            and all(cold[key] == count for key, count in counts.items()))
    for entry in inventory['entries'].values():
        require(entry['pin'] == snapshots[entry['number']][1])
    require(all(writable.getmember(root).isdir() for root in roots))
    require(len({tuple(e['pin']) for e in inventory['entries'].values()}) == len(roots))
    return bulk


def _restore(base, archive, roots, guard):
    base.mkdir(mode=0o700)
    members = {}
    hashes = {}
    for info in archive:
        guard()
        name = info.name
        if name == 'inventory.json' and roots == ROOTS:
            continue
        path = base / name
        require(path.is_relative_to(base) and '..' not in path.parts and path == path.resolve()
                and name == path.relative_to(base).as_posix() and name not in members)
        root = next((r for r in roots if name == r or name.startswith(r + '/')), None)
        require(root)
        if name == root:
            path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        else:
            require(members[path.parent.relative_to(base).as_posix()].isdir())
        if info.isdir():
            path.mkdir(mode=0o700)
        elif info.islnk():
            require(roots != ROOTS and info.linkname.startswith(root + '/')
                    and members[info.linkname].isreg())
            os.link(base / info.linkname, path)
        else:
            require(info.isreg())
            with path.open('xb') as out:
                hashes[name] = _copy(archive.extractfile(info), guard, out)
        members[name] = info
    for name, info in reversed(members.items()):
        if info.islnk():
            continue
        path = base / name
        guard()
        require(path.resolve(strict=True) == path)
        uid, gid, mode, timestamp, attrs = _attributes(info)
        os.chown(path, uid, gid)
        path.chmod(mode)
        for key, value in attrs.items():
            os.setxattr(path, key, value)
        os.utime(path, ns=(timestamp, timestamp))
    return members, hashes


def _readback(base, members, hashes, guard):
    expected = set()
    links = Counter(m.linkname for m in members.values() if m.islnk())
    for name in members:
        expected.update((base / name).parents)
        expected.add(base / name)
    checked = {}
    pending = [base]
    while pending:
        guard()
        path = pending.pop()
        require(path in expected and path.resolve(strict=True) == path)
        s = path.lstat()
        checked[path] = _identity(s)
        name = path.relative_to(base).as_posix()
        if stat.S_ISDIR(s.st_mode):
            pending.extend(path.iterdir())
        if name not in members:
            require(stat.S_ISDIR(s.st_mode))
            continue
        info = members[name]
        if info.islnk():
            require(stat.S_ISREG(s.st_mode) and os.path.samestat(s, (base / info.linkname).lstat()))
            continue
        attrs = {key: os.getxattr(path, key) for key in os.listxattr(path)}
        require((s.st_uid, s.st_gid, stat.S_IMODE(s.st_mode), s.st_mtime_ns, attrs)
                == _attributes(info))
        if info.isreg():
            require(stat.S_ISREG(s.st_mode) and s.st_nlink == links[name] + 1 and s.st_size == info.size)
            with _read_only(path) as source:
                require(_copy(source, guard) == hashes[name])
        else:
            require(stat.S_ISDIR(s.st_mode))
    require(all(base / name in checked for name in members))
    return checked


def stage_reverse(directory, cold, writable, *, inventory, guard, container_ids):
    """The supervised owner must discard any failed stage. No live root input."""
    try:
        pins = deepcopy((cold, writable, inventory))
        guard()
        require(os.name == 'posix' and os.geteuid() == 0 and directory.is_absolute()
                and '..' not in directory.parts
                and not any(directory.is_relative_to(Path('/') / r) for r in ROOTS)
                and directory.resolve(strict=True) == directory)
        owner = directory.lstat()
        require(owner.st_uid == 0 and stat.S_IMODE(owner.st_mode) == 0o700)
        for parent in directory.parents:
            p = parent.lstat()
            require(p.st_uid == 0 and (not p.st_mode & 0o022 or p.st_mode & stat.S_ISVTX))
        ids = _ids(container_ids)
        entries = inventory['entries']
        require(inventory['ids'] == ids and set(ids) <= entries.keys()
                and _sha(dict(ids=ids, entries=entries, snapshots=inventory['snapshots']))
                == inventory['sha256'] == writable['inventory']
                and re.fullmatch('[a-f0-9]{64}', writable['source'])
                and writable['active_snapshots'] == len(entries))
        for entry in entries.values():
            require(re.fullmatch('[1-9][0-9]*', entry['number']))
        roots = [f"{SNAPSHOTS}/{entry['number']}/fs" for entry in entries.values()]
        require(len(set(roots)) == len(entries))
        stage = directory / 'reverse'
        with ExitStack() as stack:
            sources = []
            for name, receipt in [('cold.tar', cold), ('writable.tar', writable)]:
                path = directory / name
                require(receipt['complete_recovery'] is False and _private(path) == receipt['archive'])
                source = stack.enter_context(_read_only(path))
                require(_identity(os.fstat(source.fileno())) == receipt['archive']
                        and _copy(source, guard) == receipt['sha256'])
                source.seek(0)
                sources.append(stack.enter_context(tarfile.open(fileobj=source, mode='r:')))
            bulk = _check_bundle(sources, cold, inventory, roots, guard)
            require(os.path.samestat(owner, directory.lstat()) and directory.resolve(strict=True) == directory)
            stage.mkdir(mode=0o700)
            identity = stage.lstat()

            def supervised():
                guard()
                for path, pin in ((directory, owner), (stage, identity)):
                    current = path.lstat()
                    require(os.path.samestat(current, pin) and current.st_uid == 0
                            and stat.S_IMODE(current.st_mode) == 0o700)

            supervised()
            metadata = _restore(stage / 'metadata', sources[0], ROOTS, supervised)
            upper = _restore(stage / 'writable', sources[1], roots, supervised)
            checked = _readback(stage / 'metadata', *metadata, supervised)
            checked.update(_readback(stage / 'writable', *upper, supervised))
            supervised()
            require({p.name for p in stage.iterdir()} == {'metadata', 'writable'}
                    and all(_identity(path.lstat()) == pin for path, pin in checked.items()))
            require(pins == (cold, writable, inventory) and os.path.samestat(owner, directory.lstat())
                    and _private(directory / 'cold.tar') == cold['archive']
                    and _private(directory / 'writable.tar') == writable['archive'])
        return dict(bulk=bulk, complete_recovery=False)
    except (OSError, ValueError, tarfile.TarError, KeyError, TypeError, IndexError,
            AttributeError, ArithmeticError, RecursionError):
        raise Blocked('Reverse stage unavailable') from None
