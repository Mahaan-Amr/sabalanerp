"""Read the native ERP checkpoint and lease in a single read-only snapshot.

No lifecycle operations or release admission. The routing owner must also
verify both archives, the live fleet and public maintenance/health.
"""
import hashlib
import json
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import native_postgres as pg
from native_host_packages import _lock


# SHA-256 of LF-joined name:checksum pairs, sorted by ASCII migration name
# without a trailing LF. This pins source bytes, never a deployment receipt.
LEDGER_SHA256 = '10c11e96e950fe14640bbadd075ac51dfb1c261cf2bc2d4c01d74766df9b69d6'
MEASUREMENT = '20261228131500_project_return_measurement_modes'
MEASUREMENT_SHA256 = '0fff1b8c2b4ce3cfdf2fec88d90d49c93cef4687dae5031859be65f7cc75950a'
MEASURED_SMS_LEDGER_SHA256 = '5535053d0dc2a441ef523e00abb8100cf9033eeec4ea56c193b1922af930a1a4'
PAPER = '20261227100000_paper_delivery_receipt'
PAPER_SHA256 = '1e7d8668b3c91d453817f782f470dae7960f56664b0a68ee1f5edbc5b671ad6a'
DAY = '20261227090000_attendance_day_completion'
DAY_SHA256 = '70751c377ddefd4457a093ad35c7d38de994afcb7bbf2a1dc42fa37be609174e'
READER = '20261223080000_attendance_reader_diagnostics'
READER_SHA256 = '34c90df54747ea75225774c571792e1ebbe7aba27506de9feb96aaf07b761370'


def measured_sms_return_sql():
    """Check the replacement independently of the migration ledger (PostgreSQL 15)."""
    def calculation(group):
        column = f'"{group}Calculation"'
        length = f"(({column} ->> 'lengthMeters'::text))::numeric"
        rows = f"({column} -> 'rows'::text)"
        return (f"(({column} IS NULL) OR ((jsonb_typeof({rows}) = 'array'::text)"
                f" AND (jsonb_array_length({rows}) > 0) AND ({length} > (0)::numeric)"
                f' AND (round(({length} * "effectiveWidthMeters"), 30) = "{group}Quantity")))')

    expression = (
        """((unit = 'meter'::text) OR (("healthyCalculation" IS NULL) AND ("damagedCalculation" IS NULL))"""
        """ OR (((unit = 'squareMeter'::text) AND ("configurationKey" <> ''::text)"""
        ' AND ("effectiveWidthMeters" > (0)::numeric) AND ("healthyAreaSquareMeters" = "healthyQuantity")'
        ' AND ("damagedAreaSquareMeters" = "damagedQuantity")'
        f" AND {calculation('healthy')} AND {calculation('damaged')}) IS TRUE))")
    return f"""(SELECT count(*)=1 FROM public._prisma_migrations WHERE migration_name='{MEASUREMENT}')
      AND EXISTS (SELECT FROM public._prisma_migrations p WHERE p.migration_name='{MEASUREMENT}'
        AND p.rolled_back_at IS NULL AND p.applied_steps_count=1 AND p.checksum='{MEASUREMENT_SHA256}'
        AND p.finished_at<=m.started_at)
      AND (SELECT count(*)=1 AND bool_and(
        c.relkind='r' AND c.relpersistence='p' AND NOT c.relispartition
        AND k.conname='project_return_item_calculation_basis_check'
        AND k.contype='c' AND k.convalidated AND k.conislocal AND k.coninhcount=0
        AND NOT k.connoinherit AND NOT k.condeferrable AND NOT k.condeferred
        AND pg_get_expr(k.conbin,k.conrelid,false) COLLATE "C"=$basis${expression}$basis$)
      FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
      WHERE c.oid='public.project_return_version_items'::regclass
        AND k.conname IN ('project_return_item_calculation_basis_check','project_return_item_calculation_unit_check'))"""


