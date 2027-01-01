"""Original native lock and one-shot lease acquisition, before traffic drain."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import subprocess
import stat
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
def _acquire_sms_release(*, lock, operation, maintenance, comparison, operator_commit, registry_digest,
                         manifest_digest, installation_approval):
    """The original owner must keep this scope through finalization or incident hold.
    No switch, rollback, mutation or automatic retry is authorized by acquiring it.
    """
    require(type(lock) is InheritedHost and lock.fd == 9)
    lock.check()
    require(Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0)
    require(re.fullmatch(RELEASE, operation))
    from erp_sms_stage_channel import _stage_channel
    from erp_sms_installation import _reviewed_inputs
    plan, _ = _reviewed_inputs(observer(), maintenance, comparison)
    target = plan['applicationCommit']
    with _stage_channel(lock, operation, target) as (stage, pc03):
        with _acquire_watched(lock=lock, operation=operation, maintenance=maintenance,
                              comparison=comparison, operator_commit=operator_commit,
                              registry_digest=registry_digest, manifest_digest=manifest_digest,
                              installation_approval=installation_approval, stage=stage, target=target, pc03=pc03) as release:
            yield release


def _no_attempt(operation):
    from contextlib import ExitStack
    from erp_sms_inputs import _base
    require(re.fullmatch(RELEASE, operation))
    with ExitStack() as stack:
        directory, verify = _base(stack)
        try:
            os.stat('sms-attempt-' + operation + '.json', dir_fd=directory, follow_symlinks=False)
        except FileNotFoundError:
            verify()
            return
        raise RuntimeError('ERP_SMS_EXECUTION_ATTEMPT_PRESENT')


def _comparison_owner(lock, peer, operation):
    """The original systemd owner can unwind a failed comparison, never resume it."""
    from erp_sms_source_peer import _systemd_owner
    pid, held = os.getpid(), lock.check()
    unit = _systemd_owner(pid)
    state = 'waiting'

    def observe():
        require(lock.fd == 9 and os.getpid() == pid and lock.check() == held)
        if state == 'returning':
            require(_systemd_owner(pid) == unit)
            _no_attempt(operation)
        else:
            peer()

    def compare(action):
        nonlocal state
        require(state == 'waiting')
        state = 'comparing'

        def enter(check_fresh):
            nonlocal state
            require(state == 'comparing')
            observe()
            _no_attempt(operation)
            check_fresh()
            state = 'executing'

        try:
            observe()
            result = action(enter)
            require(state == 'executing')
            return result
        except Exception:
            if state == 'comparing':
                state = 'returning'
            raise

    return observe, compare, lambda: state == 'returning'


def _run_sms_comparison(reserve, compare, guard):
    # Claim the one-shot continuation before contacting the peer. A lost
    # peer can then unwind through the original owner even on the first check.
    prepare = reserve()

    def prepare_and_run(enter):
        guard()
        _, _, compare_before, run = prepare()
        compare_before()
        guard()
        return run(enter)

    return compare(prepare_and_run)


@contextmanager
def _acquire_watched(*, lock, operation, maintenance, comparison, operator_commit, registry_digest,
                     manifest_digest, installation_approval, stage, target, pc03):
    check_stage, compare, returning = _comparison_owner(lock, stage[0], operation)
    stage = (check_stage, stage[1])
    check_stage()
    owner, held = os.getpid(), lock.check()
    receipt = STATE / ('edge-advisory-' + operation + '.json')
    require(not os.path.lexists(receipt))
    host = observer()
    database = pg.verify()
    _unblocked(database)
    from erp_sms_data_steps import _ordinary_data_scope
    _ordinary_data_scope()
    # Read both HTTP journals while users still have service. A failed review
    # cannot strand an active lease or put the public routes into maintenance.
    review = """import { _reviewServingHistory } from './erp-edge-fallback.mjs';
