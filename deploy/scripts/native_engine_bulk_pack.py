"""Lossless offline bulk stream. Caller owns encryption, authentication and retention.

v1 consists of one ASCII JSON header line followed by postorder JSON lines
[name, cold identity, hex xattrs, content, storage]. After an inline line come
exactly identity[5] raw bytes. A duplicate reuses previously emitted bytes by
SHA256, *not* the inode. Only identical (dev, ino) identify hardlinks. Symlink
content is the literal target. The backing device and validated overlay
whiteouts have metadata only. EOF and
all bytes are bound by the externally protected receipt. No extraction here.
"""
import functools
import hashlib
import io
import json
import os
import re
from pathlib import Path
import stat

from docker_engine_controller import Blocked, require
from native_engine_bulk import _Whiteouts, _compare
from native_engine_cold import VOLUMES, _Digest, _identity, _read_only
from native_engine_overlay import _sha
from native_engine_stage import _copy


MAX_LINE = 16 * 1024 * 1024


class _Sink(_Digest):
    def write(self, data):
        super().write(data)
        return len(data)


def _line(value):
    line = json.dumps(value, sort_keys=True, separators=(',', ':')).encode() + b'\n'
    require(len(line) <= MAX_LINE)
    return line


def _dependencies(references, guard):
    if references is None:
        return {}
    require(len(references) == 2)
    result = {}
    for name, (digest, size, opener) in references.items():
        path = Path(name)
        require(path.as_posix() == name and path.parent.is_relative_to(VOLUMES)
                and '..' not in path.parts and path.suffix == '.sabrec'
                and re.fullmatch('[a-f0-9]{64}', digest) and type(size) is int and size > 0)
        guard()
        with opener() as independent:
            require(_readback(independent, guard, size) == digest)
        result[name] = [digest, size]
    require(len({pin[0] for pin in result.values()}) == 2)
    return result


def _readback(source, guard, size=None):
    digest = hashlib.sha256()
    count = 0
    while True:
        guard()
        chunk = source.read(1024 * 1024)
        require(isinstance(chunk, bytes))
        if not chunk:
            break
        count += len(chunk)
        require(size is None or count <= size)
        digest.update(chunk)
    require(size is None or count == size)
    return digest.hexdigest()


def _protected_stream(fn):
    @functools.wraps(fn)
    def checked(*args, **kwargs):
        try:
            return fn(*args, **kwargs)
        except (OSError, ValueError, TypeError, KeyError, AttributeError, IndexError,
                RecursionError, ArithmeticError, EOFError):
            raise Blocked('Bulk stream unavailable') from None
    return checked


@_protected_stream
def pack_bulk(destination, *, operation, bulk, inventory, guard, root=Path('/'), references=None):
    """Write to a private blocking binary sink. Discard partial output on any failure.

    Optional references map two exact root-relative package names to
    (sha256, size, opener). The caller must pin and retain those independent
    objects. opener() supplies a fresh binary context manager on each check.
    """
    def supervised():
        require(guard() is not False)

    stream = _Sink(supervised, destination)
    dependencies = _dependencies(references, supervised)
    remaining = set(dependencies)
    seen = set()
    pins = _sha([operation, bulk, inventory])

    def emit(record):
        name, identity, _, content = record
        storage = None
        if name in remaining:
            require(stat.S_ISREG(identity[4]) and dependencies[name] == [content, identity[5]])
            remaining.remove(name)
            storage = 'external'
        elif stat.S_ISREG(identity[4]):
            storage = 'duplicate' if content in seen else 'inline'
        stream.write(_line([*record, storage]))
        if storage == 'inline':
            path = root / name
            require(path.parent.resolve(strict=True) == path.parent
                    and _identity(path.lstat()) == identity)
            with _read_only(path) as source:
                require(_identity(os.fstat(source.fileno())) == identity)
                require(_copy(source, supervised, stream) == content)
                require(source.tell() == identity[5] and _identity(os.fstat(source.fileno())) == identity)
            seen.add(content)

    require(destination and re.fullmatch(r'[a-zA-Z0-9_-]{1,128}', operation))
    stream.write(_line(['native-engine-bulk-v1', operation, pins]))
    digest = _compare(operation=operation, bulk=bulk, inventory=inventory, root=root,
                      guard=supervised, emit=emit)
    require(not remaining and pins == _sha([operation, bulk, inventory]))
    return dict(operation=operation, bulk_digest=digest, sha256=stream.hash.hexdigest(),
                references=dependencies, complete_recovery=False)


class _Reader(io.RawIOBase):
    """Adapt read(n) to buffered record access without taking ownership."""
    def __init__(self, source, guard):
        self.source = source
        self.guard = guard
        self.digest = hashlib.sha256()

    def readable(self):
        return True

    def readinto(self, buffer):
        self.guard()
        chunk = self.source.read(len(buffer))
        require(isinstance(chunk, bytes) and len(chunk) <= len(buffer))
        self.digest.update(chunk)
        buffer[:len(chunk)] = chunk
        return len(chunk)


def _decode(reader, guard):
    version, operation, pins = json.loads(reader.readline(MAX_LINE))
    require(version == 'native-engine-bulk-v1' and re.fullmatch('[a-f0-9]{64}', pins))
    records = hashlib.sha256()
    dependencies = {}
    seen = {}
    whiteouts = _Whiteouts()
    while line := reader.readline(MAX_LINE):
        guard()
        require(line.endswith(b'\n'))
        record = json.loads(line)
        name, identity, attrs, content, storage = record
        size = identity[5]
        if not stat.S_ISREG(identity[4]):
            require(storage is None)
            if stat.S_ISCHR(identity[4]):
                whiteouts.add(name, identity, attrs, content)
            elif stat.S_ISBLK(identity[4]):
                require(name == VOLUMES + '/backingFsBlockDev' and content is None
                        and identity[2:5] == [0, 0, stat.S_IFBLK | 0o600]
                        and identity[6] == 1 and identity[7] == identity[0])
            else:
                require(stat.S_ISDIR(identity[4]) or stat.S_ISLNK(identity[4]))
        elif storage == 'external':
            dependencies[name] = [content, size]
        elif storage == 'duplicate':
            require(seen.get(content) == size)
        else:
            require(storage == 'inline' and size >= 0 and content not in seen)
            digest = hashlib.sha256()
            remaining = size
            while remaining:
                guard()
                chunk = reader.read(min(remaining, 1024 * 1024))
                require(chunk)
                digest.update(chunk)
                remaining -= len(chunk)
            require(digest.hexdigest() == content)
            seen[content] = size
        records.update(_sha(record[:4]).encode())
    whiteouts.finish()
    require(seen)
    return operation, _sha([pins, records.hexdigest()]), dependencies


@_protected_stream
def verify_bulk(source, receipt, *, guard, references=None):
    """Reconstruct comparison evidence from an independently retrieved plaintext stream."""
    def supervised():
        require(guard() is not False)

    raw = _Reader(source, supervised)
    with io.BufferedReader(raw, 1024 * 1024) as reader:
        operation, digest, dependencies = _decode(reader, supervised)
    actual = dict(operation=operation, bulk_digest=digest, sha256=raw.digest.hexdigest(),
                  references=dependencies, complete_recovery=False)
    require(actual == receipt and _dependencies(references, supervised) == dependencies)
    supervised()
    return actual
