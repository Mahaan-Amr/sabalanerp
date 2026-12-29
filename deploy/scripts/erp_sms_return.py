"""Read-only catalog fragment for the native owner's *completed* 559 release.

No query runner, admission, or fallback from the 558 checkpoint. Only the
protected owner can authenticate the original transaction and activation
readback, verify the live lease and retain the same qualified worker.
"""
import re


def _require(condition):
    if not condition:
        raise ValueError('ERP_SMS_RETURN_CATALOG_UNPROVEN')


def sms_return_catalog_sql(identity, *, deployment_id, target_commit, receipt_sha256,
                           activation_micros):
    """CROSS JOIN LATERAL this SELECT AS sms_return after deployment_operations d.

    d is the owner's latest completed checkpoint. The supplied pins identify
    the original SMS installation, even after a later application release.
    Never derive those pins from this query or from caller routing arguments.
    Run only inside the owner's authenticated read-only checkpoint snapshot.
    Require one row. Retain the outer live sourceDatabase, lease, archive and
    latest-release checks. The old 558 aggregate is scoped here, never used
    as a second alternative if the 559 query fails.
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
    baseline = baseline.replace(history, history[:-1] + f" AND migration_name<>'{catalog.SMS}')")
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
        AND h.total=559 AND h.names=559 AND h.complete AND h.digest='{catalog.SMS_LEDGER_SHA256}'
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
    from erp_native_checkpoint import SMS_LEDGER_SHA256

    _require(isinstance(row, dict) and row.get('ledger') == dict(count=559, sha256=SMS_LEDGER_SHA256)
             and type(row['ledger']['count']) is int
             and re.fullmatch('[1-9][0-9]{0,15}000', activation_micros)
             and row.get('smsActivationMicros') == activation_micros)
    return dict(ledger=dict(row['ledger']), smsActivationMicros=row['smsActivationMicros'],
                productionAdmission=False, rollbackAllowed=False, workerStartAllowed=False)