process.stdout.write(await _reviewServingHistory());"""
    inspected = subprocess.run(['/usr/bin/node', '--input-type=module', '-e', review],
        cwd=Path(__file__).parent, stdin=subprocess.DEVNULL, capture_output=True,
        env=dict(PATH='/usr/bin:/bin', LC_ALL='C'), timeout=420, pass_fds=(9,))
    require(inspected.returncode == 0 and not inspected.stderr and re.fullmatch(rb'[a-f0-9]{64}', inspected.stdout))
    check_stage()
    require(lock.check() == held and os.getpid() == owner)
    _unblocked(database)
    prepared, identity, pin, promotion, before_stop, check_retired = _prepare_sms_release(
        lock=lock, operation=operation, maintenance=maintenance, comparison=comparison,
        operator_commit=operator_commit, registry_digest=registry_digest, manifest_digest=manifest_digest,
        installation_approval=installation_approval)
    check_stage()
    require(identity == database and prepared['deploymentId'] == operation
            and prepared['targetCommit'] == target and lock.check() == held)
    active = ROOT / 'reports/deploy/active-deployment-session.json'
    session, original = _private(host, active, 0o600, 1024**2)
    require(session == prepared)
    require(not os.path.lexists(receipt))
    from erp_sms_exchange_holder import _pair_channel
    program = Path(__file__).with_name('erp_sms_exchange_holder.py')
    channel, peer = _pair_channel()
    try:
        with peer:
            holder = subprocess.Popen(['/usr/bin/python3', '-ISB', '-X', 'pycache_prefix=/dev/null',
                                      program, 'hold-edge', operation, str(owner)],
                                      cwd=ROOT, stdin=peer, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                      env=dict(PATH='/usr/sbin:/usr/bin:/sbin:/bin', LC_ALL='C', HOME='/root'), pass_fds=(9,))
    except BaseException:
        channel.close()
        raise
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
            check_stage()
            require(os.getpid() == owner and lock.check() == held and holder.poll() is None)
            require(_private(host, receipt, 0o400, 4096) == proof and proof[0]['holder'] == holder.pid)
            check_retired()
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
        from erp_sms_checkpoint_owner import _configuration_cut
        raw = _sms_saved_plan(lock=lock, session=acquired, operator_commit=operator_commit, phase='LEASE_ACQUIRED')
        guard()
        binding = _configuration_cut(lock=lock, session=acquired, plan_raw=raw, maintenance=maintenance,
                           mode='legacy', action='pc03-preflight', release_input=pc03,
                           release_deadline=time.monotonic() + 90)
        guard()
        stage[1](b'BOUND ' + binding.encode('ascii') + b'\n')
        guard()
        require(_acquired_readback(lock=lock, prepared=prepared, identity=identity, advisory_pid=holder.pid) == acquired)
        guard()
        entered = False

        def block_traffic():
            nonlocal entered
            require(not entered)
            entered = True
            common = dict(lock=lock, identity=identity, pin=pin, operator_commit=operator_commit,
                          advisory_pid=holder.pid)
            from erp_sms_checkpoint_owner import _configuration_cut, _capture_drained_checkpoint
            from erp_sms_frontend_stop import _close_installation_readers
            blocked, beat, control = _block_traffic(acquired=acquired, guard=guard, **common)
            guard()
            before_signal = before_stop(blocked=blocked, advisory_pid=holder.pid)
            guard()
            raw = _sms_saved_plan(lock=lock, session=blocked, operator_commit=operator_commit, phase='TRAFFIC_BLOCKED')
            config = dict(lock=lock, session=blocked, plan_raw=raw, maintenance=maintenance,
                          mode='legacy', approval=installation_approval)
            # The original traffic-block heartbeat is still the journal tail.
            _configuration_cut(**config, action='installation-inventory')
            guard()
            beat()
            _configuration_cut(**config, action='installation-drain-check')
            guard()
            closing = False

            def drain_readers():
                # Consume the attempt before the fresh heartbeat. A lost
                # response belongs to interruption recovery, never a retry.
                nonlocal closing
                require(not closing)
                closing = True
                from erp_sms_dispatch_guard import _public_maintenance
                from erp_sms_owner_sources import _source_guard
                sources = _source_guard(plan_raw=raw, operator_commit=operator_commit,
                                        lock=lock, session=blocked)
                guard()
                sources()
                _public_maintenance(lock, held)
                beat()
                baseline = before_signal()
                guard()
                sources()
                try:
                    _configuration_cut(**config, action='installation-drain')
                    guard()
                    sources()
                    _public_maintenance(lock, held)
                    # Re-observe the stopped Worker and SQL quiet before
                    # requesting a distinct signed closure on the next beat.
                    beat(stopped=True)
                    stop_frontends, reader_cut = _close_installation_readers(
                        blocked=blocked, baseline=baseline, maintenance=maintenance,
                        approval=installation_approval, guard=guard, **common)
                except Exception:
                    _restore_interrupted_readers(blocked=blocked, guard=guard, sources=sources,
                        config=config, beat=beat, control=control, **common)
                    raise
                finished = False

                def stop_and_checkpoint():
                    nonlocal finished
                    require(not finished)
                    finished = True
                    reader_cut()
                    stop_frontends()
                    reader_cut()
                    drained = _finish_sms_drain(blocked=blocked, guard=guard, **common)
                    reader_cut()
                    result, prepare_mutation = _capture_drained_checkpoint(session=drained, maintenance=maintenance,
                        configuration_mode='legacy', promotion_recheck=promotion, reader_cut=reader_cut, stage=stage, **common)
                    guard()
                    # Bind to this live lease and the original post-retention
                    # checkpoint. No mutation or migration is initiated here.
                    from erp_sms_admission_owner import _bind_cheque_admission
                    window = _bind_cheque_admission(acquired=acquired, remote=result,
                                                    guard=guard, **common)
                    guard()

                    def begin_installation():
                        guard()
                        current, reserve_sms, rollback_observer = prepare_mutation(installation_approval, window)
                        recovery_bound = False

                        def bind_rollback():
                            nonlocal recovery_bound
                            require(not recovery_bound)
                            recovery_bound = True
                            guard()
                            observed, _ = _private(host, active, 0o600, 1024**2)
                            return rollback_observer(observed, guard, baseline, holder, proof, channel,
                                                     comparison_failed=returning())

                        def migrate_and_retain():
                            # Fresh admission and storage run on the independent workstation.
                            # Only the original systemd owner enters the transaction.
                            installation, reference, serve_custody, bind_finish = _run_sms_comparison(
                                reserve_sms, compare, guard)
                            guard()
                            observe_interruption = serve_custody()
                            guard()
                            def advance_release():
                                # The owner consumes each phase exactly once. Never
                                # continue a failed stage with a replacement session.
                                guard()
                                finish = bind_finish()
                                guard()
                                migrated, financial_admission = finish()
                                require(migrated == dict(current, phase='MIGRATIONS_APPLIED'))
                                guard()
                                enter = financial_admission()
                                guard()
                                started, stopped, gates, stage_worker, performance, checkpoint_hash, stored, file_pin = enter()
                                require(started == dict(current, phase='RELEASE_STARTED'))
                                stopped()
                                guard()
                                from erp_sms_worker_launch import _launch_worker
                                candidate, live, publish_rebind = _launch_worker(
                                    lock=lock, session=started, stage_worker=stage_worker, guard=guard,
                                    performance=performance, deadline=window[0])
                                guard()
                                from erp_sms_api_launch import _launch_api
                                api, live_pair, start_browsers = _launch_api(lock=lock, session=started, pin=pin,
                                    worker=(candidate, live, publish_rebind), guard=guard,
                                    performance=performance, deadline=window[0])
                                guard()
                                live_pair()
                                start_browsers(live_pair)
                                guard()
                                live_pair()
                                from erp_sms_owner_sources import _source_guard
                                release_sources = _source_guard(plan_raw=raw, operator_commit=operator_commit,
                                                                lock=lock, session=started)
                                from erp_sms_release_gates import _release_gates
                                from erp_sms_gate_owner import _run_release_gates
                                def boundary(current=started):
                                    guard()
                                    release_sources()
                                    _release_gates(lock=lock, session=current, identity=identity, pin=pin,
                                        candidate=candidate, api=api, live_pair=live_pair,
                                        performance=performance, deadline=window[0])
                                    guard()
                                passed, report, frozen, retained, advance_traffic = _run_release_gates(
                                    lock=lock, session=started, identity=identity,
                                    pin=pin, candidate=candidate, deadline=window[0], boundary=boundary,
                                    checkpoint_hash=checkpoint_hash, live_pair=live_pair, guard=guard, admission=gates,
                                    maintenance=maintenance, plan_raw=raw)
                                guard()
                                # Only the original heartbeat observer can supply the
                                # journal identity. Never reopen a finished session.
                                from copy import deepcopy
                                from erp_sms_finish_journal import _finish_journal
                                from erp_sms_completed_readback import _completed_readback
                                committed = deepcopy(passed)
                                attempted = False

                                def publish():
                                    nonlocal attempted
                                    require(not attempted)
                                    attempted = True
                                    guard()
                                    release_sources()
                                    cut = advance_traffic()
                                    boundary(cut[0])
                                    with _finish_journal(lock=lock, traffic_cut=cut, guard=guard,
                                                         deadline=window[0]) as (removed, before, after):
                                        from erp_sms_publication import _publish_enrolled
                                        _publish_enrolled(lock=lock, cut=cut, identity=identity, advisory_pid=holder.pid,
                                            pin=pin, candidate=candidate, operator_commit=operator_commit,
                                            guard=guard, deadline=window[0], plan_raw=raw, frozen=frozen,
                                            checkpoint_hash=checkpoint_hash, retained=retained, boundary=boundary,
                                            live_pair=live_pair, removed=removed, before=before)
                                        from erp_sms_open_ingress import _open_ingress

                                        def read_terminal(timing=None):
                                            return _completed_readback(lock=lock, guard=guard, advisory_pid=holder.pid,
                                                identity=identity, passed=committed, report_pins=report,
                                                installation=installation, stored=stored, checkpoint_hash=checkpoint_hash,
                                                frozen=frozen, pending_notice=timing)

                                        def pending_notice(*timing):
                                            require(read_terminal(timing) == 'DEPLOYMENT_NOTIFICATION_PENDING')
                                            _open_ingress(lock, held)

                                        terminal = after(pending_notice)
                                        if terminal[0] == 'COMPLETED_WITH_NOTIFICATION_FAILURE':
                                            raise RuntimeError('DEPLOYMENT_NOTIFICATION_PENDING')
                                        require(terminal[0] == 'COMPLETED' and read_terminal() is None)
                                        _open_ingress(lock, held)
                                        from erp_sms_terminal_source import _terminal_source
                                        from erp_sms_source_socket import _serve_source
                                        with _terminal_source(lock=lock, guard=guard, advisory_pid=holder.pid,
                                                identity=identity, passed=committed, report_pins=report,
                                                installation=installation, reference=reference, stored=stored,
                                                checkpoint_hash=checkpoint_hash, frozen=frozen, file_pin=file_pin,
                                                terminal=terminal, deadline=window[0]) as source:
                                            latest = _serve_source(lock=lock, deadline=window[0], custody_source=source,
                                                installation=installation, reference=reference, stage=stage,
                                                terminal_checksum=checkpoint_hash, terminal_ms=window[1])
                                            require(latest is not None)
                                    guard()
                                    stage[1](b'DONE\n')
                                    guard()

                                return deepcopy(passed), candidate, api, publish

                            return installation, reference, observe_interruption, advance_release

                        return current, migrate_and_retain, bind_rollback

                    return result, window[:2], begin_installation

                return stop_and_checkpoint

            return blocked, drain_readers

        yield acquired, identity, pin, promotion, holder.pid, guard, block_traffic
        guard()
    finally:
        channel.close()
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

    def control(current, action, *, stopped=False):
        if stopped:
            require(action == 'heartbeat' and current['phase'] == 'TRAFFIC_BLOCKED')
        verify(current)
        graph = transport.render_graph(ENV_FILE, identity, ROOT)
        require(transport.verify_control_graph(operation, graph, None if stopped else worker)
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
    def beat(*, stopped=False):
        if stopped:
            from erp_sms_checkpoint_marker import _checkpoint_marker
            from erp_sms_drained_lease import _quiet_lease
            marker = _checkpoint_marker(lock=lock, session=blocked, pin=pin, phase='TRAFFIC_BLOCKED')
            quiet, _ = _quiet_lease(lock=lock, session=blocked, identity=identity,
                                    advisory_pid=advisory_pid, phase='TRAFFIC_BLOCKED')
        control(blocked, 'heartbeat', stopped=stopped)
        verify(blocked)
        if stopped:
            marker()
            quiet()

    return blocked, beat, control


def _early_reader_observation(*, row, role, root, host, database, closed, worker_sha):
    """Pin the native reader while separately testing its current admission state."""
    service = row['Config']['Labels']['com.docker.compose.service']
    api = service.startswith('backend-api-')
    state = row['State']
    require(role == service and (api or service == 'backend') and type(closed) is bool)
    directory = root
    if api:
        import hashlib
        build, = [line.partition('=')[2] for line in row['Config']['Env'] if line.startswith('ERP_API_BUILD_ID=')]
        slot = hashlib.sha256(build.encode('ascii')).hexdigest()
        require(service == 'backend-api-' + slot[:48])
        directory = root / 'erp-api' / slot
    claim_path = directory / 'deployment-runtime-native.json'
    claim, stamp = _private(host, claim_path, 0o600, 16384)
    pid = state['Pid']
    proc = Path('/proc') / str(pid)
    fd = (proc / 'fd/9').stat()
    lock = (directory / 'deployment-runtime-control.lock').lstat()
    guardian = claim['guardian']
    require(claim['format'] == 'sabalan-runtime-native/v1' and claim['phase'] == 'ACTIVE'
            and claim['role'] == ('erp-api' if api else 'standalone')
            and claim['clusterIdentifier'] == database['systemIdentifier']
            and claim['initialDatabase'] == dict(name=database['database'], oid=database['databaseOid'])
            and claim['lock'] == dict(device=str(fd.st_dev), inode=str(fd.st_ino))
            and guardian['pid'] == 1 and guardian['pidNamespace'] == os.readlink(proc / 'ns/pid')
            and guardian['startTicks'] == (proc / 'stat').read_text().rsplit(') ', 1)[1].split()[19]
            and guardian['bootId'] == Path('/proc/sys/kernel/random/boot_id').read_text().strip()
            and row['Id'] in (proc / 'cgroup').read_text() and stat.S_ISREG(lock.st_mode)
            and lock.st_nlink == 1 and os.path.samestat(fd, lock)
            and re.search(rf'^lock:\s+\d+: FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+\S+:{fd.st_ino} 0 EOF$',
                          (proc / 'fdinfo/9').read_text(), re.MULTILINE))
    if api:
        require(claim['buildId'] == build and claim['workerSha256'] == worker_sha
                and claim['commit'] == row['Config']['Labels']['io.sabalan.performance.source-commit'])
        if closed:
            require(row['Image'] == 'sha256:1c079f5e0b3f12bd410ccb8b2dc267d19426b961394fddd911131497784d6f13'
                    and state['Health']['Status'] in ('starting', 'unhealthy', 'healthy'))
        else:
            require(state['Health']['Status'] == 'healthy')
        expected = ('r.status===503 && text===\'{"ready":false}\'' if closed else
                    "r.status===200 && JSON.parse(text).ready===true && JSON.parse(text).runtimeRole==='erp-api'")
        probe = ("fetch('http://127.0.0.1:5000/api/ready',{redirect:'error',signal:AbortSignal.timeout(2000)})"
                 ".then(async r=>{const text=await r.text();if(" + expected + ")console.log('verified')})")
        require(_docker('exec', row['Id'], 'node', '-e', probe) == b'verified\n')
    else:
        require(state['Health']['Status'] == 'healthy' and stamp[1].hex() == worker_sha)
    require(_private(host, claim_path, 0o600, 16384) == (claim, stamp)
            and os.path.samestat(fd, (proc / 'fd/9').stat()))
    return stamp


def _restore_interrupted_readers(*, lock, blocked, identity, pin, advisory_pid, operator_commit, guard, sources, config, beat, control):
    """Stay in the original FD9/SQL lease. Only an unappended reader cut is eligible."""
    from erp_sms_acquired_readback import _verify_early_lease
    from erp_sms_checkpoint_marker import _DIRECTORY
    from erp_sms_checkpoint_owner import _configuration_cut
    from erp_sms_dispatch_guard import _public_maintenance
    from erp_sms_gate_owner import _run_native_gates
    from erp_sms_open_ingress import _open_ingress
    from erp_sms_lease import _unique
    import hashlib
    host, held, owner = observer(), lock.check(), os.getpid()
    deadline = time.monotonic() + 840
    operation = blocked['deploymentId']
    require(blocked['phase'] == 'TRAFFIC_BLOCKED' and re.fullmatch(RELEASE, operation))
    reports = ROOT / 'reports/deploy'
    intent = reports / ('biometric-reader-drain-' + operation + '.json')
    recovery = reports / ('biometric-reader-recovery-' + operation + '.json')
    final = reports / (operation + '.journal.jsonl')
    active = reports / 'active-deployment-session.json'
    journal = reports / 'active-deployment.jsonl'
    marker = _DIRECTORY / 'deployment-maintenance.json'
    original = _private(host, intent, 0o400, 65536)
    maintenance = _private(host, marker, 0o600, 8192)
    require(maintenance[0]['deploymentId'] == operation and maintenance[0]['releaseId'] == blocked['releaseId']
            and original[0]['deploymentId'] == operation and not os.path.lexists(recovery) and not os.path.lexists(final))

    def lease():
        guard()
        require(lock.check() == held and owner == os.getpid() and time.monotonic() < deadline)
        require(_private(host, active, 0o600, 1024**2)[0] == blocked and _private(host, intent, 0o400, 65536) == original)
        _verify_early_lease(lock, current=blocked, database=identity, advisory_pid=advisory_pid, phase='TRAFFIC_BLOCKED')

    def history(path):
        host.trusted(path)
        pg.owned(path, stat.S_ISREG, 0o600)
        info = path.lstat()
        require(info.st_nlink == 1 and 0 < info.st_size <= 16*1024**2)
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
            raw = stream.read(info.st_size + 1)
            require(raw.endswith(b'\n') and len(raw) == info.st_size)
            for now in (os.fstat(stream.fileno()), path.lstat()):
                require(os.path.samestat(info, now) and info.st_ctime_ns == now.st_ctime_ns)
        rows, previous = [], None
        for i,line in enumerate(raw.splitlines(),1):
            row = json.loads(line,object_pairs_hook=_unique)
            body, separator, tail = line.rpartition(b',"hash":')
            require(separator and tail == b'"'+row['hash'].encode('ascii')+b'"}' and
                    hashlib.sha256(body+b'}').hexdigest() == row['hash'] and row['sequence'] == i and
                    row['deploymentId'] == operation and row['previousHash'] == previous)
            rows.append(row)
            previous = row['hash']
        return info.st_dev, info.st_ino, raw, rows

    def closed():
        lease()
        sources()
        require(_private(host, marker, 0o600, 8192) == maintenance)
        _public_maintenance(lock, held)
        lease()

    closed()
    first = history(journal)
    require(first[-1][-1]['phase'] == 'TRAFFIC_BLOCKED' and first[-1][-1]['event'] == 'lease-heartbeat' and
            not any(r['event'] in ('biometric-readers-drained','maintenance-deactivation-requested') for r in first[-1]))
    worker = pin['fleet']['backend']['container']
    status = _docker('inspect', '--type=container', '--format', '{{.State.Status}}', worker).strip()
    require(status in (b'exited', b'running'))
    beat(stopped=status == b'exited')
    closed()
    baseline = history(journal)
    require(first[:2] == baseline[:2] and baseline[2].startswith(first[2]) and
            len(baseline[-1]) == len(first[-1])+1 and baseline[-1][-1]['event'] == 'lease-heartbeat')
    _configuration_cut(**config, action='installation-drain-recover')
    receipt = _private(host,recovery,0o400,65536)
    require(receipt[0]['heartbeat'] == baseline[-1][-1]['hash'] and receipt[0]['deploymentId'] == operation and
            receipt[0]['inventorySha256'] == original[0]['inventorySha256'])

    def census(*, closed=True):
        worker_sha = _private(host, _DIRECTORY / 'deployment-runtime-native.json', 0o600, 16384)[1][1].hex()
        ids = {item['container'] for item in pin['fleet'].values()}
        live = _docker('ps','--no-trunc','-q','--filter','label=com.docker.compose.project=sabalanerp').decode().split()
        require(len(ids) == len(live) == 6 and ids == set(live))
        observations = []
        for role,item in sorted(pin['fleet'].items()):
            row, = json.loads(_docker('inspect','--type=container',item['container']))
            state = row['State']
            require(row['Id'] == item['container'] and row['Image'] == item['image'] and
                    row['Config']['Labels']['com.docker.compose.service'] == role and
                    state['Status'] == 'running' and state['Running'] and state['Pid'] > 1 and
                    not any(state[k] for k in ('Dead','OOMKilled','Restarting','Paused','Error')))
            stamp = None
            if role == 'backend' or role.startswith('backend-api-'):
                stamp = _early_reader_observation(row=row, role=role, root=_DIRECTORY, host=host,
                                                  database=identity, closed=closed, worker_sha=worker_sha)
            observations.append((role, state['Pid'], state['StartedAt'], row['RestartCount'], stamp))
        return observations

    restored = census()
    def boundary():
        closed()
        require(history(journal) == baseline and _private(host,recovery,0o400,65536) == receipt and census() == restored)

    boundary()
    verify, retained = _run_native_gates(lock=lock, session=blocked, identity=identity, pin=pin, candidate=worker,
        deadline=deadline, boundary=boundary, checkpoint_hash=None, mode='PREVIOUS_UNCHANGED')
    verify()
    boundary()
    control(blocked,'previous-off')
    try:
        lease()
        opened = history(journal)
        require(opened[:2] == baseline[:2] and opened[2].startswith(baseline[2]) and
                len(opened[-1]) == len(baseline[-1])+1 and opened[-1][-1]['event']=='maintenance-deactivation-requested')
        _open_ingress(lock, held)
        retained()
        lease()
        # The old role-only health check stays red throughout maintenance.
        # Wait for its next successful sample before accepting the public cut.
        until = min(deadline, time.monotonic() + 20)
        api, = [v['container'] for k,v in pin['fleet'].items() if k.startswith('backend-api-')]
        while _docker('inspect', '--type=container', '--format', '{{.State.Health.Status}}', api).strip() != b'healthy':
            require(time.monotonic() < until)
            lease()
            time.sleep(0.5)
        require(census(closed=False)==restored and history(journal)==opened)
    except Exception:
        lease()
        control(blocked,'previous-reclose')
        _public_maintenance(lock,held)
        raise
    # After finish is attempted, never issue another mutation on an ambiguous reply.
    control(blocked,'finish-aborted')
    ended = history(final)
    require(not any(os.path.lexists(p) for p in (active, marker, journal)) and ended[:2]==opened[:2] and
            ended[2].startswith(opened[2]) and len(ended[-1])==len(opened[-1])+1 and
            ended[-1][-1]['event']=='deployment-finished' and ended[-1][-1]['phase']=='ABORTED')
    retained()
    guard()
    _open_ingress(lock,held)
    require(census(closed=False)==restored)
    _verify_early_lease(lock, current=blocked, database=identity, advisory_pid=advisory_pid,
                        phase='TRAFFIC_BLOCKED', aborted=True)
    guard()
    raise SystemExit(78)


def _finish_sms_drain(*, lock, blocked, identity, pin, operator_commit, advisory_pid, guard):
    """Observe stopped carriers and the original quiet lease before advancing once."""
    from erp_sms_checkpoint_marker import _checkpoint_marker
    from erp_sms_drain_readback import _drain_readback
    from erp_sms_drained_lease import _quiet_lease
    from erp_sms_heartbeat import _sms_heartbeat
    from erp_sms_owner_sources import _source_guard
    from erp_sms_phase_readback import _sms_phase_readback

    guard()
    operation = blocked['deploymentId']
    require(blocked['phase'] == 'TRAFFIC_BLOCKED')
    common = dict(lock=lock, identity=identity, advisory_pid=advisory_pid)
    raw = _sms_saved_plan(lock=lock, session=blocked, operator_commit=operator_commit, phase='TRAFFIC_BLOCKED')
    sources = _source_guard(plan_raw=raw, operator_commit=operator_commit, lock=lock, session=blocked)
    marker = _checkpoint_marker(lock=lock, session=blocked, pin=pin, phase='TRAFFIC_BLOCKED')
    quiet, started = _quiet_lease(session=blocked, phase='TRAFFIC_BLOCKED', **common)

    carriers = _drain_readback(lock=lock, blocked=blocked, identity=identity, pin=pin, started=started)

    def stopped():
        guard()
        sources()
        marker()
        quiet()
        from erp_sms_drain_readback import _stopped_transport
        digest = _stopped_transport(blocked, pin)
        sources()
        marker()
        carriers()
        quiet()
        guard()
        return digest

    baseline = stopped()
    graph = transport.render_graph(ENV_FILE, identity, ROOT)
    require(transport.verify_control_graph(operation, graph)
            == transport.verify_original_roles(identity, graph, pin['release']['operation']))
    image, = json.loads(_docker('image', 'inspect', blocked['controlImage']))
    args, env = _drained_command(session=blocked, identity=identity, graph=graph,
                                 image_inspect=image, action='finish-drain')
    try:
        _render_checkpoint(args, env, graph, identity)
        readback = _sms_phase_readback(lock=lock, session=blocked)
        require(stopped() == baseline)
        child = subprocess.run(args, cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
        require(child.returncode == 0)
    finally:
        env.clear()
    guard()
    current = dict(blocked, phase='SERVICES_DRAINED')
    drained, stamp = _quiet_lease(session=current, phase='SERVICES_DRAINED', **common)
    require(stamp == started)
    closed = _checkpoint_marker(lock=lock, session=current, pin=pin)
    heartbeat = _sms_heartbeat(session=current, pin=pin, plan_raw=raw, operator_commit=operator_commit,
                               before_retention=True, **common)
    require(heartbeat() is True)
    renewed = readback()
    require(renewed == current)
    sources()
    closed()
    carriers()
    drained()
    guard()
    return renewed