def day_shape_sql():
    """Compare PostgreSQL 15 canonical definitions under search_path=pg_catalog.
    Only reviewed constants enter this query. An unreviewed rendering fails closed.
    """
    columns = [
        'id:text:true:', 'personnelId:text:true:', 'date:timestamp(3) without time zone:true:',
        'workingDay:boolean:false:', 'startTime:text:false:', 'endTime:text:false:',
        'hasRest:boolean:false:', 'evidenceHash:text:true:', 'createdBy:text:true:',
        'reason:text:true:', 'createdAt:timestamp(3) without time zone:true:CURRENT_TIMESTAMP',
    ]
    table = 'public.attendance_day_completions'
    indexes = [
        f'CREATE UNIQUE INDEX attendance_day_completions_pkey ON {table} USING btree (id)',
        f'CREATE UNIQUE INDEX "attendance_day_completions_personnelId_date_key" ON {table} '
        'USING btree ("personnelId", date)',
        f'CREATE INDEX attendance_day_completions_date_idx ON {table} USING btree (date)',
    ]
    time = "'^(0[0-9]|1[0-9]|2[0-3]):[0-5][0-9]$'::text"
    constraints = [
        'PRIMARY KEY (id)',
        'FOREIGN KEY ("personnelId") REFERENCES public.personnel(id) ON UPDATE CASCADE ON DELETE RESTRICT',
        'CHECK (((length(TRIM(BOTH FROM reason)) >= 1) AND (length(TRIM(BOTH FROM reason)) <= 2000)))',
        'CHECK ((("workingDay" IS DISTINCT FROM false) OR ("hasRest" IS NULL)))',
        'CHECK ((("workingDay" IS NOT NULL) OR ("hasRest" IS NOT NULL)))',
        'CHECK (\nCASE\n    WHEN ("workingDay" IS TRUE) THEN (("startTime" IS NOT NULL) AND '
        '("endTime" IS NOT NULL) AND ("startTime" <> "endTime") AND '
        f'("startTime" ~ {time}) AND ("endTime" ~ {time}))\n'
        '    ELSE (("startTime" IS NULL) AND ("endTime" IS NULL))\nEND)',
    ]

    def literals(items):
        return 'ARRAY[' + ','.join("'" + item.replace("'", "''") + "'" for item in items) + ']::text[]'

    return f"""(SELECT c.relpersistence='p' AND NOT c.relhasrules AND NOT c.relforcerowsecurity
      AND (SELECT array_agg(a.attname || ':' || format_type(a.atttypid,a.atttypmod) || ':' ||
          a.attnotnull::text || ':' || coalesce(pg_get_expr(d.adbin,d.adrelid),'') ORDER BY a.attnum)
          = {literals(columns)} COLLATE "C"
        AND bool_and(NOT a.attisdropped AND NOT a.atthasmissing AND a.attidentity=''
          AND a.attgenerated='' AND a.attcollation=t.typcollation)
        FROM pg_attribute a LEFT JOIN pg_type t ON t.oid=a.atttypid
          LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
        WHERE a.attrelid=c.oid AND a.attnum>0)
      AND (SELECT array_agg(pg_get_constraintdef(k.oid) ORDER BY pg_get_constraintdef(k.oid) COLLATE "C")
          = {literals(sorted(constraints))} COLLATE "C"
        AND bool_and(k.convalidated AND NOT k.condeferrable AND NOT k.condeferred)
        FROM pg_constraint k WHERE k.conrelid=c.oid)
      AND (SELECT array_agg(pg_get_indexdef(i.indexrelid) ORDER BY pg_get_indexdef(i.indexrelid) COLLATE "C")
          = {literals(sorted(indexes))} COLLATE "C"
        AND bool_and(i.indisready AND i.indisvalid AND i.indislive AND i.indimmediate)
        FROM pg_index i WHERE i.indrelid=c.oid)
      AND NOT EXISTS (SELECT FROM pg_trigger g JOIN pg_constraint k ON k.oid=g.tgconstraint
        WHERE k.conrelid=c.oid AND k.contype='f' AND g.tgenabled NOT IN ('O','A'))
      FROM pg_class c WHERE c.oid='{table}'::regclass)"""


