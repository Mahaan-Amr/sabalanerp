"""Retain the promoted journal before finalize. Never acknowledge or resume an exchange."""

from copy import deepcopy
import hashlib
import os
from pathlib import Path
import re
import subprocess
import time

import native_postgres as pg
from native_advisory import InheritedHost
from native_engine_masks import _absent, _sync
from native_lease import holder_sql
from native_provision import _write
from erp_native_release import RELEASE, ROOT, STATE, observer
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY
from erp_sms_lease import _private, _require


def _archive_promoted(*, lock, session, proof, retained, originals, saved, record, stamp,
                      observed, rollback_child, guard, deadline):
    """Call after _install_exchange returns and before starting finalize.

    guard is the install fence. The one-shot completion needs a fresh owner
    guard for the closed fleet after the safety DB and journal are gone.
    Both callbacks must raise on uncertainty. Preserve partial files on error.
    """
    error = 'ERP_SMS_PROMOTED_ARCHIVE_UNPROVEN'
    try:
        _require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
                 and os.geteuid() == os.getegid() == 0 and type(deadline) is float
                 and 0 < deadline - time.monotonic() <= 900)
        parent, held, host = os.getpid(), lock.check(), observer()
        rollback, journal, database, advisory = deepcopy((session, record, observed, proof))
        operation = rollback['deploymentId']
        _require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + rollback['releaseId']
                 and rollback['phase'] == 'ROLLBACK_STARTED' and rollback['bootstrap'] is False
                 and type(rollback_child) is subprocess.Popen and rollback_child.returncode == 0)
        argv = tuple(rollback_child.args)
        _require(argv[-4:] == ('deployment', 'scripts/with-backend-control-ownership.sh', 'node',
                               'dist/scripts/deployment-rollback.js'))
        expected = (*argv[:-1], 'dist/scripts/deployment-finalize-recovery.js')
        catalog = journal['protectedCatalogRestore']
        checksum = journal['checksum']
        before, after = catalog['source']['database'], catalog['database']
        _require(journal['phase'] == 'DATABASE_PROMOTED' and journal['preservePackage'] is True
                 and journal['operationId'] == catalog['operationId'] == 'rollback-' + operation
                 and catalog['source']['deploymentId'] == operation
                 and re.fullmatch('[a-f0-9]{64}', checksum) and catalog['checkpointSha256'] == checksum
                 and after == dict(before, oid=database['databaseOid']) and before['oid'] != after['oid']
                 and database['systemIdentifier'] == after['systemIdentifier']
                 and database['database'] == after['name'] == 'sabalanerp')
        prefix = 'native-rollback-' + operation
        pending = _DIRECTORY / 'pending-restore.json'
        certificate = _DIRECTORY / 'deployment-protected-catalog-restore.json'
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        complete = STATE / (prefix + '-complete.json')
        incident = Path('/var/lib/sabalan-blue-green') / ('incident-' + operation)
        archive = incident / 'DATABASE_PROMOTED-restore.json'
        intent = dict(operation=operation, checksum=checksum, before=before, after=after)
        current, session_pin = _private(host, active, 0o600, 1024**2)
        _require(_same_json(current, rollback))
        pair = originals()
        old_pin, old_enrollment = saved
        pin, enrollment = pair
        for (old, raw), (new, updated) in zip(saved, pair, strict=True):
            _require(old[0][0] == new[0][0] and old[0][1] != new[0][1]
                     and hashlib.sha256(raw).digest() == old[1] and hashlib.sha256(updated).digest() == new[1])
        for suffix, raw in (('-original-pin.json', old_pin[1]), ('-original-enrollment.json', old_enrollment[1]),
                            ('-intent.json', host.owner.encode(intent))):
            _require(host.owner.read_state(STATE / (prefix + suffix))[1] == raw)

        def live(check):
            _require(os.getpid() == parent and lock.check() == held and time.monotonic() < deadline)
            _require(retained() is None and check() is None and retained() is None)
            _require(_private(host, active, 0o600, 1024**2)[1] == session_pin
                     and _private(host, STATE / ('edge-advisory-' + operation + '.json'), 0o400, 4096) == advisory
                     and originals() == pair and lock.check() == held and time.monotonic() < deadline)

        def before_finalize():
            live(guard)
            _absent(complete)
            _require(_private(host, pending, 0o600, 1024**2) == (journal, stamp))

        before_finalize()
        with os.fdopen(os.open(pending, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
            info = os.fstat(stream.fileno())
            _require((info.st_dev, info.st_ino, info.st_size, info.st_ctime_ns, info.st_mtime_ns) == stamp[0])
            raw = stream.read(1024**2 + 1)
        _require(len(raw) == stamp[0][2] and hashlib.sha256(raw).digest() == stamp[1])
        host.trusted(incident.parent, True)
        try:
            incident.lstat()
        except FileNotFoundError:
            before_finalize()
            incident.mkdir(mode=0o700)
            _sync(incident.parent)
        host.trusted(incident, True)
        directory = incident.lstat()
        _absent(archive)
        before_finalize()
        _write(archive, raw, 0o400)
        archived = _private(host, archive, 0o400, 1024**2)[1]
        _require(archived[1] == stamp[1])
        before_finalize()
        used = False
    except Exception:
        raise ValueError(error) from None

    def finish(*, finalize_child, closed):
        nonlocal used
        try:
            _require(not used)
            used = True

            def verify():
                live(closed)
                _require(type(finalize_child) is subprocess.Popen and finalize_child.returncode == 0
                         and tuple(finalize_child.args) == expected and os.path.samestat(directory, incident.lstat())
                         and _private(host, archive, 0o400, 1024**2)[1] == archived)
                _absent(pending)
                value, tag = _private(host, certificate, 0o600, 1024**2)
                _require(_same_json(value, catalog))
                return tag

            _absent(complete)
            published = verify()
            config, _, _ = pg.preflight()
            pg.check_identity(config, database)
            condition = holder_sql(operation, config, advisory[0]['session'])
            token = hashlib.sha256(rollback['leaseToken'].encode()).hexdigest()
            owner = hashlib.sha256(rollback['owner'].encode()).hexdigest()
            # same-release-host reads the finalized row after ROLLED_BACK.
            # Here the original deployment must still own ROLLBACK_STARTED.
            sql = f"""BEGIN READ ONLY;
              SET LOCAL search_path=pg_catalog;
              SET LOCAL statement_timeout='5s';
              SELECT json_build_object('operation',x.id,'checksum',x."encryptedSha256")
              FROM public.deployment_operations d JOIN public.recovery_operations x ON x.id='rollback-'||d.id
              WHERE ({condition}) AND current_setting('transaction_read_only')='on'
                AND d.id='{operation}' AND d.phase='ROLLBACK_STARTED' AND d."activeKey"='production'
                AND d."completedAt" IS NULL AND d."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') + interval '30 seconds'
                AND sha256(convert_to(d.owner,'UTF8'))=decode('{owner}','hex')
                AND sha256(convert_to(d."leaseToken",'UTF8'))=decode('{token}','hex')
                AND x.source='RESTORED' AND x.status='COMPLETED'
                AND x."encryptedSha256"=d."checkpointJson"->>'checksum';
              ROLLBACK;"""
            result = pg.bounded_query([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET,
                                       '-p', '5432', '-U', config['operator'], '-d',
                                       f'dbname=sabalanerp require_auth=scram-sha-256 passfile={pg.BASE}/pgpass',
                                       '-c', sql])
            _require(result == dict(operation=journal['operationId'], checksum=checksum) and verify() == published)
            payload = host.owner.encode(dict(intent, promotedSha256=archived[1].hex(),
                originalPin=old_pin[0][1].hex(), originalEnrollment=old_enrollment[0][1].hex(),
                restoredPin=pin[0][1].hex(), restoredEnrollment=enrollment[0][1].hex()))
            _write(complete, payload, 0o400)
            _require(_private(host, complete, 0o400, 16384)[1][1] == hashlib.sha256(payload).digest()
                     and verify() == published)
        except Exception:
            raise ValueError(error) from None

    return finish
