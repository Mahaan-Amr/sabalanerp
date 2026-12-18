"""Keep the original maintenance owner through private copy and native handoff."""
from contextlib import ExitStack, contextmanager
import ctypes
from pathlib import Path
import os
import signal
import stat
import subprocess
import time
from time import monotonic

import native_host_install as install
import native_postgres as pg
import native_private_start

from docker_engine_controller import require
import native_bootstrap
import native_handoff
from native_handoff import digest
import native_owner_bridge


def prepare(*, images, serving_release, serving_commit, directory, indexes, image,
            backup_host, maximum_bytes):
    """Before drain, then bind immediately at capture and validate once after drain."""
    import native_bootstrap_capacity

    directory, indexes, image = map(Path, (directory, indexes, image))
    require(all(p.is_absolute() and '..' not in p.parts for p in (directory, indexes, image))
            and type(maximum_bytes) is int and maximum_bytes > 0 and type(backup_host) is str)
    capacity = native_bootstrap_capacity.preflight(
        images=images, serving_release=serving_release, serving_commit=serving_commit,
        backup_host=backup_host, maximum_bytes=maximum_bytes)
    if install.MASK.is_symlink():
        install.reuse_review(directory)
    return _Plan(capacity, indexes, directory, image, backup_host, maximum_bytes)


class _Plan:
    def __init__(self, capacity, indexes, directory, image, backup_host, maximum_bytes):
        self._capacity = capacity
        self._indexes = indexes
        self._inputs = directory, image, backup_host, maximum_bytes
        self._bound = None

    def bind(self, bridge):
        require(type(bridge) is native_owner_bridge._Bridge and not bridge._used and self._bound is None)
        self._bound = False
        self._capacity.bind(bridge)
        self._identity = bridge.host, bridge._operation, bridge._release, bridge._commit, bridge._session
        self._bound = bridge

    @contextmanager
    def _prepared(self, bridge):
        require(type(bridge) is native_owner_bridge._Bridge and self._bound is bridge)
        self._bound = False
        require(self._identity == (bridge.host, bridge._operation, bridge._release, bridge._commit, bridge._session))
        directory, image, backup_host, maximum_bytes = self._inputs
        with ExitStack() as resources:
            operator = _Operator(bridge, self._capacity, directory, self._indexes, resources)
            yield operator, dict(directory=directory, image=image, backup_host=backup_host,
                                 maximum_bytes=maximum_bytes)

    def validate_private(self, bridge, token):
        with self._prepared(bridge) as (operator, options):
            native_bootstrap.validate_private(bridge, token, operator, **options)

    @contextmanager
    def hold_destination(self, bridge, token):
        """Keep both holders through the decision. Abort only after a proven private stop."""
        with self._prepared(bridge) as (operator, options), native_bootstrap.prepared_source(
                bridge, token, operator, **options) as prepared:
            host, source, site, binding, proof, private, check = prepared
            with native_handoff.retained_destination(host, source, site, *binding, closure=proof) as pair:
                verify, target, manifest, checkpoint, switch, take_ownership = pair
                with native_bootstrap._validation_timer() as (deadline, check_time):
                    require(operator.validate(verify, deadline, private) is True)
                    check_time()
                    # validate() just compared both inventories under both
                    # supervisors. switch() verifies again before any change.
                    require(operator.manifest == manifest and proof._receipts[1] == checkpoint)
                    check_time()
                def transfer(addresses):
                    import native_ingress_install
                    stopped, clean_stop, retire, restore, maintenance_proof, destination_proof = take_ownership()
                    captured, maintenance, expected, acknowledged = native_ingress_install.take_ports(
                        target, proof._journal, stopped, bridge.containers, addresses,
                        checkpoint=checkpoint, maintenance_proof=maintenance_proof, destination_proof=destination_proof)
                    control = stopped()
                    def observed():
                        require(clean_stop() == control)
                        return maintenance()

                    with target.lock:
                        target.check()
                        target.fence = observed, expected
                        target.check()
                        # The protected control client now needs the runtime
                        # lock. The old cluster is isolated and both origins
                        # are closed by the independent host service.
                        site.source_fence.file.close()
                    return proof._journal, clean_stop, control, captured, retire, restore, acknowledged

                yield verify, target, lambda serving: switch(private, serving=serving), transfer
                if source.transferred:
                    require(target.transferred)
                else:
                    verify()
            if source.transferred:
                if not proof._journal.complete:
                    proof._journal.handback()
                require(proof._journal.complete)
                return
            with native_bootstrap._validation_timer() as (_, check_time):
                check()
                operator.post_overlap(private, proof, check_time)
                require(site.aborted_before_cutover(source.owner, *binding[-2:]) is True)
                proof.abort(check_time=check_time)
                check()
                check_time()



