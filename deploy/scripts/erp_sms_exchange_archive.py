"""Exclusive pre-exchange archive for the original native rollback owner."""

from copy import deepcopy
import hashlib
import os
from pathlib import Path
import re
import subprocess
import time

from erp_native_release import RELEASE, ROOT, STATE, observer
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY
from erp_sms_lease import _private, _require
from native_advisory import InheritedHost
from native_provision import _write


def _archive_exchange(*, lock, guard, holder, proof, session, identity, pin, saved, originals,
                      journal, read, deadline):
    """Call once after the owner's F comparison, before any acknowledgement.

    saved and journal are the original originals() and _restore_journal results.
    Pass the same files_promoted.read closure and check_stage. Never resume a
    partial prefix here. Keep every file on error for separate reconciliation.
    """
    try:
        _require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
                 and os.geteuid() == os.getegid() == 0 and type(holder) is subprocess.Popen
                 and type(deadline) is float and 0 < deadline - time.monotonic() <= 900)
        parent, held, child, host = os.getpid(), lock.check(), holder.pid, observer()
        operation = session['deploymentId']
        _require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + session['releaseId']
                 and session['phase'] == 'ROLLBACK_STARTED' and session['bootstrap'] is False
                 and holder.args[-3:] == ['hold-edge', operation, str(parent)])
        baseline, pair, advisory = deepcopy((journal, saved, proof))
        (_, pin_raw), (_, enrollment_raw) = pair
        staged, safety, catalog, stamp = baseline
        before = catalog['source']['database']
        after = catalog['database']
        _require(catalog['source']['deploymentId'] == operation
                 and catalog['operationId'] == 'rollback-' + operation
                 and re.fullmatch('[a-f0-9]{64}', catalog['checkpointSha256'])
                 and before == dict(name='sabalanerp', oid=identity['databaseOid'],
                                    systemIdentifier=identity['systemIdentifier'])
                 and after == dict(before, oid=after['oid']) and after['oid'] != before['oid']
                 and re.fullmatch('[1-9][0-9]{0,9}', after['oid'])
                 and advisory[0]['holder'] == child
                 and advisory[0]['session'][2:] == ['postgres', before['systemIdentifier']]
                 and pin['release']['native']['enrollmentSha256'] == hashlib.sha256(enrollment_raw).hexdigest())
        intent = host.owner.encode(dict(operation=operation, checksum=catalog['checkpointSha256'],
                                        before=before, after=after))
        prefix = 'native-rollback-' + operation
        files = ((STATE / (prefix + '-original-pin.json'), pin_raw),
                 (STATE / (prefix + '-original-enrollment.json'), enrollment_raw),
                 (STATE / (prefix + '-intent.json'), intent))
        receipt = STATE / ('edge-advisory-' + operation + '.json')
        pending = _DIRECTORY / 'pending-restore.json'
        blocked = (STATE / (prefix + '-complete.json'), _DIRECTORY / (prefix + '-ready.json'))
        host.trusted(STATE, True)
        directory = STATE.lstat()
        archived = []

        def live():
            _require(os.getpid() == parent and lock.check() == held and time.monotonic() < deadline
                     and holder.pid == child and holder.poll() is None and guard() is None)
            host.trusted(STATE, True)
            _require(os.path.samestat(directory, STATE.lstat())
                     and _private(host, receipt, 0o400, 4096) == advisory)

        def verify():
            live()
            _require(originals() == pair)
            for path, (expected, raw) in zip((host.POSTGRES_PIN, host.SCRIPTS / 'native-recovery.json'),
                                              pair, strict=True):
                value, current = _private(host, path, 0o600, 16384)
                _require(type(raw) is bytes and current == expected and current[1] == hashlib.sha256(raw).digest()
                         and host.owner.encode(value) == raw)
            _require(value['postgresPinSha256'] == pair[0][0][1].hex())
            record, current = _private(host, pending, 0o600, 1024**2)
            _require(current == stamp and record['phase'] == 'FILES_PROMOTED'
                     and record['stagedDatabase'] == staged and record['safetyDatabase'] == safety
                     and _same_json(record['protectedCatalogRestore'], catalog))
            for path in (*blocked, *(p for p, _ in files[len(archived):])):
                try:
                    path.lstat()
                except FileNotFoundError:
                    continue
                raise ValueError
            retained()

        def retained():
            live()
            for (path, raw), saved_stamp in zip(files, archived):
                _require(_private(host, path, 0o400, 16384)[1] == saved_stamp
                         and host.owner.read_state(path)[1] == raw)
            live()

        _require(read() == baseline)
        verify()
        for path, raw in files:
            _write(path, raw, 0o400)
            archived.append(_private(host, path, 0o400, 16384)[1])
            verify()
        _require(read() == baseline)
        verify()
        return retained
    except Exception:
        raise ValueError('ERP_SMS_EXCHANGE_ARCHIVE_UNPROVEN') from None
