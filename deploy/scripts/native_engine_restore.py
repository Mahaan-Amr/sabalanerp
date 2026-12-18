"""Single supervised offline repair after verified package reversal. No service start."""
import ctypes
import json
import os
from pathlib import Path
import stat
import tarfile

from docker_engine_controller import Blocked, require
from native_engine_bulk import bulk_digest
from native_engine_cold import CONTAINERD, DOCKER, OVERLAY, VOLUMES, _identity, _read_only, _render
from native_engine_masks import _sync
from native_engine_overlay import _sha, verify_writable
from native_engine_packages import NEW, OLD, _install_phases
from native_engine_reverse import reverse_candidate
from native_engine_stage import _copy

ROOT = Path('/')
DATABASES = {DOCKER + '/network/files/local-kv.db', VOLUMES + '/metadata.db',
             OVERLAY + '/metadata.db', CONTAINERD + '/io.containerd.metadata.v1.bolt/meta.db'}


def _boundary(a, masks):
    a._check()
    a._check_receipt()
    a.host.cold(a.operation)
    mask_index = a.expected.index('mask-units-and-package-hooks', len(_install_phases(NEW)))
    require(masks.prefix == a.rows[:mask_index])
    require(masks.journal is a.journal and masks.supervisor is a.supervisor and masks.version == OLD
            and masks._guard() == a.rows and a.rows[mask_index]['sha256'] == masks.digest
            and set(masks.pins) == set(masks.drops.values())
            and masks.created == {p: masks._identity(p) for p in masks.paths})
    for i, version in ((len(_install_phases(NEW)), NEW), (len(_install_phases(OLD)), OLD)):
        require(a.rows[i]['version'] == version and a.rows[i]['sha256'] == a.rows[i-2]['sha256']
                and a.rows[i+1]['pid'] > 0 and a.rows[i+2]['status'] == 0)
    require(a.rows[a.expected.index('cold-state-independent-recovery')]['sha256'] == a.digest
            and a.rows[a.expected.index('verify-cold-state-and-original-release')]['sha256']
            == a.reverse_digest)
    a._guard()


def _qualify(a):
    options = dict(inventory=a.inventory, container_ids=a.ids, root=ROOT, guard=a._guard)
    candidate = reverse_candidate(a.directory, **a.originals, bulk=a.bulk, covered=a.covered,
                                  coverage=a._coverage, **options)['sha256']
    verify_writable(a.directory, a.originals['writable'], **options)
    require(bulk_digest(operation=a.operation, bulk=a.bulk, inventory=a.inventory,
                        guard=a._guard, root=ROOT) == a.local_bulk)
    return candidate


def _hash(path, guard):
    with _read_only(path) as stream:
        return _copy(stream, guard)


def _changes(a, promoted=None):
    records = {}
    _render(ROOT, a.ids, a._guard, inventory=records)
    require({n: r for n, r in records.items() if r[0] != 'metadata'} == a.bulk)
    changes = {}
    with _read_only(a.directory / 'cold.tar') as raw:
        require(_copy(raw, a._guard) == a.originals['cold']['sha256'])
        raw.seek(0)
        with tarfile.open(fileobj=raw, mode='r:') as archive:
            original = json.load(archive.extractfile('inventory.json'))
            members = {m.name: m for m in archive if m.name != 'inventory.json'}
            require(members.keys() == records.keys() - a.bulk.keys())
            for name, info in members.items():
                a._guard()
                path = ROOT / name
                pin = records[name][1]
                require(pin[2:4] == [info.uid, info.gid] and stat.S_IMODE(pin[4]) == info.mode
                        and info.isdir() == stat.S_ISDIR(pin[4]))
                if promoted and name in promoted:
                    require(pin[:-1] == promoted[name][:-1])
                else:
                    require(pin[:2] == original[name][1][:2])
                if info.isdir():
                    continue
                expected = _copy(archive.extractfile(info), a._guard)
                actual = _hash(path, a._guard)
                if expected != actual:
                    require(name in DATABASES and pin[6] == original[name][1][6] == 1
                            and pin[2:4] == [0, 0]
                            and not pin[4] & 0o022 and not os.listxattr(path)
                            and pin[0] == a.directory.stat().st_dev)
                    changes[name] = (pin, expected, actual)
    return changes


def _trusted(path):
    require(path.resolve(strict=True) == path)
    for parent in path.parents:
        if parent == ROOT:
            break
        s = parent.lstat()
        require(stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022)


def _exchange(saved, target):
    # Linux renameat2(RENAME_EXCHANGE) preserves both objects even on interruption.
    swap = ctypes.CDLL(None, use_errno=True).renameat2
    require(swap(-100, os.fsencode(saved), -100, os.fsencode(target), 2) == 0)
    _sync(saved.parent)
    _sync(target.parent)


def restore_compatible(recovery, masks):
    """Controller records the returned digest. Any exception requires controlled recovery."""
    a = recovery
    try:
        require(not getattr(a, 'restore_started', False))
        a.restore_started = True
        a.expected = masks.expected = _install_phases(OLD) + [
            'PACKAGE_STARTED', 'PACKAGE_PID', 'PACKAGE_EXIT', 'PACKAGES_REVERSE_VERIFIED']
        _boundary(a, masks)
        before = _qualify(a)
        changes = _changes(a)
        failed = a.directory / 'failed'
        failed.mkdir(mode=0o700)
        _sync(a.directory)
        prepared = {}
        for name, (pin, expected, _) in changes.items():
            saved = failed / name
            saved.parent.mkdir(parents=True, exist_ok=True)
            source = a.directory / 'reverse/metadata' / name
            with _read_only(source) as stream, saved.open('xb') as out:
                require(_copy(stream, a._guard, out) == expected)
                out.flush()
                os.fchmod(out.fileno(), stat.S_IMODE(pin[4]))
                os.utime(out.fileno(), ns=(source.stat().st_mtime_ns,)*2)
                os.fsync(out.fileno())
            prepared[name] = _identity(saved.lstat())
            require(prepared[name][2:5] == pin[2:5] and not os.listxattr(saved)
                    and _hash(saved, a._guard) == expected)
            for parent in saved.parents:
                _sync(parent)
                if parent == failed:
                    break
        require(_qualify(a) == before)
        for name, (pin, expected, actual) in changes.items():
            target, saved = ROOT / name, failed / name
            _boundary(a, masks)
            _trusted(target)
            _trusted(saved)
            require(_identity(target.lstat()) == pin and _identity(saved.lstat()) == prepared[name])
            _exchange(saved, target)
            require(_identity(saved.lstat())[:-1] == pin[:-1] and _hash(saved, a._guard) == actual
                    and _identity(target.lstat())[:-1] == prepared[name][:-1]
                    and _hash(target, a._guard) == expected)
        after = _qualify(a)
        require(not _changes(a, prepared))
        _boundary(a, masks)
        return _sha([a.rows, before, changes, after])
    except (OSError, ValueError, KeyError, TypeError, IndexError, AttributeError, tarfile.TarError):
        raise Blocked('Offline restore unavailable') from None
