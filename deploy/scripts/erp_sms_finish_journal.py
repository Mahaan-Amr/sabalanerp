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


def _finish_journal(*, lock, traffic_cut, guard, deadline):
    """Enter with the original traffic heartbeat cut before maintenance-off.

    Call after_off() once after maintenance-off, then before_finish(phase) with the notification outcome
    before control finish, then after_finish() after that command succeeds.
    The live lease guard applies only before finish. The caller must separately
    verify terminal database state and public ingress.
    """
    return _observe_finish(lock, traffic_cut, guard, deadline, rollback=False)


def _rollback_finish_journal(*, lock, rollback_cut, guard, deadline):
    """Use only the original journal rollback cut under the same holder.

    The caller separately verifies the restored SQL lease, ingress and terminal
    result. No renewal or other append may intervene before maintenance-off.
    """
    return _observe_finish(lock, rollback_cut, guard, deadline, rollback=True)


def _rollback_history(rows, original, require, fields, timestamp):
    active_phase = 'ROLLBACK_STARTED'
    from erp_sms_pre_stage_history import _prepared_history, _heartbeat
    last = rows[-1]
    require(set(last) == fields and last['event'] == 'phase-transition'
            and last['phase'] == active_phase)
    if rows[-2]['event'] == 'biometric-legacy-reader-created':
        from erp_sms_pre_stage_history import _legacy_history
        heartbeat, expiry = _legacy_history(rows[:-1], original)
        require(timestamp(rows[-2]['at']) <= timestamp(last['at']) < expiry)
        return last, heartbeat, expiry, timestamp(last['at'])
    if rows[-2]['event'] == 'biometric-enrolled-return-completed':
        from erp_sms_pre_stage_history import _enrollment_history
        heartbeat, *suffix = rows[-6:-1]
        phase = heartbeat['phase']
        inventory, reference, _, expiry = _enrollment_history(rows[:-5], original, phase)
        require([r['event'] for r in suffix] == ['biometric-enrolled-return-prepared',
                'biometric-enrolled-reader-created', 'biometric-enrolled-reader-created',
                'biometric-enrolled-return-completed'])
        last_at = timestamp(heartbeat['at'])
        for event in suffix:
            require(event['phase'] == phase and set(event) == fields | {'details'}
                    and last_at <= timestamp(event['at']) < expiry)
            last_at = timestamp(event['at'])
        prepared, worker, api, completed = [r['details'] for r in suffix]
        common = dict(inventorySha256=inventory, recoveryReference=reference, decisionSha256=prepared['decisionSha256'])
        staged = prepared['stagedIds']
        ids = [worker['id'], api['id']]
        unique = [*ids, *staged, worker['originalId'], api['originalId']]
        require(type(staged) is list and len(staged) == 2 and len(set(unique)) == 6
                and all(re.fullmatch('[a-f0-9]{64}', value) for value in [*unique, common['decisionSha256']])
                and worker['service'] == 'backend' and worker['image'] == original['rollbackReleaseSet']['backend']
                and re.fullmatch('backend-api-[a-f0-9]{48}', api['service'])
                and re.fullmatch('sha256:[a-f0-9]{64}', api['image'])
                and set(worker) == set(api) == {'id', 'image', 'service', 'originalId'}
                and prepared == dict(common, stagedIds=staged) and completed == dict(common, createdIds=ids)
                and last_at <= timestamp(last['at']) < expiry)
        return last, heartbeat, expiry, timestamp(last['at'])
    mutation, expiry = _prepared_history(rows[:-1], original)
    last_at = timestamp(mutation['at'])
    renewals = rows[mutation['sequence']:-1]
    require(renewals)
    for renewal in renewals:
        renewed_expiry = _heartbeat(renewal, 'MUTATION_STARTED')
        require(last_at <= renewed_expiry - timedelta(seconds=1200)
                <= timestamp(renewal['at']) < expiry)
        expiry, last_at = renewed_expiry, timestamp(renewal['at'])
    heartbeat = renewals[-1]
    require(last_at <= timestamp(last['at']) < expiry)
    last_at = timestamp(last['at'])
    return last, heartbeat, expiry, last_at