def catalog_origin(identity):
    """Receipt origin only. New checkpoints always bind to the live database."""
    if identity['databaseOid'] != '3854070':
        return '(SELECT oid::text FROM pg_database WHERE datname=current_database())'
    from erp_native_release import observer
    host = observer()
    proof = host.restored_lineage()
    pg.require(proof['after'] == dict(name=identity['database'], oid=identity['databaseOid'],
                                     systemIdentifier=identity['systemIdentifier']), 'restore identity changed')
    return f"""(SELECT '3604226'::text FROM public.deployment_operations r
        JOIN public.recovery_operations x ON x.id='rollback-'||r.id
        WHERE r.id='{host.RESTORE_ID}' AND r.phase='ROLLED_BACK' AND r."activeKey" IS NULL
          AND r."completedAt" IS NOT NULL AND r."targetCommit"='c7cc8358d2a742f1d1623508d14060eabdbc0585'
          AND r."checkpointJson"->>'checksum'='{proof['checksum']}'
          AND r."checkpointJson"->'sourceDatabase'=jsonb_build_object('name',current_database(),
                'oid','3604226','systemIdentifier',(pg_control_system()).system_identifier::text)
          AND r."checkpointJson" @> '{{"localVerified":true,"remoteVerified":true,"restoreVerified":true,"manifestReadable":true}}'::jsonb
          AND x.source='RESTORED' AND x.status='COMPLETED' AND x."encryptedSha256"='{proof['checksum']}'
          AND EXISTS (SELECT FROM pg_database WHERE datname=current_database() AND oid=3854070)
          AND (SELECT count(*)=3 FROM public._prisma_migrations WHERE rolled_back_at IS NULL
               AND (migration_name,encode(sha256(convert_to(logs,'UTF8')),'hex')) IN (
                 ('{READER}','cd898d7445deab9a5f830bf28c7a2b16f10928723e225c3528bf798cf8b158a8'),
                 ('{DAY}','cb61bb0101c0642d41b9e59ee21547db5714daa1f2be1ad8161f32e2279e1527'),
                 ('{PAPER}','d4e35647f17d6aed42460b550dc0d8a55c53231bd2f4a11e2e5e01d9d1ac87eb'))))"""


