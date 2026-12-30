"""Private observation of one release transition and its first heartbeat."""

from copy import deepcopy
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import stat

from erp_native_release import RELEASE, ROOT, observer
from erp_sms_checkpoint import _same_json
from erp_sms_lease import _private, _unique
from native_advisory import InheritedHost


def _release_readback(*, lock, session, guard):
    """Bind after successful financial admission. The journal only records
    qualification. Keep the separate admission readback for GATES_PASSED.
    """
    def require(ok):
        if not ok:
            raise ValueError('ERP_SMS_RELEASE_READBACK_HOLD')

    def timestamp(value):
        require(re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z', value))
        return datetime.strptime(value, '%Y-%m-%dT%H:%M:%S.%fZ').replace(tzinfo=timezone.utc)

    def live():
        require(os.getpid() == owner and lock.fd == 9 and lock.check() == held and _same_json(session, original))
        result = guard()
        require((result is None or result is True) and os.getpid() == owner and lock.fd == 9
                and lock.check() == held and _same_json(session, original))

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
        return current, pin, before, raw

    def entries(raw, sequence=0, previous=None):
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

    def heartbeat(row, phase):
        require(set(row) == fields | {'details'} and row['event'] == 'lease-heartbeat'
                and row['phase'] == phase and set(row['details']) == {'leaseExpiresAt'})
        at = timestamp(row['at'])
        expires = timestamp(row['details']['leaseExpiresAt'])
        require(expires - duration <= at < expires)
        return at, expires

    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and type(session) is dict and callable(guard)
                and Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0)
        owner, held, original = os.getpid(), lock.check(), deepcopy(session)
        operation = original['deploymentId']
        prior, target = 'MIGRATIONS_APPLIED', 'RELEASE_STARTED'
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
        rows = list(entries(prefix))
        first, last = rows[0], rows[-1]
        require(first['event'] == 'deployment-prepared'
                and _same_json(first['details']['maintenanceImages'], original['maintenanceImages'])
                and _same_json(first['details']['customerChequeQualification'], qualification)
                and not any(row['phase'] in (target, 'ROLLBACK_STARTED', 'GATES_PASSED', 'TRAFFIC_OPENED')
                            for row in rows))
        migrated, = [row for row in rows if row['event'] == 'phase-transition' and row['phase'] == prior]
        require(migrated['sequence'] < last['sequence'])
        previous_at = timestamp(migrated['at'])
        prior_expiry = None
        for row in rows[migrated['sequence']:]:
            at, expires = heartbeat(row, prior)
            renewed = expires - duration
            require(previous_at <= renewed and (prior_expiry is None or renewed < prior_expiry))
            previous_at, prior_expiry = at, expires
        now = datetime.now(timezone.utc)
        require(previous_at <= now < prior_expiry)
        lower = max(previous_at, now - timedelta(milliseconds=1))
        used = False
    except Exception:
        raise RuntimeError('ERP_SMS_RELEASE_READBACK_HOLD') from None

    def readback():
        nonlocal used
        try:
            require(not used)
            used = True
            current, pin, named, raw = snapshot()
            require(pin[0][0] == initial_pin[0][0] and pin[0][1] != initial_pin[0][1]
                    and _same_json(current, dict(original, phase=target))
                    and os.path.samestat(inode, named) and raw.startswith(prefix))
            suffix = raw[len(prefix):]
            require(suffix.count(b'\n') == 2)
            transition, beat = entries(suffix, last['sequence'], last['hash'])
            require(set(transition) == fields and transition['event'] == 'phase-transition'
                    and transition['phase'] == target)
            at, expires = heartbeat(beat, target)
            require(lower <= timestamp(transition['at']) <= expires - duration < prior_expiry)
            final, final_pin, final_inode, final_raw = snapshot()
            require(_same_json(final, current) and final_pin == pin and os.path.samestat(named, final_inode)
                    and named.st_ctime_ns == final_inode.st_ctime_ns and final_raw == raw)
            now = datetime.now(timezone.utc)
            require(at <= now and expires > now + timedelta(seconds=30))
            completed, = [row for row in rows if row['event'] == 'biometric-installation-completed']
            require(completed['phase'] == 'MUTATION_STARTED' and completed['sequence'] < migrated['sequence']
                    and completed['details']['generation'] == 1)

            inventory, = [r for r in rows if r['event'] == 'biometric-reader-inventory']
            inventory_hash = inventory['details']['inventorySha256']
            require(re.fullmatch('[a-f0-9]{64}', inventory_hash))
            index_path = Path('/var/lib/sabalanerp/erp-worker-recovery') / (inventory_hash + '.index.json')
            index, index_pin = _private(host, index_path, 0o400, 1024)
            require(index['format'] == 'sabalan-erp-worker-recovery-index/v1'
                    and index['inventorySha256'] == inventory_hash
                    and re.fullmatch('[a-f0-9]{64}', index['reference']))
            retained = raw

            def release_journal(enrolled_cut, staged, reference):
                nonlocal retained
                # Before replacing the enrolled Worker only the original owner
                # may renew. Never accept a second phase or rebase the prefix.
                require(all(re.fullmatch('[a-f0-9]{64}', value) for value in (enrolled_cut, staged, reference))
                        and completed['details']['recoveryReference'] == reference
                        and hashlib.sha256(json.dumps([staged, completed['hash'], reference],
                            separators=(',', ':')).encode('ascii')).hexdigest() == enrolled_cut)
                active_now, current_pin, journal_now, history = snapshot()
                require(_same_json(active_now, final) and current_pin == pin
                        and os.path.samestat(named, journal_now) and history.startswith(retained))
                last_at, until, heartbeat_hash = at, expires, beat['hash']
                if len(history) > len(raw):
                    for row in entries(history[len(raw):], beat['sequence'], beat['hash']):
                        next_at, new_expiry = heartbeat(row, target)
                        require(last_at <= new_expiry - duration < until)
                        last_at, until, heartbeat_hash = next_at, new_expiry, row['hash']
                clock = datetime.now(timezone.utc)
                require(last_at <= clock and until > clock + timedelta(seconds=30))
                live()
                require(_private(host, index_path, 0o400, 1024) == (index, index_pin))
                retained = history
                return dict(deploymentId=operation, heartbeat=heartbeat_hash, inventorySha256=inventory_hash,
                            workerReference=index['reference'], stagedFleetSha256=staged, enrolledCutSha256=enrolled_cut)

            return final, release_journal
        except Exception:
            raise RuntimeError('ERP_SMS_RELEASE_READBACK_HOLD') from None

    return readback
