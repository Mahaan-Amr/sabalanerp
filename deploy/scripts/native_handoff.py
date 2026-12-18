"""Private physical-copy validation for the owner of a fenced maintenance operation."""
from contextlib import contextmanager, nullcontext
from types import SimpleNamespace
import re
import subprocess

from docker_engine_controller import Supervisor, identity, require
from native_advisory import NativeAdvisory
from native_lease import NativeLease
import native_postgres as pg


# Execute on a fresh direct operator connection without a client override.
# The sole permitted peer is the pinned advisory holder. A persistent external
# ingress/worker fence is still mandatory between these observations.
QUIET_BASE = """
    SELECT current_setting('default_transaction_read_only') = 'on'
       AND current_setting('transaction_read_only') = 'on'
       AND NOT EXISTS (SELECT FROM pg_prepared_xacts)
"""

PEERS = """
           SELECT * FROM pg_stat_activity
            WHERE pid NOT IN (pg_backend_pid(), {holder})
              AND backend_type IN ('client backend', 'logical replication worker',
                                   'parallel worker')
"""

QUIET = QUIET_BASE + ' AND NOT EXISTS (' + PEERS + ')'


def digest(value):
    require(type(value) is str and re.fullmatch('[a-f0-9]{64}', value))
    return value


@contextmanager
def overlap(host, source, site, pin, operation, token, release, commit, *, closure=None):
    """Borrow a running source supervisor. Never transfer authority or reopen traffic.

    The protected site owns durable fencing, private copy lifecycle and verification.
    Its long operations must poll the supplied check and retain artifacts on loss.
    """
    with retained_destination(host, source, site, pin, operation, token, release, commit, closure=closure) as pair:
        yield pair[0]


