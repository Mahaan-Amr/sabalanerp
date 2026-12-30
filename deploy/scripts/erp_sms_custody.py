"""Private append-only SMS receipt store on the independent backup host.

The root is provisioned separately, outside the SFTP chroot and checkpoint
retention inventory. No path, pin, archive, or receipt is accepted from a
request. A generation is addressed by its authenticated deployment ID.
"""
from contextvars import ContextVar
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import time


_ROOT = Path('/var/lib/sabalanerp-sms-custody')
_LOCK = Path('/run/lock/sabalan-backup-storage.lock')


def _require(ok):
    if not ok:
        raise RuntimeError('SMS_RECEIPT_CUSTODY_UNPROVEN')


_inventory = ContextVar('locked_sms_inventory', default=None)


def _current_custodian(purpose):
    owner = _inventory.get()
    if purpose == 'inventory' and type(owner) is _InventoryRead:
        return owner
    if purpose == 'retain' and owner is None:
        # The primary and historical readers never import this backup-only
        # module. Only the live independent SSH handler owns a write scope.
        module = sys.modules.get('erp_sms_backup_pipe')
        if module is not None:
            _require(Path(module.__file__).resolve(strict=True)
                     == Path(__file__).resolve(strict=True).with_name('erp_sms_backup_pipe.py'))
            return module._active_custodian()
    # Reading an existing historical point can never authorize issuance.
    raise RuntimeError('SMS_INDEPENDENT_CUSTODIAN_UNAVAILABLE')


def _storage_lock(fd):
    from independent_drill_bootstrap import BACKUP, LOCKS

    _require(sys.platform == 'linux' and os.geteuid() == os.getegid() == 0
             and type(fd) is int and fd >= 0 and _LOCK in LOCKS)
    machine = Path('/sys/class/dmi/id/product_uuid').read_text().strip().lower()
    _require(hashlib.sha256(machine.encode()).hexdigest() == BACKUP)
    held = os.fstat(fd)
    _require(_LOCK.resolve(strict=True) == _LOCK and os.path.samestat(held, _LOCK.lstat())
             and stat.S_ISREG(held.st_mode) and held.st_uid == 0 and held.st_nlink == 1
             and not held.st_mode & 0o022)
    lock = re.search(r'^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+'
                     rf'([0-9a-f]+):([0-9a-f]+):{held.st_ino}\s+0\s+EOF$',
                     Path(f'/proc/self/fdinfo/{fd}').read_text(), re.MULTILINE)
    _require(lock and int(lock[1], 16) == os.major(held.st_dev)
             and int(lock[2], 16) == os.minor(held.st_dev)
             and os.path.samestat(held, os.fstat(fd)) and os.path.samestat(held, _LOCK.lstat()))
    return os.getpid(), fd, held.st_dev, held.st_ino


def _owner_binding(custodian, purpose):
    # The backup owner supplies its actual open descriptor. Do not scan for
    # another process's lock or acquire a replacement on a reopened path.
    _require(_current_custodian(purpose) is custodian)
    binding = custodian.binding()
    _require(type(binding) is tuple and len(binding) == 4)
    operation, session, held, source = binding
    _require(type(operation) is str and re.fullmatch('deploy-[a-zA-Z0-9_-]{1,43}', operation)
             and type(session) is tuple and len(session) == 3 and type(source) is dict
             and type(held) is tuple and len(held) == 4 and all(type(v) is int for v in held)
             and held == _storage_lock(held[1]))
    # Local owner clock only. The interval must already be limited to the
    # authenticated readback lifetime and must not slide across rechecks.
    session_id, observed, deadline = session
    _require(type(session_id) is str and session_id
             and type(observed) is int and type(deadline) is int
             and 0 <= observed <= time.monotonic_ns() < deadline)
    return operation, session, held, source.copy()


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


class _InventoryRead:
    # Scoped to one read of the independently pinned inventory under the
    # bootstrap or retirement owner's storage descriptor. Never used for
    # routing, admission, selection of the latest point, or persistence.
    def __init__(self, held, operation, identity, directory, expected):
        self.held = held
        self.operation = operation
        self.identity = identity.copy()
        self.directory = directory
        self.expected = expected.copy()
        now = time.monotonic_ns()
        self.session = (os.urandom(16).hex(), now, now + 5_000_000_000)

    def binding(self):
        from independent_drill_bootstrap import storage_owner
        _require(_inventory.get() is self and storage_owner() == self.held
                 and time.monotonic_ns() < self.session[2])
        _check_root(self.directory)
        return self.operation, self.session, self.held, self.identity.copy()

    def read_authenticated_receipts(self):
        _owner_binding(self, 'inventory')
        pair = self.expected.copy()
        for key, name in [('installation', 'installation.json'), ('latest', 'checkpoint-' + self.operation + '.json')]:
            pair[key + '_bytes'] = _read_back(self.directory, name, self.expected[key + '_bytes'], sync=False)
        _owner_binding(self, 'inventory')
        return pair


