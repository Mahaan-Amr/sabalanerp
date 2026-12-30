"""Read back a private maintenance reclosure before any finish attempt."""

from contextlib import contextmanager, ExitStack
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import re
import stat
import time

from erp_native_release import RELEASE, ROOT, observer
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY
from erp_sms_gates_journal import _journal_entries
from erp_sms_lease import _private
from native_advisory import InheritedHost


def _reclose_journal(*, lock, off_cut, guard, deadline):
    """Bind the exact after_off() cut before the owner's single reclosure.

    The owner must exclude a pending finish and retain its original live
    guard. After the writer stops, even on response loss, call the reader
    once. The result pins only local state, never command success or HTTP 503.
    No observation permits replay.
    """
    return _observe_reclosure(lock, off_cut, guard, deadline, rollback=False)


def _rollback_reclose_journal(*, lock, off_cut, guard, deadline):
    return _observe_reclosure(lock, off_cut, guard, deadline, rollback=True)


@contextmanager
def _observe_reclosure(lock, off_cut, guard, deadline, *, rollback):
    error = 'ERP_SMS_RECLOSE_JOURNAL_HOLD'
    phase = 'ROLLBACK_STARTED' if rollback else 'TRAFFIC_OPENED'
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
                and time.monotonic() < deadline and _same_json(off_cut[0], original)
                and off_cut[1:] == (session_pin, journal_pin))
        host.trusted(_DIRECTORY, True)
        require(os.path.samestat(os.fstat(directory), _DIRECTORY.lstat()))
        try:
            final.lstat()
        except FileNotFoundError:
            return
        raise RuntimeError(error)

    def pin(info):
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
                and stat.S_IMODE(info.st_mode) == 0o600 and 0 < info.st_size <= 8 * 1024**2)
        return info.st_dev, info.st_ino, info.st_size, info.st_ctime_ns, info.st_mtime_ns

    def snapshot():
        check()
        require(guard() is None)
        check()
        current, stamp = _private(host, session_file, 0o600, 1024**2)
        require(stamp == session_pin and _same_json(current, original))
        host.trusted(journal)
        named = pin(os.fstat(fd))
        require(named[:2] == journal_pin[:2] and named == pin(journal.lstat()))
        raw = os.pread(fd, named[2] + 1, 0)
        require(len(raw) == named[2] and raw.endswith(b'\n')
                and pin(os.fstat(fd)) == pin(journal.lstat()) == named)
        try:
            os.stat(marker.name, dir_fd=directory, follow_symlinks=False)
        except FileNotFoundError:
            state = None
        else:
            state = _private(host, marker, 0o600, 8192)
        require(_private(host, session_file, 0o600, 1024**2)[1] == session_pin)
        check()
        return named, raw, state

    def bind():
        host.trusted(_DIRECTORY, True)
        host.trusted(journal)
        directory = os.open(_DIRECTORY, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
        stack.callback(os.close, directory)
        fd = os.open(journal, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        stack.callback(os.close, fd)
        return directory, fd

    with ExitStack() as stack:
        try:
            require(type(lock) is InheritedHost and lock.fd == 9 and callable(guard)
                    and type(deadline) is float and 0 < deadline - time.monotonic() <= 900
                    and Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0
                    and type(off_cut) is tuple and len(off_cut) == 3)
            owner, held, host = os.getpid(), lock.check(), observer()
            original, session_pin, journal_pin = deepcopy(off_cut)
            operation = original['deploymentId']
            require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + original['releaseId']
                    and original['phase'] == phase and original['bootstrap'] is False
                    and not {'purpose', 'firstRoleCutover', 'firstRoleRuntime'}.intersection(original)
                    and re.fullmatch('[a-f0-9]{64}', original['leaseToken'])
                    and re.fullmatch('[a-f0-9]{40}', original['targetCommit'])
                    and original['previousApplicationTopology'] == original['targetApplicationTopology'] == 'erp-only'
                    and original['maintenanceImages']['format'] == 'sabalan-maintenance-image-binding/v2')
            reports = ROOT / 'reports/deploy'
            session_file = reports / 'active-deployment-session.json'
            journal = reports / 'active-deployment.jsonl'
            final = reports / (operation + '.journal.jsonl')
            marker = _DIRECTORY / 'deployment-maintenance.json'
            directory, fd = bind()
            named, prefix, state = snapshot()
            require(named == journal_pin and state is None)
            rows = list(_journal_entries(operation, require, prefix))
            if rollback:
                from erp_sms_finish_journal import _rollback_history
                requested = rows[-1]
                require(set(requested) == fields and requested['phase'] == phase
                        and requested['event'] == 'maintenance-deactivation-requested'
                        and _same_json(rows[0]['details']['customerChequeQualification'],
                                       original['customerChequeQualification']))
                _, _, expiry, last_at = _rollback_history(rows[:-1], original, require, fields, timestamp)
                require(snapshot() == (named, prefix, None))
                now = datetime.now(timezone.utc)
                require(last_at <= timestamp(requested['at']) <= now and now + margin < expiry)
            else:
                first = rows[0]
                transition, heartbeat, requested = rows[-3:]
                require(first['event'] == 'deployment-prepared' and first['phase'] == 'PREFLIGHT'
                        and _same_json(first['details']['maintenanceImages'], original['maintenanceImages'])
                        and _same_json(first['details']['customerChequeQualification'], original['customerChequeQualification'])
                        and not any(row['phase'] in ('ROLLBACK_STARTED', 'RECOVERY_REQUIRED')
                                    or row['event'] in ('deployment-finished', 'maintenance-deactivation-requested')
                                    for row in rows[:-1])
                        and [row for row in rows if row['phase'] == phase] == rows[-3:]
                        and set(transition) == fields and transition['event'] == 'phase-transition'
                        and heartbeat['event'] == 'lease-heartbeat' and set(heartbeat) == fields | {'details'}
                        and set(heartbeat['details']) == {'leaseExpiresAt'}
                        and set(requested) == fields and requested['event'] == 'maintenance-deactivation-requested')
                expiry = timestamp(heartbeat['details']['leaseExpiresAt'])
                require(snapshot() == (named, prefix, None))
                now = datetime.now(timezone.utc)
                require(timestamp(transition['at']) <= expiry - timedelta(milliseconds=1200000)
                        <= timestamp(heartbeat['at']) <= timestamp(requested['at']) <= now
                        and now + margin < expiry)
            lower = max(timestamp(requested['at']), now - timedelta(milliseconds=1))
            consumed = False
            observed = None
        except Exception:
            raise RuntimeError(error) from None

        def after_reclose():
            nonlocal consumed, observed
            failure = error
            try:
                require(not consumed)
                consumed = True
                current = snapshot()
                stamp, raw, state = current
                require(raw.startswith(prefix) and snapshot() == current)
                if state is None:
                    require(raw == prefix and datetime.now(timezone.utc) + margin < expiry)
                    failure = 'ERP_SMS_RECLOSE_UNOBSERVED_HOLD'
                    raise RuntimeError(failure)
                data, marker_pin = state
                require(data == dict(deploymentId=operation, releaseId=original['releaseId'],
                                     message='سامانه در حال به‌روزرسانی امن است.', activatedAt=data['activatedAt']))
                activated = timestamp(data['activatedAt'])
                now = datetime.now(timezone.utc)
                require(lower <= activated <= now and now + margin < expiry)
                if raw != prefix:
                    event, = _journal_entries(operation, require, raw[len(prefix):],
                                              requested['sequence'], requested['hash'])
                    require(set(event) == fields and event['phase'] == phase
                            and event['event'] == 'maintenance-activated'
                            and activated <= timestamp(event['at']) <= now)
                    observed = current
                    return deepcopy(original), session_pin, stamp, marker_pin
            except Exception:
                observed = None
                raise RuntimeError(failure) from None
            # The backend renames the marker before appending its event.
            raise RuntimeError('ERP_SMS_RECLOSE_MARKER_ONLY_HOLD')

        try:
            yield after_reclose
            require(observed is not None and snapshot() == observed
                    and datetime.now(timezone.utc) + margin < expiry)
        finally:
            consumed = True