@contextmanager
def retained_destination(host, source, site, pin, operation, token, release, commit, *, closure):
    """The target lease and advisory process must outlive the final comparison."""
    pin = pin.copy()
    pg.check_identity(pin, pin)
    require(pin['auth'] == 'scram' and pin['database'] != 'postgres')
    require(isinstance(source, Supervisor) and source.thread.is_alive())
    original = identity(source.owner, 3)
    lock, session, name = original
    require(name == operation and lock == host.check()
            and identity(session, 4)[2:] == ('postgres', pin['systemIdentifier']))
    destination = NativeAdvisory(host, operation)
    lease = NativeLease(destination, operation, token, release, commit)
    source.check()
    boundary = digest(site.fenced(original, release, commit))

    from native_source import DockerSource
    binding = nullcontext()
    if isinstance(source.renew, DockerSource) or closure is not None:
        from native_source_close import _Closure
        require(type(closure) is _Closure)
        binding = closure._bind(host, source, site, pin, operation, token, release, commit, boundary)

    def guard():
        with source.lock:
            if closure is not None:
                closure._check()
            else:
                # The closure guard already calls source.check() through
                # native_host_install._history with this same lock held.
                source.check()
            require(source.owner == original and host.check() == lock)
            require(type(session[0]) is int and session[0] > 0)
            require(site.source_quiet(original, QUIET.format(holder=session[0])) is True)
        if closure is None:
            require(site.fenced(original, release, commit) == boundary)
        return original

    with binding, Supervisor(guard) as monitor:
        check = monitor.check
        with source.lock:
            inventory = digest(site.source_inventory(original, pin.copy()))
        check()
        checkpoint = digest(site.remote_checkpoint(original, release, commit, inventory, check))
        check()
        if closure is not None:
            require((inventory, checkpoint) == closure._receipts)
        manifest = digest(site.capture(original, checkpoint, check))
        check()
        require(site.verify_backup(original, checkpoint, manifest, check) == manifest)
        check()
        require(site.start_private(original, manifest, check) == manifest)
        check()
        with destination:
            current, holder, observed = destination.binding(operation)
            require(current == lock and observed == dict(pin, peerRole=pin['operator']) and holder != session)

            from native_source_close import _checkpoint_condition, _condition, _change_sql
            copied = SimpleNamespace(_holder=lease._sql.holder(pin, holder), _lease=lease._sql,
                                     _pin=pin, _owner=(lock, holder, operation))
            closed = True

            def query(sql):
                command = [pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET,
                           '-p', '5432', '-U', pin['operator'], '-d',
                           f"dbname={pin['database']} require_auth=scram-sha-256 passfile={pg.BASE}/pgpass"]
                env = dict(pg.ENV, PGOPTIONS='-c statement_timeout=4000 -c search_path=pg_catalog')
                probe = subprocess.run(command, input=sql.encode('ascii'), stdout=subprocess.PIPE,
                                       stderr=subprocess.DEVNULL, env=env, timeout=8)
                require(probe.returncode == 0)
                return probe.stdout

            def renew_private():
                with monitor.lock:
                    require(not monitor.stop.is_set())
                mode = 'on' if closed else 'off'
                sql = f"""SELECT current_setting('transaction_read_only') = '{mode}'
                          AND ({_condition(copied, checkpoint, closed)});"""
                require(query(sql) == b't\n')
                require(destination.check() == holder)
                monitor.check()
                return lease()

            with Supervisor(renew_private) as target:
                def compare():
                    # Each target renewal includes monitor.check() before the
                    # lease write. Keep one live observation on each side.
                    require(target.renew is renew_private)
                    target.check()
                    with target.lock:
                        expected = inventory if closed else closure._before
                        require(site.destination_inventory(holder, manifest) == expected)
                    with source.lock:
                        require(site.source_inventory(original, pin.copy()) == inventory)
                    target.check()

                def verify():
                    try:
                        compare()
                    except BaseException:
                        target.stop.set()
                        raise

                verify()

                def switch(private, *, serving):
                    # Only while the original Docker ingress and worker fence is
                    # held. Both advisory sessions remain live for the inverse.
                    import time
                    from native_private_start import PrivateStart, replace_defaults
                    nonlocal closed
                    require(type(private) is PrivateStart and private._manifest == manifest
                            and closure is not None and closed is serving
                            and private.destination_inventory == site.destination_inventory)
                    verify()
                    if serving:
                        import native_postgres_transport as transport
                        from native_source import _docker
                        with target.lock:
                            identity_pin = pg.verify()
                        pg.check_identity(pin, identity_pin)
                        repository = host.path.parent.parent
                        graph = transport.render_graph(repository / 'deploy/.env.prod', identity_pin, repository)
                        transport.verify_original_roles(identity_pin, graph, operation)
                        transport.verify_backing(transport.fleet_names(), _docker)
                        with target.lock:
                            target.check()
                            transport.verify_runtime_login(identity_pin, graph)
                            target.check()
                        verify()
                    phase = 'DESTINATION_ENABLE' if serving else 'DESTINATION_DISABLE'
                    closure._record(phase + '_STARTED', sha256=manifest)
                    with target.lock:
                        target.check()
                        if not serving:
                            require(query(_change_sql(copied, checkpoint, False)) == b't\n')
                            closed = True
                        replace_defaults(private, serving=serving)
                        require(query('SELECT pg_reload_conf();') == b't\n')
                        until = time.monotonic() + 5
                        vacuum = 'on' if serving else 'off'
                        while query(f"SELECT current_setting('autovacuum') = '{vacuum}';") != b't\n':
                            require(time.monotonic() < until)
                            time.sleep(.1)
                        target.check()
                        if serving:
                            require(query(_change_sql(copied, checkpoint, True)) == b't\n')
                            closed = False
                        target.check()
                    verify()
                    closure._record(phase + '_VERIFIED', sha256=manifest)

                def destination_proof():
                    # Parent loss invalidates normal renewal. Recheck the
                    # original backend, lock, live lease and checkpoint by
                    # SELECT only. Never reactivate the advisory client.
                    require(not closed and target.renew is lease
                            and destination._child.poll() is None
                            and pg.process(*destination._account) == destination._server)
                    require(query('SELECT ' + _condition(copied, checkpoint, False) + ';') == b't\n')
                    return copied._owner

                def take_ownership():
                    from native_source_fence import isolate_database
                    require(not closed and closure._active and closure._busy)
                    verify()
                    closure._record('SOURCE_ISOLATE_INTENT', sha256=manifest)
                    # Follow the same lock order as renew_private -> guard -> source.
                    with target.lock, monitor.lock, source.lock:
                        target.check()
                        closure._check()
                        require(source.owner == original and target.owner == (lock, holder, operation))
                        require(not source.stop.is_set() and not monitor.stop.is_set())
                        # No public admission here. Keep the same target thread,
                        # lease, parent and advisory session through the stop.
                        stopped, clean_stop, retire, restore, maintenance_proof = isolate_database(site.source_fence, target, lease, monitor, closure)
                    target.check()
                    closure._journal.record('SOURCE_ISOLATED', sha256=manifest, control=stopped())
                    return stopped, clean_stop, retire, restore, maintenance_proof, destination_proof

                yield verify, target, manifest, checkpoint, switch, take_ownership
                if source.transferred:
                    require(monitor.transferred and target.transferred and
                            (closure._journal.complete or callable(getattr(closure._journal, 'handback', None))))
                else:
                    require(closed)
                    verify()
        if not source.transferred:
            check()
