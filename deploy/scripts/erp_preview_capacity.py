"""Read-only native capacity and cluster identity for the private ERP slot."""
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import native_postgres as pg


def sample():
    identity = pg.verify()
    pg.require(identity["database"] == "sabalanerp" and identity["auth"] == "scram"
               and identity["operator"] == identity["peerRole"], "unexpected preview database")
    statement = """BEGIN READ ONLY;
SET LOCAL search_path=pg_catalog;
SET LOCAL statement_timeout='5s';
SELECT json_build_object('systemIdentifier', (pg_control_system()).system_identifier::text,
    'databaseOid', d.oid::text, 'operator', current_user,
    'max', current_setting('max_connections')::integer,
    'reserved', current_setting('superuser_reserved_connections')::integer,
    'clients', (SELECT count(*) FROM pg_stat_activity
                WHERE backend_type='client backend' AND pid<>pg_backend_pid()),
    'locks', (SELECT count(*) FROM pg_locks WHERE locktype='advisory'
              AND classid=0 AND objid=741936425 AND objsubid=1))
FROM pg_database d WHERE d.datname=current_database() AND current_database()='sabalanerp'
    AND current_setting('transaction_read_only')='on'
    AND NOT pg_is_in_recovery() AND inet_server_addr() IS NULL"""
    row = pg.bounded_query([pg.PSQL, "-XwqAt", "-v", "ON_ERROR_STOP=1", "-h", pg.SOCKET,
                            "-p", "5432", "-U", identity["operator"], "-d",
                            f"dbname=sabalanerp require_auth=scram-sha-256 passfile={pg.BASE}/pgpass",
                            "-c", statement])
    pg.require(identity == pg.verify() and all(row.pop(k) == identity[k]
               for k in ("systemIdentifier", "databaseOid", "operator")), "preview database changed")
    return dict(identity=identity, observation=row)


if __name__ == "__main__":
    print(json.dumps(sample()))
