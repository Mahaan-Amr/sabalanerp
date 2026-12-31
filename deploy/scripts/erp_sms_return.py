"""Read-only catalog fragment for the native owner's completed SMS installation.

No query runner, admission, or fallback from the 558 checkpoint. Only the
protected owner can authenticate the original transaction and activation
readback, verify the live lease and retain the same qualified worker.
"""
import hashlib
import json
import re


def _require(condition):
    if not condition:
        raise ValueError('ERP_SMS_RETURN_CATALOG_UNPROVEN')


def _matches(pattern, value):
    return type(value) is str and re.fullmatch(pattern, value) is not None


def sms_installation_bytes(identity, catalog_readback):
    """Encode check_sms_catalog's result for the independent custodian.

    The protected caller supplies the same verified identity used for that
    readback under the installation lease. Serialization proves no provenance.
    """
    _require(type(identity) is dict and identity.get('database') == 'sabalanerp'
             and identity.get('auth') == 'scram' and identity.get('operator') == identity.get('peerRole')
             and _matches('[a-zA-Z_][a-zA-Z_0-9]{0,62}', identity.get('operator'))
             and _matches('[1-9][0-9]{0,9}', identity.get('databaseOid'))
             and _matches('[1-9][0-9]{0,19}', identity.get('systemIdentifier')))
    _require(type(catalog_readback) is dict and set(catalog_readback) == {
        'deploymentId', 'targetCommit', 'receiptSha256', 'activationMicros', 'productionAdmission',
    } and catalog_readback['productionAdmission'] is False
        and _matches('deploy-[a-zA-Z0-9_-]{1,43}', catalog_readback['deploymentId'])
        and _matches('[a-f0-9]{40}', catalog_readback['targetCommit'])
        and _matches('[a-f0-9]{64}', catalog_readback['receiptSha256'])
        and _matches('[1-9][0-9]{0,15}000', catalog_readback['activationMicros']))
    record = dict(database=identity['database'], databaseOid=identity['databaseOid'],
                  systemIdentifier=identity['systemIdentifier'],
                  deployment_id=catalog_readback['deploymentId'], target_commit=catalog_readback['targetCommit'],
                  receipt_sha256=catalog_readback['receiptSha256'], activation_micros=catalog_readback['activationMicros'])
    return (json.dumps(record, sort_keys=True, separators=(',', ':')) + '\n').encode('utf-8')


def _unique_fields(pairs):
    result = {}
    for key, value in pairs:
        _require(key not in result)
        result[key] = value
    return result


def _compare_record(raw, expected_digest, fields):
    # Compare exact bytes, including any final newline, before decoding.
    _require(type(raw) is bytes and 0 < len(raw) <= 16384
             and _matches('[a-f0-9]{64}', expected_digest)
             and hashlib.sha256(raw).hexdigest() == expected_digest)
    record = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique_fields)
    _require(type(record) is dict and set(record) == fields
             and all(type(value) is str for value in record.values()))
    return record


def _compare_receipts(identity, *, installation_bytes, latest_bytes,
                      installation_sha256, latest_sha256):
    conflicts = []
    common = {'database', 'databaseOid', 'systemIdentifier'}
    records = {}
    for name, raw, expected, fields in (
        ('installation', installation_bytes, installation_sha256,
         {'deployment_id', 'target_commit', 'receipt_sha256', 'activation_micros'}),
        ('latest', latest_bytes, latest_sha256,
         {'latest_deployment_id', 'latest_target_commit', 'checkpoint_sha256', 'installation_sha256'}),
    ):
        try:
            row = _compare_record(raw, expected, common | fields)
            _require(type(identity) is dict and row['database'] == 'sabalanerp'
                     and _matches('[1-9][0-9]*', row['databaseOid'])
                     and _matches('[1-9][0-9]*', row['systemIdentifier'])
                     and all(row[key] == identity.get(key) for key in common))
            prefix = '' if name == 'installation' else 'latest_'
            _require(_matches('deploy-[a-zA-Z0-9_-]{1,43}', row[prefix + 'deployment_id'])
                     and _matches('[a-f0-9]{40}', row[prefix + 'target_commit']))
            if name == 'installation':
                _require(_matches('[a-f0-9]{64}', row['receipt_sha256'])
                         and _matches('[1-9][0-9]{0,15}000', row['activation_micros']))
            else:
                _require(_matches('[a-f0-9]{64}', row['checkpoint_sha256'])
                         and row['installation_sha256'] == installation_sha256)
            records[name] = row
        except (ValueError, RecursionError):
            conflicts.append(name + '-receipt-unproven')
    if len(records) == 2:
        original, latest = records['installation'], records['latest']
        if (latest['latest_deployment_id'] == original['deployment_id']
                and latest['latest_target_commit'] != original['target_commit']):
            conflicts.append('same-deployment-commit-mismatch')
    return conflicts, records


