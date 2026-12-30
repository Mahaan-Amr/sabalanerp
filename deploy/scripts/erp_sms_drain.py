"""Private observation of the original stopped Worker. No CLI or grant writer."""
from calendar import timegm
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import time

from erp_native_release import observer
from erp_release_operator import BASE, HASH, ROOT, require
from native_advisory import InheritedHost
from native_source import _docker
import native_postgres as pg


# Restrict inspect at the Docker client. Never collect Config.Env or diagnostics.
_FORMAT = """[{{json .Id}},{{json .Image}},{{json .Name}},
{{json (index .Config.Labels "com.docker.compose.project")}},
{{json (index .Config.Labels "com.docker.compose.service")}},
{{json (index .Config.Labels "com.docker.compose.oneoff")}},
{{json .State.Status}},{{json .State.Pid}},{{json .State.ExitCode}},{{json .State.OOMKilled}},
{{json .State.Running}},{{json .State.Restarting}},{{json .State.Paused}},{{json .State.Dead}},
{{json .State.Error}},{{json .State.StartedAt}},{{json .State.FinishedAt}},{{json .RestartCount}}]""".replace('\n', '')


def _nanos(value):
    match = re.fullmatch(r'(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)\.(\d{3,9})Z', value, re.ASCII)
    require(match)
    instant = datetime.strptime(match[1], '%Y-%m-%dT%H:%M:%S')
    return timegm(instant.timetuple()) * 10**9 + int(match[2].ljust(9, '0'))


def _retired_postgres(image):
    # The native database replaced this specific Compose carrier. Preserve
    # its full identity separately from the six ERP services and never start it.
    require(re.fullmatch('sha256:[a-f0-9]{64}', image))
    cid, = _docker('ps', '--all', '--quiet', '--no-trunc',
                   '--filter', 'label=com.docker.compose.project=sabalanerp',
                   '--filter', 'label=com.docker.compose.service=postgres').decode('ascii').splitlines()
    require(re.fullmatch('[a-f0-9]{64}', cid))
    raw = _docker('inspect', '--type=container', '--format', _FORMAT, cid)
    require(0 < len(raw) <= 4096)
    (actual, ref, name, project, service, oneoff, status, pid, code, oom, running,
     restarting, paused, dead, error, birth, finish, restarts) = json.loads(raw)
    require((actual, ref, name, project, service, oneoff) ==
            (cid, image, '/sabalanerp-postgres-1', 'sabalanerp', 'postgres', 'False')
            and status == 'exited' and type(pid) is int and type(code) is int and pid == code == 0
            and all(value is False for value in (oom, running, restarting, paused, dead))
            and error == '' and type(restarts) is int and restarts >= 0 and _nanos(birth) < _nanos(finish))
    return cid, raw


def _stopped(worker, image, started):
    ids = _docker('ps', '--all', '--quiet', '--no-trunc',
                  '--filter', 'label=com.docker.compose.project=sabalanerp',
                  '--filter', 'label=com.docker.compose.service=backend').decode('ascii').splitlines()
    require(ids == [worker])
    raw = _docker('inspect', '--type=container', '--format', _FORMAT, worker)
    require(0 < len(raw) <= 4096)
    (cid, ref, name, project, service, oneoff, status, pid, code, oom, running, restarting,
     paused, dead, error, birth, finish, restarts) = json.loads(raw)
    require((cid, ref, name, project, service, oneoff) ==
            (worker, image, '/sabalanerp-backend-1', 'sabalanerp', 'backend', 'False'))
    require(status == 'exited' and type(pid) is int and pid == 0 and type(code) is int and code == 0
            and all(flag is False for flag in (oom, running, restarting, paused, dead)) and error == ''
            and type(restarts) is int and restarts >= 0 and 0 < _nanos(birth) < _nanos(finish)
            and _nanos(birth) <= started <= _nanos(finish) <= time.time_ns())
    return birth, restarts, finish


