"""Private comparison in the original hold-edge process scope. No receipt issuance."""
import hashlib
import json
import os
import re
import stat

import native_postgres as pg
from native_advisory import InheritedHost
from native_lease import holder_sql
from erp_native_checkpoint import LOADINGS_LEDGER_SHA256, PAPER, PAPER_SHA256
from erp_native_release import ROOT, STATE, observer
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY
from erp_sms_gate_owner import _NAMES
from erp_sms_lease import _cheque_predicate, _private, _require, _unique
from erp_sms_return import _compare_record, pre_installation_shape_sql, sms_return_catalog_sql, sms_return_observation


def _completed_readback(*, lock, guard, advisory_pid, identity, passed, report_pins,
                        installation, stored, checkpoint_hash, frozen, pending_notice=None):
    """Compare only. Use the original GATES_PASSED snapshot and independent STORED pin.

    Pass _acquire_watched's original guard (including check-edge) while its
    holder is still alive. The owner must retain these in memory until finish and separately verify
    the terminal journal and independent archive. Never resolve latest here.
    """
    try:
        _require(type(lock) is InheritedHost and lock.fd == 9 and type(advisory_pid) is int and advisory_pid > 1
                 and type(passed) is dict and passed['phase'] == 'GATES_PASSED'
                 and passed['bootstrap'] is False and re.fullmatch('[a-f0-9]{64}', checkpoint_hash))
        held, parent, host = lock.check(), os.getpid(), observer()
        database = identity.copy()
        operation, target = passed['deploymentId'], passed['targetCommit']
        _require(re.fullmatch(r'deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', operation)
                 and passed['releaseId'] == operation[7:] and re.fullmatch('[a-f0-9]{40}', target)
                 and re.fullmatch('[a-f0-9]{64}', passed['leaseToken']))
        token = hashlib.sha256(passed['leaseToken'].encode('ascii')).hexdigest()
        owner = hashlib.sha256(passed['owner'].encode('utf-8')).hexdigest()
        common = {'database', 'databaseOid', 'systemIdentifier'}
        record = _compare_record(installation, stored, common | {
            'deployment_id', 'target_commit', 'receipt_sha256', 'activation_micros'})
        _require(all(record[k] == database[k] for k in common)
                 and record['deployment_id'] == operation and record['target_commit'] == target)
        reports = ROOT / 'reports/deploy'
        advisory = STATE / ('edge-advisory-' + operation + '.json')

        def binding():
            _require(lock.check() == held and os.getpid() == parent
                     and identity == database and pg.verify() == database)
            proof, stamp = _private(host, advisory, 0o400, 4096)
            _require(type(proof['holder']) is int and proof['holder'] == advisory_pid
                     and type(proof['session']) is list)
            pin, uid, gid = pg.preflight()
            pg.check_identity(pin, database)
            server = pg.process(uid, gid)
            condition = holder_sql(operation, pin, proof['session'])
            # holder_sql only builds a predicate. Finish each sample with the
            # owner's live check of its original child, receipt and SQL lock.
            _require(server[0] == database['pid'] and guard() is None
                     and _private(host, advisory, 0o400, 4096) == (proof, stamp)
                     and lock.check() == held and os.getpid() == parent)
            return condition, stamp, server, proof['session'][0]

        _require(guard() is None)
        initial = binding()
        if pending_notice is not None:
            # This path can only attest pending notification. It never issues
            # an installation or latest receipt and cannot return success.
            from erp_sms_recovery_finish import _terminal_row
            _terminal_row(database, passed, (initial[0], initial[3]), frozen, checkpoint_hash,
                          *pending_notice, pending_notice=True)
            _require(binding() == initial)
            return 'DEPLOYMENT_NOTIFICATION_PENDING'
        fragment = sms_return_catalog_sql(database, deployment_id=operation, target_commit=target,
                                          receipt_sha256=record['receipt_sha256'],
                                          activation_micros=record['activation_micros'])

        def read_report():
            host.trusted(reports, True)
            report, first = _private(host, reports / (operation + '.json'), 0o600, 4 * 1024**2)
            copy, second = _private(host, _DIRECTORY / 'deployment-report.json', 0o600, 4 * 1024**2)
            _require((first, second) == report_pins and first[1] == second[1] and _same_json(report, copy)
                     and report['format'] == 'sabalan-deployment-report' and report['version'] == 2
                     and report['mode'] == 'RELEASE' and report['applicationTopology'] == 'erp-only'
                     and report['deploymentId'] == operation and report['releaseId'] == operation[7:]
                     and report['targetCommit'] == target)
            gates = report['gates']
            _require(tuple(g['name'] for g in gates) == _NAMES
                     and all(g['passed'] is True and 'error' not in g for g in gates))
            details = gates[-2]['details']
            _require(details['checksum'] == checkpoint_hash and details['releaseId'] == operation[7:]
                     and details['remoteReadBack'] is True)
            return report

        report = read_report()
        # Use the release owner's bounded JSONB comparison. Keep protected
        # fields in the snapshot digest but out of the report sent to Python.
        content = bytearray()
        facts = None
        limit = 384 * 1024
        while facts is None or len(content) < facts['size']:
            _require(binding() == initial)
            sql = f"""BEGIN READ ONLY;
            SET LOCAL search_path=pg_catalog;
            SET LOCAL lock_timeout='1s';
            SET LOCAL statement_timeout='5s';
            SELECT json_build_object('ledger',s.ledger,'smsActivationMicros',s."smsActivationMicros",
              'checkpoint',encode(sha256(convert_to(c::text,'UTF8')),'hex'),
              'receipt',encode(sha256(convert_to((d."reportJson"->'sepidarPartyEffectiveDates')::text,'UTF8')),'hex'),
              'started',to_char(d."startedAt",'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
              'paper',c->>'directCatalogReceiptSha256',
              'size',octet_length(payload),'digest',encode(sha256(payload),'hex'),
              'chunk',encode(substring(payload FROM {len(content)+1} FOR {limit}),'hex'),
              'snapshot',encode(sha256(convert_to(jsonb_build_array(d."startedAt",d."completedAt",
                   c,d."reportJson")::text,'UTF8')),'hex'))
            FROM public.deployment_operations d
            CROSS JOIN LATERAL ({fragment}) AS s
            CROSS JOIN LATERAL (SELECT d."checkpointJson" AS c,
              convert_to((d."reportJson" - 'sepidarPartyEffectiveDates')::text,'UTF8') AS payload) meta
            WHERE ({initial[0]}) {_cheque_predicate(passed)} AND current_setting('listen_addresses')=''
              AND EXISTS (SELECT FROM pg_stat_activity WHERE pid={initial[3]} AND client_addr IS NULL)
              AND NOT EXISTS (SELECT FROM pg_prepared_xacts)
              AND d.id='{operation}' AND d."releaseId"='{operation[7:]}' AND d."targetCommit"='{target}'
              AND sha256(convert_to(d.owner,'UTF8'))=decode('{owner}','hex')
              AND sha256(convert_to(d."leaseToken",'UTF8'))=decode('{token}','hex')
              AND NOT (d."reportJson" ? 'firstRoleCutoverAcl')
              AND c->>'id'=d.id AND c->>'checksum'='{checkpoint_hash}'
              AND c->>'captureMethod'='PROTECTED_MAINTENANCE_COMPLETE'
              AND c @> '{{"localVerified":true,"remoteVerified":true,"restoreVerified":true,
                "localRestoreVerified":true,"manifestReadable":true,
                "manifest":{{"formatVersion":2,"applicationTopology":"erp-only"}}}}'::jsonb
              AND c->'manifest'->>'commit'=d."targetCommit"
              AND c->>'size' ~ '^[1-9][0-9]*$' AND c->'remoteFingerprint'->'size'=c->'size'
              AND NOT (c ?| ARRAY['smsInstallation','syntheticBinding','accountingRowsSha256'])
              AND c->>'directCatalogReceiptSha256'=(SELECT encode(sha256(convert_to(logs,'UTF8')),'hex')
                   FROM public._prisma_migrations WHERE migration_name='{PAPER}' AND rolled_back_at IS NULL
                   AND finished_at IS NOT NULL AND checksum='{PAPER_SHA256}')
              AND current_setting('max_connections')::integer - current_setting('superuser_reserved_connections')::integer
                   - (SELECT count(*) FROM pg_stat_activity WHERE backend_type='client backend') >= 10;
            ROLLBACK;"""
            row = pg.bounded_query([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET,
                                    '-p', '5432', '-U', database['operator'], '-d',
                                    f"dbname=sabalanerp require_auth=scram-sha-256 passfile={pg.BASE}/pgpass",
                                    '-c', sql])
            _require(binding() == initial and type(row) is dict and set(row) == {
                'ledger', 'smsActivationMicros', 'size', 'digest', 'chunk', 'snapshot',
                'checkpoint', 'receipt', 'paper', 'started'})
            _require(_same_json({k:row[k] for k in ('checkpoint','started','paper','receipt','digest','size')}, frozen))
            seen = sms_return_observation(row, activation_micros=record['activation_micros'])
            _require(seen['ledger'] == dict(count=561, sha256=LOADINGS_LEDGER_SHA256)
                     and type(row['size']) is int and 0 < row['size'] <= 8 * 1024**2
                     and all(re.fullmatch('[a-f0-9]{64}', row[k]) for k in ('digest', 'snapshot')))
            part = bytes.fromhex(row.pop('chunk'))
            _require(len(part) == min(limit, row['size'] - len(content))
                     and (facts is None or _same_json(row, facts)))
            facts = row
            content.extend(part)
        _require(hashlib.sha256(content).hexdigest() == facts['digest']
                 and _same_json(json.loads(content.decode('utf-8'), object_pairs_hook=_unique), report)
                 and _same_json(read_report(), report) and binding() == initial)
    except Exception:
        raise RuntimeError('SMS completed readback unproven') from None