def diagnose_sms_return_receipts(identity, *, installation_bytes, latest_bytes,
                                 installation_sha256, latest_sha256):
    """Offline consistency only. Cannot establish origin, freshness or prevent replay."""
    conflicts, _ = _compare_receipts(identity, installation_bytes=installation_bytes,
                                     latest_bytes=latest_bytes, installation_sha256=installation_sha256,
                                     latest_sha256=latest_sha256)
    return dict(status='blocked', conflicts=conflicts, independentVerificationRequired=True,
                productionAdmission=False, rollbackAllowed=False, workerStartAllowed=False)


def verified_sms_return_evidence(identity, operation, session):
    """Consumer for read_sms_return_checkpoint, never an issuer or admission.

    Only the protected observer may inject a custodian bound to the current
    in-process owner. The resolver takes no request values and must return
    the same live capability throughout the read. No fallback to caller
    callbacks, local files, advisory names, or catalog-derived pins.
    """
    from erp_native_release import observer
    from native_host_packages import _lock

    resolve = getattr(observer(), 'current_sms_return_custodian', None)
    _require(callable(resolve))
    custodian = resolve()
    _require(custodian is not None and callable(getattr(custodian, 'binding', None))
             and callable(getattr(custodian, 'read_authenticated_receipts', None)))
    _require(type(identity) is dict and identity.get('database') == 'sabalanerp'
             and identity.get('auth') == 'scram' and identity.get('operator') == identity.get('peerRole')
             and _matches('[a-zA-Z_][a-zA-Z_0-9]{0,62}', identity.get('operator'))
             and _matches('[1-9][0-9]{0,19}', identity.get('systemIdentifier'))
             and _matches('[1-9][0-9]{0,9}', identity.get('databaseOid'))
             and _matches('edge-[0-9a-f]{32}', operation)
             and type(session) is tuple and len(session) == 4
             and type(session[0]) is int and session[0] > 0
             and _matches(r'[0-9]+\.[0-9]{6}', session[1])
             and session[2:] == ('postgres', identity['systemIdentifier']))
    expected = identity.copy()
    lock = _lock()

    def check_binding():
        # binding() must refuse a closed, replaced or stale advisory owner.
        # The outer checkpoint owner also rechecks its actual NativeAdvisory.
        binding = custodian.binding()
        _require(type(binding) is tuple and len(binding) == 4
                 and type(binding[0]) is str and type(binding[1]) is tuple
                 and type(binding[2]) is tuple and type(binding[3]) is dict
                 and binding == (operation, session, lock, expected)
                 and type(binding[1][0]) is int and all(type(n) is int for n in binding[2])
                 and resolve() is custodian and identity == expected and _lock() == lock)

    check_binding()
    # The custodian independently authenticates both lifetime installation
    # bytes and the latest completed checkpoint on every read. It must not
    # obtain expected digests from the records it is asked to authenticate.
    pair = custodian.read_authenticated_receipts()
    _require(type(pair) is dict and set(pair) == {
        'installation_bytes', 'latest_bytes', 'installation_sha256', 'latest_sha256',
    })
    conflicts, records = _compare_receipts(expected, **pair)
    _require(not conflicts)
    check_binding()
    return {key: records[record][key] for record, keys in (
        ('installation', ('deployment_id', 'target_commit', 'receipt_sha256', 'activation_micros')),
        ('latest', ('latest_deployment_id', 'latest_target_commit', 'checkpoint_sha256')),
    ) for key in keys}


