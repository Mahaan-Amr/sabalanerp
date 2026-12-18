"""Local offline comparison only. Never substitutes for independent bulk protection."""
from collections import Counter
import hashlib
import os
from pathlib import Path
import re
import stat
import subprocess
import tarfile

from docker_engine_controller import Blocked, require
from native_engine_cold import ROOTS, VOLUMES, _identity, _offline, _read_only, _render
from native_engine_overlay import _scan, _sha
from native_engine_stage import _copy


def _sample(root, inventory, bulk, guard, emit=None):
    _offline(root, guard)
    for name in ROOTS:
        require((root / name).resolve() == root / name)
    records = {}
    _render(root, inventory['ids'], guard, inventory=records)
    actual = {k: v for k, v in records.items() if v[0] != 'metadata'}
    require(actual == bulk)
    roots, _ = _scan(root, inventory, inventory['ids'], guard)
    upper = set(roots)
    digest = hashlib.sha256()

    def visit(path):
        guard()
        name = path.relative_to(root).as_posix()
        if name in upper:
            return
        require(path.parent.resolve(strict=True) == path.parent)
        s = path.lstat()
        if name in actual:
            require(_identity(s) == actual[name][1])
        content = None
        if not stat.S_ISDIR(s.st_mode) and s.st_nlink > 1:
            links[s.st_dev, s.st_ino, s.st_nlink] += 1
        if stat.S_ISDIR(s.st_mode):
            for child in sorted(path.iterdir()):
                visit(child)
        elif stat.S_ISLNK(s.st_mode):
            content = os.readlink(path)
        elif name == VOLUMES + '/backingFsBlockDev':
            # _render has already validated this device. Never open it.
            require(stat.S_ISBLK(s.st_mode) and actual[name][0] == 'backing-device')
        else:
            require(stat.S_ISREG(s.st_mode))
            with _read_only(path) as source:
                require(_identity(os.fstat(source.fileno())) == _identity(s))
                content = _copy(source, guard)
                if name in actual:
                    require(actual[name][0] == 'blob' and content == path.name)
        attrs = {key: os.getxattr(path, key, follow_symlinks=False).hex()
                 for key in os.listxattr(path, follow_symlinks=False)}
        require(_identity(s) == _identity(path.lstat()))
        record = [name, _identity(s), attrs, content]
        if emit is not None:
            emit(record)
        digest.update(_sha(record).encode())

    for name in sorted(actual):
        links = Counter()
        visit(root / name)
        require(all(count == nlink for (_, _, nlink), count in links.items()))
    require(all(_identity((root / key).lstat()) == pin for key, (_, pin) in actual.items()))
    return digest.hexdigest()


def _compare(*, operation, bulk, inventory, guard, root, emit=None):
    """Pin this result before mutation and require equality on offline reverse."""
    def supervised():
        require(guard() is not False)

    try:
        supervised()
        require(os.name == 'posix' and os.geteuid() == 0 and root.resolve(strict=True) == root
                and re.fullmatch('[a-zA-Z0-9_-]{1,128}', operation))
        pins = _sha([operation, bulk, inventory])
        digest = _sample(root, inventory, bulk, supervised, emit)
        require(digest == _sample(root, inventory, bulk, supervised))
        _offline(root, supervised)
        require(pins == _sha([operation, bulk, inventory]))
        return _sha([pins, digest])
    except (OSError, ValueError, TypeError, KeyError, AttributeError, IndexError,
            RecursionError, ArithmeticError, tarfile.TarError, subprocess.SubprocessError):
        raise Blocked('Bulk comparison unavailable') from None


def bulk_digest(*, operation, bulk, inventory, guard, root=Path('/')):
    """Pin this result before mutation and require equality on offline reverse."""
    return _compare(operation=operation, bulk=bulk, inventory=inventory, guard=guard, root=root)
