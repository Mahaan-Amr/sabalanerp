"""Read back the transferred Paper lease before finalize. No recovery authority."""

from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import time

import native_postgres as pg
from native_advisory import InheritedHost
from native_lease import holder_sql
from erp_sms_return import pre_installation_shape_sql
from erp_native_checkpoint import DAY, LEDGER_SHA256, PAPER, READER, serving_catalog_sql
from erp_native_release import RELEASE, ROOT, STATE, observer
from erp_sms_checkpoint import _compare, _same_json
from erp_sms_checkpoint_marker import _DIRECTORY
from erp_sms_drain import _held
from erp_sms_lease import _private, _require, _observed_clients, _unique


def _restore_catalog(*, lock, guard, holder, proof, identity, pin, session, checkpoint, facts,
                     file_pin, deadline):
    """Bind immediately after _rollback_lease readback, before spawning rollback.

    After successful rollback child exit and DATABASE_PROMOTED observation,
    before enrollment replacement, pass the reaped Popen, the same _private pending observation
    and the compare closure returned by _restore_enrollment's promoted reader.
    guard must fence both sides of the exchange without requiring the old OID.
    """
    error = 'ERP_SMS_RESTORE_CATALOG_UNPROVEN'

    def boundary():
        _require(os.getpid() == parent and lock.check() == held and time.monotonic() < deadline
                 and holder.pid == child and holder.poll() is None and guard() is None
                 and _private(host, receipt, 0o400, 4096) == original_proof
                 and _private(host, coordination, 0o600, 64 * 1024**2)[1] == file_pin)
        current, stamp = _private(host, active, 0o600, 1024**2)
        marker, marker_pin = _private(host, _DIRECTORY / 'deployment-maintenance.json', 0o600, 8192)
        config, uid, gid = pg.preflight()
        server = pg.process(uid, gid)
        _require(_same_json(current, rollback) and marker['deploymentId'] == operation
                 and marker['releaseId'] == rollback['releaseId'] and server[0] == database['pid']
                 and lock.check() == held and time.monotonic() < deadline)
        return (server, stamp, marker_pin), config

    def sample(config, catalog, disk, *, actors=None):
        clients, visibility, verify_marker = (('', '', lambda: None) if actors is None
                                              else _observed_clients(host, operation, actors))
        # Bind the original hold file even after the active DB OID changes.
        _require(_held(host, release, operation, worker_image, saved['sourceDatabase']) == hold_digest)
        condition = holder_sql(operation, config, original_proof[0]['session'])
        payload = bytearray()
        baseline = None
        while baseline is None or len(payload) < baseline['size']:
            _require(boundary() == (initial, disk))
            sql = f"""BEGIN READ ONLY;
              SET LOCAL search_path=pg_catalog;
              SET LOCAL lock_timeout='1s';
              SET LOCAL statement_timeout='5s';
              SELECT json_build_object('started',to_char(d."startedAt",'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                'heartbeat',d."heartbeatAt",'expires',d."leaseExpiresAt",
                'report',encode(sha256(convert_to(d."reportJson"::text,'UTF8')),'hex'),
                'size',octet_length(data),'digest',encode(sha256(data),'hex'),
                'chunk',encode(substring(data FROM {len(payload)+1} FOR 393216),'hex'),
                'receipts',(SELECT json_agg(json_build_array(migration_name,encode(sha256(convert_to(logs,'UTF8')),'hex'))
                            ORDER BY migration_name COLLATE "C") FROM public._prisma_migrations
                            WHERE rolled_back_at IS NULL AND migration_name IN ('{READER}','{DAY}','{PAPER}')),
                'delivery',(SELECT json_build_object(
                   'heldBuyerSms', (SELECT CASE
                       WHEN count(*)=0 THEN NULL
                       WHEN bool_and((i."physicalExitId" IS NOT NULL AND i."manualOutageExitId" IS NULL
                         AND i."sessionId" IS NOT NULL AND i."attemptCount">0
                         AND i."sentAt" IS NULL AND i."providerMessageId" IS NULL
                         AND i."unknownAt"<current_deployment."startedAt"
                         AND a."createdAt"<current_deployment."startedAt"
                         AND NOT EXISTS (SELECT FROM public.sales_invoice_buyer_confirmations c
                                         WHERE c."initialSmsIntentId"=i.id)) IS TRUE)
                       THEN jsonb_build_object('count',count(*),'sha256',
                         encode(sha256(convert_to(jsonb_agg(jsonb_build_array(to_jsonb(i),to_jsonb(a))
                           ORDER BY i.id COLLATE "C")::text,'UTF8')),'hex'))
                       ELSE 'false'::jsonb END
                     FROM public.dispatch_buyer_sms_intents i
                     LEFT JOIN public.dispatch_confirmation_alerts a ON a.id=(
                       SELECT alert.id FROM public.dispatch_confirmation_alerts alert
                       WHERE alert."sessionId"=i."sessionId" AND alert."alertType"='BUYER_EXIT_SMS_UNKNOWN'
                         AND alert.payload->>'smsIntentId'=i.id)
                     WHERE i.status='UNKNOWN'),
                   'deliveriesClear',
                     NOT EXISTS (SELECT FROM public.notification_outbox WHERE status IN ('PROCESSING','UNKNOWN'))
                     AND NOT EXISTS (SELECT FROM public.dispatch_delivery_code_deliveries WHERE status IN ('SENDING','UNKNOWN'))
                     AND NOT EXISTS (SELECT FROM public.dispatch_buyer_sms_intents WHERE status='SENDING')
                     AND NOT EXISTS (SELECT FROM public.contract_cancellation_notices WHERE status IN ('SENDING','UNKNOWN'))
                     AND NOT EXISTS (SELECT FROM public.accounting_tax_outbox_messages WHERE status IN ('PROCESSING','UNKNOWN'))
                     AND NOT EXISTS (SELECT FROM public.hr_candidate_sms_attempts
                         WHERE "providerDeliveryState"='UNKNOWN' OR ("providerDeliveryState"='PENDING' AND "dispatchStartedAt" IS NOT NULL))
                  ) FROM public.deployment_operations current_deployment
                  WHERE current_deployment.id='{previous}' AND current_deployment.phase='COMPLETED'
                    AND current_deployment."completedAt" IS NOT NULL AND current_deployment."activeKey" IS NULL),
                'origin',m.logs::jsonb->'catalogDatabase')
              FROM public.deployment_operations d
              CROSS JOIN LATERAL (SELECT convert_to(d."checkpointJson"::text,'UTF8') AS data) meta
              JOIN public._prisma_migrations m ON m.migration_name='{PAPER}' AND m.rolled_back_at IS NULL
              WHERE ({condition}) AND current_setting('transaction_read_only')='on'
                AND EXISTS (SELECT FROM pg_stat_activity WHERE pid={pid} AND client_addr IS NULL)
                AND NOT EXISTS (SELECT FROM pg_prepared_xacts) {visibility}
                AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE pid NOT IN (pg_backend_pid(),{pid})
                  AND backend_type IN ('client backend','logical replication worker','parallel worker','walsender') {clients})
                AND (SELECT 100.0 * count(*) / current_setting('max_connections')::int FROM pg_stat_activity)<85
                AND d.id='{operation}' AND d."releaseId"='{operation[7:]}' AND d."targetCommit"='{target}'
                AND d.phase='ROLLBACK_STARTED' AND d."activeKey"='production' AND d."completedAt" IS NULL
                AND sha256(convert_to(d.owner,'UTF8'))=decode('{owner}','hex')
                AND sha256(convert_to(d."leaseToken",'UTF8'))=decode('{token}','hex')
                AND d."heartbeatAt"=d."leaseExpiresAt" - interval '1200 seconds'
                AND d."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') + interval '30 seconds'
                AND NOT (coalesce(d."reportJson",'{{}}'::jsonb) ? 'firstRoleCutoverAcl')
                AND sha256(convert_to(m.logs,'UTF8'))=decode('{paper}','hex')
                AND ({catalog});
              ROLLBACK;"""
            sampled = time.clock_gettime(time.CLOCK_BOOTTIME)
            row = pg.bounded_query([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET,
                                    '-p', '5432', '-U', config['operator'], '-d',
                                    f'dbname=sabalanerp require_auth=scram-sha-256 passfile={pg.BASE}/pgpass',
                                    '-c', sql])
            verify_marker()
            chunk = bytes.fromhex(row.pop('chunk'))
            _require(type(row['size']) is int and 0 < row['size'] <= 64 * 1024**2
                     and len(chunk) == min(393216, row['size'] - len(payload))
                     and row['started'] == started and (baseline is None or row == baseline))
            baseline = row
            payload.extend(chunk)
        _require(hashlib.sha256(payload).hexdigest() == baseline['digest']
                 and _same_json(json.loads(payload.decode('utf-8'), object_pairs_hook=_unique), saved)
                 and _same_json(baseline['delivery'], dict(heldBuyerSms=release['heldBuyerSms'], deliveriesClear=True))
                 and _held(host, release, operation, worker_image, saved['sourceDatabase']) == hold_digest
                 and boundary() == (initial, disk))
        return baseline, sampled

    try:
        _require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
                 and os.geteuid() == os.getegid() == 0 and type(holder) is subprocess.Popen
                 and type(deadline) is float and 0 < deadline - time.monotonic() <= 900)
        parent, held, child, host = os.getpid(), lock.check(), holder.pid, observer()
        database, rollback, original_proof, saved = deepcopy((identity, session, proof, checkpoint))
        started, paper, pid, birth = facts
        operation, target = rollback['deploymentId'], rollback['targetCommit']
        _require(re.fullmatch(RELEASE, operation) and re.fullmatch('[a-f0-9]{64}', rollback['leaseToken'])
                 and holder.args[-3:] == ['hold-edge', operation, str(parent)]
                 and original_proof[0] == dict(holder=child, session=[pid, birth, 'postgres', database['systemIdentifier']]))
        receipt = STATE / ('edge-advisory-' + operation + '.json')
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        coordination = _DIRECTORY / 'deployment-checkpoint.json'
        pending = _DIRECTORY / 'pending-restore.json'
        document, stamp = _private(host, coordination, 0o600, 64 * 1024**2)
        _require(stamp == file_pin)
        _compare(rollback, saved, document['canonicalMetadata'], database, pin, paper, phase='ROLLBACK_STARTED')
        owner = hashlib.sha256(rollback['owner'].encode('utf-8')).hexdigest()
        token = hashlib.sha256(rollback['leaseToken'].encode('ascii')).hexdigest()
        initial, old = boundary()
        pg.check_identity(old, database)
        _require(pg.verify() == database)
        release = deepcopy(pin['release'])
        previous = release['operation']
        worker_image = pin['fleet']['backend']['image']
        _require(re.fullmatch(r'deploy-[a-zA-Z0-9_-]{1,43}', previous) and previous != operation
                 and worker_image == rollback['rollbackReleaseSet']['backend'])
        hold_digest = _held(host, release, operation, worker_image, saved['sourceDatabase'])
        prior, sampled = sample(old, 'TRUE', old)
        # Paper's original log bytes are pinned by the independent checkpoint.
        # Their catalog OID can predate even the source database. Preserve all
        # three log hashes across the exchange and change only this comparison.
        origin = prior['origin']['oid']
        _require(re.fullmatch('[1-9][0-9]{0,9}', origin) and int(origin) <= 4294967295
                 and prior['origin'] == dict(saved['sourceDatabase'], oid=origin)
                 and [name for name, _ in prior['receipts']] == [READER, DAY, PAPER]
                 and all(re.fullmatch('[a-f0-9]{64}', v) for _, v in prior['receipts']))
        template = serving_catalog_sql()
        live = "'oid',(SELECT oid::text FROM pg_database WHERE datname=current_database())"
        _require(template.count(live) == 1 and f"='{LEDGER_SHA256}'" in template
                 and template.startswith('(SELECT count(*) = 558 AND count(DISTINCT migration_name) = 558'))
        catalog = template.replace(live, f"'oid','{origin}'::text")
        catalog = f"({catalog}) AND ({pre_installation_shape_sql()})"
        _require(time.clock_gettime(time.CLOCK_BOOTTIME) - sampled < 30)
        used = False
    except Exception:
        raise RuntimeError(error) from None

    def readback(*, rollback_child, compare, promoted):
        nonlocal used
        try:
            _require(not used)
            used = True
            _require(type(rollback_child) is subprocess.Popen and rollback_child.returncode == 0
                     and rollback_child.args[-4:] == ['deployment', 'scripts/with-backend-control-ownership.sh',
                                                      'node', 'dist/scripts/deployment-rollback.js'])
            record, _ = promoted
            certificate = record['protectedCatalogRestore']
            oid = certificate['database']['oid']
            staged, safety = record['stagedDatabase'], record['safetyDatabase']
            _require(record['phase'] == 'DATABASE_PROMOTED' and record['operationId'] == 'rollback-' + operation
                     and re.fullmatch('sabalan_restore_[a-f0-9]{12}', staged)
                     and re.fullmatch('sabalan_safety_[a-f0-9]{12}', safety)
                     and record['checksum'] == saved['checksum'] and certificate['operationId'] == record['operationId']
                     and certificate['checkpointSha256'] == saved['checksum']
                     and certificate['source']['database'] == saved['sourceDatabase']
                     and certificate['source']['receiptSha256'] == paper
                     and certificate['database'] == dict(saved['sourceDatabase'], oid=oid)
                     and oid != old['databaseOid'] and re.fullmatch('[1-9][0-9]{0,9}', oid)
                     and oid != origin and int(oid) <= 4294967295)
            changed = dict(old, databaseOid=oid)

            def enrolled():
                _require(boundary() == (initial, changed) and _private(host, pending, 0o600, 1024**2) == promoted)
                stamps = []
                raw = []
                for path in (host.POSTGRES_PIN, host.SCRIPTS / 'native-recovery.json'):
                    value, stamp = _private(host, path, 0o600, 16384)
                    encoded = host.owner.encode(value)
                    _require(hashlib.sha256(encoded).digest() == stamp[1])
                    stamps.append(stamp)
                    raw.append(encoded)
                observed = pg.verify()
                _require(observed == dict(database, databaseOid=oid)
                         and compare(pin_bytes=raw[0], enrollment_bytes=raw[1], observed=observed,
                                     ingress=host.ingress_evidence(raw[1])) is None)
                _require(_private(host, pending, 0o600, 1024**2) == promoted and boundary() == (initial, changed))
                return stamps

            pair = f"""EXISTS (SELECT FROM pg_database src CROSS JOIN pg_database dst
                JOIN pg_roles r ON r.oid=dst.datdba
                WHERE src.oid={old['databaseOid']}::oid AND src.datname='{safety}' AND src.datconnlimit=0
                  AND dst.oid={oid}::oid AND dst.datname=current_database() AND dst.datconnlimit=-1
                  AND src.datallowconn AND dst.datallowconn AND NOT src.datistemplate AND NOT dst.datistemplate
                  AND src.datdba=r.oid AND r.rolname=current_user AND r.rolsuper AND r.rolcanlogin
                  AND NOT EXISTS (SELECT FROM pg_database WHERE datname='{staged}'))"""
            last = old

            def transferred():
                # SQL always targets the authenticated promoted OID. Disk
                # advances exactly once, between the two durable renames.
                nonlocal last
                current, disk = boundary()
                _require(current == initial and disk in (last, changed)
                         and _private(host, pending, 0o600, 1024**2) == promoted)
                result, sampled = sample(changed, f'({pair}) AND ({catalog})', disk)
                _require(result == prior and _private(host, pending, 0o600, 1024**2) == promoted
                         and time.clock_gettime(time.CLOCK_BOOTTIME) - sampled < 30)
                last = disk

            def installed():
                files = enrolled()
                transferred()
                _require(enrolled() == files and last == changed)

            _require(boundary() == (initial, old))
            transferred()
            def finalize_observer():
                from erp_sms_after_finalize import _after_finalize
                return _after_finalize(host=host, operation=operation, promoted=promoted,
                    rollback_child=rollback_child, installed=installed, boundary=boundary,
                    initial=initial, sample=sample, changed=changed, catalog=catalog, prior=prior)

            return transferred, installed, finalize_observer
        except Exception:
            raise RuntimeError(error) from None

    return readback