@contextmanager
def _unit_reference():
    """Keep systemd's exit evidence resident until the last reset check."""
    systemd = ctypes.CDLL('libsystemd.so.0')
    ptr, string = ctypes.c_void_p, ctypes.c_char_p
    systemd.sd_bus_open_system.argtypes = [ctypes.POINTER(ptr)]
    systemd.sd_bus_call_method.argtypes = [ptr, string, string, string, string, ptr, ptr, string]
    systemd.sd_bus_close_unref.argtypes = [ptr]
    systemd.sd_bus_close_unref.restype = ptr
    bus = ptr()
    try:
        require(systemd.sd_bus_open_system(ctypes.byref(bus)) >= 0)
        require(systemd.sd_bus_call_method(
            bus, b'org.freedesktop.systemd1', b'/org/freedesktop/systemd1',
            b'org.freedesktop.systemd1.Manager', b'RefUnit', None, None,
            b's', pg.UNIT.encode('ascii')) >= 0)
        yield
    finally:
        # RefUnit is scoped to the calling bus peer.
        systemd.sd_bus_close_unref(bus)


class _Operator:
    def __init__(self, bridge, capacity, directory, indexes, resources):
        self.resources = resources
        self.bridge, self.capacity = bridge, capacity
        self.directory, self.indexes = directory, indexes
        self.receipts = []

    def evidence(self, bridge, supervisor, gate):
        import native_host_chain

        require(bridge is self.bridge)
        if not self.receipts:
            require(gate == 'both-storage-hosts')
            value = self.capacity.evidence(bridge, supervisor, gate)
            self.supervisor, self.owner = supervisor, supervisor.owner
            self.monitor = supervisor.fence
        else:
            require(len(self.receipts) == 1 and gate == 'signed-host-package-chain'
                    and supervisor is self.supervisor)
            value = native_host_chain.verify(self.directory, self.indexes)
        self.receipts.append(digest(value))
        return value

    def validate(self, verify, deadline, private):
        require(type(private) is native_private_start.PrivateStart and monotonic() < deadline)
        self.private = private
        self.account, self.server = private._account, private._server
        self.manifest = digest(private._manifest)
        self.mask = install._mask_identity()
        self.stopped = False
        self._running()
        # The overlap monitor checks the only permitted peer (its advisory holder),
        # read-only defaults, isolated socket, pinned identity and both inventories.
        verify()
        self._running()
        return monotonic() < deadline

    def _running(self):
        install._masked(self.mask)
        pg.verify_units()
        require(self.private._manifest == self.manifest
                and self.private._pin == dict(self.bridge.pin, peerRole=self.bridge.pin['operator'])
                and pg.process(*self.account) == self.server)
        state = _unit()
        require(state['UnitFileState'] == 'disabled' and state['MainPID'] == str(self.server[0])
                and state['ActiveState'] == 'active' and state['SubState'] == 'running')

    def post_overlap(self, private, proof, check_time):
        require(private is self.private and proof._consumed and not proof._busy and not self.stopped)
        self.journal = proof._journal
        self.rows = install._guard(self.bridge.host, self.journal, self.supervisor)
        if self.rows[-1]['phase'] == 'DESTINATION_DISABLE_VERIFIED':
            require([r['phase'] for r in self.rows[-4:]] == [
                'DESTINATION_ENABLE_STARTED', 'DESTINATION_ENABLE_VERIFIED',
                'DESTINATION_DISABLE_STARTED', 'DESTINATION_DISABLE_VERIFIED'])
            require(all(r['sha256'] == self.manifest for r in self.rows[-4:]))
            self.close_rows = self.rows[:-4]
        else:
            self.close_rows = self.rows
        require([row['sha256'] for row in self.rows[1:3]] == self.receipts
                and self.close_rows[-2]['phase'] == 'SOURCE_CLOSE_STARTED'
                and self.close_rows[-1]['phase'] == 'SOURCE_CLOSE_VERIFIED'
                and self.close_rows[-2]['sha256'] == digest(self.close_rows[-1]['sha256']))
        proof._check()
        self._running()
        self.resources.enter_context(_unit_reference())
        # A pidfd cannot be redirected by a PID reuse or a replacement unit.
        fd = os.pidfd_open(self.server[0])
        try:
            self._running()
            with self.supervisor.lock:
                proof._check()
                self._source()
                _quiet(private._pin)
                self._running()
                check_time()
                signal.pidfd_send_signal(fd, signal.SIGINT)
        finally:
            os.close(fd)
        while _unit()['ActiveState'] in ('active', 'deactivating'):
            check_time()
            time.sleep(0.1)
        self._inactive()
        self.stopped = True

    def _source(self):
        require(self.supervisor.fence is self.monitor and self.supervisor.owner == self.owner)
        install._masked(self.mask)
        # _guard renews the original owner and samples the continuous SourceFence,
        # including Docker-only maintenance responses and worker exclusion.
        rows = install._guard(self.bridge.host, self.journal, self.supervisor)
        require(rows[:len(self.rows)] == self.rows)
        tail = rows[len(self.rows):]
        require([row['phase'] for row in tail] == ['SOURCE_RESET_STARTED', 'SOURCE_RESET_VERIFIED'][:len(tail)]
                and all(row['operation'] == self.owner[2] and row['sha256'] == self.close_rows[-1]['sha256']
                        for row in tail))
        if not self.stopped:
            require(not tail)

    def _inactive(self):
        pg.verify_units()
        native_private_start._inactive()
        require(_unit() == dict(UnitFileState='disabled', MainPID='0', ActiveState='inactive',
                                SubState='dead', Result='success', ExecMainPID=str(self.server[0]),
                                ExecMainCode='1', ExecMainStatus='0'))
        require(not os.path.lexists(pg.DATA / 'postmaster.pid'))
        control = pg.DATA / 'global/pg_control'
        uid = self.account[0]
        gid = pg.DATA.lstat().st_gid
        pg.owned(pg.DATA, stat.S_ISDIR, 0o700, uid, gid)
        pg.owned(control.parent, stat.S_ISDIR, 0o700, uid, gid)
        pg.owned(control, stat.S_ISREG, 0o600, uid, gid)
        # Additional PG15 little-endian control-file check for DB_SHUTDOWNED.
        with control.open('rb') as stream:
            data = stream.read(8193)
        require(len(data) == 8192 and int.from_bytes(data[:8], 'little') == int(self.private._pin['systemIdentifier'])
                and int.from_bytes(data[8:12], 'little') == 1300 and int.from_bytes(data[16:20], 'little') == 1)

    def aborted_before_cutover(self, owner, release, commit):
        require(self.stopped and (owner, release, commit) == (self.owner, self.bridge._release, self.bridge._commit))
        self._source()
        self._inactive()
        return True


