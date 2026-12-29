"""Original native lock and one-shot lease acquisition, before traffic drain."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import subprocess
import time

from erp_native_release import RELEASE, STATE, observer, release_lock
from native_advisory import InheritedHost
from erp_release_operator import ENV_FILE, ROOT, require
from erp_sms_acquired_readback import _acquired_readback
from erp_sms_checkpoint_control import _drained_command
from erp_sms_checkpoint_owner import _render_checkpoint
from erp_sms_lease import _private
from erp_sms_prepare import _prepare_sms_release
from erp_sms_saved_plan import _sms_saved_plan
import native_postgres as pg
import native_postgres_transport as transport
from native_source import _docker


def _unblocked(identity):
    """The native path requires a clean predecessor. Do not retry delivery or replace a lease."""
    require(pg.verify() == identity)
    sql = """BEGIN READ ONLY; SET LOCAL search_path=pg_catalog; SET LOCAL statement_timeout='5s';
        SELECT json_build_object('pending',count(*) FILTER(WHERE phase IN ('RECOVERY_REQUIRED','COMPLETED_WITH_NOTIFICATION_FAILURE')),
            'active',count(*) FILTER(WHERE "activeKey" IS NOT NULL),
            'waiting',count(*) FILTER(WHERE "errorCode"='DEPLOYMENT_NOTIFICATION_PENDING'))
        FROM public.deployment_operations; ROLLBACK;"""
    counts = pg.bounded_query([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET, '-p', '5432',
                               '-U', identity['operator'], '-d',
                               f"dbname=sabalanerp require_auth=scram-sha-256 passfile={pg.BASE}/pgpass", '-c', sql])
    require(counts == dict(pending=0, active=0, waiting=0) and pg.verify() == identity)


@contextmanager
def _acquire_sms_release(*, lock, operation, maintenance, comparison, operator_commit, registry_digest, manifest_digest):
    """The original owner must keep this scope through finalization or incident hold.
    No switch, rollback, mutation or automatic retry is authorized by acquiring it.
    """
    require(type(lock) is InheritedHost and lock.fd == 9)
    owner, held = os.getpid(), lock.check()
    require(Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0)
    require(re.fullmatch(RELEASE, operation))
    receipt = STATE / ('edge-advisory-' + operation + '.json')
    require(not os.path.lexists(receipt))
    host = observer()
    database = pg.verify()
    _unblocked(database)
    prepared, identity, pin, promotion = _prepare_sms_release(
        lock=lock, operation=operation, maintenance=maintenance, comparison=comparison,
        operator_commit=operator_commit, registry_digest=registry_digest, manifest_digest=manifest_digest)
    require(identity == database and prepared['deploymentId'] == operation and lock.check() == held)
    active = ROOT / 'reports/deploy/active-deployment-session.json'
    session, original = _private(host, active, 0o600, 1024**2)
    require(session == prepared)
    require(not os.path.lexists(receipt))
    program = Path(__file__).with_name('erp_native_release.py')
    holder = subprocess.Popen(['/usr/bin/python3', '-IB', program, 'hold-edge', operation, str(owner)],
                              cwd=ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                              env=dict(PATH='/usr/sbin:/usr/bin:/sbin:/bin', LC_ALL='C', HOME='/root'), pass_fds=(9,))
    try:
        until = time.monotonic() + 10
        while not os.path.lexists(receipt):
            require(holder.poll() is None and lock.check() == held and time.monotonic() < until)
            time.sleep(0.1)
        # hold-edge creates the file before its final chmod and fsync.
        # Only wait for publication. Never relaunch or substitute a holder.
        while (receipt.lstat().st_mode & 0o7777) != 0o400:
            require(holder.poll() is None and lock.check() == held and time.monotonic() < until)
            time.sleep(0.05)
        proof = _private(host, receipt, 0o400, 4096)

        def guard():
            require(os.getpid() == owner and lock.check() == held and holder.poll() is None)
            require(_private(host, receipt, 0o400, 4096) == proof and proof[0]['holder'] == holder.pid)
            release_lock('check-edge', operation, holder.pid)
            require(holder.poll() is None and lock.check() == held)

        def before():
            guard()
            require(_private(host, active, 0o600, 1024**2) == (prepared, original))
            _sms_saved_plan(lock=lock, session=prepared, operator_commit=operator_commit, phase='PREFLIGHT')
            _unblocked(identity)
            guard()

        before()
        graph = transport.render_graph(ENV_FILE, identity, ROOT)
        require(transport.verify_control_graph(operation, graph, pin['fleet']['backend']['container'])
                == transport.verify_original_roles(identity, graph, pin['release']['operation']))
        image, = json.loads(_docker('image', 'inspect', prepared['controlImage']))
        argv, env = _drained_command(session=prepared, identity=identity, graph=graph,
                                     image_inspect=image, action='acquire')
        try:
            _render_checkpoint(argv, env, graph, identity)
            before()
            child = subprocess.run(argv, cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
            require(child.returncode == 0)
        finally:
            env.clear()
        guard()
        acquired = _acquired_readback(lock=lock, prepared=prepared, identity=identity, advisory_pid=holder.pid)
        _sms_saved_plan(lock=lock, session=acquired, operator_commit=operator_commit, phase='LEASE_ACQUIRED')
        guard()
        entered = False

        def block_traffic():
            nonlocal entered
            require(not entered)
            entered = True
            return _block_traffic(lock=lock, acquired=acquired, identity=identity, pin=pin,
                                  operator_commit=operator_commit, advisory_pid=holder.pid, guard=guard)

        yield acquired, identity, pin, promotion, holder.pid, guard, block_traffic
        guard()
    finally:
        if os.getpid() == owner:
            if holder.poll() is None:
                holder.terminate()
            holder.wait()


def _block_traffic(*, lock, acquired, identity, pin, operator_commit, advisory_pid, guard):
    """Use only inside _acquire_sms_release after the original pre-drain checks."""
    from erp_sms_acquired_readback import _verify_early_lease
    from erp_sms_maintenance_marker import _active_marker
    from erp_sms_phase_readback import _sms_phase_readback

    require(acquired['phase'] == 'LEASE_ACQUIRED' and acquired['bootstrap'] is False)
    operation = acquired['deploymentId']
    common = dict(lock=lock, pin=pin, advisory_pid=advisory_pid)
    worker = pin['fleet']['backend']['container']

    def verify(current):
        guard()
        require(current == dict(acquired, phase=current['phase']))
        _sms_saved_plan(lock=lock, session=current, operator_commit=operator_commit, phase=current['phase'])
        _verify_early_lease(lock, current=current, database=identity, advisory_pid=advisory_pid,
                            phase=current['phase'])
        guard()

    def control(current, action):
        verify(current)
        graph = transport.render_graph(ENV_FILE, identity, ROOT)
        require(transport.verify_control_graph(operation, graph, worker)
                == transport.verify_original_roles(identity, graph, pin['release']['operation']))
        image, = json.loads(_docker('image', 'inspect', acquired['controlImage']))
        args, env = _drained_command(session=current, identity=identity, graph=graph,
                                     image_inspect=image, action=action)
        try:
            _render_checkpoint(args, env, graph, identity)
            verify(current)
            child = subprocess.run(args, cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
            require(child.returncode == 0)
        finally:
            env.clear()
        guard()

    def advance(current, target):
        readback = _sms_phase_readback(lock=lock, session=current)
        control(current, 'transition')
        control(dict(current, phase=target), 'heartbeat')
        renewed = readback()
        require(renewed['phase'] == target)
        verify(renewed)
        return renewed

    requested = advance(acquired, 'MAINTENANCE_REQUESTED')
    control(requested, 'maintenance-on')
    verify(requested)
    _active_marker(session=requested, **common)
    blocked = advance(requested, 'TRAFFIC_BLOCKED')
    _active_marker(session=blocked, **common)
    verify(blocked)
    return blocked