def serving_catalog_sql(identity=None):
    """Only the completed reader, attendance day and paper receipt catalog can enter this edge epoch."""
    return f"""(SELECT count(*) = 558 AND count(DISTINCT migration_name) = 558
        AND bool_and(finished_at IS NOT NULL AND checksum IS NOT NULL)
        AND encode(sha256(convert_to(string_agg(migration_name || ':' || checksum,
            chr(10) ORDER BY migration_name COLLATE "C"),'UTF8')),'hex')='{LEDGER_SHA256}'
        FROM public._prisma_migrations WHERE rolled_back_at IS NULL)
      AND NOT EXISTS (SELECT FROM (VALUES ('{READER}','{READER_SHA256}'),
            ('{DAY}','{DAY_SHA256}'), ('{PAPER}','{PAPER_SHA256}')) AS required(name,digest)
        WHERE NOT EXISTS (WITH migration AS MATERIALIZED (
          SELECT checksum, logs, applied_steps_count FROM public._prisma_migrations
          WHERE migration_name=required.name AND rolled_back_at IS NULL)
        SELECT FROM migration m
        JOIN public.deployment_operations original ON original.id=(m.logs::jsonb->>'deploymentId')
          AND original."releaseId"=(m.logs::jsonb->>'releaseId')
        WHERE m.checksum=required.digest AND m.applied_steps_count=1
          AND original.phase='COMPLETED' AND original."completedAt" IS NOT NULL
          AND original."activeKey" IS NULL
          AND m.logs::jsonb->>'format'='sabalan-protected-current-release/v2'
          AND m.logs::jsonb->>'sqlSha256'=m.checksum
          AND m.logs::jsonb->>'catalogSha256' ~ '^[0-9a-f]{{64}}$'
          AND m.logs::jsonb->>'releaseSetSha256' ~ '^[0-9a-f]{{64}}$'
          AND m.logs::jsonb->'catalogDatabase'=jsonb_build_object('name',current_database(),
            'oid',{catalog_origin(identity) if identity else '(SELECT oid::text FROM pg_database WHERE datname=current_database())'},
            'systemIdentifier',(pg_control_system()).system_identifier::text)))
      AND {day_shape_sql()}
      AND EXISTS (SELECT FROM pg_class c
        JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='paperConfirmed' AND NOT a.attisdropped
        JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
        JOIN pg_constraint k ON k.conrelid=c.oid
        WHERE c.oid='public.dispatch_delivery_receipts'::regclass
          AND c.relkind='r' AND NOT c.relispartition AND NOT c.relrowsecurity
          AND NOT EXISTS (SELECT FROM pg_inherits WHERE inhparent=c.oid OR inhrelid=c.oid)
          AND a.atttypid='boolean'::regtype AND a.attnotnull AND a.attgenerated='' AND a.attidentity=''
          AND pg_get_expr(d.adbin,d.adrelid)='false'
          AND k.conname='dispatch_delivery_paper_confirmation_evidence'
          AND k.contype='c' AND k.convalidated AND a.attnum=ANY(k.conkey)
          AND pg_get_expr(k.conbin,k.conrelid)=$paper$((NOT "paperConfirmed") OR ((status = 'CONFIRMED'::public."DispatchDeliveryReceiptStatus") AND ("confirmedBy" IS NOT NULL) AND ("confirmedAt" IS NOT NULL) AND ("historicalConfirmationCutoff" IS NULL)))$paper$
          AND has_table_privilege('sabalan_application_runtime',c.oid,'SELECT')
          AND has_table_privilege('sabalan_application_runtime',c.oid,'INSERT')
          AND has_table_privilege('sabalan_application_runtime',c.oid,'UPDATE')
          AND EXISTS (SELECT FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal
            AND tgname='dispatch_delivery_receipt_admission_block' AND tgenabled='O'))
      AND EXISTS (SELECT FROM pg_class c WHERE c.oid='public.attendance_day_completions'::regclass
        AND c.relkind='r' AND NOT c.relispartition AND NOT c.relrowsecurity
        AND has_table_privilege('sabalan_application_runtime',c.oid,'SELECT')
        AND has_table_privilege('sabalan_application_runtime',c.oid,'INSERT')
        AND NOT has_any_column_privilege('sabalan_application_runtime',c.oid,'UPDATE')
        AND NOT has_table_privilege('sabalan_application_runtime',c.oid,'DELETE,TRUNCATE,TRIGGER,REFERENCES')
        AND NOT EXISTS (SELECT FROM pg_inherits WHERE inhparent=c.oid OR inhrelid=c.oid)
        AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal)
        AND (SELECT count(*) FROM pg_index WHERE indrelid=c.oid AND indisvalid AND indisready)=3)
      AND EXISTS (SELECT FROM pg_class c WHERE c.oid='public.attendance_terminals'::regclass
        AND c.relkind='r' AND NOT c.relispartition
        AND NOT EXISTS (SELECT FROM pg_inherits WHERE inhparent=c.oid OR inhrelid=c.oid)
        AND has_table_privilege('sabalan_application_runtime',c.oid,'SELECT')
        AND has_table_privilege('sabalan_application_runtime',c.oid,'UPDATE'))
      AND (SELECT array_agg(attname::text || ':' || format_type(atttypid,atttypmod) ORDER BY attnum)
            = ARRAY['readerPendingCount:integer','readerClockOffsetMs:double precision',
                    'readerClockMeasuredAt:timestamp(3) without time zone']
          AND bool_and(NOT attnotnull AND NOT atthasdef AND NOT atthasmissing
            AND attgenerated='' AND attidentity=''
            AND has_column_privilege('sabalan_application_runtime',attrelid,attnum,'SELECT')
            AND has_column_privilege('sabalan_application_runtime',attrelid,attnum,'UPDATE'))
        FROM pg_attribute WHERE attrelid='public.attendance_terminals'::regclass
          AND NOT attisdropped AND attname IN ('readerPendingCount','readerClockOffsetMs','readerClockMeasuredAt'))
      AND (SELECT count(*)=1 AND max(id)=1
        AND max("effectiveAt") <= clock_timestamp() AT TIME ZONE 'UTC'
        FROM public.dispatch_delivery_receipt_activation)"""


