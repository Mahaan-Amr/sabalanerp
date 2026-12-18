"""Private Engine checkpoint gates. No lease acquisition, restore or release authority."""
import hashlib
from pathlib import Path
import re
import time

from docker_engine_controller import Blocked, require
import native_checkpoint as archive
from native_engine_drain import NativeEngineDrain
from native_engine_packages import NEW, OLD, _install_phases, _validate
from native_lease import NativeLease
import native_postgres as pg


GATES = ('fresh-encrypted-checkpoint', 'local-decrypt-and-readiness',
         'independent-full-readback-manifest-archive-sidecars',
         'checkpoint-still-valid-and-no-later-writes')


class NativeEngineCheckpoint:
    """Borrow the native supervisor. Only the protected owner may supply the producer.

    capture must synchronously advance the original drained operation through
    the protected checkpoint and retention workflow and reap every child. Never
    invoke deploy.sh --native-checkpoint here: it acquires a new owner and reopens.
    continuity must attest uninterrupted exclusion of business writes (including
    files) since drain. A quiet sample or matching data hashes cannot establish it.
    """
    def __init__(self, drain, *, backup_host, capture, continuity):
        require(type(drain) is NativeEngineDrain and callable(capture) and callable(continuity)
                and re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9.-]*', backup_host))
        self.drain = drain
        self.fleet = drain.original
        self.lease = drain.masks.supervisor.renew
        require(type(self.lease) is NativeLease)
        self.backup = backup_host
        self.capture = capture
        self.continuity = continuity
        self.prefix = []
        self.step = 0

    def _watch(self, *, full=False):
        try:
            require(self.step is not None)
            self._check(full)
        except BaseException:
            self.step = None
            raise

    def _guard(self):
        self._watch(full=True)

    def _check(self, full):
        m, f = self.drain.masks, self.fleet
        require(time.monotonic() < self.deadline and m.supervisor.renew is self.lease
                and m.supervisor.owner == (*f.binding[:2], f.operation)
                and m.host.history(m.journal, m.supervisor) == self.rows)

        self.drain.watch.check()
        if not full:
            return
        if self.reverse:
            require(self.drain.service.stopped == (OLD, self.rows[-1]["sha256"], len(self.rows)-1))
            m.host.cold(f.operation)
        else:
            require(self.drain.service._fleet(OLD) == self.drain.stopped)

    def _query(self, before=False):
        f, lease = self.fleet, self.lease._sql
        _, session, pin = f.binding
        require((f.operation, f.release, f.commit) == (lease._operation, lease._release, lease._commit)
                and pin['auth'] == 'scram')
        holder = lease.holder(pin, session)
        if before:
            select = "json_build_object('start', floor(extract(epoch from clock_timestamp()) * 1000)::bigint)"
            condition = """phase = 'MAINTENANCE_REQUESTED' AND "checkpointJson" IS NULL"""
        else:
            select = """json_build_object('row', "checkpointJson"::text)"""
            condition = f"""phase = 'REMOTE_CHECKPOINT_VERIFIED'
                AND ("checkpointJson"->'manifest'->>'createdAt')::timestamptz
                    BETWEEN greatest("startedAt" AT TIME ZONE 'UTC', to_timestamp({self.start}/1000.0))
                        AND ("checkpointJson"->>'createdAt')::timestamptz
                AND ("checkpointJson"->>'createdAt')::timestamptz <= clock_timestamp()"""
        sql = f"""
            SELECT {select} FROM public.deployment_operations
             WHERE id = '{lease._operation}' AND "activeKey" = 'production' AND "completedAt" IS NULL
               AND "releaseId" = '{lease._release}' AND "targetCommit" = '{lease._commit}'
               AND sha256(convert_to("leaseToken", 'UTF8')) = decode('{lease._digest}', 'hex')
               AND "leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') + interval '20 seconds'
               AND ({holder}) AND {condition}
        """
        return pg.bounded_query([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET,
                                 '-p', '5432', '-U', pin['operator'], '-d',
                                 f"dbname={pin['database']} require_auth=scram-sha-256 passfile={pg.BASE}/pgpass",
                                 '-c', sql])

    def _fresh(self):
        f = self.fleet
        self.start = self._query(before=True)['start']
        require(type(self.start) is int and self.start > 0)
        self._guard()
        require(self.capture(operation=f.operation, guard=self._watch) is True)
        require(archive._mount(self.backup, archive._REMOTE) == self.mount)
        self.drain.assert_closed()
        self.row = self._query()['row']
        metadata = archive._parse(self.row.encode())
        archive._validate(metadata)
        pin = f.binding[2]
        require(metadata['sourceDatabase'] == dict(name=pin['database'], oid=pin['databaseOid'],
                                                   systemIdentifier=pin['systemIdentifier'])
                and metadata['id'] == f.operation and metadata['releaseId'] == f.release
                and metadata['targetCommit'] == f.commit
                and metadata['rollbackReleaseSet'] == {role: image for role, (_, image)
                                                       in f.containers.items() if role != 'inquiry'})

    def _readback(self):
        f = self.fleet
        paths = archive._paths(f.operation, f.release)
        remote = paths[1]
        targets = (archive._REMOTE, remote, Path(str(remote)+".json"))

        def check():
            self._guard()
            for target in targets:
                require(archive._mount(self.backup, target) == self.mount)

        check()
        archive._verify(*paths, check, current=archive._parse(self.row.encode()))
        require(archive._paths(f.operation, f.release) == paths)
        check()

    def evidence(self, operation, gate):
        try:
            running = object()
            index, self.step = self.step, running
            self.deadline = time.monotonic() + 3600
            require(operation == self.fleet.operation and gate == GATES[index])
            self.reverse = index == 3
            version = OLD if self.reverse else NEW
            phases = _install_phases(version)
            m = self.drain.masks
            require(m.version == version and self.drain.step == (5 if self.reverse else 3))
            self.rows = m.host.history(m.journal, m.supervisor)
            _validate(self.rows, phases[:phases.index(gate)], operation)
            require(self.rows[:len(self.prefix)] == self.prefix
                    and (not index or self.rows[len(self.prefix)]["sha256"] == self.digest))
            self.drain.assert_closed()
            self._guard()
            witness = self.continuity(operation=operation, guard=self._guard)
            if index == 0:
                require(re.fullmatch('[a-f0-9]{64}', witness))
                self.witness = witness
                self.mount = archive._mount(self.backup, archive._REMOTE)
                self._fresh()
            else:
                require(witness == self.witness and self._query()["row"] == self.row)
                if index == 1:
                    metadata = archive._parse(self.row.encode())
                    archive._validate(metadata)
                    local, _, coordination = archive._paths(operation, self.fleet.release)
                    require(archive._snapshot(coordination).st_size <= 64 * 1024**2
                            and archive._canonical(archive._parse(coordination.read_bytes())["canonicalMetadata"])
                            == archive._canonical(metadata))
                    with local.open("rb") as stream:
                        archive._header(stream.read(65536 + 32))
                else:
                    self._readback()
            require(self._query()['row'] == self.row
                    and self.continuity(operation=operation, guard=self._guard) == self.witness)
            self.drain.assert_closed()
            self._guard()
            digest = hashlib.sha256(archive._canonical([self.rows, gate, self.row, self.witness])).hexdigest()
            self.prefix, self.digest = self.rows, digest
            require(self.step is running and time.monotonic() < self.deadline)
            self.step = index + 1
            return digest
        except Exception:
            self.step = None
            raise Blocked('Native Engine checkpoint unproven') from None
