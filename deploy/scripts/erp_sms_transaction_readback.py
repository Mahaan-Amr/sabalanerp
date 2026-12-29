"""Private native Maintenance readback. No launcher, CLI, publication or admission."""
import hashlib
import io
import json
import os
import re
import selectors
import stat
import subprocess
import time

import native_postgres as pg
from native_advisory import InheritedHost
from erp_native_checkpoint import check_sms_catalog
from erp_native_release import ROOT, STATE, observer
from erp_sms_return import sms_installation_bytes


def _check(ok):
    if not ok:
        raise ValueError('ERP_SMS_TRANSACTION_UNPROVEN')


def _remaining(deadline):
    seconds = deadline - time.monotonic()
    _check(0 < seconds <= 900)
    return seconds


def _document(raw, operation, commit):
    # JSON.stringify preserves the insertion order of protectedSmsMigration's
    # committed result. Python's sorted receipt order belongs to installation only.
    row = json.loads(raw.decode('ascii'))
    _check(type(row) is dict and tuple(row) == (
        'receiptSha256', 'activationMicros', 'deploymentId', 'targetCommit', 'productionAdmission'))
    _check(row['deploymentId'] == operation and row['targetCommit'] == commit
           and row['productionAdmission'] is False
           and re.fullmatch('[a-f0-9]{64}', row['receiptSha256'])
           and re.fullmatch('[1-9][0-9]{0,15}000', row['activationMicros'])
           and raw == (json.dumps(row, separators=(',', ':')) + '\n').encode('ascii'))
    return row


def _pipe_result(child, deadline):
    # The protected owner launches and retains the exact approved child. Take
    # exclusive responsibility for its unread binary stdout, never stderr.
    _check(type(child) is subprocess.Popen and type(child.stdout) is io.FileIO
           and child.stdout.readable() and child.stderr is None and child.returncode is None
           and type(child.args) in (tuple, list) and list(child.args[-3:]) == [
               'node', 'dist/scripts/deployment-owned-migrations.js', '--apply-native-sms-tracking'])
    with child.stdout as stream, selectors.DefaultSelector() as selector:
        fd = stream.fileno()
        _check(os.waitid(os.P_PID, child.pid, os.WEXITED | os.WNOHANG | os.WNOWAIT) is None)
        pipe = os.fstat(fd)
        _check(stat.S_ISFIFO(pipe.st_mode) and os.readlink(f'/proc/self/fd/{fd}') == f'pipe:[{pipe.st_ino}]'
               and os.path.samestat(pipe, os.stat(f'/proc/{child.pid}/fd/1'))
               and not os.path.samestat(pipe, os.stat(f'/proc/{child.pid}/fd/2')))
        selector.register(fd, selectors.EVENT_READ)
        raw = bytearray()
        while True:
            _check(selector.select(_remaining(deadline)))
            _check(os.path.samestat(pipe, os.fstat(fd)))
            block = os.read(fd, 513 - len(raw))
            if not block:
                break
            raw.extend(block)
            _check(len(raw) <= 512)
        _check(raw)
        # Inspect the kernel's exit status before Popen reaps the child.
        while True:
            status = os.waitid(os.P_PID, child.pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)
            if status is not None:
                break
            time.sleep(min(0.01, _remaining(deadline)))
        _check(status.si_pid == child.pid and status.si_code == os.CLD_EXITED and status.si_status == 0
               and child.wait(timeout=_remaining(deadline)) == 0)
        return bytes(raw)


def _sms_transaction_reader(*, lock, session, identity, advisory_pid, deadline):
    """Bind before launch. The returned one-shot callback accepts only the owner's
    live Popen, with stdout=PIPE, bufsize=0 and separate non-piped stderr.
    The owner retains child cleanup and its independent lease/heartbeat duties.
    """
    try:
        _check(type(lock) is InheritedHost and type(session) is dict and type(identity) is dict
               and type(advisory_pid) is int and advisory_pid > 1 and type(deadline) in (int, float))
        held = lock.check()
        host = observer()
        operation, commit = session['deploymentId'], session['targetCommit']
        _check(re.fullmatch('deploy-[A-Za-z0-9_-]{1,43}', operation)
               and re.fullmatch('[a-f0-9]{40}', commit) and session['releaseId'] == operation[7:]
               and session['phase'] == 'MUTATION_STARTED' and re.fullmatch('[a-f0-9]{64}', session['leaseToken']))
        fields = ('deploymentId', 'releaseId', 'targetCommit', 'phase', 'leaseToken')
        expected = tuple(session[key] for key in fields)
        database = identity.copy()

        def binding():
            _remaining(deadline)
            _check(lock.check() == held and tuple(session[k] for k in fields) == expected and identity == database)
            active = ROOT / 'reports/deploy/active-deployment-session.json'
            advisory = STATE / ('edge-advisory-' + operation + '.json')
            for file, mode, limit in ((active, 0o600, 1024**2), (advisory, 0o400, 4096)):
                host.trusted(file)
                pg.owned(file, stat.S_ISREG, mode)
                _check(0 < file.stat().st_size <= limit)
            current = json.loads(active.read_bytes())
            proof = advisory.read_bytes()
            holder = json.loads(proof)
            _check(tuple(current[k] for k in fields) == expected and type(holder['holder']) is int
                   and holder['holder'] == advisory_pid and type(holder['session']) is list)
            os.kill(advisory_pid, 0)
            _check(lock.check() == held)
            return hashlib.sha256(proof).digest()

        pinned = binding()
    except Exception:
        raise ValueError('ERP_SMS_TRANSACTION_UNPROVEN') from None

    used = False

    def read(child):
        nonlocal used
        _check(not used)
        used = True
        try:
            _check(binding() == pinned)
            reference = _document(_pipe_result(child, deadline), operation, commit)
            _check(binding() == pinned)
            observed = check_sms_catalog(database, operation, commit, reference=reference)
            _check(observed == reference and binding() == pinned)
            installation = sms_installation_bytes(database, observed)
            _check(binding() == pinned)
            return installation, reference
        except Exception:
            raise ValueError('ERP_SMS_TRANSACTION_UNPROVEN') from None

    return read
