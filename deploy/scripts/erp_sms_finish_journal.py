"""Private journal readback only. No ingress, notification or database authority."""

from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import hashlib
import os
from pathlib import Path
import re
import stat
import time

from erp_native_release import RELEASE, ROOT, observer
from erp_sms_checkpoint import _same_json
from erp_sms_lease import _private
from erp_sms_gates_journal import _journal_entries
from native_advisory import InheritedHost


@contextmanager
def _finish_journal(*, lock, traffic_cut, guard, deadline):
    """Enter with the original traffic heartbeat cut before maintenance-off.

    Call after_off() once after maintenance-off, then before_finish(phase) with the notification outcome
    before control finish, then after_finish() after that command succeeds.
    The live lease guard applies only before finish. The caller must separately
    verify terminal database state and public ingress.
    """
    error = 'ERP_SMS_FINISH_JOURNAL_HOLD'
    fields = {'sequence', 'at', 'deploymentId', 'phase', 'event', 'previousHash', 'hash'}
    margin = timedelta(seconds=30)

    def require(ok):
        if not ok:
            raise RuntimeError(error)

    def timestamp(value):
        require(re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z', value))
        return datetime.strptime(value, '%Y-%m-%dT%H:%M:%S.%fZ').replace(tzinfo=timezone.utc)

    def check():
        require(os.getpid() == owner and lock.fd == 9 and lock.check() == held
                and time.monotonic() < deadline and _same_json(traffic_cut[0], original)
                and traffic_cut[1:] == (session_pin, journal_pin))

    def absent(path):
        try:
            path.lstat()
        except FileNotFoundError:
            return
        raise RuntimeError(error)

    def pin(info):
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
                and stat.S_IMODE(info.st_mode) == 0o600 and 0 < info.st_size <= 8 * 1024**2)
        return info.st_dev, info.st_ino, info.st_size, info.st_ctime_ns, info.st_mtime_ns

    def snapshot(path):
        check()
        host.trusted(path)
        if path == active:
            absent(final)
            session, stamp = _private(host, session_file, 0o600, 1024**2)
            require(_same_json(session, original) and stamp == session_pin)
        else:
            absent(active)
            absent(session_file)
        before = pin(os.fstat(fd))
        require(before[:2] == journal_pin[:2] and before == pin(path.lstat()))
        raw = os.pread(fd, before[2] + 1, 0)
        require(len(raw) == before[2] and raw.endswith(b'\n')
                and pin(os.fstat(fd)) == pin(path.lstat()) == before)
        check()
        return before, raw

    def appended(path, prefix, last):
        stamp, raw = snapshot(path)
        require(raw.startswith(prefix) and len(raw) > len(prefix))
        event, = _journal_entries(operation, require, raw[len(prefix):], last['sequence'], last['hash'])
        require(snapshot(path) == (stamp, raw))
        return event, stamp, raw

    fd = None
    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and callable(guard)
                and type(deadline) is float and 0 < deadline - time.monotonic() <= 900
                and Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0
                and type(traffic_cut) is tuple and len(traffic_cut) == 3)
        original, session_pin, journal_pin = deepcopy(traffic_cut)
        operation = original['deploymentId']
        require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + original['releaseId']
                and original['phase'] == 'TRAFFIC_OPENED' and original['bootstrap'] is False
                and not {'purpose', 'firstRoleCutover', 'firstRoleRuntime'}.intersection(original)
                and re.fullmatch('[a-f0-9]{64}', original['leaseToken'])
                and re.fullmatch('[a-f0-9]{40}', original['targetCommit'])
                and original['previousApplicationTopology'] == original['targetApplicationTopology'] == 'erp-only'
                and original['maintenanceImages']['format'] == 'sabalan-maintenance-image-binding/v2')
        owner, held, host = os.getpid(), lock.check(), observer()
        reports = ROOT / 'reports/deploy'
        session_file = reports / 'active-deployment-session.json'
        active = reports / 'active-deployment.jsonl'
        final = reports / (operation + '.journal.jsonl')
        check()
        require(guard() is None)
        host.trusted(active)
        fd = os.open(active, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        stamp, prefix = snapshot(active)
        require(stamp == journal_pin)
        rows = list(_journal_entries(operation, require, prefix))
        first = rows[0]
        gates, transition, heartbeat = rows[-3:]
        passed, = [row for row in rows if row['event'] == 'phase-transition' and row['phase'] == 'GATES_PASSED']
        require(first['event'] == 'deployment-prepared' and first['phase'] == 'PREFLIGHT'
                and _same_json(first['details']['maintenanceImages'], original['maintenanceImages'])
                and _same_json(first['details']['customerChequeQualification'], original['customerChequeQualification'])
                and not any(row['phase'] in ('ROLLBACK_STARTED', 'RECOVERY_REQUIRED')
                            or row['event'] in ('maintenance-deactivation-requested', 'deployment-finished')
                            for row in rows)
                and [row for row in rows if row['phase'] == 'TRAFFIC_OPENED'] == [transition, heartbeat]
                and set(transition) == fields and transition['event'] == 'phase-transition'
                and set(passed) == fields and passed['sequence'] < gates['sequence'])
        for row, phase in ((gates, 'GATES_PASSED'), (heartbeat, 'TRAFFIC_OPENED')):
            require(set(row) == fields | {'details'} and row['event'] == 'lease-heartbeat'
                    and row['phase'] == phase and set(row['details']) == {'leaseExpiresAt'})
        expiry = timestamp(heartbeat['details']['leaseExpiresAt'])
        duration = timedelta(milliseconds=1200000)
        renewed = expiry - duration
        gate_expiry = timestamp(gates['details']['leaseExpiresAt'])
        last_at = timestamp(heartbeat['at'])
        require(timestamp(passed['at']) <= gate_expiry - duration <= timestamp(gates['at'])
                <= timestamp(transition['at']) <= renewed < gate_expiry and renewed <= last_at < expiry)
        require(snapshot(active) == (stamp, prefix))
        now = datetime.now(timezone.utc)
        require(last_at <= now and now + margin < expiry)
        lower = max(last_at, now - timedelta(milliseconds=1))
        stage = 0
        named = raw = requested = pending = expected = None
    except Exception:
        if fd is not None:
            os.close(fd)
        raise RuntimeError(error) from None

    def after_off():
        nonlocal stage, requested, pending, lower
        try:
            require(stage == 0)
            stage = -1
            check()
            require(guard() is None)
            requested, recorded, pending = appended(active, prefix, heartbeat)
            now = datetime.now(timezone.utc)
            at = timestamp(requested['at'])
            require(set(requested) == fields and requested['phase'] == 'TRAFFIC_OPENED'
                    and requested['event'] == 'maintenance-deactivation-requested'
                    and lower <= at <= now and now + margin < expiry and stage == -1)
            lower = max(at, now - timedelta(milliseconds=1))
            stage = 1
            return original.copy(), session_pin, recorded
        except Exception:
            stage = -2
            raise RuntimeError(error) from None

    def before_finish(phase):
        nonlocal stage, expected, lower
        try:
            require(stage == 1)
            stage = -1
            require(phase in ('COMPLETED', 'COMPLETED_WITH_NOTIFICATION_FAILURE'))
            require(guard() is None and snapshot(active)[1] == pending)
            now = datetime.now(timezone.utc)
            require(lower <= now and now + margin < expiry and stage == -1)
            expected = phase
            lower = max(lower, now - timedelta(milliseconds=1))
            stage = 2
        except Exception:
            stage = -2
            raise RuntimeError(error) from None

    def after_finish(pending_notice):
        nonlocal stage, named, raw
        try:
            require(stage == 2)
            stage = -1
            event, named, raw = appended(final, pending, requested)
            require(event['phase'] == expected and event['event'] == 'deployment-finished'
                    and lower <= timestamp(event['at']) <= datetime.now(timezone.utc) < expiry)
            if expected == 'COMPLETED':
                require(set(event) == fields)
            else:
                require(set(event) == fields | {'details'} and event['details'] == {'originalResult': 'COMPLETED'})
                pending_notice(requested['at'], event['at'], heartbeat['details']['leaseExpiresAt'])
            require(stage == -1)
            require(guard() is None and snapshot(final) == (named, raw))
            stage = 3
            return expected, named, hashlib.sha256(raw).hexdigest()
        except Exception:
            stage = -2
            raise RuntimeError(error) from None

    try:
        yield after_off, before_finish, after_finish
        require(stage == 3 and guard() is None and snapshot(final) == (named, raw))
    finally:
        stage = -2
        os.close(fd)
