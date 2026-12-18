"""Backup host only. Fixed Engine verification requests, no recovery or retention authority."""
import fcntl
import hashlib
import os
from pathlib import Path
from pwd import getpwnam
import re
import stat
import sys

if __name__ == '__main__':
    sys.path.insert(0, '/opt/sabalan-engine/deploy/scripts')

from docker_engine_controller import Blocked, require
import native_checkpoint as archive
import native_engine_verifier as pair
import native_engine_bulk_transport as bulk
from native_engine_cold import VOLUMES, _read_only

ROOT = Path('/')
_COMMANDS = {pair._COMMAND: pair, bulk._COMMAND: bulk}


def _pin(path, pins):
    info = path.lstat()
    require(pins.setdefault(path, archive._identity(info)) == archive._identity(info))
    return info


def _directory(path, pins, uid=0):
    info = _pin(path, pins)
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == uid and not info.st_mode & 0o022)
    return info.st_dev


def _file(path, pins, uid=0):
    info = _pin(path, pins)
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == uid
            and not info.st_mode & 0o022)
    return info


def _secret(path, pins):
    info = _file(path, pins)
    require(stat.S_IMODE(info.st_mode) == 0o400 and 0 < info.st_size <= 16384)
    with _read_only(path) as source:
        require(pins[path] == archive._identity(os.fstat(source.fileno())))
        raw = source.read(16385)
        require(len(raw) == info.st_size)
        return raw


def _catalog(site, vault, owner, device, pins):
    catalog = {}
    for role, location in [('operation', 'release'), ('previous', 'previousRelease')]:
        name, release = site[role], site[location]
        package = vault/release/(name+'.sabrec')
        side = package.with_suffix('.sabrec.json')
        require(_directory(package.parent, pins, owner) == device)
        info = _file(package, pins, owner)
        meta = _file(side, pins, owner)
        require(info.st_dev == meta.st_dev == device and 0 < meta.st_size <= 64 * 1024**2)
        with bulk._pinned(side, meta.st_size) as source:
            require(archive._identity(os.fstat(source.fileno())) == pins[side])
            raw = source.read(meta.st_size+1)
        transport = archive._parse(raw)
        current = transport['canonicalMetadata']
        archive._validate(current)
        require(current['id'] == name and current['releaseId'] == release
                and not {'lastDrill', 'metadataPath', 'canonicalMetadata', 'canonicalMetadataSha256'} & current.keys())
        expected = dict(current, canonicalMetadata=current,
                        canonicalMetadataSha256=hashlib.sha256(archive._canonical(current)).hexdigest())
        del expected['archivePath'], expected['localPath']
        if role == 'previous':
            require(hashlib.sha256(raw).hexdigest() == site['previousMetadata']
                    and transport['lastDrill']['status'] == 'HEALTHY')
            expected.update(lastDrill=transport['lastDrill'], independentRestoreVerified=True)
        require(archive._canonical(expected) == archive._canonical(transport))
        fingerprint = current['remoteFingerprint']
        require(type(current['size']) is int and current['size'] == fingerprint['size'] == info.st_size
                and info.st_mtime_ns // 1000000 == int(fingerprint['mtimeMs']))
        with bulk._pinned(package, info.st_size) as source:
            require(archive._identity(os.fstat(source.fileno())) == pins[package])
            archive._header(source.read(65536+32))
        logical = Path(VOLUMES)/'sabalanerp_backend_recovery/_data/packages'/package.name
        catalog[logical.as_posix()] = current['checksum'], info.st_size, package
    return catalog


def _verify(command, data, lock):
    pins = {}
    require(os.geteuid() == 0 and archive._identity(os.fstat(lock.fileno())) ==
            archive._identity(_file(ROOT/'run/lock/sabalan-backup-storage.lock', pins)))
    for parent in ('etc', 'srv', 'srv/sabalan-engine', 'srv/sabalanerp-recovery'):
        _directory(ROOT/parent, pins)
    policy = ROOT/'etc/sabalan-engine'
    _directory(policy, pins)
    require(stat.S_IMODE(policy.lstat().st_mode) == 0o700)
    site = archive._parse(_secret(policy/'verification.json', pins))
    require(set(site) == {'operation', 'release', 'pin', 'previous', 'previousRelease', 'previousMetadata'})
    for field in ('operation', 'previous', 'release', 'previousRelease'):
        require(re.fullmatch('[a-zA-Z0-9_-]{1,160}', site[field]))
    require(site['operation'] != site['previous'] and re.fullmatch('[a-f0-9]{64}', site['previousMetadata']))
    handler = _COMMANDS[command]
    request = handler._request(data)
    operation = request['operation']
    require(operation == site['operation'] and request['pin'] == site['pin'])
    private = _secret(policy/'engine-private.pem', pins)
    writer = getpwnam('sabalan-engine-transfer').pw_uid
    owner = getpwnam('sabalan-backup').pw_uid
    require(writer != owner and min(writer, owner) > 0)
    root = ROOT/'srv/sabalan-engine/engine-recovery'
    vault = ROOT/'srv/sabalanerp-recovery/checkpoints'
    device = _directory(vault, pins, owner)
    require(_directory(root, pins, writer) == device)
    require(all(stat.S_IMODE(path.lstat().st_mode) == 0o700 for path in (root, vault)))
    options = {}
    if handler is bulk:
        catalog = _catalog(site, vault, owner, device, pins)
        require(set(catalog) == set(request['receipt']['bulk']['references']))
        options['catalog'] = catalog
        directory, names = root/(operation+'-bulk'), ['bulk.enc']
    else:
        directory, names = root/operation, request['receipt']['artifacts']
    require(_directory(directory, pins, writer) == device)
    require(stat.S_IMODE(directory.lstat().st_mode) == 0o700)
    for name in names:
        require(_file(directory/name, pins, writer).st_dev == device)

    def guard():
        require(all(archive._identity(path.lstat()) == pin for path, pin in pins.items()))

    guard()
    reply = handler.answer(data, root=root, private_pem=private, guard=guard, **options)
    guard()
    return reply


def verify(command, data):
    try:
        require(command in _COMMANDS and len(data) <= _COMMANDS[command]._LIMIT)
        _directory(ROOT/'run', {})
        info = (ROOT/'run/lock').lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0
                and (not info.st_mode & 0o022 or info.st_mode & stat.S_ISVTX))
        with _read_only(ROOT/'run/lock/sabalan-backup-storage.lock') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return _verify(command, data, lock)
    except Exception:
        raise Blocked('Engine verification unavailable') from None


if __name__ == '__main__':
    try:
        _, command = sys.argv
        data = sys.stdin.buffer.read(_COMMANDS[command]._LIMIT + 1)
        sys.stdout.buffer.write(verify(command, data))
        sys.stdout.buffer.flush()
    except Exception:
        raise SystemExit(1) from None
