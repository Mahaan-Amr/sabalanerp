"""Private workstation coordination. The systemd launch belongs to the caller."""
from contextlib import contextmanager
import os
import hashlib
import json
from pathlib import Path
import re
import subprocess
import threading
import time

import erp_sms_source_relay as relay


def _review_selector(line):
    match = re.fullmatch(rb'REVIEW ([a-f0-9]{64}) ([a-z-]+) ([a-z-]+)\n', line)
    relay._require(match)
    operation, command, kind = (item.decode('ascii') for item in match.groups())
    relay._require((kind == 'installation-gate' and command in {
        'installation-preflight','installation-inventory','installation-drain-check','installation-drain',
        'installation-drained','installation-prepare','installation-stage','installation-initialize'}) or
        (kind == 'installation-staged' and command == 'installation-stage') or
        (command == 'installation-initialize' and kind in {'installation','initial','installation-completion'}) or
        ((kind == 'enrolled-return' and command == 'enrolled-rollback-carriers') or
        (kind == 'early-return' and command == 'early-rollback-carriers')))
    return operation, command, kind


def _forward_reviews(primary, backup, selector, live):
    operation, command, kind = selector
    nonces = set()

    def exact(size):
        data = bytearray(size)
        view = memoryview(data)
        while view:
            live()
            count = primary.stdout.readinto(view)
            relay._require(count and count > 0)
            view = view[count:]
        return data

    def forward(stream, data):
        view = memoryview(data)
        while view:
            live()
            n = stream.write(view)
            relay._require(n and n > 0)
            view = view[n:]
        stream.flush()

    for _ in range(2):
        live()
        raw = backup.stdout.readline(1025)
        challenge = json.loads(raw.decode('ascii'))
        nonce = challenge['nonce']
        relay._require(len(raw) <= 1024 and re.fullmatch('[a-f0-9]{64}', nonce) and nonce not in nonces and
            challenge == dict(format='sabalan-biometric-observe/v1',operationId=operation,
                              command=command,kind=kind,nonce=nonce) and
            raw == (json.dumps(challenge,separators=(',',':'))+'\n').encode())
        nonces.add(nonce)
        forward(primary.stdin, raw)
        length = int.from_bytes(exact(4), 'big')
        relay._require(0 < length <= 34*1024**2)
        reply = exact(length)
        try:
            relay._require(reply[-1] == 10 and reply.count(10) == 1)
            forward(backup.stdin,reply)
        finally:
            reply[:] = bytes(length)
    live()


def _issuer_command(commit):
    # Derive the complete dependency list from the reviewed build definition.
    # No runtime path or command comes from the transfer account.
    relay._reviewed(commit)
    def source(name):
        return subprocess.check_output(['git','--no-replace-objects','show',commit+':'+name],
                                       cwd=relay._ROOT,stderr=subprocess.DEVNULL,timeout=10)
    build = source('scripts/build-qa-backup-host-pack.mjs').decode('utf8')
    listing = build.split('const independentReaders=[',1)[1].split('];',1)[0]
    modules = [line.strip().removesuffix(',').strip("'") for line in listing.splitlines() if line.strip()]
    names = ('erp_sms_admin_channel','erp_biometric_backup_pipe','erp_worker_custody','erp_legacy_archive','erp_sms_custody',
             'independent_drill_restore','independent_drill_bootstrap','independent_drill_seed')
    relay._require(modules == sorted(set(modules)) and all(
        re.fullmatch(r'(?:deploy|backend)/scripts/[a-zA-Z0-9_-]+\.mjs', name) for name in modules))
    modules.extend('deploy/scripts/'+name+'.py' for name in names)
    pins = {name:hashlib.sha256(source(name)).hexdigest() for name in modules}
    start = {name:pins['deploy/scripts/'+name+'.py'] for name in names[:2]}
    root = '/root/sabalan-recovery-private/biometric-owner-'+commit+'/deploy/scripts'

    def command(selector):
        return relay._ssh_bootstrap(root,start,names[1],'_launch_review',(commit,pins,*selector),True)
    return command


