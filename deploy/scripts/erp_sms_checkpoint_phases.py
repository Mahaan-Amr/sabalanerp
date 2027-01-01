"""Original checkpoint and one-shot preparation. No DDL or publication authority."""
from contextlib import contextmanager
from copy import deepcopy
import hashlib
import json
import os
import re
import subprocess
import time

from erp_native_release import observer
from erp_release_operator import ENV_FILE, ROOT, require
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_control import _drained_command
from erp_sms_checkpoint_marker import _checkpoint_marker
from erp_sms_checkpoint_owner import _configuration_cut, _owned_preparation, _render_checkpoint, _retain_checkpoint
from erp_sms_checkpoint_retention import _sms_checkpoint_retention
from erp_sms_heartbeat import _sms_heartbeat
from erp_sms_lease import _private, _read_sms_lease
from erp_sms_owner_sources import _check_sms_before_mutation
from erp_sms_phase_readback import _sms_phase_readback
from erp_sms_saved_plan import _sms_saved_plan
from native_checkpoint import _paths
from native_source import _docker
import native_postgres_transport as transport


def _fresh_grant(end, observed_ns):
    require(time.monotonic() < end and 0 <= time.time_ns() - observed_ns < 180_000_000_000)


@contextmanager
def _grant_step(name, observed_ns):
    """Local timings only. Never log input bytes, identities or exception text."""
    def emit(status):
        try:
            import syslog
            if name not in ('exchange', 'pre_store', 'store', 'post_store', 'final_read', 'handoff'):
                return
            age = (time.time_ns() - observed_ns) // 1_000_000
            syslog.syslog(syslog.LOG_ERR if status == 'failed' else syslog.LOG_INFO,
                          f'ERP_SMS_GRANT {name} {status} age_ms={age} remaining_ms={180000-age}')
        except Exception:
            pass  # Diagnostic failures have no authority over the transaction.

    emit('start')
    try:
        yield
    except Exception:
        emit('failed')
        raise
    else:
        emit('done')


def _renew_enrollment(*, check, seal, pair, renew):
    """Bind the first post-completion heartbeat before handing off to finish."""
    check()
    initialized, staged = seal(), pair()
    require(renew() is True)
    check()
    require(seal() == initialized and pair() == staged)
    return initialized, staged


def _check_direct_handoff(checked_at):
    require(0 <= time.monotonic() - checked_at < 30)


def _final_remote_check(session, common, guard, promotion_recheck, renew):
    """Finish the complete post-retention read before binding the one mutation clock."""
    guard()
    promotion_recheck(session)
    guard()
    # The heartbeat launches a control container and changes the journal.
    # Read both archives against the renewed lease and leave its tail intact
    # until installation takes its snapshot. The reader rechecks live expiry.
    require(renew() is True)
    guard()
    _check_sms_before_mutation(**common, session=session, deadline=time.monotonic() + 900)
    guard()
    return time.monotonic()


