"""Private native Engine gates. The caller retains the original owner throughout."""
import hashlib
import json
import re

from docker_engine_controller import Blocked, require
from native_source_fence import owner
import native_engine_fleet as fleet
import native_source_fence as fence
from native_engine_packages import NEW, OLD, _install_phases, _validate
from native_engine_service import NativeEngineService
import native_postgres as pg
import native_lease
from native_engine_watch import BusinessWatch


def _digest(value):
    return hashlib.sha256(owner.encode(value)).hexdigest()


def verify_terminal(digest, terminal, control):
    require(terminal['phase'] == 'QUIESCENT' and terminal['activeClaimSha256'] == digest
            and terminal['lock'] == dict(device=str(control[0]), inode=str(control[1]))
            and terminal['databaseQuiet'] is terminal['nativeReaped'] is True
            and terminal['stoppedBySignal'] is True
            and type(terminal['nativeStatus']) is int and terminal['nativeStatus'] == 0)
    active = terminal.copy()
    for field in ('activeClaimSha256', 'databaseQuiet', 'nativeReaped', 'nativeStatus', 'stoppedBySignal'):
        del active[field]
    active['phase'] = 'ACTIVE'
    require(_digest(active) == digest)


GATES = ('inhibit-workers-and-auto-restarts', 'drain-writers', 'assert-native-closed')