def _binding(pipe):
    line = pipe.readline(72)
    relay._require(re.fullmatch(rb'BOUND [a-f0-9]{64}\n', line))
    return line[6:-1].decode('ascii')


def _send_pc03(pipe, pc03):
    packet = bytearray(4098)
    try:
        relay._require(type(pc03) is bytearray and 0 < len(pc03) <= 4096)
        packet[:2] = len(pc03).to_bytes(2, 'big')
        packet[2:2+len(pc03)] = pc03
        relay._require(pipe.write(packet) == len(packet))
        pipe.flush()
    finally:
        packet[:] = bytes(len(packet))
        if type(pc03) is bytearray:
            pc03[:] = bytes(len(pc03))


@contextmanager
def _workstation_owner(*, operator_commit, operation, target, manifest_digest, registry_digest,
                       maintenance, comparison, unit_digest, pc03, installation_approval):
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
        release = (operator_commit,operation,target,manifest_digest,registry_digest,maintenance,comparison,installation_approval)
        issuer = _issuer_command(operator_commit)
        command = relay._command(operator_commit, False, (operation, target, unit_digest, release), watch=True)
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
        stop = threading.Event()
        watcher = None

        def timeout():
            expired.set()
            child.kill()

        def live():
            require((os.getpid(), threading.current_thread()) == owner and not expired.is_set()
                    and time.monotonic() < deadline and not child.stdin.closed)

        def read_stage():
            while True:
                live()
                line = child.stdout.readline(160)
                if not line.startswith(b'REVIEW '):
                    return line
                selector = _review_selector(line)
                with subprocess.Popen(issuer(selector),stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                        stderr=subprocess.DEVNULL,close_fds=True,bufsize=0,
                        creationflags=subprocess.CREATE_NO_WINDOW) as backup:
                    def expire_review():
                        timeout()
                        backup.kill()
                    limit = threading.Timer(149 if selector[1] == 'installation-prepare' else 29,expire_review)
                    try:
                        limit.start()
                        _forward_reviews(child,backup,selector,live)
                        require(backup.stdout.read(1) == b'' and backup.wait(timeout=2) == 0)
                    finally:
                        limit.cancel()
                        limit.join()
                        if backup.poll() is None:
                            backup.kill()
                live()
                require(child.stdin.write(b'REVIEWED\n') == 9)
                child.stdin.flush()

        def frame(line):
            live()
            require(read_stage() == line)
            live()
            # DONE can already be followed by a clean remote exit. Earlier
            # messages must still belong to the same live watcher.
            if line not in (b'DONE\n', b'HELD\n'):
                require(child.poll() is None)

        def coordinate(service=None):
            nonlocal used, complete, watcher
            require(active and not used and (os.getpid(), threading.current_thread()) == owner)
            used = True
            try:
                if service is not None:
                    # Fail promptly even if systemd rejects the launch before
                    # the owner connects. This watcher may reap only its own SSH.
                    def watch_launch():
                        while not stop.wait(0.5):
                            if service.poll() not in (None, 0):
                                timeout()
                                return

                    watcher = threading.Thread(target=watch_launch, daemon=True)
                    watcher.start()
                frame(b'PC03\n')
                live()
                _send_pc03(child.stdin, pc03)
                from io import BytesIO
                binding = _binding(BytesIO(read_stage()))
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
                terminal = read_stage()
                match = re.fullmatch(rb'RESTORED ([1-9][0-9]{12}) ([1-9][0-9]{0,9})\n', terminal)
                restored_oid = None
                if match:
                    terminal_ms = int(match[1])
                    restored_oid = match[2].decode('ascii')
                else:
                    require(re.fullmatch(rb'TERMINAL [1-9][0-9]{12}\n', terminal))
                    terminal_ms = int(terminal[9:-1])
                require(0 < terminal_ms - time.time_ns() // 1_000_000 <= 900000)
                reviewed()
                live()
                require(child.poll() is None)
                latest = relay._relay(operator_commit, (operation, target, checksum), terminal_pin=stored,
                                      terminal_ms=terminal_ms, restored_oid=restored_oid)
                require(type(latest) is str and re.fullmatch('[a-f0-9]{64}', latest))
                if restored_oid is not None:
                    require(latest == stored)
                    frame(b'HELD\n')
                else:
                    frame(b'DONE\n')
                require(child.stdout.read(1) == b'')
                live()
                require(child.wait() == 0)
                live()
                # A verified hold is never a successful software release.
                require(restored_oid is None)
                complete = True
                return binding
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
            stop.set()
            if watcher is not None and watcher.ident is not None:
                watcher.join()
            timer.cancel()
            if timer.ident is not None:
                timer.join()
            # Never signal systemd or close the watcher's stdin to drive
            # its protocol. Reap only this SSH child before closing its pipes.
            if child.poll() is None:
                child.kill()
            child.wait()


def _run_reviewed_release(*, operator_commit, operation, target, manifest_digest, registry_digest,
                          maintenance, comparison, installation_approval, pc03):
    relay._require(type(pc03) is bytearray)
    try:
        relay._require(0 < len(pc03) <= 4096)
        return _launch_reviewed(operator_commit=operator_commit, operation=operation, target=target,
            manifest_digest=manifest_digest, registry_digest=registry_digest, maintenance=maintenance,
            comparison=comparison, installation_approval=installation_approval, pc03=pc03)
    finally:
        pc03[:] = bytes(len(pc03))


def _launch_reviewed(*, operator_commit, operation, target, manifest_digest, registry_digest,
                     maintenance, comparison, installation_approval, pc03):
    """Single protected attempt for the published 558 to 560 selection. No CLI."""
    relay._reviewed(operator_commit)
    relay._require(re.fullmatch('[a-f0-9]{64}', installation_approval))
    scope = (operator_commit, operation, target, manifest_digest, registry_digest,
             maintenance, comparison, installation_approval)
    unit = hashlib.sha256(json.dumps(scope, separators=(',', ':')).encode('ascii')).hexdigest()
    with _workstation_owner(operator_commit=operator_commit, operation=operation, target=target,
            manifest_digest=manifest_digest, registry_digest=registry_digest, maintenance=maintenance,
            comparison=comparison, unit_digest=unit, pc03=pc03, installation_approval=installation_approval) as coordinate:
        # The authenticated observer has released its pre-drain FD9 and
        # confirmed LISTEN. Pass only public IDs and reviewed content pins.
        modules = relay._operator_modules(operator_commit)
        pins = relay._pins(operator_commit, modules)
        root = '/var/lib/sabalan-blue-green/operator-' + operator_commit + '/deploy/scripts'
        command = relay._ssh_bootstrap(root, pins, 'erp_release_operator', '_supervise_sms',
                                       scope, False, unit=unit)
        published = subprocess.check_output(['git', 'ls-remote', '--exit-code', 'origin', 'refs/heads/main'],
            cwd=relay._ROOT, stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20)
        relay._require(published.splitlines() == [(operator_commit + '\trefs/heads/main').encode('ascii')])
        with subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL, close_fds=True, creationflags=subprocess.CREATE_NO_WINDOW) as service:
            try:
                binding = coordinate(service)
                relay._require(service.wait(timeout=60) == 0)
                return binding
            except Exception:
                # These are failure hints only. A lost SSH result is never
                # sufficient evidence to resume a unit or repeat a command.
                status = service.poll()
                if status == 77:
                    raise RuntimeError('ERP_SMS_RELEASE_ROLLED_BACK') from None
                if status in (75, 76):
                    raise RuntimeError('ERP_SMS_ROLLBACK_OWNERSHIP_UNPROVEN' if status == 75
                                       else 'ERP_SMS_ROLLBACK_RECONCILIATION_REQUIRED') from None
                raise
            finally:
                # The remote service is independent. Never signal it or
                # issue a second launch after an ambiguous terminal result.
                if service.poll() is None:
                    service.kill()
                service.wait()
