"""One private rehearsal under the original deployment owner. No traffic or release entry point."""
from contextlib import contextmanager, ExitStack
import hashlib
import json
import signal
import threading
from time import monotonic
from types import SimpleNamespace

from docker_engine_controller import Journal, require
import native_cert_mounts
import native_checkpoint
import native_handoff
from native_handoff import digest
import native_host_install as install
import native_host_packages
import native_ingress_install
import native_owner_bridge
import native_physical
import native_private_start
import native_provision
import native_source_close
import native_source_fence


VALIDATION_SECONDS = 60


def _require_free_timer():
    require(threading.current_thread() is threading.main_thread()
            and hasattr(signal, 'setitimer')
            and signal.getitimer(signal.ITIMER_REAL) == (0, 0)
            and signal.getsignal(signal.SIGALRM) == signal.SIG_DFL
            and signal.SIGALRM not in signal.pthread_sigmask(signal.SIG_BLOCK, set()))


@contextmanager
def _validation_timer():
    _require_free_timer()
    expired = False

    def interrupt(*_):
        nonlocal expired
        expired = True
        raise RuntimeError('Private validation timed out')

    def check_time():
        require(not expired and monotonic() < deadline)

    previous = signal.signal(signal.SIGALRM, interrupt)
    try:
        deadline = monotonic() + VALIDATION_SECONDS
        signal.setitimer(signal.ITIMER_REAL, VALIDATION_SECONDS)
        yield deadline, check_time
    finally:
        try:
            signal.setitimer(signal.ITIMER_REAL, 0)
        finally:
            signal.signal(signal.SIGALRM, previous)