class NativeEngineDrain:
    def __init__(self, masks, original):
        require(type(original) is fleet.NativeEngineFleet and original.index == len(fleet.GATES)
                and original.operation == masks.journal.operation)
        self.masks, self.original = masks, original
        self.service = NativeEngineService(masks, original.engine_id, original.containers, self.assert_closed)
        self.lock = self.watch = None
        self.prefix = []
        self.failed = False
        self.step = 0

    def close(self):
        self.failed = True
        try:
            if self.watch is not None:
                self.watch.close()
        finally:
            if self.lock is not None:
                self.lock.close()

    def _history(self):
        m, f = self.masks, self.original
        require(f.index == len(fleet.GATES) and f.operation == m.journal.operation)
        rows = m.host.history(m.journal, m.supervisor)
        require(m.supervisor.owner == (*f.binding[:2], f.operation)
                and rows[:len(self.prefix)] == self.prefix
                and (not self.prefix or rows[len(self.prefix)]['sha256'] == self.digest))
        return rows

    def _inhibit(self, rows):
        f = self.original
        require(f.index == len(fleet.GATES) and fleet._armed(f)[0] == f.pin and pg.verify() == f.postgres
                and fleet._database(f.binding, f.operation, f.release, f.commit, f.pin['release']) == f.report)
        engine, pins, snapshot, services = fleet._inventory(f.pin, f.commit)
        require((engine, pins, snapshot) == (f.engine_id, f.containers, f.snapshot)
                and services.keys() == {'backend', 'frontend', 'nginx'})
        retained = {pins[role] for role in fleet.RETAINED}
        ids = sorted(cid for cid, _ in retained)
        inspected = json.loads(fence._docker('inspect', '--type=container', *ids))
        require(len(inspected) == len(ids) and {(r['Id'], r['Image']) for r in inspected} == retained)
        manual = {r['Id']: fence.manual_stop(r) for r in inspected}
        for role, row in services.items():
            allowed = (None, '', 'SIGTERM', 'SIGQUIT') if role == 'nginx' else (None, '', 'SIGTERM')
            require(row['Config'].get('StopSignal') in allowed)
        # The sole backend owns the workers. Explicit graceful stops persist
        # Docker's manual-stop bit without changing the pinned restart policy.
        for role in ('backend', 'frontend', 'nginx'):
            require(self._history() == rows)
            fence.stop_exact(pins[role][0], 110)
            if role == 'backend':
                self.lock = fence.runtime_lock()
                self.control = fence._control(self.lock)
        self.stopped = self.service._fleet(OLD)
        for role, (pin, count, start, finish, proof) in self.stopped.items():
            require([count, start] == snapshot[0][role][:2]
                    and (role in services or (finish == snapshot[0][role][2] and manual[pin[0]] == proof)))

    def _quiet(self):
        f = self.original
        require(fence._control(self.lock) == self.control and pg.verify() == f.postgres)
        owner.assert_no_online_fleet(fence.DIRECTORY)
        terminal, raw = owner.assert_closed(fence.DIRECTORY)
        require(terminal and owner.encode(terminal) == raw)
        verify_terminal(f.pin['activeSha256'], terminal, self.control)
        fleet.recovery.verify_old_namespace(fence.DIRECTORY)
        _, session, pin = f.binding
        holder = native_lease.holder_sql(f.operation, pin, session)
        # Additional veto only. Statistics can lag or be reset. Include the
        # reset epoch, restart and individual relation identities and counts.
        # The lease and checkpoint legitimately update deployment_operations.
        sql = f"""
            SELECT json_build_object('quiet', (
                {holder}
                AND NOT EXISTS (SELECT FROM pg_stat_activity
                                WHERE datname=current_database() AND pid<>pg_backend_pid())
                AND EXISTS (SELECT FROM pg_stat_user_tables WHERE relid='public.recovery_operations'::regclass)
                AND NOT EXISTS (SELECT FROM pg_prepared_xacts)
                AND NOT EXISTS (SELECT FROM public.recovery_operations
                                WHERE status IN ('CREATING','VALIDATING','RESTORING'))
                AND NOT EXISTS (SELECT FROM public._prisma_migrations
                                WHERE finished_at IS NULL AND rolled_back_at IS NULL)
                AND (SELECT count(*) FROM pg_stat_activity)
                    < current_setting('max_connections')::int * 0.85
            ), 'changes', CASE WHEN current_setting('track_counts') = 'on' THEN
                encode(sha256(convert_to(json_build_array(
                    pg_postmaster_start_time(),
                    (SELECT stats_reset FROM pg_stat_database WHERE datname=current_database()),
                    (SELECT json_agg(json_build_array(relid, schemaname, relname, n_tup_ins,
                                                      n_tup_upd, n_tup_del) ORDER BY relid)
                     FROM pg_stat_user_tables
                     WHERE relid <> 'public.deployment_operations'::regclass
                     HAVING count(*) > 0),
                    (SELECT json_agg(json_build_array(schemaname, sequencename, last_value)
                                     ORDER BY schemaname, sequencename) FROM pg_sequences)
                )::text, 'UTF8')), 'hex') END)
        """
        # Renewal connects to the same database. Serialize only the activity
        # sample, keeping the writer predicate strict and hashing outside the lock.
        with self.masks.supervisor.lock:
            result = pg.bounded_query([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET,
                                       '-p', '5432', '-U', pin['operator'], '-d',
                                       f"dbname=sabalanerp require_auth=scram-sha-256 passfile={pg.BASE}/pgpass",
                                       '-c', sql])
        require(result['quiet'] is True and re.fullmatch('[a-f0-9]{64}', result['changes'])
                and fence._control(self.lock) == self.control)
        return _digest([terminal, f.postgres, f.binding, result, self.watch.check()])

    def assert_closed(self):
        """For the service adapter, including when Docker is unavailable."""
        try:
            require(not self.failed)
            self.failed = True
            rows = self._history()
            require(self.step in (3, 5) and self._quiet() == self.closure
                    and self._history() == rows)
            self.failed = False
        except Exception:
            raise Blocked('Native closure lost') from None

    def evidence(self, operation, gate):
        try:
            require(not self.failed)
            self.failed = True
            require(operation == self.original.operation)
            rows = self._history()
            reverse = self.step >= 3
            phases = _install_phases(OLD if reverse else NEW)
            require(gate == (GATES + GATES[1:])[self.step] and phases[len(rows)] == gate
                    and self.masks.version == (OLD if reverse else NEW)
                    and (not self.prefix) == (gate == GATES[0]))
            _validate(rows, phases[:len(rows)], operation)
            if gate == GATES[0]:
                self._inhibit(rows)
                self.watch = BusinessWatch(fence._docker, lambda: require(self._history() == rows))
                self.closure = self._quiet()
            else:
                if reverse:
                    require(self.service.original == self.stopped and self.service.stopped is None)
                require(self.service._fleet(NEW if reverse else OLD) == self.stopped
                        and self._quiet() == self.closure)
            require(self._history() == rows)
            self.digest = _digest([operation, gate, self.original.engine_id, self.stopped,
                                   self.control, self.closure, rows])
            self.prefix = rows
            self.step += 1
            self.failed = False
            return self.digest
        except Exception:
            raise Blocked('Engine drain unproven') from None