def _finish_checkpoint(*, config, identity, pin, advisory_pid, operator_commit, retained, unchanged, stage, promotion_recheck):
    check_stage, _ = stage
    check_stage()
    lock, initial = config['lock'], config['session']
    unchanged()
    require(initial['phase'] == 'SERVICES_DRAINED')
    host = observer()
    operation = initial['deploymentId']
    coordination = _paths(operation, initial['releaseId'])[2]
    document, file_pin = _private(host, coordination, 0o600, 64 * 1024**2)
    metadata = document['canonicalMetadata']
    require(_same_json(metadata['rollbackReleaseSet'], initial['rollbackReleaseSet']))
    common = dict(lock=lock, identity=identity, pin=pin, advisory_pid=advisory_pid, operator_commit=operator_commit)

    def bind(current):
        phase = current['phase']
        unchanged()
        require(_same_json(current, dict(initial, phase=phase)))
        marker = _checkpoint_marker(lock=lock, session=current, pin=pin, phase=phase)
        guard, checkpoint, *facts = _read_sms_lease(lock, current, identity, advisory_pid, phase=phase)
        require(_same_json(checkpoint, metadata))

        def evidence():
            require(_sms_saved_plan(lock=lock, session=current, operator_commit=operator_commit,
                                    phase=phase) == config['plan_raw'])
            require(_private(host, coordination, 0o600, 64 * 1024**2)[1] == file_pin)
            if phase == 'MUTATION_STARTED':
                require(_sms_checkpoint_retention(lock=lock, session=current, stage='AFTER_CHECKPOINT') == after)
            else:
                require(_sms_checkpoint_retention(lock=lock, session=current) == retained)

        def verify():
            unchanged()
            evidence()
            marker()
            guard()

        def grant_io():
            # Used only between the two full source observations at grant publication.
            # Revalidate the SQL owner and every file pin around each exclusive write.
            require(phase == 'MUTATION_STARTED')
            marker.check_files()
            evidence()
            guard()
            marker.check_files()

        verify()
        return verify, facts, grant_io

    def execute(current, action, receipt, verify, heartbeat=None, *, deadline_limit=None, return_report=None):
        graph = transport.render_graph(ENV_FILE, identity, ROOT)
        roles = transport.verify_control_graph(operation, graph)
        require(transport.verify_original_roles(identity, graph, pin['release']['operation']) == roles)
        image, = json.loads(_docker('image', 'inspect', current['controlImage']))
        args, env = _drained_command(session=current, identity=identity, graph=graph, image_inspect=image,
                                     action=action, return_report=return_report,
                                     after_retention=action in ('begin-installation', 'begin-release', 'performance-identity', 'begin-rollback-558'),
                                     retention_sha256=receipt['DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256'])
        try:
            require(all(env[key] == value for key, value in receipt.items()))
            _render_checkpoint(args, env, graph, identity)
            verify()
            if action == 'performance-identity':
                # The candidate script writes the same report used by deploy.sh.
                # Reserve a fresh inode. Never truncate a prior measurement.
                report = ROOT / 'reports/deploy' / ('performance-database-' + operation + '.json')
                host.trusted(report.parent, True)
                fd = os.open(report, os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_WRONLY, 0o600)
                try:
                    remaining = min(90, deadline_limit - time.monotonic())
                    require(remaining > 0)
                    subprocess.run(args, cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                   close_fds=True, timeout=remaining, check=True)
                    os.fsync(fd)
                    require(os.path.samestat(os.fstat(fd), report.lstat()))
                    observed, stamp = _private(host, report, 0o600, 1024)
                    require(set(observed) == {'schemaHash', 'policyHash'}
                            and all(re.fullmatch('[a-f0-9]{64}', value) for value in observed.values())
                            and stamp[1] == hashlib.sha256(json.dumps(observed, separators=(',', ':')).encode()).digest()
                            and os.path.samestat(os.fstat(fd), report.lstat()))
                finally:
                    os.close(fd)
                verify()
                unchanged()
                return report, observed, stamp
            if action == 'apply':
                require(receipt == _sms_checkpoint_retention(lock=lock, session=current, stage='AFTER_CHECKPOINT'))
                _owned_preparation(args, env, heartbeat, host=False, discard=True)
            else:
                # The control output contains the lease token.
                require(action in ('transition', 'heartbeat', 'begin-installation', 'begin-release', 'begin-rollback-558'))
                result = subprocess.run(args, cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
                require(result.returncode == 0)
        finally:
            env.clear()
        unchanged()

    current = initial
    verify, original, _ = bind(initial)
    for target in ('LOCAL_CHECKPOINT_VERIFIED', 'REMOTE_CHECKPOINT_VERIFIED'):
        readback = _sms_phase_readback(lock=lock, session=current)
        execute(current, 'transition', retained, verify)
        current = dict(current, phase=target)
        verify, facts, _ = bind(current)
        require(facts == original)
        execute(current, 'heartbeat', retained, verify)
        require(_same_json(current, readback()))
        verify()

    heartbeat = _sms_heartbeat(**common, session=current, plan_raw=config['plan_raw'])
    require(heartbeat() is True)
    after = _retain_checkpoint(lock=lock, session=current, identity=identity, pin=pin,
                               heartbeat=heartbeat, verify=verify)
    bound = _sms_heartbeat(**common, session=current, plan_raw=config['plan_raw'], after_retention=True)
    require(bound() is True)
    execute(current, 'apply', after, verify, bound)
    verify()
    require(bound() is True)
    _configuration_cut(**dict(config, session=current), action='verify')
    require(after == _sms_checkpoint_retention(lock=lock, session=current, stage='AFTER_CHECKPOINT'))

    def remote_guard():
        verify()
        require(after == _sms_checkpoint_retention(lock=lock, session=current, stage='AFTER_CHECKPOINT'))

    checked_at = _final_remote_check(current, common, remote_guard, promotion_recheck, bound)
    entered = False

    def begin(approval, window):
        nonlocal entered
        require(not entered and config['mode'] == 'legacy')
        entered = True
        deadline, deadline_ms, admit = window
        from erp_sms_dispatch_guard import _public_maintenance
        held = lock.check()

        def within_window():
            require(type(deadline_ms) is int and deadline_ms % 1000 == 0 and
                    0 < deadline_ms - time.time_ns() // 1_000_000 <= 900_000 and
                    0 < deadline - time.monotonic() <= 900 and lock.check() == held)

        def guarded():
            within_window()
            verify()
            require(time.monotonic() < deadline and lock.check() == held and
                    after == _sms_checkpoint_retention(lock=lock, session=current, stage='AFTER_CHECKPOINT'))

        def prepare():
            guarded()
            _public_maintenance(lock, held)
            _configuration_cut(**dict(config, session=current), action='installation-prepare', approval=approval)
            guarded()

        guarded()
        _check_direct_handoff(checked_at)
        readback = _sms_phase_readback(lock=lock, session=current, prepare_installation=prepare)
        execute(current, 'begin-installation', after, guarded)
        target = dict(current, phase='MUTATION_STARTED')
        recheck, facts, grant_io = bind(target)
        require(facts == original and time.monotonic() < deadline)
        renew = _sms_heartbeat(**common, session=target, plan_raw=config['plan_raw'], after_retention=True)
        require(renew() is True and _same_json(target, readback()))
        recheck()
        within_window()
        from erp_sms_pre_stage_history import _pre_stage_history
        from erp_sms_pre_stage_files import _pre_stage_files
        history = _pre_stage_history(lock=lock, session=target)
        files = _pre_stage_files(lock=lock, session=target)
        opened = False
        after_receipt = None
        stage_started = False
        stopped_pair = None
        late_pair = None
        gate_return = None
        early_witness = None
        initialized = None
        uncertain = False
        execution_entered = False

        def enrolled_seal():
            return tuple(_private(host, ROOT / 'reports/deploy' / name, 0o400, 1024)
                         for name in ('protected-configuration.current.json', 'biometric-registry.prepared.json'))

        def reserve_sms():
            # Keep the actual stopped identities through the transaction.
            # An ambiguous preparation consumes the attempt, including if
            # publication of the drain observation was interrupted.
            nonlocal opened
            require(not opened)
            opened = True
            return prepare_sms

        def prepare_sms():
            from erp_sms_drain_readback import _stopped_fleet
            from erp_sms_owner_sources import _open_sms_owner

            within_window()
            recheck()
            stopped = _stopped_fleet(lock=lock, blocked=target, identity=identity, pin=pin,
                                     started=facts[0], phase='MUTATION_STARTED')

            def boundary():
                check_stage()
                within_window()
                recheck()
                stopped()
                _public_maintenance(lock, held)
                stopped()
                recheck()
                within_window()

            boundary()
            drain, comparison, execute_sms = _open_sms_owner(**common, session=target, deadline=deadline)
            # compare_before starts with the first post-drain observation.
            attempted = comparing = compared = False
            issued_pins = None
            start_ns = end = None

            def compare_before():
                # No authority or expected grant is sent to the archive host.
                # Keep the original timestamps and both file descriptors.
                nonlocal comparing, compared, issued_pins, start_ns, end
                require(not attempted and not comparing and not compared)
                comparing = True
                from contextlib import ExitStack
                from erp_sms_drain import _nanos
                from erp_sms_inputs import _base, _reader
                from erp_sms_source_socket import _serve_source

                boundary()
                observed = json.loads(drain)
                hold_pin = pin['release']['buyerSmsReviewSha256']
                require(observed['hold'] == hold_pin and observed['operation'] == operation)
                start_ns = _nanos(observed['observedAt'])
                left = 180_000_000_000 - (time.time_ns() - start_ns)
                require(0 < left <= 180_000_000_000)
                end = min(deadline, time.monotonic() + left / 1e9)
                with ExitStack() as stack:
                    directory, base_guard = _base(stack)
                    read_hold, _ = _reader(stack, directory, 'sms-hold-' + hold_pin + '.json',
                                           hold_pin, 16384, with_bytes=True)
                    read_drain, _ = _reader(stack, directory, 'sms-drain-' + operation + '.json',
                                            hashlib.sha256(drain).hexdigest(), 65536, with_bytes=True)

                    def source():
                        boundary()
                        base_guard()
                        record, raw = read_hold()
                        require(_same_json(record['heldBuyerSms'], pin['release']['heldBuyerSms'])
                                and read_drain()[1] == drain)
                        database = {key: identity[key] for key in
                                    ('database', 'databaseOid', 'systemIdentifier', 'operator', 'peerRole', 'auth')}
                        base_guard()
                        within_window()
                        _fresh_grant(end, start_ns)
                        # boundary() has just rechecked the original SQL facts, session
                        # and protected plan under FD9. Never open a parallel connection.
                        started, rows, pid, birth = facts
                        require(rows == metadata['directCatalogReceiptSha256']
                                and _nanos(started) <= _nanos(observed['finishedAt']))
                        lease = dict(startedAt=started, rows=rows, pid=pid, birth=birth,
                                     planSha256=target['maintenanceImages']['planSha256'],
                                     image=target['controlImage'],
                                     tokenSha256=hashlib.sha256(target['leaseToken'].encode('ascii')).hexdigest())
                        return database, deepcopy(metadata), (drain, raw, lease)

                    def accept(raw, digest, delivery, admin):
                        nonlocal issued_pins
                        from erp_sms_grant_store import _store_issued_grant
                        require(issued_pins is None and raw == comparison
                                and delivery == hashlib.sha256(drain).hexdigest())

                        # Bracket publication with the full traffic and fleet census.
                        # Each individual file read retains the original owner,
                        # lock, pinned directory, SQL lease and both deadlines.
                        def current():
                            admin()
                            base_guard()
                            within_window()
                            check_stage()
                            grant_io()
                            within_window()
                            require(time.monotonic() < end)
                            admin()

                        with _grant_step('pre_store', start_ns):
                            source()
                        with _grant_step('store', start_ns):
                            _store_issued_grant(lock=lock, guard=current, operation=operation,
                                                issued=raw, grant_digest=digest, drain_digest=delivery,
                                                hold_digest=hold_pin)
                        with _grant_step('post_store', start_ns):
                            source()
                            issued_pins = digest, delivery, hold_pin

                    with _grant_step('exchange', start_ns):
                        require(_serve_source(lock=lock, deadline=end, custody_source=source,
                                              installation=None, reference=None, before=True,
                                              accept_grant=accept, stage=stage) == hashlib.sha256(drain).hexdigest())
                    with _grant_step('final_read', start_ns):
                        source()
                compared = True
                comparing = False

            def run(enter):
                # The protected owner supplies independent pins. Nothing
                # computed from the comparison here can admit the transaction.
                nonlocal attempted, uncertain, execution_entered
                require(not attempted and compared and not comparing and issued_pins is not None)
                attempted = True
                grant_digest, drain_digest, hold_digest = issued_pins
                with _grant_step('handoff', start_ns):
                    boundary()
                    enter(lambda: _fresh_grant(end, start_ns))
                # No lease or quiet queries until the supervised child exits.
                execution_entered = uncertain = True
                installation, reference, current_catalog = execute_sms(
                    grant_digest=grant_digest, drain_digest=drain_digest, hold_digest=hold_digest)
                boundary()
                from erp_sms_drain_readback import _migrated_census
                census, partial_guard, bind_worker = _migrated_census(
                    lock=lock, session=target, identity=identity, pin=pin, started=facts[0])
                boundary()
                bound_finish = enrollment_attempted = False
                custody_failed = False
                source_read = False
                serving = served = False
                stored = None

                def custody_source():
                    # Live primary-side facts only. Never return the lease,
                    # advisory proof, grant, or any transport credentials.
                    nonlocal custody_failed, source_read
                    require(serving and not custody_failed and not bound_finish)
                    custody_failed = True
                    boundary()
                    observed = current_catalog()
                    require(_same_json(observed, reference))
                    source = {key: identity[key] for key in
                              ('database', 'databaseOid', 'systemIdentifier', 'operator', 'peerRole', 'auth')}
                    checkpoint = deepcopy(metadata)
                    require(checkpoint['deploymentId'] == operation
                            and checkpoint['targetCommit'] == observed['targetCommit'])
                    boundary()
                    custody_failed = False
                    source_read = True
                    return source, checkpoint, observed

                def observe_interruption():
                    # A partial replacement consumes the normal transition.
                    # Even a successful observation must stay in Maintenance.
                    nonlocal bound_finish
                    require(served and not serving and not custody_failed and not bound_finish)
                    bound_finish = True
                    from erp_reader_observation_owner import _serve_observation

                    within_window()
                    unchanged()
                    partial_guard()
                    quiet, checkpoint, *observed = _read_sms_lease(
                        lock, target, identity, advisory_pid, phase='MUTATION_STARTED')
                    require(_same_json(checkpoint, metadata) and observed == facts)

                    def verify():
                        within_window()
                        unchanged()
                        quiet()
                        partial_guard()
                        _public_maintenance(lock, held)
                        require(_sms_checkpoint_retention(lock=lock, session=target, stage='AFTER_CHECKPOINT') == after)
                        quiet()
                        within_window()

                    # Inspection replays the original stage decision only
                    # against a later heartbeat under the very same owner.
                    verify()
                    require(enrollment_attempted and renew() is True)
                    verify()
                    cut = unchanged()

                    def classified_hold():
                        verify()
                        digest = _configuration_cut(lock=lock, session=target, plan_raw=config['plan_raw'],
                            maintenance=config['maintenance'], mode='protected', action='inspect-early-installation',
                            reader_cut=cut['inventorySha256'])
                        verify()
                        require(unchanged() == cut)
                        return digest

                    snapshot = classified_hold()
                    _serve_observation(lock=lock, deadline=deadline, verify=verify,
                                       pin=pin, cut=cut, facts_sha256=snapshot)
                    require(classified_hold() == snapshot)
                    verify()

                def serve_custody():
                    # Only the original owner may service the private SSH
                    # reader. Closing this channel is not a storage receipt.
                    nonlocal serving, served, custody_failed, stored, uncertain, after_receipt
                    require(not serving and not served and not custody_failed and not bound_finish)
                    serving = True
                    try:
                        boundary()
                        from erp_sms_source_socket import _serve_source
                        stored = _serve_source(lock=lock, deadline=deadline, custody_source=custody_source,
                                               installation=installation, reference=reference, stage=stage)
                        boundary()
                        require(source_read and not custody_failed and stored == hashlib.sha256(installation).hexdigest())
                        after_receipt = installation, deepcopy(reference), stored
                        served = True
                        uncertain = False
                        return observe_interruption
                    finally:
                        serving = False
                        if not served:
                            custody_failed = True

                def bind_finish():
                    # Only this original owner may enter first installation after
                    # the migration and independent readback. A failed stage can
                    # still be observed, but can never be retried by this owner.
                    nonlocal bound_finish, enrollment_attempted, stage_started, stopped_pair, initialized, early_witness
                    require(not enrollment_attempted and not bound_finish and not serving and served
                            and source_read and not custody_failed and stored == hashlib.sha256(installation).hexdigest())
                    enrollment_attempted = True
                    boundary()
                    require(_same_json(current_catalog(), reference) and renew() is True)
                    boundary()
                    early_witness = partial_guard
                    stage_started = True
                    _configuration_cut(**dict(config, session=target), action='installation-stage', approval=approval)
                    early_witness = lambda: census('MUTATION_STARTED')
                    # Stage replaced the exited readers. Do not query their old
                    # container IDs again. Seal the exact created pair instead.
                    bound_finish = True
                    from erp_sms_finish import _finish_migrations_readback

                    release_owner = os.getpid()

                    def custody():
                        # Local file and process checks are repeated inside each
                        # runtime observation. The enclosing scope checks the
                        # independent reader cut, original holder and sources.
                        within_window()
                        require(os.getpid() == release_owner and bound_finish and served and not serving and source_read and not custody_failed
                                and stored == hashlib.sha256(installation).hexdigest()
                                and _private(host, coordination, 0o600, 64 * 1024**2)[1] == file_pin)
                        within_window()

                    def owned():
                        within_window()
                        unchanged()
                        custody()

                    def lease(current_session, *, admitted=False):
                        owned()
                        quiet, checkpoint, *observed = _read_sms_lease(
                            lock, current_session, identity, advisory_pid, phase=current_session['phase'], admitted=admitted)
                        require(_same_json(checkpoint, metadata) and observed == facts)
                        return quiet

                    def scope(current_session):
                        owned()
                        phase = current_session['phase']
                        require(_same_json(current_session, dict(target, phase=phase))
                                and _sms_saved_plan(lock=lock, session=current_session,
                                    operator_commit=operator_commit, phase=phase) == config['plan_raw']
                                and _sms_checkpoint_retention(lock=lock, session=current_session,
                                    stage='AFTER_CHECKPOINT') == after)

                    def check(current_session, quiet):
                        scope(current_session)
                        phase = current_session['phase']
                        # The enrolled census pins the original terminal claims,
                        # maintenance marker and stopped non-readers across both phases.
                        census(phase)
                        _public_maintenance(lock, held)
                        quiet()
                        owned()

                    owned()
                    staged_quiet = lease(target)
                    check(target, staged_quiet)
                    require(_same_json(current_catalog(), reference) and renew() is True)
                    check(target, staged_quiet)
                    _configuration_cut(**dict(config, session=target),
                                       action='installation-initialize', approval=approval)
                    early_witness = None
                    # Completion appends without a heartbeat. Renew under the
                    # original quiet lease before catalog readback or handoff.
                    # An uncertain enrollment heartbeat must remain on hold.
                    initialized, staged_ids = _renew_enrollment(
                        check=lambda: check(target, staged_quiet), seal=enrolled_seal,
                        pair=lambda: census.stopped_ids('MUTATION_STARTED'), renew=renew)
                    stopped_pair = census.stopped_ids
                    require(_same_json(current_catalog(), reference))
                    used = False

                    def after_transition(observe, quiet):
                        owned()
                        migrated, enrolled_worker, enrollment = observe()
                        marker = _checkpoint_marker(lock=lock, session=migrated, pin=pin,
                            phase='MIGRATIONS_APPLIED', enrolled_worker=enrolled_worker)
                        check(migrated, quiet)

                        def financial_admission():
                            owned()
                            marker()
                            check(migrated, quiet)
                            gates_readback = admit(migrated, enrolled_worker)
                            require(callable(gates_readback))
                            entered_release = False

                            def begin_release():
                                # No launch here. Preserve the financial gate callback
                                # for GATES_PASSED, and the original mutation deadline.
                                nonlocal entered_release
                                require(not entered_release)
                                entered_release = True
                                from erp_sms_release_readback import _release_readback
                                decision = lease(migrated, admitted=True)

                                def prior():
                                    marker()
                                    check(migrated, decision)

                                prior()
                                renewal = _sms_heartbeat(**common, session=migrated,
                                    plan_raw=config['plan_raw'], after_retention=True)
                                require(renewal() is True)
                                prior()
                                reports = ROOT / 'reports/deploy'

                                configuration = enrolled_seal
                                sealed = configuration()
                                require(sealed == initialized)
                                worker = enrolled_worker()
                                pointer_pin, prepared_pin, enrolled_cut, enrolled_id, fleet_digest = enrollment
                                require(worker == enrolled_id and (sealed[0][1], sealed[1][1]) == (pointer_pin, prepared_pin))
                                prior()
                                read = _release_readback(lock=lock, session=migrated, guard=owned)
                                execute(migrated, 'begin-release', after, prior)
                                started = dict(migrated, phase='RELEASE_STARTED')
                                released_quiet = lease(started)

                                def retained_worker():
                                    owned()
                                    require(configuration() == sealed and census('RELEASE_STARTED') == (fleet_digest, worker))
                                    return worker

                                boundary, vacant_marker, candidate_marker = _checkpoint_marker(lock=lock, session=started,
                                    pin=pin, phase='RELEASE_STARTED', enrolled_worker=retained_worker,
                                    bind_candidate=True)

                                def drained_release():
                                    boundary()
                                    check(started, released_quiet)

                                drained_release()
                                renew_started = _sms_heartbeat(**common, session=started,
                                    plan_raw=config['plan_raw'], after_retention=True)
                                require(renew_started() is True)
                                observed, release_journal = read()
                                require(_same_json(observed, started))
                                release_journal(enrolled_cut, fleet_digest, sealed[0][0]['recoveryReference'])
                                drained_release()
                                report, measured, report_pin = execute(started, 'performance-identity',
                                    after, drained_release, deadline_limit=deadline)

                                from erp_sms_release_performance import _release_performance
                                settings_pin = host.file_digest(ENV_FILE)
                                exports = _release_performance(session=started, identity=identity, worker=worker,
                                    measured=measured, stopped=drained_release)

                                def performance():
                                    custody()
                                    require(_private(host, report, 0o600, 1024) == (measured, report_pin))
                                    require(host.file_digest(ENV_FILE) == settings_pin)
                                    return exports.copy()

                                def stopped():
                                    drained_release()
                                    performance()
                                    release_journal(enrolled_cut, fleet_digest, sealed[0][0]['recoveryReference'])

                                from erp_sms_release_edge import _release_edge
                                from erp_sms_worker_observation import _observe_candidate_worker
                                from erp_sms_checkpoint_marker import _DIRECTORY
                                from erp_sms_lease import _checkpoint_lease
                                require(_release_edge(lock=lock, session=started, pin=pin, guard=stopped))
                                terminal, surrounding, running_pair, vacant, prestart = bind_worker()
                                stopped()
                                config_hash = _configuration_cut(lock=lock, session=started,
                                    plan_raw=config['plan_raw'], maintenance=config['maintenance'],
                                    mode='protected', action='release-worker-render', release_deadline=deadline,
                                    release_input=dict(enrolledId=worker, stagedFleetSha256=fleet_digest,
                                        enrolledCutSha256=enrolled_cut, performance=performance()))
                                stopped()
                                original_release = release_journal(enrolled_cut, fleet_digest,
                                                                   sealed[0][0]['recoveryReference'])
                                stem = 'release-worker-' + started['deploymentId'] + '-'
                                require(not any(p.name.startswith(stem) for p in reports.iterdir()))
                                acknowledged = []
                                steps = ('intent', 'removed', 'created')
                                failed = False

                                def records(count, container=None):
                                    owned()
                                    names = {stem + step + '.json' for step in steps[:count]}
                                    require({p.name for p in reports.iterdir() if p.name.startswith(stem)} == names)
                                    pins = []
                                    for step in steps[:count]:
                                        data, stamp = _private(host, reports / (stem + step + '.json'), 0o400, 4096)
                                        expected = dict(original_release, enrolledId=worker, image=started['controlImage'],
                                                        configHash=config_hash, step=step,
                                                        id=container if step == 'created' else worker)
                                        require(_same_json(data, expected))
                                        pins.append(stamp)
                                    owned()
                                    return pins

                                def check_transition():
                                    scope(started)
                                    require(configuration() == sealed and release_journal(enrolled_cut, fleet_digest,
                                            sealed[0][0]['recoveryReference']) == original_release)
                                    performance()
                                    released_quiet()

                                def acknowledge(step, container):
                                    # A missing container is never evidence of removal. Require
                                    # the original owner's durable prefix and the exact live fleet.
                                    nonlocal failed
                                    require(not failed and len(acknowledged) < len(steps))
                                    failed = True
                                    count = len(acknowledged) + 1
                                    require(step == steps[count - 1] and re.fullmatch('[a-f0-9]{64}', container)
                                            and (container != worker if step == 'created' else container == worker))
                                    pins = records(count, container)
                                    require(pins[:-1] == acknowledged)
                                    check_transition()
                                    if step == 'intent':
                                        stopped()
                                    elif step == 'removed':
                                        vacant_marker()
                                        vacant()
                                        _public_maintenance(lock, held)
                                        vacant()
                                        vacant_marker()
                                    else:
                                        candidate_marker(container)
                                        prestart(container, config_hash)
                                        _public_maintenance(lock, held)
                                    check_transition()
                                    require(records(count, container) == pins)
                                    acknowledged.append(pins[-1])
                                    if step == 'created':
                                        return bind_created(container, pins)
                                    failed = False

                                def bind_created(container, saved_records):
                                    nonlocal stopped_pair
                                    launched = checking = False

                                    def before_start():
                                        nonlocal checking
                                        require(not launched and not checking)
                                        checking = True
                                        scope(started)
                                        require(configuration() == sealed)
                                        performance()
                                        require(release_journal(enrolled_cut, fleet_digest,
                                                sealed[0][0]['recoveryReference']) == original_release
                                                and records(3, container) == saved_records)
                                        candidate_marker(container)
                                        prestart(container, config_hash)
                                        released_quiet()
                                        _public_maintenance(lock, held)
                                        released_quiet()
                                        candidate_marker(container)
                                        prestart(container, config_hash)
                                        require(records(3, container) == saved_records)
                                        owned()
                                        checking = False

                                    before_start()

                                    def replacement_pair(phase):
                                        require(phase == 'RELEASE_STARTED')
                                        before_start()
                                        return [container, staged_ids[1]]

                                    stopped_pair = replacement_pair

                                    def after_start():
                                        nonlocal launched
                                        require(not launched and not checking)
                                        launched = True
                                        require(records(3, container) == saved_records)
                                        return observe_worker(container)

                                    return before_start, after_start

                                def observe_worker(container):

                                    def guard():
                                        # Read-only leaf. Never call the outer SQL and
                                        # fleet observers recursively from an inspect.
                                        within_window()
                                        require(configuration() == sealed)
                                        performance()

                                    def candidate_identity(runtime=started):
                                        guard()
                                        digest = _observe_candidate_worker(lock=lock, session=runtime,
                                            identity=identity, prior_terminal=terminal, container=container,
                                            guard=guard, performance=performance(), config_hash=config_hash)
                                        claim, raw = host.owner.read_state(_DIRECTORY / 'deployment-runtime-native.json')
                                        require(hashlib.sha256(raw).hexdigest() == digest)
                                        guard()
                                        return claim['namespace'], digest

                                    def worker_identity():
                                        surrounding(container)
                                        return candidate_identity()

                                    scope(started)
                                    _public_maintenance(lock, held)
                                    active, checkpoint, *observed = _checkpoint_lease(
                                        lock, started, identity, advisory_pid, phase='RELEASE_STARTED',
                                        worker=worker_identity)
                                    require(_same_json(checkpoint, metadata) and observed == facts)

                                    def live():
                                        scope(started)
                                        active()
                                        _public_maintenance(lock, held)
                                        active()
                                        guard()
                                        owned()

                                    live()
                                    from erp_sms_rebind import _rebind_bytes
                                    expected = _rebind_bytes(lock=lock, session=started, pin=pin,
                                        container=container, surrounding=surrounding,
                                        worker_identity=worker_identity, guard=live)
                                    pinned_worker = worker_identity()
                                    api_id = surrounding(container)
                                    live()
                                    from erp_sms_grant_readback import _bind_grant
                                    publish = _bind_grant(lock=lock, session=started, pin=pin,
                                        container=api_id, expected=expected, guard=live)
                                    entered_api = False

                                    def observe_api(observe_browsers):
                                        nonlocal entered_api, late_pair
                                        require(not entered_api)
                                        entered_api = True
                                        from erp_sms_api_observation import _observe_active_api

                                        runtime, passed_pin, opened = started, None, False

                                        observed_pair = None
                                        verified_browsers = {}

                                        def pair():
                                            nonlocal observed_pair
                                            browsers = observe_browsers()
                                            observed_id, previous = running_pair(container, browsers, passed_pin, released=opened)
                                            require(observed_id == api_id and candidate_identity(runtime) == pinned_worker)
                                            api_claim = _observe_active_api(lock=lock, session=runtime,
                                                identity=identity, pin=pin, container=api_id, worker_sha256=pinned_worker[1],
                                                grant=expected, prior_terminal=previous, guard=guard)
                                            require(running_pair(container, browsers, passed_pin, released=opened) == (api_id, previous)
                                                    and observe_browsers() == browsers)
                                            current_pair = (pinned_worker, api_claim)
                                            require(observed_pair is None or current_pair == observed_pair)
                                            observed_pair = current_pair
                                            verified_browsers.update(browsers)
                                            return current_pair

                                        scope(started)
                                        _public_maintenance(lock, held)
                                        both, saved, *recorded = _checkpoint_lease(
                                            lock, started, identity, advisory_pid, phase='RELEASE_STARTED', pair=pair)
                                        require(_same_json(saved, metadata) and recorded == facts)

                                        gate_report = None

                                        def live_pair(report=None, *, phase_cut=None, removal=None):
                                            nonlocal runtime, passed_pin, opened, gate_report, gate_return
                                            prior_cut = passed_pin
                                            if removal is not None:
                                                # No SQL phase change. The finish journal has just
                                                # authenticated exactly one deactivation request.
                                                require(not opened and phase_cut is None and report is None
                                                        and runtime['phase'] == 'TRAFFIC_OPENED'
                                                        and _same_json(removal[0], runtime)
                                                        and passed_pin == ('TRAFFIC_OPENED', removal[1]))
                                                observe_browsers(removal)
                                                opened = True
                                            if phase_cut is not None:
                                                require(not opened)
                                                current, stamp, _ = phase_cut
                                                phase = current['phase']
                                                require(phase in ('GATES_PASSED', 'TRAFFIC_OPENED')
                                                        and _same_json(current, dict(started, phase=phase)))
                                                observe_browsers(phase_cut)
                                                runtime, passed_pin = current.copy(), (phase, stamp)
                                            scope(runtime)
                                            if opened:
                                                from erp_sms_open_ingress import _open_ingress
                                                # The first admitted readiness query initializes the retained API pool.
                                                _open_ingress(lock, held)
                                            frozen = both(report, phase_cut)
                                            if opened:
                                                _open_ingress(lock, held)
                                            else:
                                                _public_maintenance(lock, held)
                                            both()
                                            guard()
                                            owned()
                                            if report is not None:
                                                require(gate_report is None and runtime['phase']=='RELEASE_STARTED')
                                                gate_report = deepcopy(frozen)
                                            if phase_cut is not None and prior_cut == ('GATES_PASSED', phase_cut[1]) and runtime['phase']=='GATES_PASSED':
                                                # Both the transition and its renewal were read by the same
                                                # paired SQL observer. A transition alone cannot arm a return.
                                                require(gate_return is None and gate_report is not None and not opened)
                                                require(callable(check_gate_files))
                                                gate_return = (phase_cut[1], phase_cut[2], gate_report, check_gate_files)
                                            return frozen

                                        check_gate_files = None

                                        def retain_gate_files(check):
                                            nonlocal check_gate_files
                                            require(check_gate_files is None and gate_report is not None and passed_pin is None)
                                            require(check() is None)
                                            check_gate_files = check

                                        def begin_enrollment_check():
                                            # Irreversible: the carrier review may append registry events.
                                            nonlocal gate_return
                                            require(gate_return is not None and not opened)
                                            gate_return = None

                                        live_pair.retain_gate_files = retain_gate_files
                                        live_pair.begin_enrollment_check = begin_enrollment_check
                                        live_pair()
                                        # Retain only lease-authenticated process identities. A
                                        # startup error before this point cannot supply them.
                                        require(late_pair is None and observed_pair is not None)
                                        late_pair = ((container, api_id), observed_pair, verified_browsers)
                                        return live_pair

                                    def publish_rebind():
                                        require(worker_identity() == pinned_worker and surrounding(container) == api_id)
                                        publish()
                                        live()
                                        return api_id, observe_api

                                    return live, publish_rebind

                                attempted = False

                                def stage_worker():
                                    nonlocal attempted
                                    require(not attempted and not failed and not acknowledged)
                                    attempted = True
                                    stopped()
                                    return _configuration_cut(lock=lock, session=started,
                                        plan_raw=config['plan_raw'], maintenance=config['maintenance'],
                                        mode='protected', action='release-worker-stage', release_deadline=deadline,
                                        release_input=dict(enrolledId=worker, stagedFleetSha256=fleet_digest,
                                            enrolledCutSha256=enrolled_cut, performance=performance()),
                                        replacement=(config_hash, stopped, acknowledge))

                                return started, stopped, gates_readback, stage_worker, performance, metadata['checksum'], stored, file_pin

                            return begin_release

                        return migrated, financial_admission

                    def finish():
                        nonlocal used
                        require(not used)
                        used = True
                        quiet = lease(target)
                        check(target, quiet)
                        graph = transport.render_graph(ENV_FILE, identity, ROOT)
                        require(transport.verify_control_graph(operation, graph)
                                == transport.verify_original_roles(identity, graph, pin['release']['operation']))
                        image, = json.loads(_docker('image', 'inspect', target['controlImage']))
                        args, env = _drained_command(session=target, identity=identity, graph=graph,
                            image_inspect=image, action='finish-migrations', after_retention=True,
                            retention_sha256=after['DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256'])
                        try:
                            _render_checkpoint(args, env, graph, identity)
                            require(_same_json(current_catalog(), reference))
                            check(target, quiet)
                            require(enrolled_seal() == initialized and census.stopped_ids('MUTATION_STARTED') == staged_ids)
                            observe = _finish_migrations_readback(lock=lock, session=target, identity=identity,
                                graph=graph, image_inspect=image, operator_commit=operator_commit,
                                deadline=deadline, mutation_deadline_ms=deadline_ms, census=census,
                                owner_args=args, owner_env=env)
                            check(target, quiet)
                            # No command reconstruction, retry or control output.
                            result = subprocess.run(args, cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
                            require(result.returncode == 0)
                        finally:
                            env.clear()
                        owned()
                        next_session = dict(target, phase='MIGRATIONS_APPLIED')
                        quiet = lease(next_session)
                        check(next_session, quiet)
                        beat = _sms_heartbeat(**common, session=next_session, plan_raw=config['plan_raw'],
                                              after_retention=True)
                        within_window()
                        require(beat() is True)
                        return after_transition(observe, quiet)

                    return finish

                return installation, reference.copy(), serve_custody, bind_finish

            return drain, comparison, compare_before, run

        # Keep the original coordination and advisory pins for a possible
        # closed-traffic rollback. Never rediscover these from a later session.
        def rollback_observer(session, owner_guard, baseline, holder, proof, channel, *, comparison_failed):
            from erp_sms_rollback_lease import _rollback_lease
            from erp_sms_dispatch_guard import _public_maintenance
            within_window()
            require(_same_json(session, dict(target, phase=session['phase'])) and
                    session['phase'] in ('MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED', 'GATES_PASSED'))
            gated = session['phase'] == 'GATES_PASSED'
            require(gated == (gate_return is not None))
            lease_options = {}
            if gated:
                require(late_pair is not None and stage_started and tuple(late_pair[2]) == ('frontend','frontend-green'))
                session_pin, journal_pin, original_report, gate_files = gate_return
                lease_options['return_report'] = original_report

            def verify_gate_prefix():
                if gated:
                    path = ROOT / 'reports/deploy/active-deployment.jsonl'
                    host.trusted(path)
                    info = path.lstat()
                    require((info.st_dev,info.st_ino,info.st_size,info.st_ctime_ns,info.st_mtime_ns) == journal_pin)

            def verify_closed(current):
                within_window()
                owner_guard()
                if gated and current['phase']=='GATES_PASSED':
                    require(gate_files() is None)
                    require(_private(host,ROOT/'reports/deploy/active-deployment-session.json',0o600,1024**2)[1] == session_pin)
                require(_sms_saved_plan(lock=lock, session=current, operator_commit=operator_commit,
                                        phase=current['phase']) == config['plan_raw'])
                require(_sms_checkpoint_retention(lock=lock, session=current, stage='AFTER_CHECKPOINT') == after)
                _public_maintenance(lock, held)
                owner_guard()
                within_window()

            rollback_history, rollback_files = history, files
            runtime_pin = pin

            def configuration(current):
                within_window()
                check_stage()
                require(config['mode'] == 'legacy' and not uncertain and 'protectedConfiguration' not in metadata
                        and current['phase'] in (session['phase'], 'ROLLBACK_STARTED')
                        and (stage_started == (runtime_pin is not pin)))
                rollback_history(current['phase'])
                rollback_files(current['phase'])
                rollback_history(current['phase'])
                within_window()

            verify_closed(session)
            from erp_sms_rollback_census import _rollback_census, _return_early, _return_enrolled
            early = (stage_started and initialized is None and stopped_pair is None
                     and session['phase'] == 'MUTATION_STARTED' and callable(early_witness))
            if comparison_failed:
                # A grant may be on disk. Only the original, failed pre-execution
                # continuation can reach this branch. Never infer it from a missing receipt.
                require(opened and not execution_entered and after_receipt is None and not stage_started
                        and session['phase'] == 'MUTATION_STARTED' and initialized is None
                        and stopped_pair is None and late_pair is None and early_witness is None)
                configuration(session)
                recheck()
            else:
                require(after_receipt is not None)
            require(not uncertain and config['mode'] == 'legacy'
                    and 'protectedConfiguration' not in metadata
                    and ((early or callable(stopped_pair)) if stage_started else session['phase'] == 'MUTATION_STARTED'))

            def prepare_return():
                nonlocal runtime_pin, rollback_files, rollback_history
                phase = session['phase']
                if not stage_started:
                    return recheck

                def guard():
                    check_stage()
                    unchanged()
                    verify_closed(session)
                    require(_private(host, coordination, 0o600, 64 * 1024**2)[1] == file_pin)

                def dispatch():
                    verify_gate_prefix()
                    if early:
                        return _configuration_cut(**dict(config, session=session, mode='legacy'),
                            action='early-rollback-carriers', approval=None, release_deadline=deadline)
                    return _configuration_cut(**dict(config, session=session, mode='protected'),
                        action='enrolled-rollback-carriers', approval=None, release_deadline=deadline)

                guard()
                if late_pair is not None:
                    from erp_sms_rollback_census import _stop_candidate
                    ids, actors, browsers = late_pair
                    require(not early and initialized is not None and phase in ('RELEASE_STARTED','GATES_PASSED'))
                    def stop_guard():
                        guard()
                        verify_gate_prefix()
                    def signed_stop(digest):
                        stop_guard()
                        require(enrolled_seal() == initialized)
                        approval = _configuration_cut(**dict(config, session=session, mode='protected'),
                            action='enrolled-rollback-carriers', approval=None, release_deadline=deadline,
                            release_input=dict(stopSha256=digest))
                        guard()
                        require(enrolled_seal() == initialized)
                        return approval

                    browser_stops = _stop_candidate(lock=lock, host=host, session=session, pin=pin,
                        baseline=baseline, ids=ids, actors=actors, browsers=deepcopy(browsers), identity=identity,
                        advisory_pid=advisory_pid, metadata=metadata, facts=facts, guard=stop_guard,
                        approve=signed_stop, deadline=deadline, **lease_options)
                quiet, checkpoint, *observed = _read_sms_lease(lock, session, identity, advisory_pid, phase=phase, **lease_options)
                require(_same_json(checkpoint, metadata) and observed == facts)
                if early:
                    runtime_pin, seal_guard, rollback_history = _return_early(session=session, pin=pin,
                        host=host, history=history, renew=renew, dispatch=dispatch, quiet=quiet,
                        guard=guard, witness=early_witness, baseline=baseline)
                else:
                    if late_pair is None:
                        def pair():
                            return stopped_pair(phase)
                    else:
                        # The prestart reader becomes permanently invalid at launch.
                        # The stop decisions never substitute for quiet SQL or for
                        # either authenticated terminal and its archived predecessor.
                        from erp_sms_rollback_census import _late_candidate_census
                        pair, closed_claims, terminals = _late_candidate_census(host=host, browser_stops=browser_stops,
                            session=session, pin=pin, baseline=baseline, database=identity,
                            ids=ids, actors=actors, guard=guard, quiet=quiet)
                    runtime_pin, seal_guard, rollback_history = _return_enrolled(session=session, pin=pin,
                        history=history, pair=pair, seal=enrolled_seal, initialized=initialized,
                        dispatch=dispatch, quiet=quiet, guard=guard)
                    if late_pair is not None:
                        require(closed_claims() == terminals)
                        runtime_pin['closedCandidate'] = [[list(actor) for actor in actors], list(terminals)]
                        runtime_pin['closedBrowsers'] = browser_stops

                def sealed_files(_phase):
                    seal_guard()

                rollback_files = sealed_files
                return quiet

            def readback(observe, census):
                checkpoint = observe()
                rollback = dict(session, phase='ROLLBACK_STARTED')
                verify_closed(rollback)
                if census is not None:
                    closed, during_exchange = census()
                    from erp_sms_drain_readback import _stopped_transport
                    from erp_sms_owner_sources import _source_guard
                    check_sources = _source_guard(plan_raw=config['plan_raw'], operator_commit=operator_commit,
                                                  lock=lock, session=rollback)

                    if stage_started:
                        from erp_sms_restored_surroundings import _restored_surroundings
                        mapping = _restored_surroundings(lock=lock, session=rollback, pin=runtime_pin,
                            baseline=baseline, closed=closed, guard=check_stage, deadline=deadline)

                    def transport_digest():
                        closed()
                        check_sources()
                        digest = mapping.stopped_transport() if stage_started else _stopped_transport(rollback, pin, deadline=deadline)
                        check_sources()
                        closed()
                        return digest

                    original_transport = transport_digest()
                    # Keep the original legacy cut or the exact sealed generation
                    # and return journal throughout the database exchange.
                    configuration(rollback)
                    from erp_sms_restore_child import _restore_child, _acknowledge_pair
                    from erp_sms_restore_commands import _restore_commands
                    graph = transport.render_graph(ENV_FILE, identity, ROOT)
                    roles = transport.verify_control_graph(operation, graph)
                    require(transport.verify_original_roles(identity, graph, pin['release']['operation']) == roles)
                    image, = json.loads(_docker('image', 'inspect', rollback['controlImage']))
                    commands = _restore_commands(session=rollback, identity=identity, pin=pin,
                        checkpoint=checkpoint, metadata=metadata, facts=facts, graph=graph,
                        image_inspect=image, after=after)
                    try:
                        for args, env in commands:
                            verify_closed(rollback)
                            _render_checkpoint(args, env, graph, identity)
                        verify_closed(rollback)
                    finally:
                        for _, env in commands:
                            env.clear()
                    from erp_sms_restore_identity import _restore_identity
                    from erp_sms_restore_journal import _restore_journal
                    from erp_sms_exchange_holder import _exchange_observer
                    from erp_sms_restore_enrollment import _restore_enrollment
                    require(holder.pid == advisory_pid)
                    compare_holder = _exchange_observer(channel, holder, check_stage, deadline)
                    from erp_sms_restore_catalog import _restore_catalog
                    catalog_readback = _restore_catalog(lock=lock, guard=check_stage, holder=holder,
                        proof=proof, identity=identity, pin=pin, session=rollback, checkpoint=checkpoint,
                        facts=facts, file_pin=file_pin, deadline=deadline)
                    expected_child = tuple(commands[0][0])

                    def originals():
                        values = []
                        for path in (host.POSTGRES_PIN, host.SCRIPTS / 'native-recovery.json'):
                            _, stamp = _private(host, path, 0o600, 16384)
                            _, raw = host.owner.read_state(path)
                            require(_private(host, path, 0o600, 16384)[1] == stamp)
                            values.append((stamp, raw))
                        return values

                    saved = originals()
                    ingress = host.ingress_evidence(saved[1][1])
                    require(originals() == saved)
                    sample = _restore_identity(lock=lock, guard=owner_guard, holder=holder,
                        proof=proof, identity=identity, session=rollback, facts=facts,
                        file_pin=file_pin, deadline=deadline)
                    consumed = False

                    def during_child():
                        within_window()
                        check_stage()
                        require(holder.pid == advisory_pid and holder.poll() is None)

                    def files_promoted(pending_stamp, running, cid):
                        nonlocal consumed
                        require(not consumed)
                        consumed = True

                        # During exchange the application database is fenced.
                        # Check the owner channel and query postgres only.
                        def read():
                            within_window()
                            return _restore_journal(lock=lock, guard=check_stage, session=rollback,
                                identity=identity, pin=pin, checkpoint=checkpoint, metadata=metadata,
                                facts=facts, file_pin=file_pin, deadline=deadline)

                        original = read()
                        require(original[3] == pending_stamp and running())
                        derive = _restore_enrollment(host=host, session=rollback, identity=identity, pin=pin,
                            metadata=metadata, journal=original, original_pin=saved[0][1],
                            original_enrollment=saved[1][1], ingress=ingress)
                        require(originals() == saved)
                        promoted = sample(original[3])
                        require(read() == original)
                        compare_holder(b'F', original[3][1])
                        require(read() == original and originals() == saved)

                        from erp_sms_exchange_archive import _archive_exchange
                        archive = _archive_exchange(lock=lock, guard=check_stage, holder=holder,
                            proof=proof, session=rollback, identity=identity, pin=pin, saved=saved,
                            originals=originals, journal=original, read=read, deadline=deadline)

                        def before_ack():
                            during_child()
                            require(running())
                            during_exchange(cid)
                            configuration(rollback)
                            archive()
                            require(read() == original and originals() == saved)
                            require(running())

                        ready = _acknowledge_pair(host=host, operation=operation, journal=original,
                            proof=proof, running=running, guard=before_ack)

                        def retained():
                            archive()
                            ready()

                        retained()

                        def database_promoted(rollback_child):
                            require(type(rollback_child) is subprocess.Popen and rollback_child.returncode == 0
                                    and tuple(rollback_child.args) == expected_child)
                            retained()
                            check_stage()
                            within_window()
                            from erp_sms_checkpoint_marker import _DIRECTORY
                            pending = _DIRECTORY / 'pending-restore.json'
                            record, stamp = _private(host, pending, 0o600, 1024**2)
                            result = derive(database_promoted=promoted, record=record)
                            compare_holder(b'D', stamp[1])
                            require(_private(host, pending, 0o600, 1024**2)[1] == stamp
                                    and originals() == saved)
                            within_window()
                            check_stage()
                            pin_bytes, enrollment_bytes, compare = result
                            retained()
                            transferred, installed_catalog, finalize_observer = catalog_readback(
                                rollback_child=rollback_child, compare=compare, promoted=(record, stamp))
                            accepted = False

                            def installed():
                                nonlocal accepted
                                require(not accepted)
                                accepted = True
                                retained()
                                import native_postgres as pg
                                within_window()
                                check_stage()
                                current = originals()
                                observed = pg.verify()
                                compare(pin_bytes=current[0][1], enrollment_bytes=current[1][1],
                                        observed=observed, ingress=host.ingress_evidence(current[1][1]))
                                require(originals() == current and _private(host, pending, 0o600, 1024**2)[1] == stamp)
                                retained()
                                installed_catalog()
                                retained()
                                require(originals() == current)
                                compare_holder(b'P', stamp[1])
                                retained()
                                require(originals() == current and pg.verify() == observed)
                                within_window()
                                check_stage()
                                return observed

                            attempted = False

                            def install():
                                nonlocal attempted
                                require(not attempted)
                                attempted = True
                                from erp_sms_exchange_install import _install_exchange

                                def fence():
                                    within_window()
                                    retained()
                                    require(rollback_child.returncode == 0 and tuple(rollback_child.args) == expected_child)
                                    closed()
                                    _public_maintenance(lock, held)
                                    transferred()
                                    retained()
                                    within_window()

                                observed = _install_exchange(lock=lock, session=rollback, identity=identity, saved=saved,
                                    originals=originals, retained=retained, record=record, stamp=stamp,
                                    pin_bytes=pin_bytes, enrollment_bytes=enrollment_bytes, installed=installed,
                                    guard=fence, deadline=deadline)
                                from erp_sms_promoted_archive import _archive_promoted
                                finish_archive = _archive_promoted(lock=lock, session=rollback, proof=proof,
                                    retained=retained, originals=originals, saved=saved, record=record, stamp=stamp,
                                    observed=observed, rollback_child=rollback_child, guard=fence, deadline=deadline)
                                finalize_check = finalize_observer()
                                refreshed = transport.render_graph(ENV_FILE, observed, ROOT)
                                require(transport.verify_control_graph(operation, refreshed) == roles
                                        == transport.verify_original_roles(observed, refreshed, pin['release']['operation']))
                                control, = json.loads(_docker('image', 'inspect', rollback['controlImage']))
                                args, env = _drained_command(session=rollback, identity=observed, graph=refreshed,
                                    image_inspect=control, action='finalize-558', after_retention=True,
                                    retention_sha256=after['DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256'])
                                try:
                                    require(args == commands[1][0] and all(env[k] == v for k, v in after.items()))
                                    _render_checkpoint(args, env, refreshed, observed)
                                    configuration(rollback)
                                    fence()
                                    final, _ = _restore_child(lock=lock, session=rollback, command=(args, env),
                                        deadline=deadline, check=during_child, host=host)
                                finally:
                                    env.clear()
                                verify_runtime = finalize_check(finalize_child=final)

                                def finalized():
                                    retained()
                                    closed()
                                    verify_closed(rollback)
                                    configuration(rollback)

                                finalized()
                                require(transport_digest() == original_transport)
                                finish_archive(finalize_child=final, closed=finalized)
                                finalized()

                                # Bind while fully stopped. Starting the old Worker
                                # invalidates closed(), but never the maintenance,
                                # source, lease or original owner requirements.
                                def runtime_guard():
                                    retained()
                                    check_sources()
                                    verify_closed(rollback)
                                    configuration(rollback)

                                if after_receipt is not None:
                                    # The signed-off installation belongs to the source
                                    # database. Never regenerate it using the restored OID.
                                    from erp_sms_source_socket import _serve_source
                                    installation, reference, stored = after_receipt
                                    source = {key: identity[key] for key in
                                              ('database', 'databaseOid', 'systemIdentifier',
                                               'operator', 'peerRole', 'auth')}

                                    def restored_source():
                                        finalized()
                                        verify_runtime()
                                        require(source['databaseOid'] == pin['release']['oid']
                                                and observed['databaseOid'] != source['databaseOid']
                                                and source['systemIdentifier'] == observed['systemIdentifier']
                                                and hashlib.sha256(installation).hexdigest() == stored)
                                        finalized()
                                        return deepcopy((source, metadata, reference))

                                    restored_source()
                                    receipt = _serve_source(lock=lock, deadline=deadline,
                                        custody_source=restored_source, installation=installation,
                                        reference=reference, stage=stage, terminal_checksum=metadata['checksum'],
                                        terminal_ms=deadline_ms, restored_oid=observed['databaseOid'])
                                    require(receipt == stored)
                                    restored_source()
                                    stage[1](b'HELD\n')
                                    finalized()

                                from erp_sms_restored_worker import _restored_worker
                                observe_worker = _restored_worker(lock=lock, session=rollback,
                                    pin=runtime_pin, observed=observed, facts=tuple(facts), holder=holder,
                                    proof=proof, guard=runtime_guard, deadline=deadline,
                                    baseline=baseline, closed=finalized, verify_runtime=verify_runtime)
                                from erp_sms_restored_launch import _restored_launch
                                launch = _restored_launch(lock=lock, session=rollback, pin=runtime_pin,
                                    observed=observed, baseline=baseline, worker=observe_worker,
                                    guard=runtime_guard, closed=finalized, deadline=deadline,
                                    verify_runtime=verify_runtime)
                                # Only this original recovery attempt can start the
                                # pinned carriers. The result still requires a separate
                                # terminal decision before any public traffic.
                                from erp_sms_restored_health import _restored_health
                                pair = launch()
                                health, retained_reports = _restored_health(lock=lock, session=rollback,
                                    observed=observed, pin=runtime_pin, pair=pair, deadline=deadline,
                                    checkpoint_hash=metadata['checksum'])
                                from erp_sms_restored_health import _continuity, _restored_sample
                                from erp_sms_completed_readback import _restored_terminal
                                from erp_sms_publication import _publish_restored
                                from erp_sms_open_ingress import _open_ingress
                                actors = pair()

                                def sample():
                                    within_window()
                                    owner_guard()
                                    check_sources()
                                    require(_private(host, coordination, 0o600, 64 * 1024**2)[1] == file_pin)
                                    if stage_started:
                                        rollback_files(rollback['phase'])
                                    state = _restored_sample(host, runtime_pin['fleet'], rollback['rollbackReleaseSet']['postgres'],
                                                             actors, operation)
                                    native = originals()
                                    owner_guard()
                                    within_window()
                                    return state, native

                                def closed_health():
                                    runtime_guard()
                                    require(pair() == actors)
                                    report = health()
                                    host.verify_rollback_report(dict(id=operation, release=rollback['releaseId'],
                                        checksum=metadata['checksum']), report, rollback['targetCommit'])
                                    require(pair() == actors)
                                    runtime_guard()

                                stable = _continuity(sample, closed_health)

                                def active():
                                    stable()
                                    retained_reports()
                                    require(_sms_saved_plan(lock=lock, session=rollback, operator_commit=operator_commit,
                                                            phase='ROLLBACK_STARTED') == config['plan_raw'])

                                def opened():
                                    stable()
                                    _open_ingress(lock, held)
                                    stable()

                                terminal = _restored_terminal(lock=lock, guard=stable, actors=actors,
                                    holder=holder, proof=proof, observed=observed, session=rollback,
                                    facts=tuple(facts), checkpoint=checkpoint, reports=retained_reports,
                                    health=health, history=rollback_history, deadline=deadline)
                                dispatched = False

                                def publish_restored():
                                    nonlocal dispatched
                                    require(not dispatched)
                                    dispatched = True
                                    return _publish_restored(lock=lock, session=rollback, identity=observed,
                                        pin=runtime_pin, candidate=runtime_pin['fleet']['backend']['container'], retained=after,
                                        deadline=deadline, closed=closed_health, active=active,
                                        live_pair=opened, terminal=terminal)

                                return publish_restored

                            return install

                        return database_promoted

                    # Keep both renderings private. Only the original child
                    # may trigger the journal acknowledgement and the install.
                    fresh = _restore_commands(session=rollback, identity=identity, pin=pin,
                        checkpoint=checkpoint, metadata=metadata, facts=facts, graph=graph,
                        image_inspect=image, after=after)
                    try:
                        require(tuple(fresh[0][0]) == expected_child)
                        _render_checkpoint(*fresh[0], graph, identity)
                        configuration(rollback)
                        verify_closed(rollback)
                        closed()
                        child, promoted = _restore_child(lock=lock, session=rollback, command=fresh[0],
                            deadline=deadline, check=during_child, host=host, on_exchange=files_promoted)
                    finally:
                        for _, env in fresh:
                            env.clear()
                    return promoted(child)()

            used = False

            def recover():
                nonlocal used
                require(not used)
                used = True
                quiet = prepare_return()
                configuration(session)
                census = _rollback_census(lock=lock, guard=owner_guard, session=session,
                    identity=identity, pin=pin, baseline=baseline, started=facts[0], deadline=deadline,
                    returned=runtime_pin if stage_started else None)
                observe = _rollback_lease(lock=lock, guard=owner_guard, advisory_pid=advisory_pid,
                    identity=identity, pin=pin, session=session, facts=tuple(facts), file_pin=file_pin, deadline=deadline)

                def before_transition():
                    configuration(session)
                    verify_closed(session)
                    census.verify()
                    quiet()
                    within_window()

                execute(session, 'begin-rollback-558', after, before_transition, **lease_options)
                return readback(observe, census)

            return recover

        return target, reserve_sms, rollback_observer

    return current, begin
