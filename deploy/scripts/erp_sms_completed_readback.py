"""Private comparison in the original hold-edge process scope. No receipt issuance."""
import hashlib
import json
import os
import re

import native_postgres as pg
from native_advisory import InheritedHost
from native_lease import holder_sql
from erp_native_checkpoint import MEASURED_SMS_LEDGER_SHA256, PAPER, PAPER_SHA256
from erp_native_release import ROOT, STATE, observer
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY
from erp_sms_gate_owner import _NAMES
from erp_sms_lease import _cheque_predicate, _private, _require, _unique
from erp_sms_return import _compare_record, sms_return_catalog_sql, sms_return_observation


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
            _require(seen['ledger'] == dict(count=560, sha256=MEASURED_SMS_LEDGER_SHA256)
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
