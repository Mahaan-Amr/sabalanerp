"""Observe the original pre-restore lease across a single rollback transition."""

from copy import deepcopy
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import time

import native_postgres as pg
from native_advisory import InheritedHost
from native_lease import holder_sql
from erp_native_release import RELEASE, ROOT, STATE, observer
from erp_sms_checkpoint import _compare, _same_json
from erp_sms_checkpoint_marker import _DIRECTORY
from erp_sms_gates_journal import _journal_entries
from erp_sms_lease import _cheque_predicate, _private, _require, _unique


def _rollback_lease(*, lock, guard, advisory_pid, identity, pin, session, facts, file_pin, deadline):
    """Bind after drain, before the owner's direct transition in deploy.sh.

    Pass the original _finish_checkpoint facts, coordination pin and deadline.
    Call the returned reader once immediately after transition, before record,
    a new heartbeat or any restore. It returns no authority or reusable lease.
    The owner separately verifies runtime closure and public maintenance.
    """
    error = 'ERP_SMS_ROLLBACK_LEASE_UNPROVEN'
    phase = 'ROLLBACK_STARTED'
    fields = {'sequence', 'at', 'deploymentId', 'phase', 'event', 'previousHash', 'hash'}
    phases = ('MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED', 'GATES_PASSED')
    margin = timedelta(seconds=30)

    def timestamp(value):
        _require(re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z', value))
        return datetime.strptime(value, '%Y-%m-%dT%H:%M:%S.%fZ').replace(tzinfo=timezone.utc)

    def check():
        _require(os.getpid() == parent and lock.check() == held and time.monotonic() < deadline
                 and identity == database and pin == armed and _same_json(session, original)
                 and tuple(facts) == (started, paper, pid, birth))
        _require(guard() is None and lock.check() == held and time.monotonic() < deadline)

    def binding():
        check()
        _require(pg.verify() == database)
        proof, stamp = _private(host, advisory, 0o400, 4096)
        _require(type(proof['holder']) is int and proof['holder'] == advisory_pid
                 and type(proof['session']) is list and proof['session'][:2] == [pid, birth])
        config, uid, gid = pg.preflight()
        pg.check_identity(config, database)
        server = pg.process(uid, gid)
        condition = holder_sql(operation, config, proof['session'])
        _require(server[0] == database['pid'] and _private(host, advisory, 0o400, 4096) == (proof, stamp))
        host.trusted(_DIRECTORY, True)
        directory = _DIRECTORY.lstat()
        marker, marker_pin = _private(host, _DIRECTORY / 'deployment-maintenance.json', 0o600, 8192)
        _require(marker == dict(deploymentId=operation, releaseId=original['releaseId'],
                                message='سامانه در حال به‌روزرسانی امن است.', activatedAt=marker['activatedAt']))
        _require(_private(host, coordination, 0o600, 64 * 1024**2)[1] == file_pin)
        check()
        return condition, stamp, server, directory.st_dev, directory.st_ino, marker_pin, marker['activatedAt']

    def snapshot():
        _require(binding() == initial)
        try:
            final.lstat()
        except FileNotFoundError:
            pass
        else:
            raise RuntimeError(error)
        current, stamp = _private(host, active, 0o600, 1024**2)
        host.trusted(journal)
        info = journal.lstat()
        _require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
                 and stat.S_IMODE(info.st_mode) == 0o600 and 0 < info.st_size <= 8 * 1024**2)
        with os.fdopen(os.open(journal, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
            raw = stream.read(info.st_size + 1)
            for item in (os.fstat(stream.fileno()), journal.lstat()):
                _require(os.path.samestat(info, item) and item.st_size == len(raw) == info.st_size
                         and item.st_ctime_ns == info.st_ctime_ns and item.st_mtime_ns == info.st_mtime_ns)
        _require(raw.endswith(b'\n') and _private(host, active, 0o600, 1024**2)[1] == stamp)
        check()
        return current, stamp, (info.st_dev, info.st_ino, info.st_ctime_ns, info.st_mtime_ns), raw

    try:
        _require(type(lock) is InheritedHost and lock.fd == 9 and callable(guard)
                 and Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0
                 and type(advisory_pid) is int and advisory_pid > 1
                 and type(deadline) is float and 0 < deadline - time.monotonic() <= 900)
        parent, held, host = os.getpid(), lock.check(), observer()
        database, armed, original = deepcopy((identity, pin, session))
        started, paper, pid, birth = facts
        operation, prior = original['deploymentId'], original['phase']
        _require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + original['releaseId']
                 and prior in phases and original['bootstrap'] is False and type(pid) is int and pid > 1
                 and re.fullmatch('[a-f0-9]{40}', original['targetCommit'])
                 and database['database'] == 'sabalanerp' and database['auth'] == 'scram'
                 and database['operator'] == database['peerRole'] != 'sabalan_application_runtime'
                 and re.fullmatch('[a-z_][a-z0-9_]{0,62}', database['operator'])
                 and type(original['owner']) is str and original['owner']
                 and re.fullmatch('[a-f0-9]{64}', original['leaseToken'])
                 and not {'purpose', 'firstRoleCutover', 'firstRoleRuntime', 'preservedClamav'}.intersection(original)
                 and not original['rollbackReleaseSet'].get('clamav')
                 and original['maintenanceImages']['format'] == 'sabalan-maintenance-image-binding/v2'
                 and original['maintenanceImages']['content']['uploadPolicy'] == 'no-malware-scan')
        reports = ROOT / 'reports/deploy'
        active = reports / 'active-deployment-session.json'
        journal = reports / 'active-deployment.jsonl'
        final = reports / (operation + '.journal.jsonl')
        advisory = STATE / ('edge-advisory-' + operation + '.json')
        coordination = _DIRECTORY / 'deployment-checkpoint.json'
        initial = binding()
        document, stamp = _private(host, coordination, 0o600, 64 * 1024**2)
        _require(stamp == file_pin)
        metadata = document['canonicalMetadata']
        first = snapshot()
        current, session_pin, inode, prefix = first
        _require(_same_json(current, original))
        rows = list(_journal_entries(operation, _require, prefix))
        head, last = rows[0], rows[-1]
        _require(head['event'] == 'deployment-prepared' and head['phase'] == 'PREFLIGHT'
                 and _same_json(head['details']['maintenanceImages'], original['maintenanceImages'])
                 and _same_json(head['details']['customerChequeQualification'], original['customerChequeQualification'])
                 and not {'protectedConfigurationRequired', 'protectedConfiguration'}.intersection(head['details'])
                 and last['phase'] == prior and not any(
                     r['phase'] in (phase, 'TRAFFIC_OPENED', 'RECOVERY_REQUIRED')
                     or r['event'] in ('deployment-finished', 'maintenance-deactivation-requested') for r in rows))
        activated, = [r for r in rows if r['event'] == 'maintenance-activated']
        transitions = [r for r in rows if r['event'] == 'phase-transition']
        mutation, = [r for r in transitions if r['phase'] == phases[0]]
        before_marker = rows[activated['sequence'] - 2]
        _require(set(activated) == fields and activated['phase'] == 'MAINTENANCE_REQUESTED'
                 and before_marker['phase'] == activated['phase'] and before_marker['event'] == 'lease-heartbeat'
                 and activated['sequence'] < mutation['sequence']
                 and timestamp(before_marker['at']) <= timestamp(initial[-1])
                 <= timestamp(activated['at']) <= timestamp(mutation['at'])
                 and tuple(r['phase'] for r in transitions if r['sequence'] >= mutation['sequence'])
                 == phases[:phases.index(prior) + 1])
        # A direct transition changes phase only. Bind the last actual renewal.
        beat = next(r for r in reversed(rows) if r['event'] == 'lease-heartbeat')
        _require(beat['phase'] == prior and beat['sequence'] > transitions[-1]['sequence']
                 and set(beat) == fields | {'details'} and set(beat['details']) == {'leaseExpiresAt'})
        expires = beat['details']['leaseExpiresAt']
        expiry = timestamp(expires)
        renewed = expiry - timedelta(milliseconds=1200000)
        _require(snapshot() == first)
        now = datetime.now(timezone.utc)
        _require(timestamp(transitions[-1]['at']) <= renewed <= timestamp(beat['at'])
                 <= timestamp(last['at']) <= now and now + margin < expiry)
        lower = max(timestamp(last['at']), now - timedelta(milliseconds=1))
        used = False
    except Exception:
        raise RuntimeError(error) from None

    def compare_database(rollback, observed):
        expected_phase = rollback['phase']
        _require(expected_phase in (prior, phase))
        try:
            token = hashlib.sha256(original['leaseToken'].encode('ascii')).hexdigest()
            owner = hashlib.sha256(original['owner'].encode('utf-8')).hexdigest()
            admission = _cheque_predicate(original) if prior in ('RELEASE_STARTED', 'GATES_PASSED') else ''
            payload = bytearray()
            baseline = None
            while baseline is None or len(payload) < baseline['size']:
                _require(binding() == initial and datetime.now(timezone.utc) + margin < expiry)
                sql = f"""BEGIN READ ONLY;
                  SET LOCAL search_path=pg_catalog;
                  SET LOCAL lock_timeout='1s';
                  SET LOCAL statement_timeout='5s';
                  SELECT json_build_object('target',d."targetCommit",
                    'started',to_char(d."startedAt",'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                    'size',octet_length(data),'digest',encode(sha256(data),'hex'),
                    'chunk',encode(substring(data FROM {len(payload)+1} FOR 393216),'hex'))
                  FROM public.deployment_operations d
                  CROSS JOIN LATERAL (SELECT d."checkpointJson" AS c,
                    convert_to(d."checkpointJson"::text,'UTF8') AS data) meta
                  WHERE ({initial[0]}) AND current_setting('transaction_read_only')='on'
                    AND EXISTS (SELECT FROM pg_stat_activity WHERE pid={pid} AND client_addr IS NULL)
                    AND NOT EXISTS (SELECT FROM pg_prepared_xacts)
                    AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE pid NOT IN (pg_backend_pid(),{pid})
                      AND backend_type IN ('client backend','logical replication worker','parallel worker','walsender'))
                    AND (SELECT 100.0 * count(*) / current_setting('max_connections')::int FROM pg_stat_activity)<85
                    AND d.id='{operation}' AND d."releaseId"='{operation[7:]}'
                    AND d.phase='{expected_phase}' AND d."activeKey"='production' AND d."completedAt" IS NULL
                    AND sha256(convert_to(d.owner,'UTF8'))=decode('{owner}','hex')
                    AND sha256(convert_to(d."leaseToken",'UTF8'))=decode('{token}','hex')
                    AND d."leaseExpiresAt"=timestamp '{expires}'
                    AND d."heartbeatAt"=d."leaseExpiresAt" - interval '1200 seconds'
                    AND d."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') + interval '30 seconds'
                    AND NOT (coalesce(d."reportJson",'{{}}'::jsonb) ? 'firstRoleCutoverAcl')
                    {admission};
                  ROLLBACK;"""
                sampled = time.clock_gettime(time.CLOCK_BOOTTIME)
                row = pg.bounded_query([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET,
                                        '-p', '5432', '-U', database['operator'], '-d',
                                        f"dbname=sabalanerp require_auth=scram-sha-256 passfile={pg.BASE}/pgpass",
                                        '-c', sql])
                chunk = bytes.fromhex(row.pop('chunk'))
                _require(type(row['size']) is int and 0 < row['size'] <= 64 * 1024**2
                         and row['target'] == original['targetCommit'] and row['started'] == started
                         and len(chunk) == min(393216, row['size'] - len(payload))
                         and (baseline is None or row == baseline))
                baseline = row
                payload.extend(chunk)
            _require(hashlib.sha256(payload).hexdigest() == baseline['digest'])
            checkpoint = json.loads(payload.decode('utf-8'), object_pairs_hook=_unique)
            _compare(rollback, checkpoint, metadata, database, armed, paper, phase=expected_phase)
            _require(snapshot() == observed and datetime.now(timezone.utc) + margin < expiry
                     and time.clock_gettime(time.CLOCK_BOOTTIME) - sampled < 30)
            return checkpoint
        except Exception:
            raise RuntimeError(error) from None

    compare_database(original, first)

    def readback():
        nonlocal used
        try:
            _require(not used)
            used = True
            observed = snapshot()
            rollback, stamp, named, raw = observed
            _require(_same_json(rollback, dict(original, phase=phase)) and stamp[0][0] == session_pin[0][0]
                     and stamp[0][1] != session_pin[0][1] and named[:2] == inode[:2] and raw.startswith(prefix))
            event, = _journal_entries(operation, _require, raw[len(prefix):], last['sequence'], last['hash'])
            now = datetime.now(timezone.utc)
            _require(set(event) == fields and event['event'] == 'phase-transition' and event['phase'] == phase
                     and lower <= timestamp(event['at']) <= now and now + margin < expiry)
            return compare_database(rollback, observed)
        except Exception:
            raise RuntimeError(error) from None

    return readback
