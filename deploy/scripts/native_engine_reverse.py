"""Read-only qualification of stage_reverse scratch. Never promote or start services."""
from contextlib import ExitStack
from pathlib import Path
import os
import re
import stat
import tarfile

from docker_engine_controller import Blocked, require
from native_engine_cold import _identity, _offline, _protected, _read_only, _render
from native_engine_overlay import _scan, _sha
from native_engine_pack import _private
from native_engine_stage import _check_bundle, _copy, _readback


def _current(root, inventory, ids, guard, bulk):
    # The failed target may differ from the original, but it must stay still.
    # Never descend into volume contents or committed snapshot trees.
    _offline(root, guard)
    records = {}
    metadata = _render(root, ids, guard, inventory=records)
    require({k: v for k, v in records.items() if v[0] != 'metadata'} == bulk)
    roots, upper = _scan(root, inventory, ids, guard)
    return roots, _sha([metadata, upper])


@_protected
def reverse_candidate(directory, cold, writable, *, inventory, container_ids, guard,
                      bulk, covered, coverage, root=Path('/')):
    """Caller owns the original pins and supervision, including independent bulk coverage."""
    def supervised():
        require(guard() is not False)

    try:
        evidence = [cold, writable, inventory, container_ids, bulk, covered]
        digest = _sha(evidence)
        source = _qualify(directory, root, supervised, coverage, *evidence)
        require(_sha(evidence) == digest)
        return dict(sha256=_sha([digest, source]), complete_recovery=False)
    except (KeyError, TypeError, IndexError, AttributeError, ArithmeticError, RecursionError):
        raise Blocked('Incomplete reverse evidence') from None


def _qualify(directory, root, guard, coverage, cold, writable, inventory, container_ids, bulk, covered):
    guard()
    require(isinstance(covered, str) and re.fullmatch('[a-f0-9]{64}', covered))
    stage = directory / 'reverse'
    require(os.name == 'posix' and os.geteuid() == 0 and bulk
            and re.fullmatch('[a-f0-9]{64}', writable['source'])
            and inventory['sha256'] == writable['inventory'])
    roots, source = _current(root, inventory, container_ids, guard, bulk)
    require(writable['active_snapshots'] == len(roots))
    pins = {}
    for path in (directory, stage, stage / 'metadata', stage / 'writable'):
        s = path.lstat()
        require(stat.S_ISDIR(s.st_mode) and s.st_uid == s.st_gid == 0
                and stat.S_IMODE(s.st_mode) == 0o700)
        pins[path] = _identity(s)
    require({p.name for p in stage.iterdir()} == {'metadata', 'writable'})
    with ExitStack() as stack:
        archives = []
        for name, receipt in [('cold.tar', cold), ('writable.tar', writable)]:
            path = directory / name
            require(receipt['complete_recovery'] is False and _private(path) == receipt['archive'])
            pins[path] = receipt['archive']
            stream = stack.enter_context(_read_only(path))
            require(_identity(os.fstat(stream.fileno())) == pins[path]
                    and _copy(stream, guard) == receipt['sha256'])
            stream.seek(0)
            archives.append(stack.enter_context(tarfile.open(fileobj=stream, mode='r:')))
        require(_check_bundle(archives, cold, inventory, roots, guard) == bulk)
        for label, archive in zip(('metadata', 'writable'), archives):
            base = stage / label
            members = {m.name: m for m in archive if m.name != 'inventory.json'}
            hashes = {name: _copy(archive.extractfile(m), guard)
                      for name, m in members.items() if m.isreg()}
            checked = _readback(base, members, hashes, guard)
            for path, pin in checked.items():
                name = path.relative_to(base).as_posix()
                if name not in members or (label == 'metadata' and name.startswith('etc/')):
                    require(pin[2:4] == [0, 0] and not pin[4] & 0o022)
                require(pins.setdefault(path, pin) == pin)
    require(coverage() == covered)
    require(_current(root, inventory, container_ids, guard, bulk) == (roots, source))
    _offline(root, guard)
    guard()
    require(all(_identity(path.lstat()) == pin for path, pin in pins.items()))
    return source
