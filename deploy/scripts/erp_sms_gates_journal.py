"""Private observation of the gates transition and its first heartbeat."""

from copy import deepcopy
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import time

from erp_native_release import RELEASE, ROOT, observer
from erp_sms_checkpoint import _same_json
from erp_sms_lease import _private, _unique
from native_advisory import InheritedHost


def _journal_entries(operation, require, raw, sequence=0, previous=None):
    for line in raw[:-1].split(b'\n'):
        row = json.loads(line.decode('utf-8'), object_pairs_hook=_unique)
        sequence += 1
        unsigned, separator, tail = line.rpartition(b',"hash":')
        require(type(row['sequence']) is int and row['sequence'] == sequence
                and row['deploymentId'] == operation and row['previousHash'] == previous
                and separator and re.fullmatch(rb'"[a-f0-9]{64}"}', tail)
                and hashlib.sha256(unsigned + b'}').hexdigest() == row['hash'])
        previous = row['hash']
        yield row


def _gates_journal(*, lock, session, guard, deadline):
    return _phase_journal(lock, session, guard, deadline, traffic=False)


def _traffic_journal(*, lock, session, guard, deadline):
    """Bind after enrollment. The two observations do not release maintenance."""
    return _phase_journal(lock, session, guard, deadline, traffic=True)


