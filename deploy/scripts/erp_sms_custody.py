"""Private append-only SMS receipt store on the independent backup host.

The root is provisioned separately, outside the SFTP chroot and checkpoint
retention inventory. No path, pin, archive, or receipt is accepted from a
request. A generation is addressed by its authenticated deployment ID.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys


_ROOT = Path('/var/lib/sabalanerp-sms-custody')
_LOCK = Path('/run/lock/sabalan-backup-storage.lock')


def _require(ok):
    if not ok:
        raise RuntimeError('SMS_RECEIPT_CUSTODY_UNPROVEN')


def _current_custodian():
    # Integration boundary for the independent host owner. No issuer is
    # enrolled yet. Never fall back to caller-supplied readers or local pins.
    raise RuntimeError('SMS_INDEPENDENT_CUSTODIAN_UNAVAILABLE')


def _storage_lock():
    from independent_drill_bootstrap import BACKUP

    _require(sys.platform == 'linux' and os.geteuid() == os.getegid() == 0)
    machine = Path('/sys/class/dmi/id/product_uuid').read_text().strip().lower()
    _require(hashlib.sha256(machine.encode()).hexdigest() == BACKUP)
    held = os.fstat(9)
    _require(_LOCK.resolve(strict=True) == _LOCK and os.path.samestat(held, _LOCK.lstat())
             and stat.S_ISREG(held.st_mode) and held.st_uid == 0 and held.st_nlink == 1
             and not held.st_mode & 0o022)
    _require(re.search(rf'^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+'
                       rf'[0-9a-f]+:[0-9a-f]+:{held.st_ino}\s+0\s+EOF$',
                       Path('/proc/self/fdinfo/9').read_text(), re.MULTILINE))
    return held.st_dev, held.st_ino


def _check_root(directory):
    for path in _ROOT.parents:
        info = path.lstat()
        _require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
    info = os.fstat(directory)
    _require(os.path.samestat(info, _ROOT.lstat()) and stat.S_ISDIR(info.st_mode)
             and info.st_uid == info.st_gid == 0 and stat.S_IMODE(info.st_mode) == 0o700)


def _read_back(directory, name, expected, *, sync=True):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    try:
        before = os.fstat(fd)
        _require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1
                 and before.st_uid == before.st_gid == 0 and stat.S_IMODE(before.st_mode) == 0o400
                 and before.st_size == len(expected) and before.st_dev == os.fstat(directory).st_dev)
        raw = os.read(fd, len(expected) + 1)
        _require(raw == expected and not os.read(fd, 1))
        # A previous attempt may have stopped before syncing the directory.
        if sync:
            os.fsync(fd)
        for current in (os.fstat(fd), os.stat(name, dir_fd=directory, follow_symlinks=False)):
            _require(os.path.samestat(before, current) and before.st_ctime_ns == current.st_ctime_ns
                     and before.st_mtime_ns == current.st_mtime_ns and before.st_size == current.st_size)
        return raw
    finally:
        os.close(fd)


def _validated_pair(pair, operation, identity, *, checkpoint_checksum=None):
    from erp_sms_return import _compare_record, _compare_receipts, _matches

    initial = {'installation_bytes', 'installation_sha256'}
    _require(type(pair) is dict and set(pair) in (initial, initial | {'latest_bytes', 'latest_sha256'}))
    raw = pair['installation_bytes']
    row = _compare_record(raw, pair['installation_sha256'], {
        'database', 'databaseOid', 'systemIdentifier', 'deployment_id', 'target_commit',
        'receipt_sha256', 'activation_micros',
    })
    _require(all(row[key] == identity.get(key) for key in ('database', 'databaseOid', 'systemIdentifier'))
             and row['database'] == 'sabalanerp' and _matches('[1-9][0-9]{0,9}', row['databaseOid'])
             and _matches('[1-9][0-9]{0,19}', row['systemIdentifier'])
             and _matches('deploy-[a-zA-Z0-9_-]{1,43}', row['deployment_id'])
             and _matches('[a-f0-9]{40}', row['target_commit'])
             and _matches('[a-f0-9]{64}', row['receipt_sha256'])
             and _matches('[1-9][0-9]{0,15}000', row['activation_micros']))
    _require(raw == (json.dumps(row, sort_keys=True, separators=(',', ':')) + '\n').encode())
    if set(pair) == initial:
        _require(checkpoint_checksum is None and operation == row['deployment_id'])
        return 'installation.json', raw
    conflicts, records = _compare_receipts(identity, **pair)
    _require(not conflicts and operation == records['latest']['latest_deployment_id'])
    if checkpoint_checksum is not None:
        _require(records['latest']['checkpoint_sha256'] == checkpoint_checksum)
    return 'checkpoint-' + records['latest']['latest_deployment_id'] + '.json', pair['latest_bytes']


def inventory_installation_sha256(*, checkpoint_id, checksum, source_database):
    """Compare inventory id/checksum/sourceDatabase against one owner-selected generation.

    The three arguments are comparison keys only. The session must already
    identify this checkpoint and authenticate both receipt digests. Never
    select a path or a trust anchor from inventory or return receipt bytes.
    """
    custodian = _current_custodian()
    lock = _storage_lock()
    binding = custodian.binding()
    _require(type(binding) is tuple and len(binding) == 4)
    operation, session, held, source = binding
    _require(type(operation) is str and re.fullmatch('deploy-[a-zA-Z0-9_-]{1,43}', operation)
             and type(session) is str and session and type(held) is tuple and held == lock
             and type(source) is dict and type(checkpoint_id) is str and checkpoint_id == operation
             and type(checksum) is str and re.fullmatch('[a-f0-9]{64}', checksum)
             and type(source_database) is dict and all(type(v) is str for v in source_database.values()))
    identity = source.copy()
    expected_source = dict(name=identity['database'], oid=identity['databaseOid'],
                           systemIdentifier=identity['systemIdentifier'])
    _require(source_database == expected_source)
    authenticated = custodian.read_authenticated_receipts()
    _require(type(authenticated) is dict)
    pair = authenticated.copy()
    _validated_pair(pair, operation, identity, checkpoint_checksum=checksum)
    generation = 'checkpoint-' + operation + '.json'
    directory = os.open(_ROOT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        def recheck():
            _require(_current_custodian() is custodian and _storage_lock() == lock
                     and custodian.binding() == (operation, session, lock, identity)
                     and source_database == expected_source)
            _check_root(directory)

        recheck()
        stored = dict(pair)
        stored['installation_bytes'] = _read_back(directory, 'installation.json',
                                                  pair['installation_bytes'], sync=False)
        stored['latest_bytes'] = _read_back(directory, generation, pair['latest_bytes'], sync=False)
        _validated_pair(stored, operation, identity, checkpoint_checksum=checksum)
        _require(custodian.read_authenticated_receipts() == pair)
        recheck()
        return pair['installation_sha256']
    finally:
        os.close(directory)


def retain_authenticated_receipt():
    """Persist one authenticated installation or completed checkpoint.

    The owner authenticates the source, operation, lifetime installation pin
    and (for a checkpoint) freshness and independent archive readback. Its
    binding is (deployment ID, opaque session ID, FD9 identity, source DB).
    It must stay live for the full storage lock interval. No latest
    pointer is inferred from filenames, timestamps or the stored bytes.
    """
    custodian = _current_custodian()
    lock = _storage_lock()
    binding = custodian.binding()
    _require(type(binding) is tuple and len(binding) == 4)
    operation, session, held, source = binding
    _require(type(operation) is str and type(session) is str and session
             and type(held) is tuple and held == lock and type(source) is dict)
    identity = source.copy()
    pair = custodian.read_authenticated_receipts()
    _require(type(pair) is dict)
    pair = pair.copy()
    name, raw = _validated_pair(pair, operation, identity)
    directory = os.open(_ROOT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        def recheck():
            _require(_current_custodian() is custodian
                     and custodian.binding() == (operation, session, lock, identity)
                     and _storage_lock() == lock)
            _check_root(directory)

        recheck()
        if 'latest_bytes' in pair:
            _read_back(directory, 'installation.json', pair['installation_bytes'])
        recheck()
        try:
            fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                         0o400, dir_fd=directory)
        except FileExistsError:
            # Only an exact retry is safe. Never repair, truncate or remove
            # a conflicting generation, including an interrupted partial file.
            _read_back(directory, name, raw)
        else:
            try:
                written = 0
                while written < len(raw):
                    count = os.write(fd, raw[written:])
                    _require(count > 0)
                    written += count
                os.fsync(fd)
            finally:
                os.close(fd)
        os.fsync(directory)
        _read_back(directory, name, raw)
        if 'latest_bytes' in pair:
            _read_back(directory, 'installation.json', pair['installation_bytes'])
        _require(custodian.read_authenticated_receipts() == pair)
        recheck()
    finally:
        os.close(directory)