def _session(host, checkpoint, image):
    file = ROOT / 'reports/deploy/active-deployment-session.json'
    host.trusted(file)
    pg.owned(file, stat.S_ISREG, 0o600)
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        require(stat.S_ISREG(before.st_mode) and before.st_uid == 0 and before.st_nlink == 1
                and stat.S_IMODE(before.st_mode) == 0o600 and 0 < before.st_size <= 1024**2)
        raw = os.read(fd, before.st_size + 1)
        require(len(raw) == before.st_size)
        identity = (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns)
        for item in (os.fstat(fd), os.lstat(file)):
            require(identity == (item.st_dev, item.st_ino, item.st_size, item.st_mtime_ns, item.st_ctime_ns))
    finally:
        os.close(fd)
    session = json.loads(raw)
    require(session['phase'] == 'MUTATION_STARTED' and session['bootstrap'] is False
            and session['deploymentId'] == checkpoint['deploymentId']
            and session['releaseId'] == checkpoint['releaseId']
            and session['targetCommit'] == checkpoint['targetCommit']
            and session['rollbackReleaseSet']['backend'] == image
            and session['previousApplicationTopology'] == session['targetApplicationTopology'] == 'erp-only'
            and re.fullmatch('sha256:' + HASH, session['controlImage']) and session['controlImage'] != image
            and re.fullmatch(HASH, session['leaseToken']))
    return identity, hashlib.sha256(raw).digest()


def _held(host, release, operation, image, source):
    digest = release['buyerSmsReviewSha256']
    require(re.fullmatch(HASH, digest))
    file = BASE / ('sms-hold-' + digest + '.json')
    host.trusted(file)
    pg.owned(file, stat.S_ISREG, 0o400)
    hold, raw = host.owner.read_state(file)
    require(hashlib.sha256(raw).hexdigest() == digest and hold['format'] == 'sabalan-buyer-sms-hold/v1'
            and re.fullmatch('[a-zA-Z0-9_-]{1,43}', hold['release'])
            and hold['operation'] == 'deploy-' + hold['release'] and hold['operation'] != operation
            and hold['backendImage'] == image
            and hold['system'] == release['system'] == source['systemIdentifier']
            and hold['oid'] == release['oid'] == source['oid']
            and hold['preserveForReconciliation'] is True and hold['unknownExcludedFromWorkerAndDirectSend'] is True
            and hold['heldBuyerSms'] == release['heldBuyerSms'] and hold['heldBuyerSms']['count'] == 3
            and re.fullmatch(HASH, hold['heldBuyerSms']['sha256']))
    return digest


def _persist_drain(*, lock, guard, operation, drain, hold_digest):
    """Retain the actual observation before handing it to the independent owner.

    Never write the expected grant. A prior or partial publication requires
    reconciliation, even when its bytes happen to match a new observation.
    """
    from contextlib import ExitStack
    from erp_sms_inputs import _base, _reader, _identity

    require(type(lock) is InheritedHost and lock.fd == 9 and os.geteuid() == os.getegid() == 0
            and re.fullmatch(r'deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', operation)
            and re.fullmatch(HASH, hold_digest) and type(drain) is bytes and 0 < len(drain) <= 65536)
    held = lock.check()
    observed = json.loads(drain)
    require(observed['operation'] == operation and observed['hold'] == hold_digest
            and observed['format'] == 'sabalan-native-sms-drain/v1')
    with ExitStack() as stack:
        directory, check_base = _base(stack)
        hold, check_hold = _reader(stack, directory, 'sms-hold-' + hold_digest + '.json', hold_digest, 16384)

        def current():
            guard()
            check_base()
            check_hold()
            require(hold()['backendImage'] == observed['image'] and lock.check() == held)
            for prefix in ('sms-attempt-', 'sms-grant-'):
                try:
                    os.stat(prefix + operation + '.json', dir_fd=directory, follow_symlinks=False)
                except FileNotFoundError:
                    continue
                raise RuntimeError('ERP_SMS_PRIOR_PUBLICATION_HOLD')

        current()
        name = 'sms-drain-' + operation + '.json'
        fd = os.open(name, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW | os.O_CLOEXEC,
                     0o400, dir_fd=directory)
        stack.callback(os.close, fd)
        os.fsync(directory)
        require(os.write(fd, drain) == len(drain))
        os.fsync(fd)
        os.fsync(directory)
        written = _identity(os.fstat(fd), len(drain))
        read, check = _reader(stack, directory, name, hashlib.sha256(drain).hexdigest(), len(drain))
        require(read() == observed and written[0] == os.fstat(directory).st_dev)
        current()
        check()
        require(written == _identity(os.stat(name, dir_fd=directory, follow_symlinks=False), len(drain))
                == _identity(os.fstat(fd), len(drain)))


