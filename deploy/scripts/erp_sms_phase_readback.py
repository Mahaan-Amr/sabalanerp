"""Read-only comparison around one original Maintenance transition and heartbeat."""

from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import stat

from erp_native_release import RELEASE, ROOT, observer
from erp_sms_lease import _private, _unique
from native_advisory import InheritedHost


def _sms_phase_readback(*, lock, session, prepare_installation=None, enrollment_plan=None):
    """Bind before transition. Call the returned reader once after both commands
    succeed. Return the reread session privately, never a lease or admission verdict.
    """
    def require(ok):
        if not ok:
            raise ValueError('ERP_SMS_PHASE_READBACK_HOLD')

    def encoded(value):
        return json.dumps(value, ensure_ascii=False, separators=(',', ':'), sort_keys=True,
                          allow_nan=False).encode('utf-8')

    def timestamp(value):
        require(re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z', value))
        return datetime.strptime(value, '%Y-%m-%dT%H:%M:%S.%fZ').replace(tzinfo=timezone.utc)

    def guard():
        require(os.getpid() == owner and lock.check() == held and encoded(session) == original)

    def snapshot():
        guard()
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
        guard()
        return current, pin, before, raw

    def entries(raw, sequence=0, previous=None):
        for line in raw[:-1].split(b'\n'):
            row = json.loads(line.decode('utf-8'), object_pairs_hook=_unique)
            sequence += 1
            require(type(row['sequence']) is int and row['sequence'] == sequence
                    and row['deploymentId'] == operation and row['previousHash'] == previous)
            # deploymentHostJournal appends hash last. Preserve the exact JS
            # serialization of nested details when checking the unsigned row.
            unsigned, separator, tail = line.rpartition(b',"hash":')
            require(separator and re.fullmatch(rb'"[a-f0-9]{64}"}', tail)
                    and hashlib.sha256(unsigned + b'}').hexdigest() == row['hash'])
            previous = row['hash']
            yield row

    try:
        require(type(lock) is InheritedHost and type(session) is dict and Path.cwd() == ROOT
                and os.geteuid() == os.getegid() == 0)
        owner, held, original = os.getpid(), lock.check(), encoded(session)
        operation = session['deploymentId']
        prior = session['phase']
        target = {'LEASE_ACQUIRED': 'MAINTENANCE_REQUESTED',
                  'MAINTENANCE_REQUESTED': 'TRAFFIC_BLOCKED',
                  'TRAFFIC_BLOCKED': 'SERVICES_DRAINED',
                  'SERVICES_DRAINED': 'LOCAL_CHECKPOINT_VERIFIED',
                  'LOCAL_CHECKPOINT_VERIFIED': 'REMOTE_CHECKPOINT_VERIFIED',
                  'REMOTE_CHECKPOINT_VERIFIED': 'MUTATION_STARTED',
                  'MUTATION_STARTED': 'MIGRATIONS_APPLIED'}[prior]
        require(type(enrollment_plan) is bytes if prior == 'MUTATION_STARTED' else enrollment_plan is None)
        require((callable(prepare_installation) if prior == 'REMOTE_CHECKPOINT_VERIFIED'
                 else prepare_installation is None))
        require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + session['releaseId']
                and session['bootstrap'] is False
                and session['previousApplicationTopology'] == session['targetApplicationTopology'] == 'erp-only'
                and session['maintenanceImages']['format'] == 'sabalan-maintenance-image-binding/v2'
                and re.fullmatch('[a-f0-9]{64}', session['leaseToken']))
        host = observer()
        reports = ROOT / 'reports/deploy'
        active = reports / 'active-deployment-session.json'
        journal = reports / 'active-deployment.jsonl'
        initial, initial_pin, inode, prefix = snapshot()
        require(encoded(initial) == original)
        rows = list(entries(prefix))
        require(rows[0]['event'] == 'deployment-prepared'
                and encoded(rows[0]['details']['maintenanceImages']) == encoded(initial['maintenanceImages'])
                and rows[-1]['phase'] == prior)
        last = rows[-1]
        if prior == 'REMOTE_CHECKPOINT_VERIFIED':
            # Only the approved configuration owner appends the preparation
            # while we hold this exact journal prefix and session.
            require(last['event'] == 'lease-heartbeat' and
                    not any(r['event'].startswith('biometric-installation-') for r in rows))
            closure, = [r for r in rows if r['event'] == 'biometric-readers-drained']
            prepare_installation()
            current, file_pin, named, raw = snapshot()
            require(encoded(current) == original and file_pin == initial_pin
                    and os.path.samestat(inode, named) and raw.startswith(prefix))
            added = raw[len(prefix):]
            require(added.count(b'\n') == 1)
            cut, = entries(added, last['sequence'], last['hash'])
            details = cut['details']
            require(cut['event'] == 'biometric-installation-prepared' and cut['phase'] == prior
                    and timestamp(last['at']) <= timestamp(cut['at']) < timestamp(last['details']['leaseExpiresAt'])
                    and set(details) == {'format', 'releaseId', 'targetCommit', 'legacyCheckpoint',
                                         'rollbackInventory', 'independentReadback'}
                    and details['format'] == 'sabalan-biometric-installation/v1'
                    and details['releaseId'] == initial['releaseId'] and details['targetCommit'] == initial['targetCommit']
                    and details['rollbackInventory'] == closure['details']['rollbackInventory']
                    and all(re.fullmatch('[a-f0-9]{64}', details[k])
                            for k in ('rollbackInventory', 'legacyCheckpoint', 'independentReadback')))
            last, prefix = cut, raw
        if prior == 'MUTATION_STARTED':
            # The sealed inspection can also report committed before the
            # outer append. Require the exact completion in this prefix.
            from erp_sms_checkpoint_owner import _configuration_cut
            from erp_sms_dispatch_guard import _public_maintenance
            completed, = [r for r in rows if r['event'] == 'biometric-installation-completed']
            cut, = [r for r in rows if r['event'] == 'biometric-installation-prepared']
            details = completed['details']
            require(completed['phase'] == prior and completed['sequence'] < last['sequence']
                    and last['event'] == 'lease-heartbeat' and details['installation'] == cut['hash']
                    and details['generation'] == 1 and details['recoveryReference'] != cut['details']['legacyCheckpoint'])

            from native_source import _docker
            entry, = [r for r in rows if r['event'] == 'biometric-reader-inventory']
            inventory = entry['details']['inventory']
            fmt = ('[{{json .Id}},{{json (index .Config.Labels "com.docker.compose.service")}},'
                   '{{json .Image}},{{json (index .Config.Labels "io.sabalan.browser.build-id")}},'
                   '{{json .State.Status}},{{json .State.StartedAt}},{{json .RestartCount}}]')

            def generation_one():
                guard()
                fleet = []
                for item in inventory['carriers']:
                    name = item['service']
                    require(name == 'backend' or re.fullmatch('backend-api-[a-f0-9]{48}', name))
                    raw = _docker('inspect', '--type=container', '--format', fmt, 'sabalanerp-' + name + '-1')
                    cid, service, image, build, status, started, restarts = json.loads(raw)
                    require(re.fullmatch('[a-f0-9]{64}', cid) and service == name and image == item['image']
                            and cid != item['id'] and status == 'created' and restarts == 0
                            and started == '0001-01-01T00:00:00Z')
                    if name == 'backend':
                        require(build in (None, ''))
                        build = None
                    else:
                        require(any(reader['service'] == name and reader['buildId'] == build
                                    for reader in inventory['readers']))
                    fleet.append([cid, name, image, build])
                require(fleet and len(set(row[0] for row in fleet)) == len(fleet))
                staged = hashlib.sha256(encoded(sorted(fleet))).hexdigest()
                value, identity = _private(host, reports / 'protected-configuration.current.json', 0o400, 1024)
                prepared, seal = _private(host, reports / 'biometric-registry.prepared.json', 0o400, 1024)
                require(value == dict(generation=1, recoveryReference=details['recoveryReference'])
                        and prepared['operationId'] == details['operationId']
                        and prepared['reference'] == value['recoveryReference'])
                guard()
                return identity, seal, hashlib.sha256(encoded([staged, completed['hash'], value['recoveryReference']])).hexdigest()

            pins = generation_one()
            _public_maintenance(lock, held)
            _configuration_cut(lock=lock, session=session, mode='protected', action='inspect-installation',
                               maintenance=initial['maintenanceImages']['planSha256'], plan_raw=enrollment_plan,
                               enrolled_cut=pins[2])
            current, file_pin, named, raw = snapshot()
            require(encoded(current) == original and file_pin == initial_pin and raw == prefix
                    and os.path.samestat(named, inode) and named.st_ctime_ns == inode.st_ctime_ns
                    and generation_one() == pins)
        lower = datetime.now(timezone.utc) - timedelta(milliseconds=1)
        used = False
    except Exception:
        raise RuntimeError('ERP_SMS_PHASE_READBACK_HOLD') from None

    def readback():
        nonlocal used
        try:
            require(not used)
            used = True
            current, pin, named, raw = snapshot()
            require(pin[0][0] == initial_pin[0][0] and pin[0][1] != initial_pin[0][1]
                    and encoded(current) == encoded(dict(initial, phase=target)))
            require(os.path.samestat(inode, named) and raw.startswith(prefix))
            added = raw[len(prefix):]
            require(added.count(b'\n') == 2)
            transition, beat = entries(added, last['sequence'], last['hash'])
            fields = {'sequence', 'at', 'deploymentId', 'phase', 'event', 'previousHash', 'hash'}
            require(set(transition) == fields and transition['event'] == 'phase-transition'
                    and set(beat) == fields | {'details'} and beat['event'] == 'lease-heartbeat'
                    and transition['phase'] == beat['phase'] == target
                    and set(beat['details']) == {'leaseExpiresAt'})
            expires = timestamp(beat['details']['leaseExpiresAt'])
            renewed = expires - timedelta(milliseconds=1200000)
            now = datetime.now(timezone.utc)
            require(lower <= timestamp(transition['at']) <= renewed <= timestamp(beat['at']) <= now
                    and expires > now + timedelta(seconds=30))
            if prior == 'MUTATION_STARTED':
                require(generation_one() == pins)
            _, final_pin, final_inode, final_raw = snapshot()
            require(final_pin == pin and os.path.samestat(named, final_inode) and final_raw == raw)
            return current
        except Exception:
            raise RuntimeError('ERP_SMS_PHASE_READBACK_HOLD') from None

    return readback
