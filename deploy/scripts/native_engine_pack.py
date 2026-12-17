"""Private scratch compression for already verified archives. No transfer or admission."""
import copy
import os
import stat
import zlib

from docker_engine_controller import Blocked, require
from native_engine_cold import _Digest, _identity, _read_only

_CHUNK = 1024 * 1024


def _private(path):
    s = path.lstat()
    require(stat.S_ISREG(s.st_mode) and s.st_nlink == 1)
    if os.name == 'posix':
        require(s.st_uid == os.geteuid() and stat.S_IMODE(s.st_mode) == 0o600)
    return _identity(s)


def pack_cold(directory, evidence, *, name, guard):
    """Caller owns the private directory and must discard any failed output."""
    original = copy.deepcopy(evidence)
    try:
        require(name in ('cold.tar', 'writable.tar') and original['complete_recovery'] is False)
        require(directory.is_absolute() and directory.resolve(strict=True) == directory)
        if os.name == 'posix':
            s = directory.lstat()
            require(s.st_uid == os.geteuid() and stat.S_IMODE(s.st_mode) == 0o700)
        path = directory / name
        packed = directory / (name + '.gz')
        guard()
        require(_private(path) == original['archive'])
        remaining = original['archive'][5]
        require(type(remaining) is int and remaining > 0)
        clear = _Digest(guard)
        with _read_only(path) as source, os.fdopen(os.open(
                packed, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'wb') as out:
            require(_identity(os.fstat(source.fileno())) == original['archive'])
            encoder = zlib.compressobj(level=6, wbits=31)
            compressed = _Digest(guard, out)
            while remaining:
                chunk = source.read(min(remaining, _CHUNK))
                require(chunk)
                remaining -= len(chunk)
                clear.write(chunk)
                compressed.write(encoder.compress(chunk))
            require(not source.read(1) and clear.hash.hexdigest() == original['sha256'])
            compressed.write(encoder.flush())
            out.flush()
            os.fsync(out.fileno())
            created = os.fstat(out.fileno())
        if os.name == 'posix':
            fd = os.open(directory, os.O_DIRECTORY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        identity = _private(packed)
        require(os.path.samestat(created, packed.lstat()))
        check = _Digest(guard)
        with _read_only(packed) as source:
            require(_identity(os.fstat(source.fileno())) == identity)
            while chunk := source.read(_CHUNK):
                check.write(chunk)
        guard()
        require(identity == _private(packed) and check.hash.digest() == compressed.hash.digest())
        require(_private(path) == original['archive'])
        return dict(compression='gzip', name=name, original=original, archive=identity,
                    sha256=check.hash.hexdigest(), complete_recovery=False)
    except (OSError, ValueError, zlib.error, KeyError, TypeError, IndexError):
        raise Blocked('Cold compression unavailable') from None
