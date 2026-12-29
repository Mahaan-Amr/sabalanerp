"""Observe native Maintenance while the original ERP worker is still serving."""
from copy import deepcopy
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import stat

from erp_native_release import RELEASE, ROOT, STATE, observer, release_lock
from erp_release_operator import require
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY, _FORMAT, _TARGET, _VOLUME
from erp_sms_lease import _private, _unique
from native_advisory import InheritedHost
from native_source import _docker


def _active_marker(*, lock, session, pin, advisory_pid):
    """Call after maintenance-on and again after the TRAFFIC_BLOCKED heartbeat.
    The original owner independently verifies the lease and transition pairs.
    """
    def guard():
        require(os.getpid() == parent and lock.check() == held
                and _same_json(session, original) and pin == armed)

    def stamp(value):
        require(re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z', value))
        return datetime.strptime(value, '%Y-%m-%dT%H:%M:%S.%fZ')

    def history(activated):
        host.trusted(journal)
        before = journal.lstat()
        require(stat.S_IMODE(before.st_mode) == 0o600 and 0 < before.st_size <= 8 * 1024**2)
        with os.fdopen(os.open(journal, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
            raw = stream.read(before.st_size + 1)
            for info in (os.fstat(stream.fileno()), journal.lstat()):
                require(os.path.samestat(before, info) and before.st_size == len(raw) == info.st_size
                        and before.st_ctime_ns == info.st_ctime_ns and before.st_mtime_ns == info.st_mtime_ns)
        requested = 'MAINTENANCE_REQUESTED'
        events = [('PREFLIGHT', 'deployment-prepared'), ('LEASE_ACQUIRED', 'database-lease-acquired'),
                  (requested, 'phase-transition'), (requested, 'lease-heartbeat'),
                  (requested, 'maintenance-activated')]
        if phase == 'TRAFFIC_BLOCKED':
            events.extend([(phase, 'phase-transition'), (phase, 'lease-heartbeat')])
        require(raw.endswith(b'\n'))
        previous = last = None
        for seq, (line, (stage, event)) in enumerate(zip(raw[:-1].split(b'\n'), events, strict=True), 1):
            row = json.loads(line.decode('utf-8'), object_pairs_hook=_unique)
            require(type(row['sequence']) is int and row['sequence'] == seq and row['previousHash'] == previous
                    and row['deploymentId'] == operation and row['phase'] == stage and row['event'] == event)
            digest = row.pop('hash')
            unsigned = json.dumps(row, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode()
            require(hashlib.sha256(unsigned).hexdigest() == digest
                    and line == unsigned[:-1] + b',"hash":"' + digest.encode('ascii') + b'"}')
            if event == 'maintenance-activated':
                require(list(row) == ['sequence', 'at', 'deploymentId', 'phase', 'event', 'previousHash']
                        and last is not None and last <= activated <= stamp(row['at']))
            last = stamp(row['at'])
            previous = digest
        return before.st_dev, before.st_ino, before.st_ctime_ns, previous

    def files():
        guard()
        current, session_pin = _private(host, active, 0o600, 1024**2)
        receipt, holder_pin = _private(host, advisory, 0o400, 4096)
        require(_same_json(current, original) and type(receipt['holder']) is int
                and receipt['holder'] == advisory_pid)
        host.trusted(_DIRECTORY, True)
        directory = _DIRECTORY.lstat()
        marker, marker_pin = _private(host, _DIRECTORY / 'deployment-maintenance.json', 0o600, 8192)
        require(marker == dict(deploymentId=operation, releaseId=original['releaseId'],
                               message='سامانه در حال به‌روزرسانی امن است.', activatedAt=marker['activatedAt']))
        journal_pin = history(stamp(marker['activatedAt']))
        guard()
        return session_pin, holder_pin, directory.st_dev, directory.st_ino, marker_pin, journal_pin

    def carriers():
        observed = []
        for role in ('backend', 'nginx'):
            guard()
            item = armed['fleet'][role]
            require(re.fullmatch('[a-f0-9]{64}', item['container'])
                    and re.fullmatch('sha256:[a-f0-9]{64}', item['image'])
                    and item['image'] == original['rollbackReleaseSet'][role])
            raw = _docker('inspect', '--type=container', '--format', _FORMAT, item['container'])
            require(0 < len(raw) <= 1024**2)
            (cid, image, name, project, service, status, running, pid, code, oom,
             restarting, paused, dead, started, finished, restarts, mounts) = json.loads(raw)
            require((cid, image, name, project, service) ==
                    (item['container'], item['image'], '/sabalanerp-' + role + '-1', 'sabalanerp', role)
                    and status == 'running' and running is True and type(pid) is int and pid > 1
                    and all(flag is False for flag in (oom, restarting, paused, dead))
                    and type(restarts) is int and restarts >= 0)
            mount, = [m for m in mounts if m['Destination'] == _TARGET
                      or m['Destination'].startswith(_TARGET + '/') or m.get('Name') == _VOLUME]
            require(mount['Type'] == 'volume' and mount['Destination'] == _TARGET
                    and mount['Name'] == _VOLUME and mount['Source'] == str(_DIRECTORY)
                    and mount['RW'] is (role == 'backend'))
            if role == 'backend':
                claim, data = host.owner.read_state(_DIRECTORY / 'deployment-runtime-native.json')
                require(data == host.owner.encode(claim) and hashlib.sha256(data).hexdigest() == armed['activeSha256'])
                host.owner.verify_standalone(claim, host=host.PG_SOCKET)
                host.verify_guardian(pid, claim)
                host.verify_fd9(_DIRECTORY, pid, claim)
            observed.append((cid, pid, started, finished, restarts, mount))
        guard()
        return observed

    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
                and os.geteuid() == os.getegid() == 0 and type(session) is dict and type(pin) is dict
                and type(advisory_pid) is int and advisory_pid > 1)
        parent, held = os.getpid(), lock.check()
        original, armed = deepcopy((session, pin))
        operation, phase = original['deploymentId'], original['phase']
        require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + original['releaseId']
                and phase in ('MAINTENANCE_REQUESTED', 'TRAFFIC_BLOCKED') and original['bootstrap'] is False
                and original['previousApplicationTopology'] == original['targetApplicationTopology'] == 'erp-only'
                and re.fullmatch('[a-f0-9]{40}', original['targetCommit']))
        host = observer()
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        journal = active.with_name('active-deployment.jsonl')
        advisory = STATE / ('edge-advisory-' + operation + '.json')
        baseline = files()
        release_lock('check-edge', operation, advisory_pid)
        live = carriers()
        require(files() == baseline)
        host.probe_ingress(True)
        require(files() == baseline and carriers() == live)
        release_lock('check-edge', operation, advisory_pid)
        require(files() == baseline)
    except Exception:
        raise RuntimeError('ERP_SMS_ACTIVE_MARKER_HOLD') from None
