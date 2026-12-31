"""Read back the original native acquire before the first heartbeat or drain."""
from copy import deepcopy
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import stat

import native_postgres as pg
from native_advisory import InheritedHost
from native_lease import holder_sql
from erp_native_release import RELEASE, ROOT, STATE, observer, release_lock
from erp_sms_lease import _private, _require, _unique


def _acquired_readback(*, lock, prepared, identity, advisory_pid):
    """Use the verified prepare session and the live hold-edge process.
    Return only the private session. Never retry notification or acquisition.
    """
    def encode(value, *, sort=False):
        return json.dumps(value, ensure_ascii=False, separators=(',', ':'), sort_keys=sort,
                          allow_nan=False).encode('utf-8')

    def guard():
        _require(os.getpid() == parent and lock.check() == held and identity == database
                 and encode(prepared, sort=True) == frozen)

    def stamp(value):
        _require(re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z', value))
        return datetime.strptime(value, '%Y-%m-%dT%H:%M:%S.%fZ')

    def journal_expiry():
        host.trusted(journal)
        pg.owned(journal, stat.S_ISREG, 0o600)
        before = journal.lstat()
        _require(0 < before.st_size <= 8 * 1024**2)
        with os.fdopen(os.open(journal, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
            raw = stream.read(before.st_size + 1)
            for info in (os.fstat(stream.fileno()), journal.lstat()):
                _require(os.path.samestat(before, info) and before.st_size == len(raw) == info.st_size
                         and before.st_ctime_ns == info.st_ctime_ns and before.st_mtime_ns == info.st_mtime_ns)
        first, second, end = raw.split(b'\n')
        _require(not end)
        previous = None
        for seq, line, phase, event in ((1, first, 'PREFLIGHT', 'deployment-prepared'),
                                        (2, second, 'LEASE_ACQUIRED', 'database-lease-acquired')):
            row = json.loads(line.decode('utf-8'), object_pairs_hook=_unique)
            at = stamp(row['at'])
            if seq == 1:
                started = at
                details = prepared_details
            else:
                expiry = row['details']['leaseExpiresAt']
                _require(started <= at < stamp(expiry))
                details = {'leaseExpiresAt': expiry}
            unsigned = dict(sequence=seq, at=row['at'], deploymentId=operation, phase=phase,
                            event=event, previousHash=previous, details=row['details'])
            _require(encode(row['details'], sort=True) == encode(details, sort=True))
            previous = hashlib.sha256(encode(unsigned)).hexdigest()
            _require(line == encode(dict(unsigned, hash=previous)))
        return expiry, before.st_dev, before.st_ino, before.st_ctime_ns, previous

    def binding():
        guard()
        current, session_pin = _private(host, active, 0o600, 1024**2)
        _require(encode(current, sort=True) == expected)
        receipt, receipt_pin = _private(host, advisory, 0o400, 4096)
        _require(type(receipt['holder']) is int and receipt['holder'] == advisory_pid
                 and type(receipt['session']) is list)
        os.kill(advisory_pid, 0)
        pin, uid, gid = pg.preflight()
        pg.check_identity(pin, database)
        condition = holder_sql(operation, pin, receipt['session'])
        server = pg.process(uid, gid)
        _require(server[0] == database['pid'])
        history = journal_expiry()
        guard()
        return current, (session_pin, receipt_pin, server, condition, receipt['session'][0], history)

    try:
        _require(type(lock) is InheritedHost and Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0
                 and type(prepared) is dict and type(identity) is dict
                 and type(advisory_pid) is int and advisory_pid > 1)
        parent, held = os.getpid(), lock.check()
        original, database = deepcopy((prepared, identity))
        frozen = encode(original, sort=True)
        expected = encode(dict(original, phase='LEASE_ACQUIRED'), sort=True)
        operation, target = original['deploymentId'], original['targetCommit']
        _require(re.fullmatch(RELEASE, operation) and original['releaseId'] == operation[7:]
                 and original['phase'] == 'PREFLIGHT' and original['bootstrap'] is False
                 and original['previousApplicationTopology'] == original['targetApplicationTopology'] == 'erp-only'
                 and re.fullmatch('[a-f0-9]{40}', target) and re.fullmatch('[a-f0-9]{64}', original['leaseToken'])
                 and type(original['owner']) is str and original['owner']
                 and database['database'] == 'sabalanerp' and database['auth'] == 'scram'
                 and database['peerRole'] == database['operator'] != 'sabalan_application_runtime')
        runtime = original['rollbackPerformanceEnvironment']
        prepared_details = dict(clamavOperation=original['clamavOperation'],
                                customerChequeQualification=original['customerChequeQualification'],
                                maintenanceImages=original['maintenanceImages'])
        if runtime.get('DEPLOYMENT_RELEASE_ID'):
            prepared_details.update(rollbackRuntimeReleaseId=runtime['DEPLOYMENT_RELEASE_ID'],
                                    rollbackRuntimeBackendImage=original['rollbackReleaseSet']['backend'])
            if 'PERFORMANCE_RELEASE_COMMIT' in runtime:
                prepared_details['rollbackRuntimeCommit'] = runtime['PERFORMANCE_RELEASE_COMMIT']
        if 'preservedClamav' in original:
            prepared_details['preservedClamav'] = original['preservedClamav']
        host = observer()
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        journal = active.with_name('active-deployment.jsonl')
        advisory = STATE / ('edge-advisory-' + operation + '.json')
        _, initial = binding()
        history = initial[-1]
        _verify_early_lease(lock, current=original, database=database, advisory_pid=advisory_pid,
                            phase='LEASE_ACQUIRED', expiry=history[0])
        guard()
        current, final = binding()
        _require(final == initial)
        return current
    except Exception:
        raise RuntimeError('ERP_SMS_ACQUIRED_READBACK_HOLD') from None


def _verify_early_lease(lock, *, current, database, advisory_pid, phase, expiry=None, aborted=False):
    held = lock.check()
    operation, target = current['deploymentId'], current['targetCommit']
    _require(re.fullmatch(RELEASE, operation) and re.fullmatch('[a-f0-9]{40}', target)
             and re.fullmatch('[a-f0-9]{64}', current['leaseToken'])
             and phase in ('LEASE_ACQUIRED', 'MAINTENANCE_REQUESTED', 'TRAFFIC_BLOCKED'))
    _require(type(aborted) is bool and (not aborted or (phase == 'TRAFFIC_BLOCKED' and expiry is None)))
    ownership = f"""d.phase='{phase}' AND d."activeKey"='production' AND d."completedAt" IS NULL
        AND d."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') + interval '30 seconds'"""
    if aborted:
        ownership = """d.phase='ABORTED' AND d."activeKey" IS NULL AND d."completedAt" IS NOT NULL
            AND d."completedAt" >= d."heartbeatAt" AND NOT EXISTS
            (SELECT FROM public.deployment_operations WHERE "activeKey" IS NOT NULL)"""
    expires = first = ''
    if expiry is not None:
        _require(phase == 'LEASE_ACQUIRED' and current['phase'] == 'PREFLIGHT')
        _require(re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z', expiry))
        datetime.strptime(expiry, '%Y-%m-%dT%H:%M:%S.%fZ')
        expires = f'''AND d."leaseExpiresAt"=timestamp '{expiry[:-1]}' '''
        first = 'AND d."startedAt"=d."heartbeatAt"'
    else:
        _require(current['phase'] == phase)
    advisory = STATE / ('edge-advisory-' + operation + '.json')
    receipt, receipt_pin = _private(observer(), advisory, 0o400, 4096)
    _require(type(advisory_pid) is int and advisory_pid > 1 and receipt['holder'] == advisory_pid)
    pin, _, _ = pg.preflight()
    pg.check_identity(pin, database)
    condition = holder_sql(operation, pin, receipt['session'])
    pid = receipt['session'][0]
    owner = hashlib.sha256(current['owner'].encode('utf-8')).hexdigest()
    token = hashlib.sha256(current['leaseToken'].encode('ascii')).hexdigest()
    release_lock('check-edge', operation, advisory_pid)
    _require(pg.verify() == database)
    lock.check()
    # Pre-drain clients are still serving. Observe the holder and lease
    # together without imposing the later quiet-client census.
    sql = f"""BEGIN READ ONLY;
      SET LOCAL search_path=pg_catalog;
      SET LOCAL lock_timeout='1s';
      SET LOCAL statement_timeout='5s';
      SELECT json_build_object('acquired', ({condition})
        AND current_setting('transaction_read_only')='on'
        AND EXISTS (SELECT FROM pg_stat_activity WHERE pid={pid} AND client_addr IS NULL)
        AND NOT EXISTS (SELECT FROM public.deployment_operations
          WHERE phase IN ('RECOVERY_REQUIRED','COMPLETED_WITH_NOTIFICATION_FAILURE'))
        AND EXISTS (SELECT FROM public.deployment_operations d
          WHERE d.id='{operation}' AND d."releaseId"='{operation[7:]}' AND d."targetCommit"='{target}'
            AND {ownership}
            AND d."checkpointJson" IS NULL {first}
            AND sha256(convert_to(d.owner,'UTF8'))=decode('{owner}','hex')
            AND sha256(convert_to(d."leaseToken",'UTF8'))=decode('{token}','hex')
            {expires}));
      ROLLBACK;"""
    row = pg.bounded_query([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET,
                            '-p', '5432', '-U', database['operator'], '-d',
                            f"dbname=sabalanerp require_auth=scram-sha-256 passfile={pg.BASE}/pgpass",
                            '-c', sql])
    _require(row['acquired'] is True)
    _require(_private(observer(), advisory, 0o400, 4096)[1] == receipt_pin
             and pg.verify() == database and lock.check() == held)