def _single_loading_sql():
    """Prove the 558 invariants before migration and on the restored database.

    A ledger cannot establish that the old application still has one exit and
    one active invoice per admission. Require the original PostgreSQL 15
    definitions under search_path=pg_catalog, including the partial predicate.
    """
    return """NOT EXISTS (
        SELECT FROM (VALUES
          ('public.guard_physical_exits'::regclass, to_regclass('public."guard_physical_exits_queueTurnId_key"'),
           'CREATE UNIQUE INDEX "guard_physical_exits_queueTurnId_key" ON public.guard_physical_exits USING btree ("queueTurnId")'),
          ('public.manual_outage_exits'::regclass, to_regclass('public."manual_outage_exits_queueTurnId_key"'),
           'CREATE UNIQUE INDEX "manual_outage_exits_queueTurnId_key" ON public.manual_outage_exits USING btree ("queueTurnId")'),
          ('public.sales_dispatch_invoices'::regclass, to_regclass('public.sales_dispatch_invoices_active_trip'),
           'CREATE UNIQUE INDEX sales_dispatch_invoices_active_trip ON public.sales_dispatch_invoices USING btree ("queueTurnId") WHERE (("voidedAt" IS NULL) AND ("queueTurnId" IS NOT NULL))')
        ) required(tbl,idx,definition)
        WHERE NOT EXISTS (
          SELECT FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid
          WHERE i.indrelid=required.tbl AND i.indexrelid=required.idx
            AND c.relkind='r' AND c.relpersistence='p' AND NOT c.relispartition
            AND NOT EXISTS (SELECT FROM pg_inherits WHERE inhparent=c.oid OR inhrelid=c.oid)
            AND i.indisunique AND i.indimmediate AND i.indisvalid AND i.indisready AND i.indislive
            AND pg_get_indexdef(i.indexrelid) COLLATE "C"=required.definition))
      AND EXISTS (SELECT FROM pg_constraint
        WHERE conrelid='public.manual_outage_exits'::regclass
          AND conindid=to_regclass('public."manual_outage_exits_queueTurnId_key"')
          AND conname='manual_outage_exits_queueTurnId_key' AND contype='u'
          AND convalidated AND conislocal AND NOT condeferrable AND NOT condeferred)
      AND NOT EXISTS (SELECT FROM pg_attribute WHERE NOT attisdropped AND (
          (attrelid='public.guard_driver_queue_turns'::regclass AND attname IN ('addingLoading','visitVersion'))
          OR (attrelid='public.logistics_loadings'::regclass AND attname IN ('visitTurnId','deliveryOrder'))
          OR (attrelid IN ('public.dispatch_pickup_verifications'::regclass,
                           'public.dispatch_confirmation_sessions'::regclass) AND attname='visitEvidence')
          OR (attrelid='public.dispatch_exit_authorizations'::regclass AND attname='guardDiscrepancy')))
      AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace
          AND relname IN ('logistics_loadings_visitTurnId_idx',
                          'guard_physical_exits_queueTurnId_idx','manual_outage_exits_queueTurnId_idx',
                          'sales_dispatch_invoices_active_loading_trip'))"""


def pre_installation_shape_sql():
    """Compare restored 558 objects before the first Worker and again at finish."""
    return f"""({_single_loading_sql()})
      AND to_regclass('public.sms_tracking_activation') IS NULL
      AND to_regclass('public.sms_delivery_records') IS NULL
      AND (SELECT count(*)=1 AND bool_and(
          conname='project_return_item_calculation_unit_check' AND contype='c'
          AND convalidated AND conislocal AND coninhcount=0 AND NOT connoinherit
          AND pg_get_expr(conbin,conrelid,false) COLLATE "C"=$unit$((unit = 'meter'::text) OR (("healthyCalculation" IS NULL) AND ("damagedCalculation" IS NULL)))$unit$)
        FROM pg_constraint WHERE conrelid='public.project_return_version_items'::regclass
          AND conname IN ('project_return_item_calculation_unit_check','project_return_item_calculation_basis_check'))"""


