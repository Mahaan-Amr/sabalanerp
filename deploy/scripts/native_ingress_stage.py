"""Offline fenced inputs only. No installation, reload or admission."""
import hashlib
import os
from pathlib import Path
import stat

from docker_engine_controller import require
from host_ingress import render_fence


_SOURCE = Path(__file__).resolve().parents[1] / 'host-ingress'


def _sync(directory):
    fd = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def stage(destination, operation, *, source=_SOURCE):
    """Create a fresh private staging directory. Discard incomplete attempts."""
    require(os.geteuid() == os.getegid() == 0 and destination.is_absolute()
            and '..' not in destination.parts and destination.name)
    for ancestor in reversed(destination.parents):
        info = ancestor.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
    require(destination.parent.stat().st_mode == stat.S_IFDIR | 0o700)
    pins = {
        'nginx.conf': '46767d7fbf10bb1d277c043ccc3d5874aa8585c2c360798e83b35e2b27f4bee9',
        'edge.conf': 'f1963138b559f22b58d17ec48c27c5192c26f57cf30828158a829799c839f394',
        'normal.inc': '8ebeea0c40ffc691094c39c1861734ba216aedd2bfe40884095a944e4f58927d',
    }
    files = {}
    for name, digest in pins.items():
        fd = os.open(source / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, 'rb') as stream:
            require(stat.S_ISREG(os.fstat(fd).st_mode))
            data = stream.read(65536)
            require(hashlib.sha256(data).hexdigest() == digest)
        if name != 'normal.inc':
            files[name] = data
    files['policy.inc'] = render_fence(operation).encode('ascii')
    destination.mkdir(mode=0o700)
    directory = destination.lstat()
    require(directory.st_uid == directory.st_gid == 0 and directory.st_mode == stat.S_IFDIR | 0o700)
    for name, data in files.items():
        path = destination / name
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'wb', buffering=0) as stream:
            require(stream.write(data) == len(data))
            os.fsync(fd)
        info = path.lstat()
        require(info.st_uid == info.st_gid == 0 and info.st_nlink == 1
                and info.st_mode == stat.S_IFREG | 0o600 and path.read_bytes() == data)
    _sync(destination)
    _sync(destination.parent)
    return {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}