def inventory_installation_sha256(*, plan, storage_owner):
    """Read only the historical point selected by the verified inventory or
    sealed retirement result. No installation or routing capability is issued.
    The independent root owns the original two records. The signed-off
    inventory and sidecar provide comparison bytes, never replacement records.
    """
    from independent_drill_restore import STORE, REMOTE, UID, regular, read, parse
    from independent_drill_bootstrap import storage_owner as current_owner

    _require(_inventory.get() is None)
    operation = plan['checkpointId']
    checksum = plan['ciphertextSha256']
    source = plan['sourceDatabase'].copy()
    installation_pin = plan['smsInstallationSha256']
    _require(type(operation) is str and re.fullmatch('deploy-[a-zA-Z0-9_-]{1,43}', operation)
             and all(type(value) is str and re.fullmatch('[a-f0-9]{64}', value)
                     for value in (checksum, installation_pin))
             and set(source) == {'name', 'systemIdentifier', 'oid'} and source['name'] == 'sabalanerp'
             and type(storage_owner) is tuple and len(storage_owner) == 4
             and all(type(value) is int for value in storage_owner))
    identity = dict(database=source['name'], databaseOid=source['oid'], systemIdentifier=source['systemIdentifier'])
    release = operation[7:]
    archive = STORE / release / (operation + '.sabrec')
    side = archive.with_suffix('.sabrec.json')

    # The supervised root restore worker publishes a new sidecar inode
    # before verify_publication and restore_owner run. The ordinary source
    # and retirement checks still require the backup UID on entry.
    initial_uid = regular(side).st_uid
    _require(initial_uid in (UID, 0))

    def guard():
        _require(current_owner() == storage_owner == _storage_lock(storage_owner[1])
                 and plan['checkpointId'] == operation and plan['ciphertextSha256'] == checksum
                 and plan['smsInstallationSha256'] == installation_pin and plan['sourceDatabase'] == source
                 and regular(side).st_uid == initial_uid and regular(archive).st_size == plan['ciphertextSize']
                 and set(archive.parent.iterdir()) == {side, archive})

    guard()
    original = regular(side)
    raw = read(side)
    meta = parse(raw)
    if initial_uid == 0:
        _require(meta['lastDrill']['checkpointId'] == operation and meta['lastDrill']['checksum'] == checksum)
    _require(meta['id'] == meta['deploymentId'] == operation and meta['releaseId'] == release
             and meta['sourceDatabase'] == source and meta['checksum'] == checksum
             and meta['size'] == plan['ciphertextSize'] and meta['remoteVerified'] is True
             and meta['remotePath'] == f'{REMOTE}/{release}/{archive.name}'
             and meta['manifest']['formatVersion'] == 2 and meta['manifest']['applicationTopology'] == 'erp-only'
             and meta['manifest']['packageType'] == 'COMPLETE')
    sms = meta['smsInstallation']
    _require(type(sms) is dict and set(sms) == {'deploymentId', 'targetCommit', 'receiptSha256', 'activationMicros'}
             and sms['deploymentId'] != operation and sms['receiptSha256'] == meta['directCatalogReceiptSha256'])
    def canonical(record):
        return (json.dumps(record, sort_keys=True, separators=(',', ':')) + '\n').encode()
    installation = canonical(dict(identity, deployment_id=sms['deploymentId'], target_commit=sms['targetCommit'],
                                  receipt_sha256=sms['receiptSha256'], activation_micros=sms['activationMicros']))
    latest = canonical(dict(identity, latest_deployment_id=operation, latest_target_commit=meta['targetCommit'],
                            checkpoint_sha256=checksum, installation_sha256=installation_pin))
    expected = dict(installation_bytes=installation, installation_sha256=installation_pin,
                    latest_bytes=latest, latest_sha256=hashlib.sha256(latest).hexdigest())
    _validated_pair(expected, operation, identity, checkpoint_checksum=checksum)
    guard()
    directory = os.open(_ROOT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        _check_root(directory)
        owner = _InventoryRead(storage_owner, operation, identity, directory, expected)
        token = _inventory.set(owner)
        try:
            binding = _owner_binding(owner, 'inventory')
            stored = owner.read_authenticated_receipts()
            _validated_pair(stored, operation, identity, checkpoint_checksum=checksum)
            _require(os.path.samestat(original, regular(side)) and read(side) == raw)
            guard()
            _require(owner.read_authenticated_receipts() == stored and _owner_binding(owner, 'inventory') == binding)
            return installation_pin
        finally:
            _inventory.reset(token)
    finally:
        os.close(directory)


def retain_authenticated_receipt():
    """Persist one authenticated installation or completed checkpoint.

    The owner authenticates the source, operation, lifetime installation pin
    and (for a checkpoint) freshness and independent archive readback. Its
    binding is (deployment ID, (session ID, observation ns, deadline ns),
    (PID, fd, device, inode), source DB).
    It must stay live for the full storage lock interval. No latest
    pointer is inferred from filenames, timestamps or the stored bytes.
    """
    custodian = _current_custodian('retain')
    binding = _owner_binding(custodian, 'retain')
    operation, _, _, identity = binding
    pair = custodian.read_authenticated_receipts()
    _require(type(pair) is dict)
    pair = pair.copy()
    name, raw = _validated_pair(pair, operation, identity)
    _require(_owner_binding(custodian, 'retain') == binding)
    directory = os.open(_ROOT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        def recheck():
            _require(_owner_binding(custodian, 'retain') == binding)
            _check_root(directory)

        recheck()
        if 'latest_bytes' in pair:
            _read_back(directory, 'installation.json', pair['installation_bytes'])
        _require(custodian.read_authenticated_receipts() == pair)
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
        _read_back(directory, name, raw)
        recheck()
        return hashlib.sha256(raw).hexdigest()
    finally:
        os.close(directory)
