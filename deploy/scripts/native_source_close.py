"""Private, reversible application database default under the existing maintenance fence.

The trusted site must independently exclude writers and inhibit restarts, including
native workers. A read-only default is never evidence of that exclusion.
"""
from contextlib import contextmanager
import hashlib
import json

from docker_engine_controller import require
import native_cert_mounts as mounts
from native_engine_packages import _validate
from native_handoff import digest
import native_host_install as install
from native_lease import LeaseSQL
from native_source import DockerSource


def _hash(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def _checkpoint_condition(source, checkpoint):
    lease = source._lease
    return f"""
        ({source._holder}) AND EXISTS (
            SELECT FROM public.deployment_operations
             WHERE id = '{lease._operation}' AND "activeKey" = 'production'
               AND "completedAt" IS NULL AND phase = 'REMOTE_CHECKPOINT_VERIFIED'
               AND "releaseId" = '{lease._release}' AND "targetCommit" = '{lease._commit}'
               AND sha256(convert_to("leaseToken", 'UTF8')) = decode('{lease._digest}', 'hex')
               AND sha256(convert_to("checkpointJson"::text, 'UTF8')) = decode('{checkpoint}', 'hex')
               AND "leaseExpiresAt" > clock_timestamp() AT TIME ZONE 'UTC' + interval '20 seconds')
    """


def _base(source, checkpoint, closed):
    oid = source._pin['databaseOid']
    default = 'on' if closed else 'off'
    setting = f"""SELECT FROM pg_db_role_setting
                   WHERE setdatabase = {oid} AND setrole = 0"""
    if closed:
        setting += " AND setconfig = ARRAY['default_transaction_read_only=on']"
    return f"""
        EXISTS (SELECT FROM pg_roles WHERE rolname = current_user AND rolsuper AND rolcanlogin)
        AND current_setting('default_transaction_read_only') = '{default}'
        AND EXISTS (SELECT FROM pg_settings WHERE name = 'default_transaction_read_only'
                     AND source = '{"database" if closed else "default"}' AND boot_val = 'off')
        AND {'EXISTS' if closed else 'NOT EXISTS'} ({setting})
        AND NOT EXISTS (
            SELECT FROM pg_db_role_setting, unnest(setconfig) AS config
             WHERE setdatabase IN (0, {oid}) AND (setrole <> 0 OR setdatabase = 0)
               AND split_part(config, '=', 1) = 'default_transaction_read_only')
        AND NOT EXISTS (SELECT FROM pg_prepared_xacts)
        AND ({_checkpoint_condition(source, checkpoint)})
    """


def _peers(source):
    return f"""SELECT * FROM pg_stat_activity
                         WHERE pid NOT IN (pg_backend_pid(), {source._owner[1][0]})
                           AND backend_type IN ('client backend','logical replication worker',
                                                'parallel worker','walsender')"""


def _condition(source, checkpoint, closed):
    return f"({_base(source, checkpoint, closed)}) AND NOT EXISTS ({_peers(source)})"


def _sample(source, checkpoint, closed, *, inspect=None):
    mode = 'on' if closed else 'off'
    setting = f"current_setting('transaction_read_only') = '{mode}'"
    base = f"{setting} AND ({_base(source, checkpoint, closed)})"
    source._quiet_probe(base, _peers(source), f"SELECT {setting} AND {_condition(source, checkpoint, closed)};",
                        inspect=inspect)


def _change_sql(source, checkpoint, reset):
    action = 'RESET default_transaction_read_only' if reset else 'SET default_transaction_read_only = on'
    return f"""
        BEGIN READ WRITE;
        SET LOCAL lock_timeout = '1s';
        LOCK TABLE pg_db_role_setting IN SHARE ROW EXCLUSIVE MODE NOWAIT;
        DO $guard$
        BEGIN
            PERFORM 1 FROM public.deployment_operations WHERE id = '{source._owner[2]}' FOR UPDATE NOWAIT;
            IF ({_condition(source, checkpoint, reset)}) IS NOT TRUE THEN
                RAISE EXCEPTION 'source precondition failed';
            END IF;
            ALTER DATABASE "{source._pin['database']}" {action};
        END
        $guard$;
        COMMIT;
        SELECT true;
    """


def _change(source, checkpoint, reset, check_time=None):
    sql = _change_sql(source, checkpoint, reset)
    source._inspect()
    _sample(source, checkpoint, reset)
    if check_time is not None:
        check_time()
    require(source._query(sql) == b't\n')
    source._inspect()


def close(host, journal, supervisor, site, pin, operation, token, release, commit):
    """Return a live proof. Never infer permission to reset from an exception."""
    proof = _Closure()
    proof._start(host, journal, supervisor, site, pin.copy(), operation, token, release, commit)
    return proof


class _Closure:
    def _start(self, host, journal, supervisor, site, pin, operation, token, release, commit):
        rows = install._guard(host, journal, supervisor)
        source = supervisor.renew
        lease = LeaseSQL(operation, token, release, commit)
        require(type(source) is DockerSource and source._host is host and source._pin == pin
                and source._owner == supervisor.owner and journal.operation == operation
                and source._renewal == lease.renewal(pin, supervisor.owner[1], sleeping=True))
        mounts.validate_prefix(rows[:-5], operation)
        _validate(rows[-5:], ['CERT_MOUNTS_STARTED', 'CERT_MOUNTS_VERIFIED',
                              'INGRESS_CONFIG_STARTED', 'INGRESS_CONFIG_VERIFIED',
                              'CHECKPOINT_REVERIFIED'], operation)
        require(rows[9]['sha256'] == _hash(pin))
        for row in rows[-5:]:
            digest(row['sha256'])
        checkpoint = digest(rows[-1]['sha256'])
        owner = supervisor.owner
        containers = source._containers.copy()
        serving = source._serving.copy()
        renewal = source._renewal
        holder = lease.holder(pin, owner[1], sleeping=True)
        boundary = digest(site.fenced(owner, release, commit))
        self._active = False

        def guard():
            with supervisor.lock:
                require(supervisor.renew is source and source._owner == owner and source._pin == pin
                        and source._containers == containers and source._serving == serving
                        and source._host is host and source._renewal == renewal
                        and source._holder == holder and vars(source._lease) == vars(lease))
                require(install._guard(host, journal, supervisor) == rows)
                require(site.fenced(owner, release, commit) == boundary)

        def record(phase, **details):
            # The overlap monitor checks the journal under this lock. It must
            # never observe the durable append before rows is advanced.
            with supervisor.lock:
                guard()
                journal.record(phase, **details)
                current = install._guard(host, journal, supervisor)
                require(current[:-1] == rows and current[-1]['phase'] == phase
                        and current[-1]['operation'] == operation
                        and all(current[-1][k] == v for k, v in details.items()))
                rows.append(current[-1])
                guard()

        def sample(closed):
            guard()
            _sample(source, checkpoint, closed)
            return source._inventory()

        def aborted(check_time):
            require(site.aborted_before_cutover(owner, release, commit) is True)
            if check_time is not None:
                check_time()
            guard()

        def abort(check_time):
            with supervisor.lock:
                aborted(check_time)
                require(sample(True) == after)
                record('SOURCE_RESET_STARTED', sha256=manifest)
                aborted(check_time)
                _change(source, checkpoint, True, check_time)
                require(sample(False) == before)
                aborted(check_time)
                record('SOURCE_RESET_VERIFIED', sha256=manifest, inventory=before)

        try:
            with supervisor.lock:
                before = sample(False)
            require(site.remote_checkpoint(owner, release, commit, before, guard) == checkpoint)
            with supervisor.lock:
                require(sample(False) == before)
                manifest = _hash([owner, source._containers, pin, release, commit, boundary,
                                  before, checkpoint, 'default_transaction_read_only', 'off', 'on'])
                record('SOURCE_CLOSE_STARTED', sha256=manifest, inventory=before, fence=boundary)
                _change(source, checkpoint, False)
                after = sample(True)
                require(after != before and source._inventory(without_closure=True) == before)
                record('SOURCE_CLOSE_VERIFIED', sha256=manifest, inventory=after)
        except BaseException:
            journal.record('CONTROLLED_RECOVERY', unresolved=True)
            raise
        def ongoing():
            with supervisor.lock:
                guard()
                # A base backup can have a walsender. Only recheck the pinned row and holder.
                require(source._query(f"SELECT {_checkpoint_condition(source, checkpoint)};") == b't\n')

        self._record = record
        self._before = before
        self._guard = ongoing
        self._binding = (host, supervisor, site, pin, operation, lease._digest, release, commit, boundary)
        self._receipts = (after, checkpoint)
        self._abort = abort
        self._journal = journal
        self._lock = supervisor.lock
        self._active = True
        self._consumed = self._busy = False

    @contextmanager
    def _bind(self, host, supervisor, site, pin, operation, token, release, commit, boundary):
        lease = LeaseSQL(operation, token, release, commit)
        require(self._binding == (host, supervisor, site, pin, operation, lease._digest,
                                  release, commit, boundary))
        with self._lock:
            require(not self._consumed)
            self._check()
            self._consumed = self._busy = True
        try:
            yield
        finally:
            with self._lock:
                self._busy = False

    def _check(self):
        require(self._active)
        try:
            self._guard()
        except BaseException:
            self._active = False
            self._journal.record("CONTROLLED_RECOVERY", unresolved=True)
            raise

    def abort(self, *, check_time=None):
        with self._lock:
            require(self._active and not self._busy)
            self._active = False
        try:
            self._abort(check_time)
        except BaseException:
            self._journal.record('CONTROLLED_RECOVERY', unresolved=True)
            raise