def check_serving_catalog(identity):
    """Reject an incomplete handoff before entering edge Maintenance."""
    lock = _lock()
    pg.require(identity == pg.verify(), 'edge database changed')
    sql = f"""BEGIN READ ONLY;
      SET LOCAL search_path=pg_catalog;
      SET LOCAL statement_timeout='5s';
      SELECT json_build_object('ready', {serving_catalog_sql(identity)},
        'oid',(SELECT oid::text FROM pg_database WHERE datname=current_database()),
        'system',(pg_control_system()).system_identifier::text);
      ROLLBACK;"""
    row = pg.bounded_query([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET,
                            '-p', '5432', '-U', identity['operator'], '-d',
                            f"dbname=sabalanerp require_auth=scram-sha-256 passfile={pg.BASE}/pgpass",
                            '-c', sql])
    pg.require(row['ready'] is True and row['oid'] == identity['databaseOid']
               and row['system'] == identity['systemIdentifier']
               and identity == pg.verify() and lock == _lock(), 'edge catalog unproven')


def read_checkpoint(authority):
    lock = _lock()
    identity = pg.verify()
    pg.require(identity["database"] == "sabalanerp" and identity["auth"] == "scram"
               and identity["operator"] == identity["peerRole"], "unexpected routing database")
    pg.require(re.fullmatch(r"deploy-[A-Za-z0-9_-]{1,43}", authority["deploymentId"])
               and authority["deploymentId"] == "deploy-" + authority["releaseId"]
               and re.fullmatch(r"[a-f0-9]{40}", authority["targetCommit"]), "invalid release binding")
    pg.require(authority['targetCommit']=='c7cc8358d2a742f1d1623508d14060eabdbc0585', 'wrong paper base')
    online = set(authority) == {"holder", "deploymentId", "releaseId", "targetCommit"}
    if online:
        holder = authority["holder"]
        pg.require(re.fullmatch(r"sabalan-lock-edge-[0-9a-f]{32}", holder), "invalid routing owner")
        predicate = f"""d.id='{authority["deploymentId"]}' AND d."releaseId"='{authority["releaseId"]}'
        AND d."targetCommit"='{authority["targetCommit"]}' AND d.phase='COMPLETED'
        AND d."activeKey" IS NULL AND d."completedAt" IS NOT NULL
        AND d."reportJson"->>'deploymentId'=d.id AND d."reportJson"->>'releaseId'=d."releaseId"
        AND NOT EXISTS (SELECT FROM public.deployment_operations WHERE "activeKey" IS NOT NULL)
        AND NOT EXISTS (SELECT FROM public.deployment_operations newer
            WHERE newer.id<>d.id AND newer."startedAt">=d."startedAt")
        AND current_setting('max_connections')::integer - current_setting('superuser_reserved_connections')::integer
            - (SELECT count(*) FROM pg_stat_activity WHERE backend_type='client backend') >= 10"""
    else:
        pg.require(set(authority) == {"deploymentId", "releaseId", "targetCommit", "leaseToken"}
                   and all(re.fullmatch(r"[a-zA-Z0-9_-]{1,160}", v) for v in authority.values())
                   and re.fullmatch(r"[a-f0-9]{40}", authority["targetCommit"]), "invalid bootstrap authority")
        holder = "sabalan-lock-" + authority["deploymentId"]
        pg.require(len(holder) <= 63, "truncated advisory name")
        predicate = """d.id='{deploymentId}' AND d."releaseId"='{releaseId}'
        AND d."targetCommit"='{targetCommit}' AND encode(sha256(convert_to(d."leaseToken",'UTF8')),'hex')='{tokenHash}'
        AND d.phase='GATES_PASSED' AND d."activeKey"='production' AND d."completedAt" IS NULL
        AND d."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') + interval '30 seconds'""".format(**authority, tokenHash=hashlib.sha256(authority["leaseToken"].encode()).hexdigest())
    sql = f"""BEGIN READ ONLY;
    SET LOCAL search_path=pg_catalog;
    SET LOCAL statement_timeout='5s';
    SELECT json_build_object('id',d.id,'releaseId',d."releaseId",
      'dispatchEffectiveAt',(SELECT to_char("effectiveAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          FROM public.dispatch_delivery_receipt_activation WHERE id=1),
      'readerReceipt',(SELECT encode(sha256(convert_to(logs,'UTF8')),'hex')
          FROM public._prisma_migrations WHERE migration_name='{READER}' AND rolled_back_at IS NULL),
      'paperReceipt',(SELECT encode(sha256(convert_to(logs,'UTF8')),'hex')
          FROM public._prisma_migrations WHERE migration_name='{PAPER}' AND rolled_back_at IS NULL),
      'checksum',meta.c->>'checksum','size',meta.c->>'size','databaseOid',db.oid::text,
      'systemIdentifier',(pg_control_system()).system_identifier::text,'operator',current_user,
      'lockPid',a.pid,'lockBirth',extract(epoch FROM a.backend_start)::text)
    FROM public.deployment_operations d CROSS JOIN LATERAL (SELECT d."checkpointJson" AS c) meta
    CROSS JOIN pg_database db CROSS JOIN pg_locks l JOIN pg_stat_activity a ON l.pid=a.pid
    WHERE {predicate}
      AND {serving_catalog_sql(identity)}
      AND db.datname=current_database() AND db.datname='sabalanerp'
      AND current_setting('transaction_read_only')='on' AND NOT pg_is_in_recovery()
      AND inet_server_addr() IS NULL AND current_setting('listen_addresses')=''
      AND l.locktype='advisory' AND l.granted AND l.mode='ExclusiveLock'
      AND l.classid=0 AND l.objid=741936425 AND l.objsubid=1 AND l.database=a.datid
      AND a.datname='postgres' AND a.application_name='{holder}' AND a.usename=current_user
      AND meta.c @> '{{"localVerified":true,"remoteVerified":true,"restoreVerified":true,"manifestReadable":true}}'::jsonb
      AND meta.c->>'id'=d.id AND meta.c->>'deploymentId'=d.id
      AND meta.c->>'releaseId'=d."releaseId" AND meta.c->>'targetCommit'=d."targetCommit"
      AND meta.c->'sourceDatabase'=jsonb_build_object('name',current_database(),'oid',db.oid::text,
          'systemIdentifier',(pg_control_system()).system_identifier::text)
      AND meta.c->'manifest'->>'formatVersion'='2' AND meta.c->'manifest'->>'applicationTopology'='erp-only'
    ORDER BY d."startedAt" DESC LIMIT 1"""
    row = pg.bounded_query([pg.PSQL, "-XwqAt", "-v", "ON_ERROR_STOP=1", "-h", pg.SOCKET,
                            "-p", "5432", "-U", identity["operator"], "-d",
                            f"dbname=sabalanerp require_auth=scram-sha-256 passfile={pg.BASE}/pgpass",
                            "-c", sql])
    pg.require(lock == _lock() and identity == pg.verify() and all(row.pop(k) == identity[k]
               for k in ("systemIdentifier", "databaseOid", "operator")), "routing database changed")
    return dict(identity=identity, checkpoint=row)