def sms_return_catalog_sql(identity, *, deployment_id, target_commit, receipt_sha256,
                           activation_micros):
    """CROSS JOIN LATERAL this SELECT AS sms_return after deployment_operations d.

    d is the owner's latest completed checkpoint. The supplied pins identify
    the original SMS installation, even after a later application release.
    Never derive those pins from this query or from caller routing arguments.
    Run only inside the owner's authenticated read-only checkpoint snapshot.
    Require one row. Retain the outer live sourceDatabase, lease, archive and
    latest-release checks. The old 558 aggregate is scoped here, never used
    as a fallback. All supported SMS histories are identified in the same snapshot.
    """
    import erp_native_checkpoint as catalog

    _require(identity['database'] == 'sabalanerp' and identity['auth'] == 'scram'
             and identity['operator'] == identity['peerRole']
             and re.fullmatch('[1-9][0-9]*', identity['databaseOid'])
             and re.fullmatch('[1-9][0-9]*', identity['systemIdentifier']))
    _require(re.fullmatch(r'deploy-[A-Za-z0-9_-]{1,43}', deployment_id)
             and re.fullmatch('[a-f0-9]{40}', target_commit)
             and re.fullmatch('[a-f0-9]{64}', receipt_sha256)
             and re.fullmatch('[1-9][0-9]{0,15}000', activation_micros))

    # Scope only the aggregate over the old history. Keep every original
    # receipt, restored-lineage, shape and privilege predicate unchanged.
    # Refuse a changed template instead of rewriting another subquery.
    baseline = catalog.serving_catalog_sql(identity)
    history = 'FROM public._prisma_migrations WHERE rolled_back_at IS NULL)'
    _require(baseline.startswith('(SELECT count(*) = 558 AND count(DISTINCT migration_name) = 558')
             and baseline.count(history) == 1
             and f"='{catalog.LEDGER_SHA256}'" in baseline.partition(history)[0])
    baseline = baseline.replace(history, history[:-1] +
                                f" AND migration_name NOT IN ('{catalog.SMS}','{catalog.MEASUREMENT}','{catalog.LOADINGS}'))")
    # catalog_origin inside baseline witnesses only the three pre-SMS
    # receipts. No certified restore of the SMS installation exists here.
    # Require its own protected checkpoint, migration receipt and live
    # database to agree. A later OID change requires new lineage evidence.
    live_database = """jsonb_build_object('name',current_database(),
          'oid',(SELECT oid::text FROM pg_database WHERE datname=current_database()),
          'systemIdentifier',(pg_control_system()).system_identifier::text)"""
    return f"""WITH history AS MATERIALIZED (
        SELECT count(*) AS total, count(DISTINCT migration_name) AS names,
          bool_and(finished_at IS NOT NULL AND checksum IS NOT NULL) AS complete,
          encode(sha256(convert_to(string_agg(migration_name || ':' || checksum,
            chr(10) ORDER BY migration_name COLLATE "C"),'UTF8')),'hex') AS digest
        FROM public._prisma_migrations WHERE rolled_back_at IS NULL
      ), sms AS MATERIALIZED (
        SELECT * FROM public._prisma_migrations WHERE migration_name='{catalog.SMS}'
      )
      SELECT json_build_object('count',h.total,'sha256',h.digest) AS ledger,
        (extract(epoch FROM a."effectiveAt") * 1000000)::bigint::text AS "smsActivationMicros"
      FROM history h CROSS JOIN sms m CROSS JOIN public.sms_tracking_activation a
      JOIN public.deployment_operations original ON original.id='{deployment_id}'
      WHERE current_setting('transaction_read_only')='on' AND NOT pg_is_in_recovery()
        AND current_database()='sabalanerp'
        AND (SELECT oid::text FROM pg_database WHERE datname=current_database())='{identity['databaseOid']}'
        AND (pg_control_system()).system_identifier::text='{identity['systemIdentifier']}'
        AND d.phase='COMPLETED' AND d."completedAt" IS NOT NULL AND d."activeKey" IS NULL
        AND NOT EXISTS (SELECT FROM public.deployment_operations other
          WHERE other."activeKey" IS NOT NULL OR (other.id<>d.id AND other."startedAt">=d."startedAt"))
        AND h.complete AND h.names=h.total AND (
          (h.total=561 AND h.digest='{catalog.LOADINGS_LEDGER_SHA256}'
            AND ({catalog.loadings_return_sql()})
            AND EXISTS (SELECT FROM public._prisma_migrations l WHERE l.migration_name='{catalog.LOADINGS}'
                AND l.rolled_back_at IS NULL AND l.finished_at<=(original."completedAt" AT TIME ZONE 'UTC')))
          OR (NOT EXISTS (SELECT FROM public._prisma_migrations WHERE migration_name='{catalog.LOADINGS}')
            AND NOT (m.logs::jsonb ? 'loadingsReceiptSha256')
            AND ({_single_loading_sql()}) AND (
              (h.total=559 AND h.digest='{catalog.SMS_LEDGER_SHA256}'
                AND NOT (m.logs::jsonb ? 'measurementReceiptSha256')
                AND NOT EXISTS (SELECT FROM public._prisma_migrations WHERE migration_name='{catalog.MEASUREMENT}'))
              OR (h.total=560 AND h.digest='{catalog.MEASURED_SMS_LEDGER_SHA256}'
                AND ({catalog.measured_sms_return_sql()})))))
        AND NOT EXISTS (SELECT FROM public._prisma_migrations r
          WHERE r.migration_name IN ('{catalog.MEASUREMENT}','{catalog.SMS}','{catalog.LOADINGS}')
            AND r.started_at<(original."startedAt" AT TIME ZONE 'UTC'))
        AND ({baseline}) AND ({catalog._sms_shape_sql()})
        AND (SELECT count(*)=1 FROM sms) AND m.rolled_back_at IS NULL
        AND m.applied_steps_count=1 AND m.checksum='{catalog.SMS_SHA256}'
        AND original."releaseId"='{deployment_id[7:]}' AND original."targetCommit"='{target_commit}'
        AND original.phase='COMPLETED' AND original."activeKey" IS NULL
        AND original."completedAt" IS NOT NULL AND original."completedAt"<=d."completedAt"
        AND original."checkpointJson"->>'deploymentId'=original.id
        AND original."checkpointJson"->>'releaseId'=original."releaseId"
        AND original."checkpointJson"->>'targetCommit'=original."targetCommit"
        AND original."checkpointJson"->'sourceDatabase'={live_database}
        AND d."checkpointJson"->'sourceDatabase'={live_database}
        AND (SELECT count(*)=1 FROM public.sms_tracking_activation)
        AND a.id=1 AND isfinite(a."effectiveAt")
        AND a."effectiveAt">=(original."startedAt" AT TIME ZONE 'UTC')
        AND a."effectiveAt"<=m.finished_at::timestamptz(3)
        AND m.finished_at::timestamptz(3)<=(original."completedAt" AT TIME ZONE 'UTC')
        AND m.finished_at<=clock_timestamp()
        AND (extract(epoch FROM a."effectiveAt") * 1000000)::bigint::text='{activation_micros}'
        AND encode(sha256(convert_to(m.logs,'UTF8')),'hex')='{receipt_sha256}'
        AND m.logs::jsonb->>'format'='sabalan-protected-current-release/v2'
        AND m.logs::jsonb->>'deploymentId'=original.id AND m.logs::jsonb->>'releaseId'=original."releaseId"
        AND m.logs::jsonb->>'sqlSha256'=m.checksum
        AND m.logs::jsonb->>'catalogSha256' ~ '^[a-f0-9]{{64}}$'
        AND m.logs::jsonb->>'releaseSetSha256' ~ '^[a-f0-9]{{64}}$'
        AND m.logs::jsonb->'catalogDatabase'=original."checkpointJson"->'sourceDatabase'"""


def sms_return_observation(row, *, activation_micros):
    """Project only a matching native row. Never consume a caller's verdict."""
    from erp_native_checkpoint import LOADINGS_LEDGER_SHA256, MEASURED_SMS_LEDGER_SHA256, SMS_LEDGER_SHA256

    _require(isinstance(row, dict) and row.get('ledger') in (
                 dict(count=559, sha256=SMS_LEDGER_SHA256),
                 dict(count=560, sha256=MEASURED_SMS_LEDGER_SHA256),
                 dict(count=561, sha256=LOADINGS_LEDGER_SHA256))
             and type(row['ledger']['count']) is int
             and re.fullmatch('[1-9][0-9]{0,15}000', activation_micros)
             and row.get('smsActivationMicros') == activation_micros)
    return dict(ledger=dict(row['ledger']), smsActivationMicros=row['smsActivationMicros'],
                productionAdmission=False, rollbackAllowed=False, workerStartAllowed=False)