@contextmanager
def _observe_finish(lock, cut, guard, deadline, *, rollback):
    active_phase = 'ROLLBACK_STARTED' if rollback else 'TRAFFIC_OPENED'
    result = 'ROLLED_BACK' if rollback else 'COMPLETED'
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
                and time.monotonic() < deadline and _same_json(cut[0], original)
                and cut[1:] == (session_pin, journal_pin))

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

    recovery_marker = None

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
        if recovery_marker is not None:
            from erp_sms_checkpoint_marker import _DIRECTORY
            require(_private(host, _DIRECTORY / 'deployment-maintenance.json', 0o600, 8192)[1]
                    == recovery_marker)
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
                and type(cut) is tuple and len(cut) == 3)
        original, session_pin, journal_pin = deepcopy(cut)
        operation = original['deploymentId']
        require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + original['releaseId']
                and original['phase'] == active_phase and original['bootstrap'] is False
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
        require(first['event'] == 'deployment-prepared' and first['phase'] == 'PREFLIGHT'
                and _same_json(first['details']['maintenanceImages'], original['maintenanceImages'])
                and _same_json(first['details']['customerChequeQualification'], original['customerChequeQualification']))
        if rollback:
            last, heartbeat, expiry, last_at = _rollback_history(rows, original, require, fields, timestamp)
        else:
            gates, transition, heartbeat = rows[-3:]
            passed, = [row for row in rows if row['event'] == 'phase-transition' and row['phase'] == 'GATES_PASSED']
            require(not any(row['phase'] in ('ROLLBACK_STARTED', 'RECOVERY_REQUIRED')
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
            last = heartbeat
        require(snapshot(active) == (stamp, prefix))
        now = datetime.now(timezone.utc)
        require(last_at <= now and now + margin < expiry)
        lower = max(last_at, now - timedelta(milliseconds=1))
        stage = 0
        named = raw = requested = recorded = pending = expected = None
    except Exception:
        if fd is not None:
            os.close(fd)
        raise RuntimeError(error) from None

    def after_off():
        nonlocal stage, requested, recorded, pending, lower
        try:
            require(stage == 0)
            stage = -1
            check()
            require(guard() is None)
            requested, recorded, pending = appended(active, prefix, last)
            now = datetime.now(timezone.utc)
            at = timestamp(requested['at'])
            require(set(requested) == fields and requested['phase'] == active_phase
                    and requested['event'] == 'maintenance-deactivation-requested'
                    and lower <= at <= now and now + margin < expiry and stage == -1)
            lower = max(at, now - timedelta(milliseconds=1))
            stage = 1
            return original.copy(), session_pin, recorded
        except Exception:
            stage = -2
            raise RuntimeError(error) from None

    def before_finish(phase, reclosed=None):
        nonlocal stage, expected, lower, requested, recorded, pending, recovery_marker
        try:
            if rollback and phase == 'RECOVERY_REQUIRED':
                # A guard can fail after selecting success but before Popen.
                # Only a proven reclosure may supersede that selection.
                require(stage in (1, 2) and expected != phase)
                stage = -1
                event, stamp_now, raw_now = appended(active, pending, requested)
                require(_same_json(reclosed[0], original) and len(reclosed) == 4
                        and reclosed[1:3] == (session_pin, stamp_now)
                        and set(event) == fields and event['phase'] == active_phase
                        and event['event'] == 'maintenance-activated'
                        and lower <= timestamp(event['at']) <= datetime.now(timezone.utc))
                require(reclosed[3] is not None)
                recovery_marker = reclosed[3]
                requested, recorded, pending = event, stamp_now, raw_now
            else:
                require(stage == 1 and reclosed is None)
                stage = -1
                require(phase in (result, 'COMPLETED_WITH_NOTIFICATION_FAILURE'))
            require(guard() is None and snapshot(active) == (recorded, pending))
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
            if expected == result or (rollback and expected == 'RECOVERY_REQUIRED'):
                require(set(event) == fields)
            else:
                require(set(event) == fields | {'details'} and event['details'] == {'originalResult': result})
                confirmation = pending_notice(requested['at'], event['at'], heartbeat['details']['leaseExpiresAt'])
                if rollback:
                    require(confirmation == 'DEPLOYMENT_NOTIFICATION_PENDING')
            require(stage == -1)
            require(guard() is None and snapshot(final) == (named, raw))
            stage = 3
            return expected, named, hashlib.sha256(raw).hexdigest()
        except Exception:
            stage = -2
            raise RuntimeError(error) from None

    def active_expiry():
        # Bind every SQL observation to the exact journal on this descriptor.
        require(rollback and stage in (0, 1, 2) and guard() is None)
        if stage != 0 and recovery_marker is None:
            from erp_sms_checkpoint_marker import _DIRECTORY
            host.trusted(_DIRECTORY, True)
            absent(_DIRECTORY / 'deployment-maintenance.json')
        current = (stamp, prefix) if stage == 0 else (recorded, pending)
        require(snapshot(active) == current and datetime.now(timezone.utc) + margin < expiry)
        return heartbeat['details']['leaseExpiresAt']

    try:
        if rollback:
            yield after_off, before_finish, after_finish, active_expiry
        else:
            yield after_off, before_finish, after_finish
        require(stage == 3 and guard() is None and snapshot(final) == (named, raw))
    finally:
        stage = -2
        os.close(fd)
