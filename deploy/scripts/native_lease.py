"""Renew an existing maintenance lease bound to its live advisory holder."""
import hashlib
import re
import subprocess

from docker_engine_controller import require
from native_advisory import NativeAdvisory
import native_postgres as pg


class LeaseSQL:
    """Bind the existing durable row to a single verified advisory holder."""

    def __init__(self, operation, token, release, commit):
        require(re.fullmatch(r"[a-zA-Z0-9_-]{1,50}", operation)
                and re.fullmatch(r"[a-zA-Z0-9_-]{1,160}", release)
                and re.fullmatch(r"[a-f0-9]{64}", token)
                and re.fullmatch(r"[a-f0-9]{40}", commit))
        self._operation = operation
        self._release = release
        self._commit = commit
        self._digest = hashlib.sha256(token.encode("ascii")).hexdigest()

    def holder(self, pin, session, *, sleeping=False):
        return holder_sql(self._operation, pin, session, sleeping=sleeping)

    def renewal(self, pin, session, *, sleeping=False, drain_checkpoint=None):
        # The physical copy contains only heartbeats committed before the WAL
        # cutoff. Give the closed Docker source time for verification and private
        # startup. Both supervisors still check continuously. The destination
        # returns to the ordinary TTL on its first successful renewal.
        ttl = "interval '60 seconds'"
        drain_guard = ""
        if drain_checkpoint is not None:
            # Cover the 110s Engine stop, proof and the 20s minimum even if
            # the parent disappears. Keep every live supervisor check in force.
            require(not sleeping and re.fullmatch('[a-f0-9]{64}', drain_checkpoint))
            ttl = "interval '240 seconds'"
            drain_guard = f"""
               AND l.phase = 'REMOTE_CHECKPOINT_VERIFIED'
               AND current_setting('default_transaction_read_only') = 'off'
               AND EXISTS (SELECT FROM pg_settings WHERE name = 'default_transaction_read_only'
                            AND source = 'default' AND boot_val = 'off')
               AND NOT EXISTS (
                   SELECT FROM pg_db_role_setting, unnest(setconfig) AS config
                    WHERE setdatabase IN (0, {pin["databaseOid"]})
                      AND split_part(config, '=', 1) = 'default_transaction_read_only')
               AND sha256(convert_to(l."checkpointJson"::text, 'UTF8')) = decode('{drain_checkpoint}', 'hex')
            """
        if sleeping:
            ttl = ("CASE WHEN l.phase = 'REMOTE_CHECKPOINT_VERIFIED' "
                   "AND current_setting('default_transaction_read_only') = 'on' "
                   "THEN interval '300 seconds' ELSE interval '60 seconds' END")
        # Never submit the token, even in stdin SQL which may appear in server logs.
        # Take the row lock before sampling remaining time. No wait or lease acquisition.
        return f"""
            BEGIN READ WRITE;
            SET LOCAL statement_timeout = '4s';
            SET LOCAL lock_timeout = '1s';
            WITH locked AS MATERIALIZED (
                SELECT * FROM public.deployment_operations WHERE id = '{self._operation}'
                FOR UPDATE NOWAIT
            )
            UPDATE public.deployment_operations d
               SET "heartbeatAt" = clock_timestamp() AT TIME ZONE 'UTC',
                   "updatedAt" = clock_timestamp() AT TIME ZONE 'UTC',
                   "leaseExpiresAt" = (clock_timestamp() AT TIME ZONE 'UTC') + {ttl}
              FROM locked l
             WHERE d.id = l.id AND l."activeKey" = 'production' AND l."completedAt" IS NULL
               AND l."releaseId" = '{self._release}' AND l."targetCommit" = '{self._commit}'
               AND sha256(convert_to(l."leaseToken", 'UTF8')) = decode('{self._digest}', 'hex')
               AND l.phase IN ('MAINTENANCE_REQUESTED', 'TRAFFIC_BLOCKED', 'SERVICES_DRAINED',
                               'LOCAL_CHECKPOINT_VERIFIED', 'REMOTE_CHECKPOINT_VERIFIED',
                               'MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED',
                               'GATES_PASSED', 'ROLLBACK_STARTED')
               AND l."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') + interval '20 seconds'
               {drain_guard}
               AND {self.holder(pin, session, sleeping=sleeping)}
            RETURNING 1;
            COMMIT;
        """


