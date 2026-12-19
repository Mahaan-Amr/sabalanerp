"""Private capacity evidence only. Never admits maintenance or creates an archive."""
import hashlib
import os
import zlib
from pathlib import Path
import re
import stat

from cryptography.hazmat.primitives import serialization

from docker_engine_controller import require
from native_engine_bulk import _Whiteouts, _compare
from native_engine_bulk_pack import _dependencies, _line, _protected_stream
from native_engine_bulk_seal import _BLOCK, _MAGIC, _check
from native_engine_cold import BLOBS, SNAPSHOTS, VOLUMES, _identity, _read_only
from native_engine_seal import _protected
from native_engine_stage import _copy
from native_engine_overlay import discover_writable, _sha


_LIMIT = 64 * 1024**3


class _Payload:
    """Measure pack_bulk's actual copy chunks, rejecting unexpected framing."""

    def __init__(self, length, external):
        self.remaining = length
        self.external = external
        self.size = 0

    def write(self, chunk):
        require(len(chunk) == min(_BLOCK, self.remaining))
        if not self.external:
            self.size += len(zlib.compress(chunk)) + 20
        self.remaining -= len(chunk)
        return len(chunk)


def _charge(size):
    # zlib compressBound for the default compressor plus length and GCM tag.
    def frame(n):
        return n + (n >> 12) + (n >> 14) + (n >> 25) + 13 + 20
    count, tail = divmod(size, _BLOCK)
    return count * frame(_BLOCK) + (frame(tail) if tail else 0)


@_protected_stream
@_protected
def measure_bulk(*, operation, public_pem, pin, inventory, guard, root=Path('/'),
                 references=None, bulk=None):
    """Omit bulk for live discovery. Supply the trusted cold bulk inventory
    offline to require the full offline comparison. As for seal_bulk, pass only
    the protected owner's independent reference map from _references(...)[0].
    Without it every package remains fully charged. Pin the returned evidence
    independently. The caller must enforce mount isolation, lock and deadlines.
    """
    def check():
        require(guard() is not False)

    inventory_pin = _sha(inventory)
    check()
    require(os.name == 'posix' and os.geteuid() == 0 and root.resolve(strict=True) == root
            and re.fullmatch('[a-zA-Z0-9_-]{1,128}', operation))
    public = serialization.load_pem_public_key(public_pem)
    _check(public, pin)
    upper = {f"{SNAPSHOTS}/{e['number']}/fs" for e in inventory['entries'].values()}
    size = len(_MAGIC) + (public.key_size + 7)//8 + 20
    size += _charge(len(_line(['native-engine-bulk-v1', operation, '0'*64])))

    if references is not None:
        require(len(references) == 2 and all(0 < ref[1] <= _LIMIT for ref in references.values()))
    dependencies = _dependencies(references, check)
    packages = Path(VOLUMES) / 'sabalanerp_backend_recovery/_data/packages'
    require(all(Path(key).parent == packages for key in dependencies))
    pair = hashlib.sha256()
    immutable = hashlib.sha256()
    immutable.update(_line([operation, pin, inventory['sha256'], zlib.ZLIB_RUNTIME_VERSION]))
    logical = 0
    inline = set()
    active = {e['number'] for e in inventory['entries'].values()}

    def account(record):
        nonlocal size, logical
        name, identity, attrs, content = record
        path = root / name
        fixed = name.startswith(BLOBS + '/') or (
            name.startswith(SNAPSHOTS + '/') and
            name[len(SNAPSHOTS)+1:].split('/', 1)[0] not in active)
        storage = None
        if stat.S_ISREG(identity[4]):
            logical += identity[5]
            require(logical <= _LIMIT)
            # Reserve the longest storage tag even for inline payloads.
            storage = 'duplicate'
            external = name in dependencies
            if fixed or external:
                payload = _Payload(identity[5], external)
                require(path.parent.resolve(strict=True) == path.parent)
                with _read_only(path) as source:
                    require(_identity(os.fstat(source.fileno())) == identity)
                    check()
                    digest = _copy(source, check, payload)
                    require(not payload.remaining and _identity(os.fstat(source.fileno())) == identity)
                require(content is None or content == digest)
                content = digest
                # Only a previously charged immutable file proves a duplicate.
                # pack_bulk never adds external objects to its inline set.
                key = (content, identity[5])
                if fixed and not external and key not in inline:
                    size += payload.size
                    inline.add(key)
                if external:
                    require(identity[6] == 1 and dependencies.pop(name) == [content, identity[5]])
                    storage = 'external'
                if name.startswith(BLOBS + '/'):
                    require(content == path.name)
            else:
                size += _charge(identity[5])
                content = '0'*64
        line = _line([name, identity, attrs, content, storage])
        size += _charge(len(line))
        if fixed:
            immutable.update(line)
        elif storage == 'external':
            pair.update(line)

    if bulk is None:
        _live_records(root, inventory, upper, check, account)
    else:
        _compare(operation=operation, bulk=bulk, inventory=inventory, guard=check,
                 root=root, emit=account)
    check()
    require(not dependencies and _sha(inventory) == inventory_pin)
    return dict(size=size, immutable=immutable.hexdigest(),
                references=pair.hexdigest() if references else None, complete_recovery=False)


@_protected_stream
def verify_bulk_bound(expected, **options):
    """The owner must retain expected in protected memory across probes."""
    current = measure_bulk(**options)
    require(_sha(current) == _sha(expected))
    return current


def _live_records(root, inventory, upper, check, emit):
    device = root.stat().st_dev

    def partition():
        require(discover_writable(guard=check, container_ids=inventory['ids'], root=root) == inventory)

    def children(path):
        nonlocal entries
        names = []
        with os.scandir(path) as iterator:
            for item in iterator:
                entries += 1
                if entries % 256 == 0:
                    check()
                require(entries <= 2000000 and len(names) < 131072)
                names.append(item.name)
        for name in sorted(names):
            yield path / name

    def visit(path, volume=False):
        check()
        name = path.relative_to(root).as_posix()
        if name in upper:
            return
        s = path.lstat()
        require(s.st_dev == device)
        content = None
        if stat.S_ISDIR(s.st_mode):
            for child in children(path):
                visit(child, volume and child.name != '_data')
        elif stat.S_ISLNK(s.st_mode):
            require(not volume)
            content = os.readlink(path)
        elif name == VOLUMES + '/backingFsBlockDev':
            require(stat.S_ISBLK(s.st_mode))
            volume = False
        elif not stat.S_ISCHR(s.st_mode) or volume:
            require(stat.S_ISREG(s.st_mode))
        if not volume:
            attrs = {k: os.getxattr(path, k, follow_symlinks=False).hex()
                     for k in os.listxattr(path, follow_symlinks=False)}
            record = [name, _identity(s), attrs, content]
            if stat.S_ISCHR(s.st_mode):
                whiteouts.add(*record)
            metadata.update(_line(record))
            if first:
                emit(record)
        require(_identity(path.lstat()) == _identity(s))

    partition()
    for first in (True, False):
        whiteouts = _Whiteouts()
        entries = 0
        metadata = hashlib.sha256()
        for name in (BLOBS, SNAPSHOTS, VOLUMES):
            base = root / name
            require(base.resolve(strict=True) == base)
            before = _identity(base.lstat())
            for path in children(base):
                if name == BLOBS:
                    require(stat.S_ISREG(path.lstat().st_mode))
                visit(path, name == VOLUMES and path.name != '_data')
            require(_identity(base.lstat()) == before)
        whiteouts.finish()
        if first:
            baseline = metadata.digest()
        else:
            require(metadata.digest() == baseline)
    partition()
