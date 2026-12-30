"""Observe one native Paper finalize under the original rollback owner."""

from copy import deepcopy
from datetime import datetime, timedelta, timezone
import hashlib
import os
import re
import stat
import subprocess
import time

import native_postgres as pg
from erp_native_release import RELEASE, ROOT
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY
from erp_sms_gates_journal import _journal_entries
from erp_sms_lease import _private, _require


def _after_finalize(*, host, operation, promoted, rollback_child, installed, boundary, initial,
                    sample, changed, catalog, prior):
    """Bind inside _restore_catalog.readback after the owner's P acknowledgement.

    All arguments are private locals of that owner, including its validated
    catalog expression and live SQL reader. Call the result once with the
    reaped finalize child, before heartbeat, service changes or lease release.
    """
    error = 'ERP_SMS_AFTER_FINALIZE_UNPROVEN'

    def absent(path):
        try:
            path.lstat()
        except FileNotFoundError:
            return
        raise RuntimeError(error)

    def directory(path):
        host.trusted(path, True)
        info = path.lstat()
        _require(stat.S_ISDIR(info.st_mode))
        return info.st_dev, info.st_ino

    def journal():
        # finalize writes recovery state, not the deployment journal.
        absent(reports / (operation + '.journal.jsonl'))
        path = reports / 'active-deployment.jsonl'
        host.trusted(path)
        before = path.lstat()
        _require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1
                 and stat.S_IMODE(before.st_mode) == 0o600 and 0 < before.st_size <= 8 * 1024**2)
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
            raw = stream.read(before.st_size + 1)
            for item in (os.fstat(stream.fileno()), path.lstat()):
                _require(os.path.samestat(before, item) and item.st_size == len(raw) == before.st_size
                         and item.st_ctime_ns == before.st_ctime_ns and item.st_mtime_ns == before.st_mtime_ns)
        _require(raw.endswith(b'\n'))
        rows = list(_journal_entries(operation, _require, raw))
        _require(rows[0]['event'] == 'deployment-prepared' and rows[0]['phase'] == 'PREFLIGHT'
                 and rows[-1]['phase'] == 'ROLLBACK_STARTED'
                 and sum(r['event'] == 'phase-transition' and r['phase'] == 'ROLLBACK_STARTED' for r in rows) == 1
                 and not any(r['phase'] in ('TRAFFIC_OPENED', 'RECOVERY_REQUIRED', 'ROLLED_BACK', 'COMPLETED')
                             or r['event'] in ('maintenance-deactivation-requested', 'deployment-finished') for r in rows))
        return before.st_dev, before.st_ino, before.st_ctime_ns, before.st_mtime_ns, hashlib.sha256(raw).digest()

    def stable():
        _require(boundary() == (initial, changed))
        pins = tuple(_private(host, path, 0o600, 16384)[1] for path in
                     (host.POSTGRES_PIN, host.SCRIPTS / 'native-recovery.json'))
        return directory(_DIRECTORY), directory(safety_root), pins, journal(), pg.verify()

    def observe(predicate, actors=None):
        # sample checks the original holder, token, lease, expected clients,
        # full checkpoint and all three receipt hashes under the promoted OID.
        result, sampled = sample(changed, f'({catalog}) AND ({predicate})', changed, actors=actors)
        _require(result == prior)
        return sampled

    try:
        _require(re.fullmatch(RELEASE, operation) and type(rollback_child) is subprocess.Popen
                 and rollback_child.returncode == 0 and rollback_child.args[-1] == 'dist/scripts/deployment-rollback.js')
        expected = [*rollback_child.args[:-1], 'dist/scripts/deployment-finalize-recovery.js']
        record, _ = deepcopy(promoted)
        recovery = 'rollback-' + operation
        certificate = record['protectedCatalogRestore']
        checksum, started = record['checksum'], record['startedAt']
        staged, safety = record['stagedDatabase'], record['safetyDatabase']
        old = certificate['source']['database']['oid']
        _require(record['phase'] == 'DATABASE_PROMOTED' and record['operationId'] == certificate['operationId'] == recovery
                 and record['preservePackage'] is True and record['packageType'] == 'COMPLETE'
                 and record['safetyFilesRoot'] == '/app/storage/recovery/safety/' + recovery
                 and certificate['database']['oid'] == changed['databaseOid'] != old
                 and re.fullmatch('[1-9][0-9]{0,9}', old) and re.fullmatch('[a-f0-9]{64}', checksum)
                 and checksum == certificate['checkpointSha256']
                 and re.fullmatch('sabalan_restore_[a-f0-9]{12}', staged)
                 and re.fullmatch('sabalan_safety_[a-f0-9]{12}', safety)
                 and re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z', started))
        reports = ROOT / 'reports/deploy'
        safety_root = _DIRECTORY.parents[1] / 'sabalanerp_backend_recovery' / '_data' / 'safety'
        pending = _DIRECTORY / 'pending-restore.json'
        state = _DIRECTORY / 'state.json'
        installed_file = _DIRECTORY / 'deployment-protected-catalog-restore.json'
        original = stable()
        pg.check_identity(changed, original[-1])
        _require(installed() is None)
        directory(safety_root / recovery)
        # An interrupted execution with an existing result needs reconciliation,
        # not another replay of erasure, audit and notification side effects.
        sampled = observe(f"""NOT EXISTS (SELECT FROM public.recovery_operations WHERE id='{recovery}')
            AND NOT EXISTS (SELECT FROM public.recovery_audit_events WHERE "operationId"='{recovery}'
                            AND "eventType"='RECOVERY_RESTORE_COMPLETED')""")
        _require(stable() == original and _private(host, pending, 0o600, 1024**2) == promoted
                 and time.clock_gettime(time.CLOCK_BOOTTIME) - sampled < 30)
        # RecoveryCoordinationState.write can publish the first state file.
        # Its JS clock has millisecond precision.
        earliest = datetime.now(timezone.utc) - timedelta(milliseconds=1)
        used = False
    except Exception:
        raise RuntimeError(error) from None

    def cleanup():
        _require(stable() == original)
        absent(pending)
        absent(safety_root / recovery)
        restored, stamp = _private(host, installed_file, 0o600, 1024**2)
        current, state_pin = _private(host, state, 0o600, 8192)
        _require(_same_json(restored, certificate)
                 and current == dict(mode='NORMAL', updatedAt=current['updatedAt'])
                 and started <= current['updatedAt']
                 and earliest <= datetime.strptime(current['updatedAt'], '%Y-%m-%dT%H:%M:%S.%fZ').replace(tzinfo=timezone.utc)
                 <= datetime.now(timezone.utc))
        return stamp, state_pin

    def readback(*, finalize_child):
        nonlocal used
        try:
            _require(not used)
            used = True
            _require(type(finalize_child) is subprocess.Popen and finalize_child.returncode == 0
                     and finalize_child.args == expected)
            files = cleanup()
            predicate = f"""NOT EXISTS (SELECT FROM pg_database
                WHERE oid={old}::oid OR datname IN ('{staged}','{safety}'))
              AND EXISTS (SELECT FROM pg_database db JOIN pg_roles r ON r.oid=db.datdba
                WHERE db.datname=current_database() AND db.datallowconn AND NOT db.datistemplate
                  AND db.datconnlimit=-1 AND r.rolname=current_user AND r.rolsuper AND r.rolcanlogin)
              AND EXISTS (SELECT FROM public.recovery_operations x
                WHERE x.id='{recovery}' AND x.source='RESTORED' AND x.status='COMPLETED'
                  AND x."packageType"='COMPLETE' AND x.progress=100 AND x."encryptedSha256"='{checksum}'
                  AND x."errorCode" IS NULL AND x."errorMessage" IS NULL
                  AND x."breakGlassReason"='Automatic rollback for deployment {operation}'
                  AND x."restoreStartedAt"=timestamp '{started}'
                  AND x."completedAt" BETWEEN x."restoreStartedAt" AND clock_timestamp() AT TIME ZONE 'UTC'
                  AND (SELECT count(*)=1 AND bool_and((e."packageChecksum"=x."encryptedSha256"
                    AND e."actorId" IS NOT DISTINCT FROM x."createdById"
                    AND e.details=jsonb_build_object('actorDisplay','Automated deployment service',
                      'packageType','COMPLETE','globalSessionRevocation',true,'authorizationMode','BREAK_GLASS',
                      'approvalExpiresAt',NULL,'breakGlassReason',x."breakGlassReason")) IS TRUE)
                    FROM public.recovery_audit_events e WHERE e."operationId"=x.id
                      AND e."eventType"='RECOVERY_RESTORE_COMPLETED'))"""
            sampled = observe(predicate)
            _require(cleanup() == files and boundary() == (initial, changed)
                     and time.clock_gettime(time.CLOCK_BOOTTIME) - sampled < 30)

            def verify_runtime(observe_claims=None):
                # Before the first start require full quiet. Thereafter accept
                # only the observed restored Worker or its exact Worker/API pair.
                # Startup may atomically republish NORMAL. Pin that generation
                # across both live observations and SQL. The installed restore
                # certificate must still be the original file in either mode.
                live_files = cleanup()
                actors = None
                if observe_claims is None:
                    _require(live_files == files)
                else:
                    _require(live_files[0] == files[0])
                    actors = observe_claims()
                    _require(type(actors) is tuple and len(actors) in (1, 2))
                stamp = observe(predicate, actors)
                if observe_claims is not None:
                    _require(observe_claims() == actors)
                _require(cleanup() == live_files and boundary() == (initial, changed)
                         and time.clock_gettime(time.CLOCK_BOOTTIME) - stamp < 30)

            return verify_runtime
        except Exception:
            raise RuntimeError(error) from None

    return readback