def _quiet(pin):
    # No read-only client override. Check the actual server default after the
    # overlap advisory client exits, with no remaining client or WAL sender.
    sql = f"""SELECT current_setting('default_transaction_read_only') = 'on'
        AND current_setting('transaction_read_only') = 'on'
        AND current_setting('listen_addresses') = ''
        AND current_setting('unix_socket_directories') = '{pg.SOCKET}'
        AND inet_server_addr() IS NULL AND NOT pg_is_in_recovery()
        AND current_user = '{pin["operator"]}' AND current_database() = '{pin["database"]}'
        AND (pg_control_system()).system_identifier::text = '{pin["systemIdentifier"]}'
        AND (SELECT oid FROM pg_database WHERE datname=current_database()) = {pin["databaseOid"]}
        AND NOT EXISTS (SELECT FROM pg_prepared_xacts)
        AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE pid <> pg_backend_pid()
                        AND backend_type IN ('client backend','logical replication worker',
                                             'parallel worker','walsender'));"""
    env = dict(pg.ENV, PGOPTIONS='-c statement_timeout=4000 -c search_path=pg_catalog')
    result = subprocess.run([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET,
                             '-p', '5432', '-U', pin['operator'], '-d',
                             f"dbname={pin['database']} require_auth=scram-sha-256 passfile={pg.BASE}/pgpass"],
                            input=sql.encode('ascii'), stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, env=env, timeout=8)
    require(result.returncode == 0 and result.stdout == b't\n')


def _unit():
    fields = 'UnitFileState,MainPID,ActiveState,SubState,Result,ExecMainPID,ExecMainCode,ExecMainStatus'
    output = subprocess.check_output(['/usr/bin/systemctl', 'show', pg.UNIT, '--all',
                                      '--property=' + fields], timeout=3, text=True, env=pg.ENV)
    return dict(line.split('=', 1) for line in output.splitlines())
