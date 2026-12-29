"""Durable one-attempt fence for the private native SMS supervisor."""
from contextlib import ExitStack
import hashlib
import json
import os
import re
import time

from erp_native_release import ROOT, STATE, observer
from erp_sms_inputs import _base, _bound, _identity, _reader
from erp_sms_lease import _private
from native_advisory import InheritedHost


def _record_sms_attempt(*, lock, session, advisory_pid, deadline,
                        grant_digest, drain_digest, hold_digest):
    """Call inside verified_sms_inputs, after admission and before Popen.

    The name depends only on the operation. Any existing entry, even an
    incomplete one or one with different pins, permanently blocks this path.
    This records an attempt only, never permission or a transaction outcome.
    """
    def require(ok):
        if not ok:
            raise RuntimeError('ERP_SMS_ATTEMPT_HOLD')

    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and os.geteuid() == os.getegid() == 0
                and type(session) is dict and type(advisory_pid) is int and advisory_pid > 1
                and type(deadline) in (int, float))
        held = lock.check()
        host = observer()
        operation = session['deploymentId']
        target = session['targetCommit']
        image = session['controlImage']
        previous = session['rollbackReleaseSet']['backend']
        require(re.fullmatch(r'deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', operation)
                and operation == 'deploy-' + session['releaseId']
                and session['phase'] == 'MUTATION_STARTED' and session['bootstrap'] is False
                and re.fullmatch('[a-f0-9]{40}', target) and image != previous
                and all(re.fullmatch('sha256:[a-f0-9]{64}', v) for v in (image, previous))
                and all(re.fullmatch('[a-f0-9]{64}', v) for v in
                        (grant_digest, drain_digest, hold_digest, session['leaseToken'])))
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        advisory = STATE / ('edge-advisory-' + operation + '.json')
        name = 'sms-attempt-' + operation + '.json'
        with ExitStack() as stack:
            directory, check_base = _base(stack)
            readers = [_reader(stack, directory, file, pin, limit) for file, pin, limit in (
                ('sms-grant-' + operation + '.json', grant_digest, 65536),
                ('sms-drain-' + operation + '.json', drain_digest, 65536),
                ('sms-hold-' + hold_digest + '.json', hold_digest, 16384))]

            def binding():
                require(lock.check() == held and time.monotonic() < deadline)
                check_base()
                current, active_pin = _private(host, active, 0o600, 1024**2)
                proof, advisory_pin = _private(host, advisory, 0o400, 4096)
                require(current == session and current['phase'] == 'MUTATION_STARTED'
                        and type(proof['holder']) is int and proof['holder'] == advisory_pid)
                os.kill(advisory_pid, 0)
                grant, drain, hold = (read() for read, _ in readers)
                _bound(operation, grant, drain, hold, drain_digest, hold_digest)
                require(grant['target'] == target and grant['image'] == image and grant['previous'] == previous
                        and grant['tokenSha256'] == hashlib.sha256(current['leaseToken'].encode('ascii')).hexdigest()
                        and type(grant['pid']) is int and grant['pid'] > 1
                        and proof['session'] == [grant['pid'], grant['birth'], 'postgres', grant['system']])
                for _, check in readers:
                    check()
                check_base()
                require(lock.check() == held and time.monotonic() < deadline)
                return active_pin, advisory_pin

            raw = (json.dumps(dict(deploymentId=operation, targetCommit=target, controlImage=image,
                                   phase='MUTATION_STARTED', grantSha256=grant_digest,
                                   drainSha256=drain_digest, holdSha256=hold_digest),
                              sort_keys=True, separators=(',', ':')) + '\n').encode('ascii')
            before = binding()
            fd = os.open(name, os.O_CREAT | os.O_EXCL | os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC,
                         0o400, dir_fd=directory)
            stack.callback(os.close, fd)
            # Persist the exclusion first. Never remove a partial attempt.
            os.fsync(directory)
            offset = 0
            while offset < len(raw):
                count = os.write(fd, raw[offset:])
                require(count > 0)
                offset += count
            os.fsync(fd)
            os.fsync(directory)
            written = _identity(os.fstat(fd), len(raw))
            require(written[0] == os.fstat(directory).st_dev and written[2] == len(raw))
            read, check = _reader(stack, directory, name, hashlib.sha256(raw).hexdigest(), len(raw))
            require(read() == json.loads(raw) and binding() == before)
            check()
            require(_identity(os.stat(name, dir_fd=directory, follow_symlinks=False), len(raw))
                    == written == _identity(os.fstat(fd), len(raw)))
            check_base()
            require(lock.check() == held and time.monotonic() < deadline)
    except Exception:
        raise RuntimeError('ERP_SMS_ATTEMPT_HOLD') from None