def _hash(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def validate_private(bridge, token, operator, *, directory, image, backup_host, maximum_bytes):
    """Trusted in-process operator only.

    Requires the main thread with unblocked, unused SIGALRM and ITIMER_REAL.
    evidence(bridge, supervisor, gate) runs the original two-host storage or
    signed chain check against these exact inputs and returns its live digest.
    validate(verify, deadline, private) must bound all private probes by the supplied
    monotonic deadline and poll verify. Late results cannot authorize reset.
    post_overlap(private, proof, check_time) may stop the private copy only
    after successful overlap teardown, under the same validation deadline.
    aborted_before_cutover must prove the private copy is isolated and no
    handoff occurred. The caller retains maintenance and recovery throughout.
    """
    with prepared_source(bridge, token, operator, directory=directory, image=image,
                         backup_host=backup_host, maximum_bytes=maximum_bytes) as prepared:
        host, supervisor, site, binding, proof, private, check = prepared
        owner = supervisor.owner
        release, commit = binding[-2:]
        with ExitStack() as validation:
            with native_handoff.overlap(host, supervisor, site, *binding, closure=proof) as verify:
                # Arm only after capture and private startup, through overlap teardown.
                deadline, check_time = validation.enter_context(_validation_timer())

                def bounded_verify():
                    check_time()
                    verify()
                    check_time()

                require(operator.validate(bounded_verify, deadline, private) is True)
                bounded_verify()
            check_time()
            check()
            check_time()
            operator.post_overlap(private, proof, check_time)
            check_time()
            require(site.aborted_before_cutover(owner, release, commit) is True)
            check_time()
            proof.abort(check_time=check_time)
            check()
            check_time()


@contextmanager
def prepared_source(bridge, token, operator, *, directory, image, backup_host, maximum_bytes):
    """Keep the original maintenance owner, journal, source fence and closure alive."""
    require(type(bridge) is native_owner_bridge._Bridge)
    _require_free_timer()
    host, operation = bridge.host, bridge._operation
    release, commit = bridge._release, bridge._commit
    with bridge.begin(token) as supervisor, native_source_fence.SourceFence(
            supervisor, bridge.containers) as fence:
        owner = supervisor.owner
        source = supervisor.renew
        monitor = (lambda: fence.fenced(owner, release, commit), digest(fence.boundary))
        supervisor.fence = monitor

        def check():
            with supervisor.lock:
                require(supervisor.fence is monitor and supervisor.renew is source
                        and supervisor.owner == owner and supervisor.thread.is_alive()
                        and not supervisor.transferred and source._host is host)
                supervisor.check()

        check()
        with Journal(install.STATE, operation) as journal:
            try:
                args = host, journal, supervisor
                rows, owner_sha = install._history(*args)
                require(len(rows) == 1 and rows[0]['phase'] == 'BEGIN')

                def record(phase, **details):
                    check()
                    require(install._history(*args) == (rows, owner_sha))
                    journal.record(phase, **details)
                    current, observed = install._history(*args)
                    require(observed == owner_sha and current[:-1] == rows
                            and current[-1]['phase'] == phase and current[-1]['operation'] == operation
                            and all(current[-1][k] == v for k, v in details.items()))
                    rows.append(current[-1])

                remote = native_checkpoint.Checkpoint(supervisor, backup_host)
                for gate in ('both-storage-hosts', 'signed-host-package-chain'):
                    check()
                    evidence = digest(operator.evidence(bridge, supervisor, gate))
                    record(gate, sha256=evidence)
                review = (install.reuse_review(directory) if install.MASK.is_symlink()
                          else native_host_packages.review_host(directory))
                require(review['verified'] is True)
                record('host-package-review', sha256=_hash(review))
                backup = native_physical.PhysicalBackup(source, maximum_bytes)
                private = native_private_start.PrivateStart(backup, bridge.pin)
                site = SimpleNamespace(
                    fenced=fence.fenced, source_fence=fence, remote_checkpoint=remote.remote_checkpoint,
                    source_inventory=source.source_inventory, source_quiet=source.source_quiet,
                    capture=backup.capture, verify_backup=backup.verify_backup,
                    start_private=private.start_private, destination_inventory=private.destination_inventory,
                    aborted_before_cutover=operator.aborted_before_cutover)
                with supervisor.lock:
                    check()
                    inventory = digest(source._inventory())
                checkpoint = digest(remote.remote_checkpoint(owner, release, commit, inventory, check))
                require(checkpoint == source._checkpoint_digest.hex())
                record('HOST_INSTALL_INTENT')
                install.install_host_packages(*args, directory)
                check()
                pin = bridge.pin
                journal.record('POSTGRES_PROVISION_INTENT', sha256=_hash(pin))
                native_provision.provision(*args, pin, image, bridge.password)
                native_cert_mounts.provision(*args)
                native_ingress_install.install(*args)
                with supervisor.lock:
                    check()
                    require(source._inventory() == inventory)
                require(remote.remote_checkpoint(owner, release, commit, inventory, check) == checkpoint)
                check()
                # The operations tree may differ from the serving application.
                # Preserve the frozen checkout and stage only the two pinned overlays.
                import native_postgres_transport as transport
                from pathlib import Path
                import stat
                runtime = Path('/etc/sabalan-runtime')
                require(runtime.resolve(strict=True) == runtime)
                info = runtime.lstat()
                require(info.st_uid == info.st_gid == 0 and stat.S_ISDIR(info.st_mode)
                        and stat.S_IMODE(info.st_mode) == 0o700)
                for path in transport.pinned_overlays(Path(__file__).resolve().parents[2]):
                    check()
                    file = Path(path)
                    content = file.read_bytes()
                    require(hashlib.sha256(content).hexdigest() == transport.OVERLAYS[file.name])
                    native_provision._write(runtime / file.name, content, 0o600)
                transport.pinned_overlays()
                check()
                journal.record('CHECKPOINT_REVERIFIED', sha256=checkpoint)
                binding = pin, operation, token, release, commit
                proof = native_source_close.close(*args, site, *binding)
                yield host, supervisor, site, binding, proof, private, check
            except BaseException:
                journal.record('CONTROLLED_RECOVERY', unresolved=True)
                raise
            finally:
                # The borrowed supervisor exits after the runtime lock is released.
                with supervisor.lock:
                    supervisor.fence = None
