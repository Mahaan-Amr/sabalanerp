"""Observe the original journal before staging. No lease or staging authority."""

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


def _pre_stage_history(*, lock, session):
    """Bind at mutation readback. The caller separately owns the live lease and fleet census."""
    def guard():
        _require(os.getpid() == owner and lock.fd == 9 and lock.check() == held and _same_json(session, original))
        for path in (reports / (operation + '.journal.jsonl'), reports / 'protected-configuration.current.json',
                     Path('/var/lib/sabalanerp/biometric-registry')):
            try:
                path.lstat()
            except FileNotFoundError:
                continue
            raise RuntimeError(_HOLD)

    def snapshot(phase):
        guard()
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
        guard()
        return pin, before, raw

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
        return check
    except Exception:
        raise RuntimeError(_HOLD) from None