class NativeLease:
    """Supervisor callback. The caller retains the original host and advisory contexts."""

    def __init__(self, advisory, operation, token, release, commit):
        require(isinstance(advisory, NativeAdvisory))
        self._advisory = advisory
        self._operation = operation
        self.drain_checkpoint = None
        self._sql = LeaseSQL(operation, token, release, commit)
        self._lost = False

    def __call__(self):
        require(not self._lost)
        self._lost = True
        try:
            identity = self._renew()
        except Exception:
            raise RuntimeError("native lease renewal unproven") from None
        self._lost = False
        return identity

    def _renew(self):
        host, session, pin = self._advisory.binding(self._operation)
        pg.check_identity(pin, pin)
        require(pin["auth"] == "scram" and pin["database"] != "postgres")
        command = [pg.PSQL, "-XwqAt", "-v", "ON_ERROR_STOP=1", "-h", pg.SOCKET, "-p", "5432",
                   "-U", pin["operator"], "-d",
                   f"dbname={pin['database']} require_auth=scram-sha-256 passfile={pg.BASE.as_posix()}/pgpass"]
        checkpoint = self.drain_checkpoint
        sql = self._sql.renewal(pin, session, drain_checkpoint=checkpoint)
        env = pg.ENV
        if checkpoint is not None:
            # Observe the serving default without masking it with a client override.
            env = dict(pg.ENV, PGOPTIONS='-c statement_timeout=4000 -c search_path=pg_catalog')
        result = subprocess.run(command, input=sql.encode("ascii"), stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, env=env, timeout=10)
        require(result.returncode == 0 and result.stdout == b"1\n")
        require(self._advisory.check() == session)
        return host, session, self._operation


def holder_sql(operation, pin, session, *, sleeping=False):
    require(re.fullmatch(r"[a-zA-Z0-9_-]{1,50}", operation))
    pg.check_identity(pin, pin)
    pid, birth, database, cluster = session
    require(database == "postgres" and cluster == pin["systemIdentifier"]
            and type(pid) is int and pid > 0 and re.fullmatch(r"[0-9]+\.[0-9]{6}", birth))
    sleeper = ""
    if sleeping:
        sleeper = f"""
                  AND a.state = 'active' AND a.wait_event = 'PgSleep'
                  AND a.client_addr IS NULL
                  AND a.query = 'SELECT pg_advisory_lock(741936425); SELECT ''SABALAN_DEPLOYMENT_LOCK_{operation}''; SELECT pg_sleep(21600);'
        """
    return f"""
           current_database() = '{pin["database"]}'
           AND EXISTS (SELECT FROM pg_database WHERE datname = current_database()
                       AND oid = {pin["databaseOid"]})
           AND current_user = '{pin["operator"]}' AND session_user = current_user
           AND (pg_control_system()).system_identifier::text = '{cluster}'
           AND NOT pg_is_in_recovery() AND inet_server_addr() IS NULL
           AND EXISTS (
               SELECT FROM pg_stat_activity a JOIN pg_locks k USING (pid)
                WHERE a.pid = {pid} AND extract(epoch FROM a.backend_start) = {birth}
                  AND a.datname = 'postgres' AND a.usename = current_user
                  AND a.application_name = 'sabalan-lock-{operation}'
                  {sleeper}
                  AND k.database = a.datid AND k.locktype = 'advisory'
                  AND k.granted AND k.mode = 'ExclusiveLock'
                  AND k.classid = 0 AND k.objid = 741936425 AND k.objsubid = 1)
    """
