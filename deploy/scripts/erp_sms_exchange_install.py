"""Private one-way native identity installation. Never resume a partial pair."""

from contextlib import ExitStack
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import time

import native_postgres as pg
from native_advisory import InheritedHost
from native_engine_masks import _absent
from native_provision import _write
from erp_native_release import RELEASE, ROOT, STATE, observer
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY
from erp_sms_lease import _private, _require, _unique


def _install_exchange(*, lock, session, identity, saved, originals, retained, record, stamp,
                      pin_bytes, enrollment_bytes, installed, guard, deadline):
    """Use only the original owner's DATABASE_PROMOTED result after D.

    guard() must re-prove the stopped boundary, controlled restore exit,
    maintenance, holder and original window even between renames. It must
    not use the old fixed-OID check or consume the one-shot census again.
    retained() is the live archive reader. Only installed() performs P.
    """
    try:
        _require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
                 and os.geteuid() == os.getegid() == 0 and type(deadline) is float
                 and 0 < deadline - time.monotonic() <= 900
                 and all(callable(fn) for fn in (originals, retained, installed, guard)))
        parent, held, host = os.getpid(), lock.check(), observer()
        rollback, database, pair, journal = deepcopy((session, identity, saved, record))
        operation = rollback['deploymentId']
        _require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + rollback['releaseId']
                 and rollback['phase'] == 'ROLLBACK_STARTED' and rollback['bootstrap'] is False
                 and re.fullmatch('[a-f0-9]{64}', rollback['leaseToken']))
        prefix = 'native-rollback-' + operation
        pending = _DIRECTORY / 'pending-restore.json'
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        paths = (host.POSTGRES_PIN, host.SCRIPTS / 'native-recovery.json')
        staged = tuple(path.with_name('.' + prefix + '-' + path.name) for path in paths)
        wanted = (pin_bytes, enrollment_bytes)
        (_, old_pin), (_, old_enrollment) = pair
        _require(all(type(raw) is bytes and 0 < len(raw) <= 16384
                     for raw in (old_pin, old_enrollment, *wanted)))
        config, enrollment = (json.loads(raw.decode('utf-8'), object_pairs_hook=_unique)
                              for raw in (old_pin, old_enrollment))
        pg.check_identity(config, database)
        catalog = journal['protectedCatalogRestore']
        before = dict(name='sabalanerp', oid=database['databaseOid'], systemIdentifier=database['systemIdentifier'])
        oid = catalog['database']['oid']
        after = dict(before, oid=oid)
        _require(journal['phase'] == 'DATABASE_PROMOTED' and journal['preservePackage'] is True
                 and journal['operationId'] == catalog['operationId'] == 'rollback-' + operation
                 and journal['checksum'] == catalog['checkpointSha256']
                 and re.fullmatch('[a-f0-9]{64}', journal['checksum'])
                 and catalog['source']['deploymentId'] == operation and catalog['source']['database'] == before
                 and catalog['database'] == after and oid != before['oid']
                 and re.fullmatch('[1-9][0-9]{0,9}', oid) and int(oid) <= 4294967295)
        encode = host.owner.encode
        _require(encode(config) == old_pin and encode(enrollment) == old_enrollment
                 and enrollment['postgresPinSha256'] == hashlib.sha256(old_pin).hexdigest()
                 and pin_bytes == encode(dict(config, databaseOid=oid))
                 and enrollment_bytes == encode(dict(enrollment, postgresPinSha256=hashlib.sha256(pin_bytes).hexdigest())))
        intent = encode(dict(operation=operation, checksum=journal['checksum'], before=before, after=after))
        archive = [(STATE / (prefix + suffix), raw) for suffix, raw in (
            ('-original-pin.json', old_pin), ('-original-enrollment.json', old_enrollment),
            ('-intent.json', intent))]
        expected = list(pair)
        temporary = [None, None]

        def live():
            _require(os.getpid() == parent and lock.check() == held and time.monotonic() < deadline)
            _require(retained() is None and guard() is None and retained() is None)
            _require(os.getpid() == parent and lock.check() == held and time.monotonic() < deadline)

        def sample(path):
            value, tag = _private(host, path, 0o600, 16384)
            raw = encode(value)
            _require(hashlib.sha256(raw).digest() == tag[1])
            return tag, raw

        live()
        current, session_pin = _private(host, active, 0o600, 1024**2)
        _require(_same_json(current, rollback))
        for path, raw in archive:
            _require(_private(host, path, 0o400, 16384)[1][1] == hashlib.sha256(raw).digest())

        with ExitStack() as stack:
            directories = []
            for path in paths:
                host.trusted(path.parent, True)
                fd = os.open(path.parent, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
                stack.callback(os.close, fd)
                directories.append(fd)

            def verify():
                live()
                _absent(STATE / (prefix + '-complete.json'))
                _require(_private(host, active, 0o600, 1024**2)[1] == session_pin
                         and _private(host, pending, 0o600, 1024**2) == (journal, stamp)
                         and originals() == expected)
                for i, path in enumerate(paths):
                    host.trusted(path.parent, True)
                    _require(os.path.samestat(path.parent.lstat(), os.fstat(directories[i])))
                    if temporary[i] is None:
                        _absent(staged[i])
                    else:
                        _require(sample(staged[i]) == temporary[i])
                    _require(sample(path) == expected[i])
                _require(lock.check() == held and time.monotonic() < deadline)

            # Both complete replacements must be durable before changing either
            # name. Never unlink, rewind or retry on an ambiguous result.
            verify()
            for i, path in enumerate(staged):
                _write(path, wanted[i], 0o600)
                temporary[i] = sample(path)
                _require(temporary[i][1] == wanted[i])
                verify()
            for i, path in enumerate(paths):
                fd = directories[i]
                tag, raw = temporary[i]
                _require(tag[0][0] == pair[i][0][0][0] and tag[0][1] != pair[i][0][0][1])
                os.replace(staged[i].name, path.name, src_dir_fd=fd, dst_dir_fd=fd)
                os.fsync(fd)
                # Rename may change ctime. Preserve the staged inode and bytes.
                observed, content = sample(path)
                _require(observed[0][:3] == tag[0][:3] and observed[0][4] == tag[0][4]
                         and observed[1] == tag[1] and content == raw)
                expected[i] = (observed, content)
                temporary[i] = None
                verify()
            result = installed()
            _require(_same_json(result, dict(database, databaseOid=oid)))
            verify()
            return result
    except Exception:
        raise ValueError('ERP_SMS_EXCHANGE_INSTALL_UNPROVEN') from None
