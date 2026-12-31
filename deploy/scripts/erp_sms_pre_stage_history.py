"""Observe the original journal through a pre-stage or sealed return. No mutation authority."""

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
from erp_sms_gates_journal import _journal_entries
from erp_sms_lease import _private, _require
from native_advisory import InheritedHost


_MUTATION = 'MUTATION_STARTED'
_ROLLBACK = 'ROLLBACK_STARTED'
_FIELDS = {'sequence', 'at', 'deploymentId', 'phase', 'event', 'previousHash', 'hash'}
_HOLD = 'ERP_SMS_PRE_STAGE_HISTORY_UNPROVEN'


def _digest(value):
    return type(value) is str and re.fullmatch('[a-f0-9]{64}', value)


def _hash(value):
    raw = json.dumps(value, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()


def _time(value):
    _require(re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z', value))
    return datetime.strptime(value, '%Y-%m-%dT%H:%M:%S.%fZ').replace(tzinfo=timezone.utc)


def _heartbeat(row, phase):
    _require(set(row) == _FIELDS | {'details'} and row['phase'] == phase
             and row['event'] == 'lease-heartbeat' and set(row['details']) == {'leaseExpiresAt'})
    expiry = _time(row['details']['leaseExpiresAt'])
    _require(expiry - timedelta(milliseconds=1200000) <= _time(row['at']) < expiry)
    return expiry


def _prepared_history(rows, session):
    head = rows[0]
    images = session['maintenanceImages']
    content = images['content']
    rollback = session['rollbackReleaseSet']
    roles = sorted(rollback)
    _require(head['event'] == 'deployment-prepared' and head['phase'] == 'PREFLIGHT'
             and sum(r['event'] == 'deployment-prepared' for r in rows) == 1
             and not {'protectedConfigurationRequired', 'protectedConfiguration'}.intersection(head['details'])
             and _same_json(head['details']['maintenanceImages'], images)
             and images['format'] == 'sabalan-maintenance-image-binding/v2' and _digest(images['planSha256'])
             and content['applicationCommit'] == session['targetCommit']
             and content['images']['backend']['image'] == session['controlImage']
             and content['target'] == dict(composeFile='docker-compose.prod.yml', qaPlanSha256=None)
             and roles == ['backend', 'frontend', 'nginx', 'postgres']
             and all(re.fullmatch('sha256:[0-9a-f]{64}', rollback[k]) for k in roles)
             and head['details'].get('rollbackRuntimeBackendImage', rollback['backend']) == rollback['backend'])
    transitions = [r for r in rows if r['event'] == 'phase-transition']
    _require([r['phase'] for r in transitions] == ['MAINTENANCE_REQUESTED', 'TRAFFIC_BLOCKED',
             'SERVICES_DRAINED', 'LOCAL_CHECKPOINT_VERIFIED', 'REMOTE_CHECKPOINT_VERIFIED', _MUTATION])
    _, blocked, drained, _, remote, mutation = transitions
    entry, closure, prepared = [r for r in rows if r['event'].startswith('biometric-')]
    _require([r['event'] for r in (entry, closure, prepared)] == [
        'biometric-reader-inventory', 'biometric-readers-drained', 'biometric-installation-prepared'])
    _require(closure['sequence'] < drained['sequence'] and prepared['sequence'] + 1 == mutation['sequence']
             and set(mutation) == _FIELDS and mutation['sequence'] < len(rows))
    phase = 'PREFLIGHT'
    for row in rows[:mutation['sequence']]:
        if row['event'] == 'database-lease-acquired':
            _require(phase == 'PREFLIGHT' and row['phase'] == 'LEASE_ACQUIRED')
            phase = row['phase']
        elif row['event'] == 'phase-transition':
            _require(phase != 'PREFLIGHT' and set(row) == _FIELDS)
            phase = row['phase']
        _require(row['phase'] == phase and row['event'] not in (
            'protected-configuration-verified', 'maintenance-deactivation-requested', 'deployment-finished'))
    for event, previous in ((entry, blocked), (closure, entry), (prepared, remote)):
        beat = rows[event['sequence'] - 2]
        _require(set(event) == _FIELDS | {'details'} and event['phase'] == previous['phase']
                 and beat['sequence'] > previous['sequence']
                 and _time(beat['at']) <= _time(event['at']) < _heartbeat(beat, event['phase']))

    details = entry['details']
    inventory = details['inventory']
    carriers = inventory['carriers']
    _require(set(details) == {'inventory', 'inventorySha256', 'rollbackInventory', 'independentReadback'}
             and inventory['format'] == 'sabalan-biometric-reader-inventory/v1'
             and all(inventory[k] == session[k] for k in ('deploymentId', 'releaseId', 'targetCommit'))
             and inventory['heartbeat'] == entry['previousHash']
             and inventory['maintenanceSha256'] == images['planSha256']
             and inventory['rollbackReleaseSetSha256'] == _hash([[k, rollback[k]] for k in roles])
             and inventory['candidateBackend'] == session['controlImage']
             and inventory['previousBackend'] == rollback['backend']
             and type(carriers) is list and carriers and len({c['id'] for c in carriers}) == len(carriers)
             and _hash(inventory) == details['inventorySha256']
             and _digest(details['rollbackInventory']) and _digest(details['independentReadback']))
    closed = closure['details']
    claims = closed['terminalClaims']
    _require(list(closed) == ['heartbeat', 'inventorySha256', 'rollbackInventory', 'terminalClaims',
                             'descendantClosureSha256', 'sqlQuietSha256', 'independentReadback']
             and closed['heartbeat'] == closure['previousHash'] != inventory['heartbeat']
             and closed['inventorySha256'] == details['inventorySha256']
             and closed['rollbackInventory'] == details['rollbackInventory']
             and closed['independentReadback'] != details['independentReadback']
             and all(_digest(closed[k]) for k in ('descendantClosureSha256', 'sqlQuietSha256', 'independentReadback'))
             and type(claims) is list and len(set(claims)) == len(claims) == len(carriers)
             and all(map(_digest, claims)))
    cut = prepared['details']
    _require(set(cut) == {'format', 'releaseId', 'targetCommit', 'legacyCheckpoint', 'rollbackInventory',
                         'independentReadback'} and cut['format'] == 'sabalan-biometric-installation/v1'
             and cut['releaseId'] == session['releaseId'] and cut['targetCommit'] == session['targetCommit']
             and cut['rollbackInventory'] == closed['rollbackInventory']
             and _digest(cut['legacyCheckpoint']) and _digest(cut['independentReadback'])
             and _time(prepared['at']) <= _time(mutation['at']))
    return mutation, _heartbeat(rows[prepared['sequence'] - 2], remote['phase'])


def _enrollment_history(rows, session, phase):
    """The installation may complete exactly once before a stopped return."""
    mutation, = [r for r in rows if r['event'] == 'phase-transition' and r['phase'] == _MUTATION]
    _, expires = _prepared_history(rows[:mutation['sequence'] + 1], session)
    inventory, = [r for r in rows if r['event'] == 'biometric-reader-inventory']
    prepared, = [r for r in rows if r['event'] == 'biometric-installation-prepared']
    current, at, completed = _MUTATION, _time(mutation['at']), None
    next_phase = {_MUTATION: 'MIGRATIONS_APPLIED', 'MIGRATIONS_APPLIED': 'RELEASE_STARTED',
                  'RELEASE_STARTED': 'GATES_PASSED'}
    for event in rows[mutation['sequence']:]:
        now = _time(event['at'])
        _require(at <= now < expires)
        if event['event'] == 'phase-transition':
            _require(completed and set(event) == _FIELDS and event['phase'] == next_phase[current])
            current = event['phase']
        elif event['event'] == 'biometric-installation-completed':
            _require(not completed and current == event['phase'] == _MUTATION)
            completed = event['details']
            _require(type(completed['generation']) is int and completed['generation'] == 1
                     and completed['installation'] == prepared['hash'] and _digest(completed['operationId'])
                     and _digest(completed['recoveryReference'])
                     and completed['recoveryReference'] != prepared['details']['legacyCheckpoint'])
        else:
            expires = _heartbeat(event, current)
            _require(at <= expires - timedelta(seconds=1200))
        at = now
    _require(completed and phase == current and rows[-1]['event'] == 'lease-heartbeat')
    return inventory['details']['inventorySha256'], completed['recoveryReference'], completed['operationId'], expires


def _early_prefix(rows, session):
    mutation, expiry = _prepared_history(rows, session)
    at = _time(mutation['at'])
    for row in rows[mutation['sequence']:]:
        renewed = _heartbeat(row, _MUTATION)
        _require(at <= renewed - timedelta(seconds=1200) <= _time(row['at']) < expiry)
        expiry, at = renewed, _time(row['at'])
    entry, = [r for r in rows if r['event'] == 'biometric-reader-inventory']
    inventory = entry['details']['inventory']
    worker, api = inventory['carriers']
    _require(worker['service'] == 'backend' and re.fullmatch('backend-api-[a-f0-9]{48}', api['service'])
             and worker['image'] == inventory['previousBackend'] != inventory['candidateBackend']
             and all(_digest(old['id']) and _digest(old['mountsSha256'])
                     and re.fullmatch('sha256:[a-f0-9]{64}', old['image']) for old in (worker, api)))
    return inventory, expiry


def _legacy_history(rows, session):
    """Match legacyIntent and the entire plan, including the API-first interruption."""
    prepared, = [row for row in rows if row['event'] == 'biometric-legacy-restore-prepared']
    index = prepared['sequence'] - 1
    inventory, expiry = _early_prefix(rows[:index], session)
    heartbeat = rows[index-1]
    at = _time(heartbeat['at'])
    for row in rows[index:]:
        _require(row['phase'] == _MUTATION and set(row) == _FIELDS | {'details'}
                 and at <= _time(row['at']) < expiry - timedelta(seconds=30))
        at = _time(row['at'])
    prior = prepared['details']['prior']
    _require(set(prepared['details']) == {'prior','planSha256'}
             and set(prior) == {'decision','reference','inventorySha256','definitionSha256','facts','reason'}
             and all(_digest(prior[k]) for k in ('decision','reference','definitionSha256'))
             and prior['inventorySha256'] == _hash(inventory))
    facts = prior['facts']
    _require(type(facts) is list and len(facts) in (1,2))
    original = {old['service']:old for old in inventory['carriers']}
    used = {old['id'] for old in original.values()}
    observed = {}
    for service, cid, created, finished in facts:
        _require(service in original and service not in observed and _digest(cid) and type(created) is bool)
        if created:
            _require(cid not in used and finished == '0001-01-01T00:00:00Z')
            used.add(cid)
        else:
            from erp_sms_drain import _nanos
            _require(cid == original[service]['id'] and 0 < _nanos(finished) <= int(round(at.timestamp()*1000))*1000000 + 999999)
        observed[service] = ('created' if created else 'exited', cid)
    states = [observed.get(role, ('census-gap',None)) for role in original]
    reasons = {('exited','census-gap'):'API_CENSUS_GAP', ('exited','created'):'API_CREATED_PEER_EXITED',
               ('census-gap','created'):'WORKER_CENSUS_GAP', ('created','created'):'PAIR_CREATED'}
    pair = tuple(state for state,_ in states)
    _require(pair in reasons and prior['reason'] == 'BIOMETRIC_ENROLLMENT_'+reasons[pair]+'_HOLD')
    changed = [(old,state,cid) for old,(state,cid) in zip(original.values(),states,strict=True) if state!='exited']
    plans = []
    for row,(old,state,observed_id) in zip(rows[index+1:],changed,strict=True):
        item = row['details']
        cid, config = item['id'],item['configHash']
        _require(row['event'] == 'biometric-legacy-reader-created' and _digest(config)
                 and _digest(cid) and cid not in used and _same_json(item,dict(decision=prior['decision'],
                 reference=prior['reference'],inventorySha256=prior['inventorySha256'],service=old['service'],
                 previousId=old['id'],id=cid,configHash=config)))
        used.add(cid)
        plans.append(dict(service=old['service'],previousId=old['id'],image=old['image'],
                          mountsSha256=old['mountsSha256'],state=state,observedId=observed_id,configHash=config))
    plan = dict(inventorySha256=prior['inventorySha256'],decision=prior['decision'],reference=prior['reference'],
                readers=plans)
    _require(prepared['details']['planSha256'] == _hash(plan))
    return heartbeat, expiry


def _pre_stage_history(*, lock, session):
    """Bind at mutation readback. The caller separately owns the live lease and fleet census."""
    def guard(sealed=False):
        _require(os.getpid() == owner and lock.fd == 9 and lock.check() == held and _same_json(session, original))
        for path in (reports / (operation + '.journal.jsonl'), reports / 'protected-configuration.current.json',
                     Path('/var/lib/sabalanerp/biometric-registry')):
            if sealed and path != reports / (operation + '.journal.jsonl'):
                continue
            try:
                path.lstat()
            except FileNotFoundError:
                continue
            raise RuntimeError(_HOLD)

    def snapshot(phase, sealed=False):
        guard(sealed)
        current, pin = _private(host, active, 0o600, 1024**2)
        _require(_same_json(current, dict(original, phase=phase)))
        host.trusted(journal)
        before = journal.lstat()
        _require(stat.S_ISREG(before.st_mode) and before.st_uid == 0 and before.st_nlink == 1
                 and stat.S_IMODE(before.st_mode) == 0o600 and 0 < before.st_size <= 8 * 1024**2)
        with os.fdopen(os.open(journal, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
            raw = stream.read(before.st_size + 1)
            for info in (os.fstat(stream.fileno()), journal.lstat()):
                _require(os.path.samestat(before, info) and before.st_size == len(raw) == info.st_size
                         and before.st_ctime_ns == info.st_ctime_ns and before.st_mtime_ns == info.st_mtime_ns)
        _require(raw.endswith(b'\n') and _private(host, active, 0o600, 1024**2)[1] == pin)
        guard(sealed)
        return pin, before, raw

    def returning(phase, renew=None):
        # Bind to this owner's original mutation prefix and inode. The caller
        # independently pins both sealed files and the actual stopped pair.
        nonlocal failed
        _require(not failed and phase in (_MUTATION, 'MIGRATIONS_APPLIED', 'RELEASE_STARTED', 'GATES_PASSED'))
        failed = True
        source_pin, named, raw = snapshot(phase, True)
        _require(os.path.samestat(inode, named) and raw.startswith(prefix)
                 and (phase != _MUTATION or source_pin == stamp))
        records = list(_journal_entries(operation, _require, raw))
        if renew is not None:
            _require(phase == _MUTATION)
            inventory, expires = _early_prefix(records, original)
        else:
            inventory, reference, installation, expires = _enrollment_history(records, original, phase)
        last_at = _time(records[-1]['at'])

        def timely(at):
            now = datetime.now(timezone.utc)
            _require(at <= now and now + timedelta(seconds=30) < expires)

        timely(last_at)
        if renew is not None:
            _require(renew() is True)
            current_pin, observed, full = snapshot(phase, True)
            _require(current_pin == source_pin and os.path.samestat(named, observed) and full.startswith(raw))
            beat, = _journal_entries(operation, _require, full[len(raw):], len(records), records[-1]['hash'])
            renewed = _heartbeat(beat, phase)
            _require(last_at <= renewed - timedelta(seconds=1200) <= _time(beat['at']) < expires)
            last_at, expires, named, raw = _time(beat['at']), renewed, observed, full
            records.append(beat)
            timely(last_at)
        consumed = False

        def accept():
            nonlocal consumed
            _require(not consumed)
            consumed = True
            session_pin, file, full = snapshot(phase, True)
            _require(source_pin == session_pin and os.path.samestat(file, named) and full.startswith(raw))
            suffix = list(_journal_entries(operation, _require, full[len(raw):], len(records), records[-1]['hash']))
            if renew is not None:
                _require(len(suffix) in (2,3) and _legacy_history(records+suffix, original) == (records[-1],expires))
            else:
                _require(len(suffix) == 4)
            at = last_at
            for event in suffix:
                _require(set(event) == _FIELDS | {'details'} and event['phase'] == phase
                         and at <= _time(event['at']))
                at = _time(event['at'])
            timely(at)
            previous = phase
            invalid = False

            def verify(expected):
                nonlocal previous, session_pin, file, full, at, invalid
                _require(not invalid)
                invalid = True
                pin, observed, data = snapshot(expected, True)
                _require(os.path.samestat(file, observed))
                if expected != previous:
                    _require(previous == phase and expected == _ROLLBACK and data.startswith(full)
                             and pin[0][0] == source_pin[0][0] and pin[0][1] != source_pin[0][1])
                    transition, = _journal_entries(operation, _require, data[len(full):],
                                                    suffix[-1]['sequence'], suffix[-1]['hash'])
                    _require(set(transition) == _FIELDS and transition['event'] == 'phase-transition'
                             and transition['phase'] == _ROLLBACK and at <= _time(transition['at']))
                    previous, session_pin, file, full, at = expected, pin, observed, data, _time(transition['at'])
                _require(session_pin == pin and full == data and observed.st_ctime_ns == file.st_ctime_ns
                         and observed.st_mtime_ns == file.st_mtime_ns)
                timely(at)
                invalid = False
                if expected == _ROLLBACK:
                    return (dict(deepcopy(original), phase=expected), pin,
                            (file.st_dev, file.st_ino, file.st_size, file.st_ctime_ns, file.st_mtime_ns))

            return suffix, verify

        if renew is not None:
            return inventory, accept
        return inventory, reference, installation, accept

    def check(phase):
        nonlocal prefix, stamp, inode, last, expiry, failed
        try:
            _require(not failed and phase in (_MUTATION, _ROLLBACK))
            pin, named, raw = snapshot(phase)
            _require(os.path.samestat(inode, named) and raw.startswith(prefix))
            if raw == prefix:
                _require(named.st_ctime_ns == inode.st_ctime_ns and named.st_mtime_ns == inode.st_mtime_ns)
            if phase == last['phase']:
                _require(pin == stamp)
            else:
                _require(last['phase'] == _MUTATION and pin[0][0] == stamp[0][0] and pin[0][1] != stamp[0][1])
            if raw != prefix:
                for event in _journal_entries(operation, _require, raw[len(prefix):], last['sequence'], last['hash']):
                    _require(last['phase'] == _MUTATION and _time(last['at']) <= _time(event['at']) < expiry)
                    if event['event'] == 'phase-transition':
                        _require(set(event) == _FIELDS and event['phase'] == _ROLLBACK)
                    else:
                        expiry = _heartbeat(event, _MUTATION)
                    last = event
            now = datetime.now(timezone.utc)
            _require(last['phase'] == phase and _time(last['at']) <= now and expiry > now + timedelta(seconds=30))
            guard()
            prefix, stamp, inode = raw, pin, named
            if phase == _ROLLBACK:
                # Carry this exact session and unchanged journal through restore.
                return (dict(deepcopy(original), phase=phase), stamp,
                        (named.st_dev, named.st_ino, named.st_size, named.st_ctime_ns, named.st_mtime_ns))
        except Exception:
            failed = True
            raise RuntimeError(_HOLD) from None

    try:
        _require(type(lock) is InheritedHost and type(session) is dict and Path.cwd() == ROOT
                 and os.geteuid() == os.getegid() == 0 and session['phase'] == _MUTATION)
        owner, held, original, host = os.getpid(), lock.check(), deepcopy(session), observer()
        operation = original['deploymentId']
        _require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + original['releaseId']
                 and original['bootstrap'] is False and original['previousApplicationTopology'] ==
                 original['targetApplicationTopology'] == 'erp-only' and _digest(original['leaseToken'])
                 and re.fullmatch('[a-f0-9]{40}', original['targetCommit']))
        reports = ROOT / 'reports/deploy'
        active = reports / 'active-deployment-session.json'
        journal = reports / 'active-deployment.jsonl'
        stamp, inode, prefix = snapshot(_MUTATION)
        rows = list(_journal_entries(operation, _require, prefix))
        last, expiry = _prepared_history(rows, original)
        for row in rows[last['sequence']:]:
            _require(_time(last['at']) <= _time(row['at']) < expiry)
            expiry = _heartbeat(row, _MUTATION)
            last = row
        failed = False
        check(_MUTATION)
        check.enrolled = lambda phase: returning(phase)
        check.early = lambda renew: returning(_MUTATION, renew)
        return check
    except Exception:
        raise RuntimeError(_HOLD) from None