def _phase_journal(lock, session, guard, deadline, *, traffic):
    """Observe the two original owner commands separately, in order."""
    hold = 'ERP_SMS_TRAFFIC_JOURNAL_HOLD' if traffic else 'ERP_SMS_GATES_JOURNAL_HOLD'

    def require(ok):
        if not ok:
            raise ValueError(hold)

    def timestamp(value):
        require(re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z', value))
        return datetime.strptime(value, '%Y-%m-%dT%H:%M:%S.%fZ').replace(tzinfo=timezone.utc)

    def check():
        require(os.getpid() == owner and lock.fd == 9 and lock.check() == held
                and _same_json(session, original) and time.monotonic() < deadline)

    def live():
        check()
        require(guard() is None)
        check()

    def journal_pin(info):
        return info.st_dev, info.st_ino, info.st_size, info.st_ctime_ns, info.st_mtime_ns

    def snapshot():
        live()
        current, pin = _private(host, active, 0o600, 1024**2)
        host.trusted(journal)
        before = journal.lstat()
        require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1
                and stat.S_IMODE(before.st_mode) == 0o600 and 0 < before.st_size <= 8 * 1024**2)
        with os.fdopen(os.open(journal, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
            raw = stream.read(before.st_size + 1)
            for info in (os.fstat(stream.fileno()), journal.lstat()):
                require(os.path.samestat(before, info) and before.st_size == len(raw) == info.st_size
                        and before.st_ctime_ns == info.st_ctime_ns and before.st_mtime_ns == info.st_mtime_ns)
        require(raw.endswith(b'\n') and _private(host, active, 0o600, 1024**2)[1] == pin)
        live()
        return current, pin, journal_pin(before), raw

    def heartbeat(row, phase):
        require(set(row) == fields | {'details'} and row['event'] == 'lease-heartbeat'
                and row['phase'] == phase and set(row['details']) == {'leaseExpiresAt'})
        at = timestamp(row['at'])
        expires = timestamp(row['details']['leaseExpiresAt'])
        require(expires - duration <= at < expires)
        return at, expires

    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and type(session) is dict and callable(guard)
                and 0 < deadline - time.monotonic() <= 900 and Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0)
        owner, held, original = os.getpid(), lock.check(), deepcopy(session)
        operation = original['deploymentId']
        prior, target = ('GATES_PASSED', 'TRAFFIC_OPENED') if traffic else ('RELEASE_STARTED', 'GATES_PASSED')
        duration = timedelta(milliseconds=1200000)
        fields = {'sequence', 'at', 'deploymentId', 'phase', 'event', 'previousHash', 'hash'}
        require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + original['releaseId']
                and original['phase'] == prior and original['bootstrap'] is False
                and 'firstRoleCutover' not in original and re.fullmatch('[a-f0-9]{40}', original['targetCommit'])
                and original['previousApplicationTopology'] == original['targetApplicationTopology'] == 'erp-only'
                and original['maintenanceImages']['format'] == 'sabalan-maintenance-image-binding/v2'
                and re.fullmatch('[a-f0-9]{64}', original['leaseToken']))
        qualification = original['customerChequeQualification']
        require(type(qualification) is dict and set(qualification) == {'receipt', 'lifecycle', 'manifestSha256'}
                and qualification['receipt'] is True and qualification['lifecycle'] is True
                and re.fullmatch('[a-f0-9]{64}', qualification['manifestSha256']))
        host = observer()
        reports = ROOT / 'reports/deploy'
        active = reports / 'active-deployment-session.json'
        journal = reports / 'active-deployment.jsonl'
        initial, initial_pin, inode, prefix = snapshot()
        require(_same_json(initial, original))
        rows = list(_journal_entries(operation, require, prefix))
        first, last = rows[0], rows[-1]
        require(first['event'] == 'deployment-prepared' and first['phase'] == 'PREFLIGHT'
                and _same_json(first['details']['maintenanceImages'], original['maintenanceImages'])
                and _same_json(first['details']['customerChequeQualification'], qualification)
                and 'protectedConfigurationRequired' not in first['details']
                and 'protectedConfiguration' not in first['details']
                and not any(row['phase'] in (target, 'ROLLBACK_STARTED', 'TRAFFIC_OPENED', 'RECOVERY_REQUIRED')
                            or row['event'] in ('protected-configuration-verified', 'maintenance-deactivation-requested',
                                                'deployment-finished') for row in rows))
        completed, = [r for r in rows if r['event'] == 'biometric-installation-completed']
        migrated, = [r for r in rows if r['event'] == 'phase-transition' and r['phase'] == 'MIGRATIONS_APPLIED']
        release, = [r for r in rows if r['event'] == 'phase-transition' and r['phase'] == 'RELEASE_STARTED']
        gates = None
        if traffic:
            gates, = [r for r in rows if r['event'] == 'phase-transition' and r['phase'] == prior]
            require(set(gates) == fields and release['sequence'] + 1 < gates['sequence'] < last['sequence'])
        require(completed['phase'] == 'MUTATION_STARTED' and type(completed['details']['generation']) is int
                and completed['details']['generation'] == 1 and set(release) == fields
                and completed['sequence'] < migrated['sequence'] < release['sequence'] < last['sequence'])
        previous_at = timestamp(release['at'])
        expiry = None
        for row in rows[release['sequence']:]:
            if row is gates:
                at = timestamp(row['at'])
                require(previous_at <= at < expiry)
                previous_at = at
                continue
            at, expires = heartbeat(row, prior if traffic and row['sequence'] > gates['sequence'] else 'RELEASE_STARTED')
            renewed = expires - duration
            require(previous_at <= renewed and (expiry is None or renewed < expiry))
            previous_at, expiry = at, expires
        require(snapshot() == (initial, initial_pin, inode, prefix))
        margin = timedelta(seconds=30)
        now = datetime.now(timezone.utc)
        require(previous_at <= now and now + margin < expiry)
        lower = max(previous_at, now - timedelta(milliseconds=1))
        expected = dict(original, phase=target)
        stage = 0
        transitioned_pin = None
    except Exception:
        raise RuntimeError(hold) from None

    def advance(index):
        nonlocal stage, prefix, inode, last, lower, transitioned_pin
        try:
            # Consume before touching the guard. An ambiguous observation is final.
            require(stage == index)
            stage = -1
            require(datetime.now(timezone.utc) < expiry)
            current, pin, named, raw = snapshot()
            require(_same_json(current, expected) and named[:2] == inode[:2]
                    and raw.startswith(prefix) and named[2] > inode[2])
            event, = _journal_entries(operation, require, raw[len(prefix):], last['sequence'], last['hash'])
            require(event['phase'] == target)
            if index == 0:
                require(pin[0][0] == initial_pin[0][0] and pin[0][1] != initial_pin[0][1]
                        and set(event) == fields and event['event'] == 'phase-transition')
                at = timestamp(event['at'])
                require(lower <= at < expiry)
                valid_until = expiry
            else:
                require(pin == transitioned_pin)
                at, valid_until = heartbeat(event, target)
                require(lower <= valid_until - duration < expiry)
            require(snapshot() == (current, pin, named, raw))
            now = datetime.now(timezone.utc)
            require(at <= now and now + margin < valid_until and time.monotonic() < deadline)
            require(stage == -1)
            if index == 0:
                transitioned_pin = pin
                prefix, inode, last = raw, named, event
                lower = max(at, now - timedelta(milliseconds=1))
                stage = 1
            return current, pin, named
        except Exception:
            stage = -2
            raise RuntimeError(hold) from None

    def after_transition():
        return advance(0)

    def after_heartbeat():
        return advance(1)

    return after_transition, after_heartbeat