def _rollback_readback(*, lock, guard, holder, proof, observed, session, facts, checkpoint,
                       terminal=None, pending_notice=None, active_expiry=None, actors=None):
    """Compare the original pre-stage 558 restore under the retained edge guard.

    Use the promoted identity, original holder and proof, _finish_checkpoint facts
    and _rollback_lease checkpoint. Only the journal callback supplies pending_notice.
    """
    from copy import deepcopy
    from erp_native_checkpoint import LEDGER_SHA256
    from erp_native_release import RELEASE
    from erp_sms_pre_stage_history import _time
    from erp_sms_gates_journal import _journal_entries

    try:
        active = active_expiry is not None
        _require(type(lock) is InheritedHost and lock.fd == 9 and active == (actors is not None)
                 and active != (terminal is not None or pending_notice is not None))
        parent, held, host = os.getpid(), lock.check(), observer()
        database, original, saved, receipt = deepcopy((observed, session, checkpoint, proof))
        operation, target = original['deploymentId'], original['targetCommit']
        started, paper, pid, birth = facts
        source = saved['sourceDatabase']
        _require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + original['releaseId']
                 and original['phase'] == 'ROLLBACK_STARTED' and original['bootstrap'] is False
                 and original['previousApplicationTopology'] == original['targetApplicationTopology'] == 'erp-only'
                 and not {'purpose', 'firstRoleCutover', 'firstRoleRuntime'}.intersection(original)
                 and re.fullmatch('[a-f0-9]{40}', target) and re.fullmatch('[a-f0-9]{64}', original['leaseToken'])
                 and type(original['owner']) is str and original['owner']
                 and database['database'] == 'sabalanerp' and database['auth'] == 'scram'
                 and database['operator'] == database['peerRole'] != 'sabalan_application_runtime'
                 and type(pid) is int and pid > 1 and type(holder.pid) is int and holder.pid > 1
                 and receipt[0] == dict(holder=holder.pid, session=[pid, birth, 'postgres', database['systemIdentifier']])
                 and saved['id'] == saved['deploymentId'] == operation and saved['releaseId'] == original['releaseId']
                 and saved['targetCommit'] == target and saved['captureMethod'] == 'PROTECTED_MAINTENANCE_COMPLETE'
                 and re.fullmatch('[a-f0-9]{64}', saved['checksum']) and re.fullmatch('[a-f0-9]{64}', paper)
                 and saved['directCatalogReceiptSha256'] == paper and 'smsInstallation' not in saved
                 and source['name'] == database['database'] and source['systemIdentifier'] == database['systemIdentifier']
                 and re.fullmatch('[1-9][0-9]{0,9}', source['oid']) and source['oid'] != database['databaseOid'])
        advisory = STATE / ('edge-advisory-' + operation + '.json')
        owner = hashlib.sha256(original['owner'].encode('utf-8')).hexdigest()
        token = hashlib.sha256(original['leaseToken'].encode('ascii')).hexdigest()

        def binding():
            _require(os.getpid() == parent and lock.check() == held and guard() is None
                     and holder.poll() is None and holder.pid == receipt[0]['holder']
                     and proof == receipt == _private(host, advisory, 0o400, 4096)
                     and observed == database == pg.verify() and _same_json(original, session)
                     and _same_json(saved, checkpoint) and tuple(facts) == (started, paper, pid, birth))
            pin, uid, gid = pg.preflight()
            pg.check_identity(pin, database)
            server = pg.process(uid, gid)
            condition = holder_sql(operation, pin, receipt[0]['session'])
            _require(server[0] == database['pid'] and guard() is None and lock.check() == held)
            return condition, server

        def journal_times():
            result, stamp, digest = terminal
            journal = ROOT / 'reports/deploy' / (operation + '.journal.jsonl')

            def check_file(info):
                _require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
                         and stat.S_IMODE(info.st_mode) == 0o600 and 0 < info.st_size <= 8 * 1024**2
                         and stamp == (info.st_dev, info.st_ino, info.st_size, info.st_ctime_ns, info.st_mtime_ns))

            host.trusted(journal)
            check_file(journal.lstat())
            with os.fdopen(os.open(journal, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
                check_file(os.fstat(stream.fileno()))
                raw = stream.read(stamp[2] + 1)
                check_file(os.fstat(stream.fileno()))
            check_file(journal.lstat())
            _require(len(raw) == stamp[2] and raw.endswith(b'\n') and hashlib.sha256(raw).hexdigest() == digest)
            rows = list(_journal_entries(operation, _require, raw))
            if result == 'RECOVERY_REQUIRED':
                beat, transition, request, activation, event = rows[-5:]
                _require(pending_notice is None and activation['phase'] == 'ROLLBACK_STARTED'
                         and activation['event'] == 'maintenance-activated'
                         and 'details' not in activation and 'details' not in event
                         and _time(request['at']) <= _time(activation['at']))
            else:
                beat, transition, request, event = rows[-4:]
            if beat['event'] in ('biometric-enrolled-return-completed', 'biometric-legacy-reader-created'):
                from erp_sms_finish_journal import _rollback_history
                fields = {'sequence', 'at', 'deploymentId', 'phase', 'event', 'previousHash', 'hash'}
                _, beat, _, _ = _rollback_history(rows[:transition['sequence']], original, _require, fields, _time)
            else:
                _require(beat['phase'] == 'MUTATION_STARTED')
            _require(beat['event'] == 'lease-heartbeat'
                     and transition['event'] == 'phase-transition' and transition['phase'] == 'ROLLBACK_STARTED'
                     and request['event'] == 'maintenance-deactivation-requested' and request['phase'] == 'ROLLBACK_STARTED'
                     and event['event'] == 'deployment-finished' and event['phase'] == result)
            if result == 'RECOVERY_REQUIRED':
                return activation['at'], event['at'], beat['details']['leaseExpiresAt']
            if pending_notice is None:
                _require(result == 'ROLLED_BACK' and 'details' not in event)
            else:
                _require(result == 'COMPLETED_WITH_NOTIFICATION_FAILURE'
                         and event['details'] == {'originalResult': 'ROLLED_BACK'})
            return request['at'], event['at'], beat['details']['leaseExpiresAt']

        initial = binding()
        if active:
            from erp_sms_lease import _observed_clients
            _require(len(actors) == 2)
            clients, visibility, verify_marker = _observed_clients(host, operation, actors)
            expiry = active_expiry
            _time(expiry)
            phase = f"""d.phase='ROLLBACK_STARTED' AND d."activeKey"='production' AND d."completedAt" IS NULL
                AND d."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') + interval '30 seconds'
                {visibility}
                AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE pid NOT IN (pg_backend_pid(),{pid})
                    AND backend_type IN ('client backend','logical replication worker','parallel worker','walsender')
                    {clients})"""
            completed = "(clock_timestamp() AT TIME ZONE 'UTC')"
        else:
            times = journal_times() if terminal is not None else pending_notice
            _require(pending_notice is None or times == pending_notice)
            requested, finished, expiry = times
            _require(_time(requested) <= _time(finished) < _time(expiry))
            phase = """d.phase='COMPLETED_WITH_NOTIFICATION_FAILURE'
                AND d."errorCode"='DEPLOYMENT_NOTIFICATION_PENDING' AND d."errorMessage"='ROLLED_BACK'"""
            if pending_notice is None:
                phase = """d.phase='ROLLED_BACK' AND d."errorCode" IS NULL AND d."errorMessage" IS NULL"""
                if terminal[0] == 'RECOVERY_REQUIRED':
                    phase = "d.phase='RECOVERY_REQUIRED'"
            phase += f""" AND d."activeKey" IS NULL AND d."completedAt"<d."leaseExpiresAt"
                AND d."completedAt" BETWEEN timestamp '{requested}' AND timestamp '{finished}'"""
            completed = 'd."completedAt"'
        payload = bytearray()
        baseline = None
        while baseline is None or len(payload) < baseline['size']:
            sql = f"""BEGIN READ ONLY;
              SET LOCAL search_path=pg_catalog;
              SET LOCAL lock_timeout='1s';
              SET LOCAL statement_timeout='5s';
              SELECT json_build_object('started',to_char(d."startedAt",'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                'size',octet_length(data),'digest',encode(sha256(data),'hex'),
                'chunk',encode(substring(data FROM {len(payload)+1} FOR 393216),'hex'))
              FROM public.deployment_operations d
              CROSS JOIN LATERAL (SELECT convert_to(d."checkpointJson"::text,'UTF8') AS data) meta
              WHERE ({initial[0]}) AND current_setting('transaction_read_only')='on'
                AND current_setting('listen_addresses')=''
                AND EXISTS (SELECT FROM pg_stat_activity WHERE pid={pid} AND client_addr IS NULL)
                AND NOT EXISTS (SELECT FROM pg_prepared_xacts)
                AND NOT EXISTS (SELECT FROM pg_database WHERE oid={source['oid']}::oid)
                AND d.id='{operation}' AND d."releaseId"='{operation[7:]}' AND d."targetCommit"='{target}'
                AND {phase}
                AND d."leaseExpiresAt"=timestamp '{expiry}'
                AND d."heartbeatAt"=d."leaseExpiresAt" - interval '1200 seconds'
                AND NOT EXISTS (SELECT FROM public.deployment_operations other WHERE other.id<>d.id
                    AND (other."activeKey" IS NOT NULL OR other."startedAt">=d."startedAt"))
                AND sha256(convert_to(d.owner,'UTF8'))=decode('{owner}','hex')
                AND sha256(convert_to(d."leaseToken",'UTF8'))=decode('{token}','hex')
                AND NOT (coalesce(d."reportJson",'{{}}'::jsonb) ? 'firstRoleCutoverAcl')
                AND EXISTS (SELECT FROM public.recovery_operations x WHERE x.id='rollback-{operation}'
                    AND x.source='RESTORED' AND x.status='COMPLETED' AND x."packageType"='COMPLETE'
                    AND x."encryptedSha256"='{saved['checksum']}' AND x."completedAt"<={completed})
                AND ({pre_installation_shape_sql()})
                AND (SELECT count(*) = 558 AND count(DISTINCT migration_name) = 558
                    AND bool_and(finished_at IS NOT NULL AND checksum IS NOT NULL)
                    AND encode(sha256(convert_to(string_agg(migration_name || ':' || checksum,
                        chr(10) ORDER BY migration_name COLLATE "C"),'UTF8')),'hex')='{LEDGER_SHA256}'
                    FROM public._prisma_migrations WHERE rolled_back_at IS NULL)
                AND EXISTS (SELECT FROM public._prisma_migrations WHERE migration_name='{PAPER}'
                    AND rolled_back_at IS NULL AND checksum='{PAPER_SHA256}' AND applied_steps_count=1
                    AND sha256(convert_to(logs,'UTF8'))=decode('{paper}','hex'));
              ROLLBACK;"""
            row = pg.bounded_query([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET,
                                    '-p', '5432', '-U', database['operator'], '-d',
                                    f"dbname=sabalanerp require_auth=scram-sha-256 passfile={pg.BASE}/pgpass",
                                    '-c', sql])
            if active:
                verify_marker()
            _require(binding() == initial and type(row) is dict and set(row) == {'started', 'size', 'digest', 'chunk'})
            chunk = bytes.fromhex(row.pop('chunk'))
            _require(row['started'] == started and type(row['size']) is int and 0 < row['size'] <= 64 * 1024**2
                     and len(chunk) == min(393216, row['size'] - len(payload))
                     and (baseline is None or baseline == row))
            baseline = row
            payload.extend(chunk)
        _require(hashlib.sha256(payload).hexdigest() == baseline['digest']
                 and _same_json(json.loads(payload.decode('utf-8'), object_pairs_hook=_unique), saved)
                 and (terminal is None or journal_times() == times) and binding() == initial)
        if pending_notice is not None:
            return 'DEPLOYMENT_NOTIFICATION_PENDING'
    except Exception:
        raise RuntimeError('ERP_SMS_ROLLBACK_READBACK_UNPROVEN') from None


def _restored_terminal(*, lock, guard, holder, proof, observed, session, facts, checkpoint,
                       reports, health, history, deadline, actors):
    """Observe exactly one deactivation and finish. Never issue either command."""
    from contextlib import contextmanager
    used = False

    def protected():
        _require(guard() is None and reports() is None and guard() is None)

    @contextmanager
    def observe():
        nonlocal used
        from erp_sms_finish_journal import _rollback_finish_journal
        _require(not used)
        used = True
        health()
        cut = history('ROLLBACK_STARTED')
        _require(_same_json(session, cut[0]))
        protected()
        with _rollback_finish_journal(lock=lock, rollback_cut=cut, guard=protected,
                                      deadline=deadline) as (off, before, after, expiry):
            timing = None
            confirmed = False

            def compare(result=None):
                protected()
                verdict = _rollback_readback(lock=lock, guard=protected, holder=holder,
                    proof=proof, observed=observed, session=session, facts=facts,
                    checkpoint=checkpoint, terminal=result, pending_notice=timing)
                protected()
                return verdict

            def active_sql():
                renewed = expiry()
                _require(_rollback_readback(lock=lock, guard=protected, holder=holder,
                    proof=proof, observed=observed, session=session, facts=facts,
                    checkpoint=checkpoint, active_expiry=renewed, actors=actors) is None)
                _require(expiry() == renewed)

            def pending(*times):
                nonlocal timing
                _require(timing is None)
                timing = times
                verdict = compare()
                _require(verdict == 'DEPLOYMENT_NOTIFICATION_PENDING')
                return verdict

            def finish():
                nonlocal confirmed
                result = after(pending)
                if timing is None:
                    _require(result[0] in ('ROLLED_BACK', 'RECOVERY_REQUIRED') and compare(result) is None)
                else:
                    _require(result[0] == 'COMPLETED_WITH_NOTIFICATION_FAILURE'
                             and compare(result) == 'DEPLOYMENT_NOTIFICATION_PENDING')
                confirmed = True
                return result

            yield off, before, finish, active_sql
            _require(confirmed)
            protected()
        if timing is not None:
            raise RuntimeError('DEPLOYMENT_NOTIFICATION_PENDING')

    return observe