def sms_drain_bytes(lock, guard, *, pin, checkpoint, started_at):
    """Borrow the native owner's FD9 and live fail-on-loss guard.

    pin is the armed_hold observation before stopping the fleet. The owner
    binds the COMPLETE checkpoint and operation startedAt (UTC) to its lease.
    This read cannot establish DB ownership, fleet quiescence or admission.
    """
    try:
        require(isinstance(lock, InheritedHost) and lock.fd == 9 and callable(guard)
                and os.geteuid() == os.getegid() == 0 and Path.cwd() == ROOT)
        inherited = lock.check()
        host = observer()
        operation = checkpoint['deploymentId']
        target = checkpoint['targetCommit']
        checksum = checkpoint['checksum']
        source = checkpoint['sourceDatabase']
        backend = pin['fleet']['backend']
        worker, image = backend['container'], backend['image']
        require(operation == 'deploy-' + checkpoint['releaseId'] and checkpoint['id'] == operation
                and re.fullmatch(r'deploy-\d{8}T\d{6}Z-[a-f0-9]{16}-release', operation)
                and re.fullmatch('[a-f0-9]{40}', target) and re.fullmatch(HASH, worker)
                and re.fullmatch('sha256:' + HASH, image) and checkpoint['rollbackReleaseSet']['backend'] == image
                and source['name'] == 'sabalanerp' and re.fullmatch(HASH, checksum)
                and re.fullmatch(HASH, checkpoint['directCatalogReceiptSha256'])
                and checkpoint['captureMethod'] == 'PROTECTED_MAINTENANCE_COMPLETE'
                and all(checkpoint[key] is True for key in ('localVerified', 'remoteVerified', 'restoreVerified',
                                                           'localRestoreVerified', 'manifestReadable'))
                and checkpoint['remotePath'] and checkpoint['remoteFingerprint']
                and not {'smsInstallation', 'accountingRowsSha256', 'syntheticBinding'}.intersection(checkpoint))
        started = _nanos(started_at)
        snapshot = hashlib.sha256(json.dumps([pin, checkpoint], sort_keys=True).encode()).digest()

        def verify():
            require(lock.check() == inherited)
            result = guard()
            require((result is None or result is True) and lock.check() == inherited
                    and hashlib.sha256(json.dumps([pin, checkpoint], sort_keys=True).encode()).digest() == snapshot)
            return _session(host, checkpoint, image), _held(host, pin['release'], operation, image, source)

        previous = verify()
        try:
            first = _stopped(worker, image, started)
            require(verify() == previous)
            require(_stopped(worker, image, started) == first)
            observed = datetime.now(timezone.utc).isoformat(timespec='microseconds').replace('+00:00', 'Z')
            require(_nanos(first[2]) <= _nanos(observed))
            record = dict(format='sabalan-native-sms-drain/v1', operation=operation, target=target,
                          checkpoint=checksum, worker=worker, image=image, status='exited', pid=0,
                          exitCode=0, oomKilled=False, finishedAt=first[2], observedAt=observed, hold=previous[1])
            raw = (json.dumps(record, sort_keys=True, separators=(',', ':')) + '\n').encode('ascii')
        finally:
            require(verify() == previous and lock.check() == inherited)
        require(0 <= time.time_ns() - _nanos(observed) < 180 * 10**9)
        return raw
    except Exception:
        raise RuntimeError('ERP_SMS_DRAIN_UNPROVEN') from None
