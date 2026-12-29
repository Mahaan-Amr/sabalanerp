"""Read back the pre-SMS COMPLETE archive under the independent storage owner."""
from contextlib import ExitStack, contextmanager
import hashlib
import json
import os
import re
import stat
import time

from independent_drill_bootstrap import storage_owner
from independent_drill_restore import MIB, REMOTE, STORE, UID, parse, regular, same_json, sha
from erp_sms_custody import _storage_lock


def _require(ok):
    if not ok:
        raise ValueError('ERP_SMS_INITIAL_ARCHIVE_UNPROVEN')


def _pin(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_gid,
            info.st_nlink, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def _open(stack, name, parent=None, *, directory=False):
    flags = os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW | os.O_NONBLOCK
    fd = os.open(name, flags | (os.O_DIRECTORY if directory else 0), dir_fd=parent)
    stack.callback(os.close, fd)
    return fd


def _expected(operation, identity, checkpoint):
    # Match checkpointMetadataTransport and the original remote sidecar.
    # Never choose an operation, seal or filename by scanning the SFTP store.
    _require(type(operation) is str and re.fullmatch(r'deploy-\d{8}T\d{6}Z-[a-f0-9]{16}-release',
                                                      operation, re.ASCII))
    release = operation[7:]
    name = operation + '.sabrec'
    local = '/app/storage/recovery/packages/' + name
    source = dict(name=identity['database'], oid=identity['databaseOid'],
                  systemIdentifier=identity['systemIdentifier'])
    _require(source['name'] == 'sabalanerp' and re.fullmatch('[1-9][0-9]{0,9}', source['oid'])
             and re.fullmatch('[1-9][0-9]{0,19}', source['systemIdentifier'])
             and same_json(checkpoint['sourceDatabase'], source)
             and checkpoint['id'] == checkpoint['deploymentId'] == operation
             and checkpoint['releaseId'] == release
             and checkpoint['localPath'] == checkpoint['archivePath'] == local
             and checkpoint['remotePath'] == f'{REMOTE}/{release}/{name}'
             and checkpoint['captureMethod'] == 'PROTECTED_MAINTENANCE_COMPLETE'
             and not {'smsInstallation', 'syntheticBinding', 'accountingRowsSha256', 'lastDrill',
                      'canonicalMetadata', 'canonicalMetadataSha256', 'metadataPath'}.intersection(checkpoint)
             and all(checkpoint[key] is True for key in ('localVerified', 'remoteVerified', 'manifestReadable',
                                                        'restoreVerified', 'localRestoreVerified'))
             and type(checkpoint['size']) is int and 0 < checkpoint['size'] <= 2**53 - 1
             and same_json(checkpoint['remoteFingerprint']['size'], checkpoint['size'])
             and re.fullmatch('[a-f0-9]{64}', checkpoint['checksum'])
             and re.fullmatch('[a-f0-9]{64}', checkpoint['directCatalogReceiptSha256']))
    manifest = checkpoint['manifest']
    _require(manifest['format'] == 'sabalan-recovery' and manifest['packageType'] == 'COMPLETE'
             and same_json(manifest['formatVersion'], 2) and manifest['applicationTopology'] == 'erp-only'
             and manifest['sanitized'] is False and manifest['commit'] == checkpoint['targetCommit']
             and re.fullmatch('[a-f0-9]{40}', checkpoint['targetCommit']))
    components = {item['path']: item for item in manifest['components']}
    _require(len(components) == len(manifest['components']) and
             all(components[key]['size'] > 0 for key in ('database/main.dump',
                                                          'recovery-coordination/deployment-protected-catalog-source.json')))
    canonical = json.dumps(checkpoint, sort_keys=True, ensure_ascii=False, allow_nan=False,
                           separators=(',', ':')).encode('utf-8')
    expected = dict(checkpoint, canonicalMetadata=checkpoint, canonicalMetadataSha256=sha(canonical))
    del expected['archivePath'], expected['localPath']
    return release, name, expected


def _verify_initial_archive(*, operation, identity, checkpoint, guard):
    with _hold_initial_archive(operation=operation, identity=identity, checkpoint=checkpoint, guard=guard):
        pass


@contextmanager
def _hold_initial_archive(*, operation, identity, checkpoint, guard):
    """Compare only. The caller authenticates the original 558 checkpoint and
    keeps its independent session live through guard() inside hold_locks.
    This neither decrypts the payload nor authorizes storage of a receipt.
    """
    entered = False
    try:
        owner = storage_owner()

        def held():
            _require(storage_owner() == owner == _storage_lock(owner[1]))
            result = guard()
            _require((result is None or result is True) and storage_owner() == owner == _storage_lock(owner[1]))

        held()
        original = parse(json.dumps(checkpoint, allow_nan=False))
        database = identity.copy()
        release, name, expected = _expected(operation, database, original)
        folder = STORE / release
        archive = folder / name
        side = folder / (name + '.json')
        with ExitStack() as stack:
            _require(STORE.resolve(strict=True) == STORE)
            root = _open(stack, STORE, directory=True)
            directory = _open(stack, release, root, directory=True)
            files = {}
            for path in (archive, side):
                info = regular(path)
                _require(info.st_uid == UID and stat.S_IMODE(info.st_mode) == 0o600)
                files[path] = (_open(stack, path.name, directory), _pin(info))
            root_id = os.fstat(root)
            folder_pin = _pin(os.fstat(directory))

            def current():
                held()
                _require(STORE.resolve(strict=True) == STORE and os.path.samestat(root_id, STORE.lstat())
                         and _pin(folder.lstat()) == folder_pin == _pin(os.fstat(directory))
                         and same_json(checkpoint, original) and identity == database)
                with os.scandir(directory) as entries:
                    names = {name, side.name}
                    for entry in entries:
                        names.remove(entry.name)
                    _require(not names)
                for path, (fd, pin) in files.items():
                    _require(_pin(os.fstat(fd)) == pin == _pin(regular(path)))

            def metadata():
                fd = files[side][0]
                size = os.fstat(fd).st_size
                _require(0 < size <= 32 * MIB)
                raw = os.pread(fd, size + 1, 0)
                _require(len(raw) == size and same_json(parse(raw.decode('utf-8')), expected))
                return sha(raw)

            current()
            fd = files[archive][0]
            remaining = original['size']
            _require(os.fstat(fd).st_size == remaining)
            side_pin = metadata()
            current()
            digest = hashlib.sha256()
            last = time.monotonic()
            while remaining:
                chunk = os.read(fd, min(remaining, MIB))
                _require(chunk)
                digest.update(chunk)
                remaining -= len(chunk)
                if time.monotonic() - last >= 1:
                    current()
                    last = time.monotonic()
            _require(not os.read(fd, 1) and digest.hexdigest() == original['checksum'])

            def revalidate():
                current()
                _require(metadata() == side_pin)
                current()

            revalidate()
            entered = True
            try:
                yield revalidate
            finally:
                revalidate()
        held()
    except Exception:
        if entered:
            raise
        raise ValueError('ERP_SMS_INITIAL_ARCHIVE_UNPROVEN') from None
