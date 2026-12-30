"""Backup-local sidecar observation only. The full archive check remains in _hold_before_sms."""
from contextlib import ExitStack
import os
import re
import stat
import time

from erp_sms_admin_channel import _admin_session
from erp_sms_custody import _storage_lock
from erp_sms_initial_archive import _expected, _open, _pin
from independent_drill_bootstrap import LOCKS, hold_locks, storage_owner
from independent_drill_restore import MIB, STORE, UID, parse, regular, same_json, sha


def _read_checkpoint_scope(operation, target):
    """Return only the archive checksum declared in this operation's pinned sidecar."""
    def check(ok):
        if not ok:
            raise ValueError('ERP_SMS_CHECKPOINT_SCOPE_HOLD')

    try:
        deadline = time.monotonic() + 180
        admin = _admin_session()
        check(type(operation) is str and type(target) is str
              and re.fullmatch('deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', operation)
              and re.fullmatch('[a-f0-9]{40}', target))
        release = operation[7:]
        name = operation + '.sabrec'
        folder = STORE / release
        archive = folder / name
        side = folder / (name + '.json')

        def live():
            admin()
            check(time.monotonic() < deadline)

        with ExitStack() as stack:
            live()
            # This observer does not provision missing bootstrap lock files.
            locks = tuple(_pin(regular(path)) for path in LOCKS)
            hold_locks(stack)
            owner = storage_owner()

            def held():
                live()
                check(storage_owner() == owner == _storage_lock(owner[1])
                      and tuple(_pin(regular(path)) for path in LOCKS) == locks)

            held()
            root = _open(stack, STORE, directory=True)
            directory = _open(stack, release, root, directory=True)
            root_id = os.fstat(root)
            folder_pin = _pin(os.fstat(directory))
            files = {}
            for path in (archive, side):
                info = regular(path)
                check(info.st_uid == UID and stat.S_IMODE(info.st_mode) == 0o600)
                files[path] = (_open(stack, path.name, directory), _pin(info))

            def current():
                held()
                check(STORE.resolve(strict=True) == STORE and os.path.samestat(root_id, STORE.lstat())
                      and _pin(folder.lstat()) == folder_pin == _pin(os.fstat(directory)))
                for path, (fd, pin) in files.items():
                    check(_pin(os.fstat(fd)) == pin == _pin(regular(path)))

            def metadata():
                current()
                fd = files[side][0]
                size = os.fstat(fd).st_size
                check(0 < size <= 32 * MIB)
                raw = os.pread(fd, size + 1, 0)
                check(len(raw) == size)
                current()
                return raw

            raw = metadata()
            side_pin = sha(raw)
            record = parse(raw.decode('utf-8'))
            del raw
            checkpoint = record['canonicalMetadata']
            check(type(checkpoint) is dict and checkpoint['targetCommit'] == target)
            # Check internal consistency only. The subsequent archive owner
            # independently compares the primary DB identity and full metadata.
            source = checkpoint['sourceDatabase']
            identity = dict(database=source['name'], databaseOid=source['oid'],
                            systemIdentifier=source['systemIdentifier'])
            bound_release, bound_name, document = _expected(operation, identity, checkpoint)
            check((bound_release, bound_name) == (release, name) and same_json(record, document)
                  and os.fstat(files[archive][0]).st_size == checkpoint['size'])
            checksum = checkpoint['checksum']
            check(sha(metadata()) == side_pin)
            current()
        live()
        return checksum
    except Exception:
        raise ValueError('ERP_SMS_CHECKPOINT_SCOPE_HOLD') from None