def hold_online():
    import os
    from native_advisory import InheritedHost, NativeAdvisory
    parent = os.getppid()
    host = InheritedHost()
    host.guard_parent(lambda: pg.require(parent > 1 and os.getppid() == parent, "routing parent lost"))
    operation = "edge-" + os.urandom(16).hex()
    with NativeAdvisory(host, operation) as owner:
        pid, birth, _, _ = owner.session
        print(json.dumps(dict(holder="sabalan-lock-" + operation, lockPid=pid, lockBirth=birth)), flush=True)
        pg.require(sys.stdin.buffer.readline(16) == b"release\n", "routing parent closed")
        owner.check()


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["check-serving-catalog"]:
            identity = pg.verify()
            check_serving_catalog(identity)
            print(json.dumps(dict(system=identity['systemIdentifier'], oid=identity['databaseOid'],
                                  ledger=LEDGER_SHA256, productionAdmission=False)))
            sys.exit(0)
        if sys.argv[1:] == ["hold-online"]:
            hold_online()
            sys.exit(0)
        pg.require(len(sys.argv) == 1, "unexpected arguments")
        request = sys.stdin.buffer.read(2049)
        pg.require(len(request) <= 2048, "oversize authority")
        print(json.dumps(read_checkpoint(json.loads(request))))
    except Exception:
        sys.exit("ERP_ROUTING_NATIVE_CHECKPOINT_UNPROVEN")
