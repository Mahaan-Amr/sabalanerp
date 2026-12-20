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


def read_checkpoint(authority):
    lock = _lock()
    identity = pg.verify()
    pg.require(identity["database"] == "sabalanerp" and identity["auth"] == "scram"
               and identity["operator"] == identity["peerRole"], "unexpected routing database")
    pg.require(re.fullmatch(r"deploy-[A-Za-z0-9_-]{1,43}", authority["deploymentId"])
               and authority["deploymentId"] == "deploy-" + authority["releaseId"]
               and re.fullmatch(r"[a-f0-9]{40}", authority["targetCommit"]), "invalid release binding")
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
      'checksum',meta.c->>'checksum','size',meta.c->>'size','databaseOid',db.oid::text,
      'systemIdentifier',(pg_control_system()).system_identifier::text,'operator',current_user,
      'lockPid',a.pid,'lockBirth',extract(epoch FROM a.backend_start)::text)
    FROM public.deployment_operations d CROSS JOIN LATERAL (SELECT d."checkpointJson" AS c) meta
    CROSS JOIN pg_database db CROSS JOIN pg_locks l JOIN pg_stat_activity a ON l.pid=a.pid
    WHERE {predicate}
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
        if sys.argv[1:] == ["hold-online"]:
            hold_online()
            sys.exit(0)
        pg.require(len(sys.argv) == 1, "unexpected arguments")
        request = sys.stdin.buffer.read(2049)
        pg.require(len(request) <= 2048, "oversize authority")
        print(json.dumps(read_checkpoint(json.loads(request))))
    except Exception:
        sys.exit("ERP_ROUTING_NATIVE_CHECKPOINT_UNPROVEN")
