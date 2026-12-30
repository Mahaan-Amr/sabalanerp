"""Observe one RECOVERY_REQUIRED finish under the original edge holder."""

from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import hashlib
import os
from pathlib import Path
import re
import stat
import time

import native_postgres as pg
from native_advisory import InheritedHost
from native_lease import holder_sql
from erp_native_checkpoint import PAPER, PAPER_SHA256
from erp_native_release import RELEASE, ROOT, STATE, observer
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY
from erp_sms_gates_journal import _journal_entries
from erp_sms_lease import _cheque_predicate, _private, _require
from erp_sms_reclose_lease import _reclose_lease


@contextmanager
def _recovery_finish(*, lock, guard, advisory_pid, identity, reclosed, frozen, checkpoint_hash, deadline):
    """Enter after _reclose_journal exits with its full read() tuple.

    The owner checks closed ingress and runs finish-recovery once. Call the
    yielded reader after the writer exits, even on a lost response. Supply
    the original edge guard, never a guard requiring an active deployment.
    """
    error = 'ERP_SMS_RECOVERY_FINISH_HOLD'
    fields = {'sequence', 'at', 'deploymentId', 'phase', 'event', 'previousHash', 'hash'}
    fd = None

    def timestamp(value):
        _require(re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z', value))
        return datetime.strptime(value, '%Y-%m-%dT%H:%M:%S.%fZ').replace(tzinfo=timezone.utc)

    def absent(path):
        try:
            path.lstat()
        except FileNotFoundError:
            return
        raise RuntimeError(error)

    def check():
        _require(os.getpid() == parent and lock.check() == held and time.monotonic() < deadline
                 and identity == database and _same_json(frozen, expected)
                 and _same_json(reclosed[0], session) and reclosed[1:] == cut[1:])
        _require(guard() is None and lock.check() == held and time.monotonic() < deadline)

    def pin(info):
        _require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
                 and stat.S_IMODE(info.st_mode) == 0o600 and 0 < info.st_size <= 8 * 1024**2)
        return info.st_dev, info.st_ino, info.st_size, info.st_ctime_ns, info.st_mtime_ns

    def snapshot(path):
        check()
        host.trusted(path)
        if path == active:
            absent(final)
            current, stamp = _private(host, session_file, 0o600, 1024**2)
            _require(stamp == session_pin and _same_json(current, session))
        else:
            absent(active)
            absent(session_file)
        _require(_private(host, marker, 0o600, 8192)[1] == marker_pin)
        named = pin(os.fstat(fd))
        _require(named[:2] == journal_pin[:2] and pin(path.lstat()) == named)
        raw = os.pread(fd, named[2] + 1, 0)
        _require(len(raw) == named[2] and raw.endswith(b'\n')
                 and pin(os.fstat(fd)) == pin(path.lstat()) == named)
        check()
        return named, raw

    def binding():
        check()
        _require(pg.verify() == database)
        proof, stamp = _private(host, advisory, 0o400, 4096)
        _require(type(proof['holder']) is int and proof['holder'] == advisory_pid
                 and type(proof['session']) is list)
        config, uid, gid = pg.preflight()
        pg.check_identity(config, database)
        server = pg.process(uid, gid)
        condition = holder_sql(operation, config, proof['session'])
        _require(server[0] == database['pid'] and _private(host, advisory, 0o400, 4096) == (proof, stamp))
        check()
        return condition, proof['session'][0], stamp, server

    try:
        _require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
                 and os.geteuid() == os.getegid() == 0 and type(reclosed) is tuple and len(reclosed) == 4
                 and type(deadline) is float and 0 < deadline - time.monotonic() <= 900)
        parent, held, host = os.getpid(), lock.check(), observer()
        database, expected, cut = deepcopy((identity, frozen, reclosed))
        session, session_pin, journal_pin, marker_pin = cut
        operation = session['deploymentId']
        _require(re.fullmatch(RELEASE, operation) and session['phase'] == 'TRAFFIC_OPENED')
        _reclose_lease(lock=lock, guard=guard, advisory_pid=advisory_pid, identity=database,
                       traffic_cut=cut[:3], frozen=expected, checkpoint_hash=checkpoint_hash)
        reports = ROOT / 'reports/deploy'
        active = reports / 'active-deployment.jsonl'
        final = reports / (operation + '.journal.jsonl')
        session_file = reports / 'active-deployment-session.json'
        marker = _DIRECTORY / 'deployment-maintenance.json'
        advisory = STATE / ('edge-advisory-' + operation + '.json')
        initial = binding()
        host.trusted(active)
        fd = os.open(active, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        stamp, prefix = snapshot(active)
        _require(stamp == journal_pin)
        rows = list(_journal_entries(operation, _require, prefix))
        transition, beat, request, last = rows[-4:]
        _require([r for r in rows if r['phase'] == 'TRAFFIC_OPENED'] == rows[-4:]
                 and transition['event'] == 'phase-transition' and beat['event'] == 'lease-heartbeat'
                 and request['event'] == 'maintenance-deactivation-requested'
                 and set(last) == fields and last['event'] == 'maintenance-activated'
                 and not any(r['event'] == 'deployment-finished' for r in rows))
        expiry = timestamp(beat['details']['leaseExpiresAt'])
        now = datetime.now(timezone.utc)
        _require(timestamp(last['at']) <= now and now + timedelta(seconds=30) < expiry)
        lower = max(timestamp(last['at']), now - timedelta(milliseconds=1))
        observed = None
        consumed = False
    except Exception:
        if fd is not None:
            os.close(fd)
        raise RuntimeError(error) from None

    def read():
        nonlocal consumed, observed
        try:
            _require(not consumed)
            consumed = True
            named, raw = snapshot(final)
            _require(raw.startswith(prefix) and len(raw) > len(prefix))
            event, = _journal_entries(operation, _require, raw[len(prefix):], last['sequence'], last['hash'])
            _require(set(event) == fields and event['event'] == 'deployment-finished'
                     and event['phase'] == 'RECOVERY_REQUIRED'
                     and lower <= timestamp(event['at']) <= datetime.now(timezone.utc) < expiry)
            _require(binding() == initial)
            _terminal_row(database, session, initial, expected, checkpoint_hash, last['at'],
                          event['at'], beat['details']['leaseExpiresAt'])
            _require(binding() == initial and snapshot(final) == (named, raw))
            observed = named, raw
        except Exception:
            observed = None
            raise RuntimeError(error) from None

    def confirmed():
        _require(observed is not None and snapshot(final) == observed and binding() == initial
                 and datetime.now(timezone.utc) < expiry)

    try:
        yield read, confirmed
        try:
            _require(observed is not None and snapshot(final) == observed and datetime.now(timezone.utc) < expiry)
        except Exception:
            raise RuntimeError(error) from None
    finally:
        consumed = True
        os.close(fd)


def _terminal_row(database, session, initial, expected, checkpoint_hash, activated, finished, expiry,
                  *, pending_notice=False):
    # Identifiers and hashes were validated by _reclose_lease, timestamps by
    # the journal reader. Compare the same six frozen fields without exporting data.
    condition, pid = initial[:2]
    _require(type(pid) is int and pid > 1 and re.fullmatch('[a-f0-9]{64}', checkpoint_hash)
             and all(re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z', t)
                     for t in (activated, finished, expiry)))
    phase = "d.phase='RECOVERY_REQUIRED'"
    if pending_notice:
        phase = '''d.phase='COMPLETED_WITH_NOTIFICATION_FAILURE'
                   AND d."errorCode"='DEPLOYMENT_NOTIFICATION_PENDING' AND d."errorMessage"='COMPLETED' '''.strip()
    operation, target = session['deploymentId'], session['targetCommit']
    owner = hashlib.sha256(session['owner'].encode('utf-8')).hexdigest()
    token = hashlib.sha256(session['leaseToken'].encode('ascii')).hexdigest()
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
        AND {phase} AND d."activeKey" IS NULL
        AND d."completedAt" BETWEEN timestamp '{activated}' AND timestamp '{finished}'
        AND d."leaseExpiresAt"=timestamp '{expiry}' AND d."completedAt"<d."leaseExpiresAt"
        AND d."heartbeatAt"=d."leaseExpiresAt" - interval '1200 seconds'
        AND NOT EXISTS (SELECT FROM public.deployment_operations other WHERE other."activeKey" IS NOT NULL
                        OR (other.id<>d.id AND other."startedAt">=d."startedAt"))
        AND sha256(convert_to(d.owner,'UTF8'))=decode('{owner}','hex')
        AND sha256(convert_to(d."leaseToken",'UTF8'))=decode('{token}','hex')
        AND c->>'checksum'='{checkpoint_hash}' AND c->>'deploymentId'=d.id
        AND c->>'releaseId'=d."releaseId" AND c->>'targetCommit'=d."targetCommit"
        AND c->'sourceDatabase'=jsonb_build_object('name',current_database(),
            'oid',(SELECT oid::text FROM pg_database WHERE datname=current_database()),
            'systemIdentifier',(pg_control_system()).system_identifier::text)
        AND NOT (d."reportJson" ? 'firstRoleCutoverAcl')
        {_cheque_predicate(session)};
      ROLLBACK;"""
    row = pg.bounded_query([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET,
                            '-p', '5432', '-U', database['operator'], '-d',
                            f"dbname=sabalanerp require_auth=scram-sha-256 passfile={pg.BASE}/pgpass",
                            '-c', sql])
    _require(_same_json(row, expected))
