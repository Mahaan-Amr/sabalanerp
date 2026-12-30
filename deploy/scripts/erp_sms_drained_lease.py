"""Private observation of the drained native lease before checkpoint creation."""
from copy import deepcopy
import hashlib
import os
import re
from pathlib import Path

import native_postgres as pg
from native_advisory import InheritedHost
from native_lease import holder_sql
from erp_native_release import RELEASE, ROOT, STATE, observer, release_lock
from erp_sms_lease import _private, _require


def _sms_drained_lease(*, lock, session, identity, advisory_pid):
    return _quiet_lease(lock=lock, session=session, identity=identity, advisory_pid=advisory_pid,
                        phase='SERVICES_DRAINED')


def _quiet_lease(*, lock, session, identity, advisory_pid, phase):
    """Return only a bound pre-launch recheck. Do not probe during the child
    or after checkpoint publication. Both change the expected observation.
    """
    try:
        _require(type(lock) is InheritedHost and Path.cwd() == ROOT
                 and type(session) is dict and type(identity) is dict
                 and type(advisory_pid) is int and advisory_pid > 1)
        held = lock.check()
        original, database = deepcopy((session, identity))
        operation = original['deploymentId']
        target = original['targetCommit']
        _require(re.fullmatch(RELEASE, operation) and original['releaseId'] == operation[7:]
                 and type(phase) is str and phase in ('TRAFFIC_BLOCKED', 'SERVICES_DRAINED')
                 and original['phase'] == phase and original['bootstrap'] is False
                 and original['previousApplicationTopology'] == original['targetApplicationTopology'] == 'erp-only'
                 and re.fullmatch('[a-f0-9]{40}', target)
                 and type(original['owner']) is str and original['owner']
                 and re.fullmatch('[a-f0-9]{64}', original['leaseToken'])
                 and database['database'] == 'sabalanerp' and database['auth'] == 'scram'
                 and database['peerRole'] == database['operator'] != 'sabalan_application_runtime')
        owner = hashlib.sha256(original['owner'].encode('utf-8')).hexdigest()
        token = hashlib.sha256(original['leaseToken'].encode('ascii')).hexdigest()
        host = observer()
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        advisory = STATE / ('edge-advisory-' + operation + '.json')

        def binding():
            _require(lock.check() == held and session == original and identity == database)
            current, active_pin = _private(host, active, 0o600, 1024**2)
            receipt, receipt_pin = _private(host, advisory, 0o400, 4096)
            _require(current == original and current['bootstrap'] is False
                     and type(receipt['holder']) is int and receipt['holder'] == advisory_pid
                     and type(receipt['session']) is list)
            os.kill(advisory_pid, 0)
            pin, uid, gid = pg.preflight()
            pg.check_identity(pin, database)
            condition = holder_sql(operation, pin, receipt['session'])
            server = pg.process(uid, gid)
            _require(server[0] == database['pid'] and lock.check() == held)
            return active_pin, receipt_pin, server, condition, receipt['session'][0]

        initial = binding()
        condition, pid = initial[-2:]
        # Re-evaluate the quiet census in the very same observation as the
        # owner and empty checkpoint. The edge check also covers disk capacity.
        sql = f"""BEGIN READ ONLY;
          SET LOCAL search_path=pg_catalog;
          SET LOCAL lock_timeout='1s';
          SET LOCAL statement_timeout='5s';
          SELECT json_build_object('started', (SELECT to_char(d."startedAt",'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
            FROM public.deployment_operations d WHERE d.id='{operation}'), 'drained', ({condition})
            AND current_setting('transaction_read_only')='on'
            AND EXISTS (SELECT FROM pg_stat_activity WHERE pid={pid} AND client_addr IS NULL)
            AND NOT EXISTS (SELECT FROM pg_prepared_xacts)
            AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE pid NOT IN (pg_backend_pid(),{pid})
              AND backend_type IN ('client backend','logical replication worker','parallel worker','walsender'))
            AND (SELECT 100.0 * count(*) / current_setting('max_connections')::int FROM pg_stat_activity) < 85
            AND EXISTS (SELECT FROM public.deployment_operations d
              WHERE d.id='{operation}' AND d."releaseId"='{operation[7:]}' AND d."targetCommit"='{target}'
                AND d.phase='{phase}' AND d."activeKey"='production' AND d."completedAt" IS NULL
                AND d."checkpointJson" IS NULL
                AND sha256(convert_to(d.owner,'UTF8'))=decode('{owner}','hex')
                AND sha256(convert_to(d."leaseToken",'UTF8'))=decode('{token}','hex')
                AND d."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') + interval '30 seconds'));
          ROLLBACK;"""
        failed = False

        def recheck():
            nonlocal failed
            _require(not failed)
            failed = True
            try:
                _require(binding() == initial and pg.verify() == database)
                release_lock('check-edge-quiet', operation, advisory_pid, session_file=active)
                _require(binding() == initial)
                row = pg.bounded_query([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET,
                                        '-p', '5432', '-U', database['operator'], '-d',
                                        f"dbname=sabalanerp require_auth=scram-sha-256 passfile={pg.BASE}/pgpass",
                                        '-c', sql])
                _require(row['drained'] is True and binding() == initial)
                failed = False
                return row['started']
            except Exception:
                raise ValueError('ERP_SMS_DRAINED_LEASE_UNPROVEN') from None

        started = recheck()

        def guard():
            _require(recheck() == started)

        return guard, started
    except Exception:
        raise ValueError('ERP_SMS_DRAINED_LEASE_UNPROVEN') from None
