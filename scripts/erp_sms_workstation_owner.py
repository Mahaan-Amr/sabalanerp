"""Private workstation coordination. The systemd launch belongs to the caller."""
from contextlib import contextmanager
import os
from pathlib import Path
import re
import subprocess
import threading
import time

import erp_sms_source_relay as relay


@contextmanager
def _workstation_owner(*, operator_commit, operation, target, manifest_digest, registry_digest,
                       maintenance, comparison, unit_digest):
    """Yield one synchronous continuation only after the private SSH listener is ready."""
    def require(ok):
        if not ok:
            raise RuntimeError('ERP_SMS_WORKSTATION_HOLD')

    owner = os.getpid(), threading.current_thread()
    here = Path(__file__).resolve(strict=True)
    root = here.parents[1]

    def reviewed():
        require((os.getpid(), threading.current_thread()) == owner
                and here == root / 'scripts/erp_sms_workstation_owner.py'
                and Path(relay.__file__).resolve(strict=True) == here.with_name('erp_sms_source_relay.py'))
        relay._reviewed(operator_commit)
        raw = subprocess.check_output(
            ['git', '--no-replace-objects', 'show', operator_commit + ':scripts/erp_sms_workstation_owner.py'],
            cwd=root, stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
        require(raw == here.read_bytes())

    try:
        require(os.name == 'nt' and re.fullmatch('[a-f0-9]{40}', operator_commit)
                and re.fullmatch('[a-f0-9]{64}', unit_digest))
        reviewed()
        _, issue_for_maintenance = relay._pre_drain_scope(
            operator_commit=operator_commit, operation=operation, target=target,
            manifest_digest=manifest_digest, registry_digest=registry_digest,
            maintenance=maintenance, comparison=comparison)
        reviewed()
        command = relay._command(operator_commit, False, (operation, target, unit_digest), watch=True)
        # Outer SSH lifetime only. Never renew the owner's lease or the
        # shorter observation, transaction and custody deadlines here.
        deadline = time.monotonic() + 1200 + 900
        expired = threading.Event()
        child = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                 stderr=subprocess.DEVNULL, close_fds=True, bufsize=0,
                                 creationflags=subprocess.CREATE_NO_WINDOW)
    except Exception:
        raise RuntimeError('ERP_SMS_WORKSTATION_HOLD') from None

    with child:
        active = used = complete = False

        def timeout():
            expired.set()
            child.kill()

        def live():
            require((os.getpid(), threading.current_thread()) == owner and not expired.is_set()
                    and time.monotonic() < deadline and not child.stdin.closed)

        def frame(line):
            live()
            require(child.stdout.readline(len(line) + 1) == line)
            live()
            # DONE can already be followed by a clean remote exit. Earlier
            # messages must still belong to the same live watcher.
            if line != b'DONE\n':
                require(child.poll() is None)

        def coordinate():
            nonlocal used, complete
            require(active and not used and (os.getpid(), threading.current_thread()) == owner)
            used = True
            try:
                frame(b'BEFORE\n')
                reviewed()
                live()
                require(child.poll() is None)
                checksum = issue_for_maintenance()
                require(type(checksum) is str and re.fullmatch('[a-f0-9]{64}', checksum))
                frame(b'AFTER\n')
                reviewed()
                live()
                require(child.poll() is None)
                stored = relay._retain_live_sms_source(operator_commit=operator_commit, operation=operation,
                                                       target=target, checkpoint_sha256=checksum)
                require(type(stored) is str and re.fullmatch('[a-f0-9]{64}', stored))
                live()
                terminal = child.stdout.readline(25)
                require(re.fullmatch(rb'TERMINAL [1-9][0-9]{12}\n', terminal))
                terminal_ms = int(terminal[9:-1])
                require(0 < terminal_ms - time.time_ns() // 1_000_000 <= 900000)
                reviewed()
                live()
                require(child.poll() is None)
                latest = relay._relay(operator_commit, (operation, target, checksum), terminal_pin=stored,
                                      terminal_ms=terminal_ms)
                require(type(latest) is str and re.fullmatch('[a-f0-9]{64}', latest))
                frame(b'DONE\n')
                require(child.stdout.read(1) == b'')
                live()
                require(child.wait() == 0)
                live()
                complete = True
            except Exception:
                raise RuntimeError('ERP_SMS_WORKSTATION_HOLD') from None

        timer = threading.Timer(max(0, deadline - time.monotonic()), timeout)
        timer.daemon = True
        try:
            timer.start()
            frame(b'LISTEN\n')
            active = True
            yield coordinate
            require(complete)
        finally:
            active = False
            timer.cancel()
            if timer.ident is not None:
                timer.join()
            # Never signal systemd or close the watcher's stdin to drive
            # its protocol. Reap only this SSH child before closing its pipes.
            if child.poll() is None:
                child.kill()
            child.wait()
