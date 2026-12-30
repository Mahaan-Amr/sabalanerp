"""Read-only comparison for the original owner after a failed public opening."""
from copy import deepcopy
import hashlib
import os
from pathlib import Path
import re
import time

import native_postgres as pg
from native_advisory import InheritedHost
from native_lease import holder_sql
from erp_native_checkpoint import PAPER, PAPER_SHA256
from erp_native_release import RELEASE, ROOT, STATE, observer
from erp_sms_checkpoint import _same_json
from erp_sms_lease import _cheque_predicate, _private, _require


def _reclose_lease(*, lock, guard, advisory_pid, identity, traffic_cut, frozen, checkpoint_hash):
    """Compare renewed() and the original live_pair(report) observations in-process.

    The caller retains the journal prefix across maintenance-off. Its suffix,
    ingress, running fleet and control image require separate observations.
    This check neither renews the lease nor permits a marker change.
    """
    try:
        _require(type(lock) is InheritedHost and lock.fd == 9 and callable(guard)
                 and Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0
                 and type(advisory_pid) is int and advisory_pid > 1
                 and type(traffic_cut) is tuple and len(traffic_cut) == 3
                 and type(identity) is dict and type(frozen) is dict)
        parent, held = os.getpid(), lock.check()
        _require(guard() is None)
        host = observer()
        database, expected, cut = deepcopy((identity, frozen, traffic_cut))
        session, session_pin, _ = cut
        operation, target = session['deploymentId'], session['targetCommit']
        _require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + session['releaseId']
                 and session['phase'] == 'TRAFFIC_OPENED' and session['bootstrap'] is False
                 and session['previousApplicationTopology'] == session['targetApplicationTopology'] == 'erp-only'
                 and not {'purpose', 'firstRoleCutover', 'firstRoleRuntime', 'preservedClamav'}.intersection(session)
                 and not session['rollbackReleaseSet'].get('clamav')
                 and session['maintenanceImages']['content']['uploadPolicy'] == 'no-malware-scan'
                 and re.fullmatch('[a-f0-9]{40}', target) and re.fullmatch('[a-f0-9]{64}', checkpoint_hash)
                 and type(session['owner']) is str and session['owner']
                 and re.fullmatch('[a-f0-9]{64}', session['leaseToken']))
        _require(set(expected) == {'checkpoint', 'started', 'paper', 'receipt', 'digest', 'size'}
                 and type(expected['size']) is int and 0 < expected['size'] <= 8 * 1024**2
                 and type(expected['started']) is str
                 and all(re.fullmatch('[a-f0-9]{64}', expected[k]) for k in ('checkpoint', 'paper', 'digest'))
                 and (expected['receipt'] is None or re.fullmatch('[a-f0-9]{64}', expected['receipt'])))
        _require(database['database'] == 'sabalanerp' and database['auth'] == 'scram'
                 and database['operator'] == database['peerRole'] != 'sabalan_application_runtime')
        token = hashlib.sha256(session['leaseToken'].encode('ascii')).hexdigest()
        owner = hashlib.sha256(session['owner'].encode('utf-8')).hexdigest()
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        advisory = STATE / ('edge-advisory-' + operation + '.json')

        def binding():
            _require(os.getpid() == parent and lock.check() == held and identity == database
                     and pg.verify() == database and _same_json(frozen, expected)
                     and _same_json(traffic_cut[0], session) and traffic_cut[1:] == cut[1:])
            proof, stamp = _private(host, advisory, 0o400, 4096)
            _require(type(proof['holder']) is int and proof['holder'] == advisory_pid
                     and type(proof['session']) is list)
            pin, uid, gid = pg.preflight()
            pg.check_identity(pin, database)
            server = pg.process(uid, gid)
            condition = holder_sql(operation, pin, proof['session'])
            # The original guard checks the Popen, pinned receipt and check-edge.
            _require(server[0] == database['pid'] and guard() is None
                     and _private(host, advisory, 0o400, 4096) == (proof, stamp))
            current, current_pin = _private(host, active, 0o600, 1024**2)
            _require(current_pin == session_pin and _same_json(current, session)
                     and lock.check() == held and os.getpid() == parent)
            return condition, proof['session'][0], stamp, server

        initial = binding()
        condition, pid = initial[:2]
        # Match _checkpoint_lease's JSONB projection, including the separately
        # retained Sepidar receipt. No report contents or lease leave PostgreSQL.
        sql = f"""BEGIN READ ONLY;
          SET LOCAL search_path=pg_catalog;
          SET LOCAL lock_timeout='1s';
          SET LOCAL statement_timeout='5s';
          SELECT json_build_object(
            'checkpoint',encode(sha256(convert_to(c::text,'UTF8')),'hex'),
            'started',to_char(d."startedAt",'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
            'paper',(SELECT encode(sha256(convert_to(logs,'UTF8')),'hex')
                     FROM public._prisma_migrations WHERE migration_name='{PAPER}'
                       AND applied_steps_count=1 AND rolled_back_at IS NULL
                       AND finished_at IS NOT NULL AND checksum='{PAPER_SHA256}'),
            'receipt',encode(sha256(convert_to((d."reportJson"->'sepidarPartyEffectiveDates')::text,'UTF8')),'hex'),
            'digest',encode(sha256(payload),'hex'),'size',octet_length(payload))
          FROM public.deployment_operations d
          CROSS JOIN LATERAL (SELECT d."checkpointJson" AS c,
             convert_to((d."reportJson" - 'sepidarPartyEffectiveDates')::text,'UTF8') AS payload) meta
          WHERE ({condition}) AND current_setting('transaction_read_only')='on'
            AND EXISTS (SELECT FROM pg_stat_activity WHERE pid={pid} AND client_addr IS NULL)
            AND NOT EXISTS (SELECT FROM pg_prepared_xacts)
            AND d.id='{operation}' AND d."releaseId"='{operation[7:]}' AND d."targetCommit"='{target}'
            AND d.phase='TRAFFIC_OPENED' AND d."activeKey"='production' AND d."completedAt" IS NULL
            AND sha256(convert_to(d.owner,'UTF8'))=decode('{owner}','hex')
            AND sha256(convert_to(d."leaseToken",'UTF8'))=decode('{token}','hex')
            AND d."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') + interval '30 seconds'
            AND c->>'checksum'='{checkpoint_hash}' AND c->>'deploymentId'=d.id
            AND c->>'releaseId'=d."releaseId" AND c->>'targetCommit'=d."targetCommit"
            AND c->'sourceDatabase'=jsonb_build_object('name',current_database(),
                'oid',(SELECT oid::text FROM pg_database WHERE datname=current_database()),
                'systemIdentifier',(pg_control_system()).system_identifier::text)
            AND NOT (d."reportJson" ? 'firstRoleCutoverAcl')
            {_cheque_predicate(session)};
          ROLLBACK;"""
        # A stalled post-read guard must not outlive the SQL lease margin.
        started = time.clock_gettime(time.CLOCK_BOOTTIME)
        row = pg.bounded_query([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET,
                                '-p', '5432', '-U', database['operator'], '-d',
                                f"dbname=sabalanerp require_auth=scram-sha-256 passfile={pg.BASE}/pgpass",
                                '-c', sql])
        _require(binding() == initial and _same_json(row, expected)
                 and time.clock_gettime(time.CLOCK_BOOTTIME) - started < 30)
    except Exception:
        raise RuntimeError('ERP_SMS_RECLOSE_LEASE_UNPROVEN') from None
