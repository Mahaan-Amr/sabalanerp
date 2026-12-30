"""Read-only file boundary before the first installation-stage request."""

import hashlib
import json
import os
from pathlib import Path
import re
import stat

import native_checkpoint as archive
from erp_native_release import RELEASE, ROOT, observer
from erp_release_operator import ENV_FILE
from erp_sms_lease import _private, _unique
from native_advisory import InheritedHost


def _pre_stage_files(*, lock, session):
    """Bind the original owner and return a repeatable, pre-stage-only check."""
    def require(ok):
        if not ok:
            raise ValueError('ERP_SMS_PRE_STAGE_FILES_HOLD')

    def encoded(value):
        return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'),
                          allow_nan=False).encode()

    def guard():
        require(os.getpid() == owner and lock.check() == held and encoded(session) == original)
        current, stamp = _private(host, active, 0o600, 1024**2)
        require(stamp == session_pin and encoded(current) == encoded(dict(session, phase=phase))
                and host.file_digest(ENV_FILE) == env_pin)

    def directory(path, uid, *, optional=False):
        try:
            info = path.lstat()
        except FileNotFoundError:
            if optional:
                return None
            raise
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == uid and stat.S_IMODE(info.st_mode) == 0o700
                and path.resolve(strict=True) == path)
        return info

    def empty(path, uid, independent=False):
        info = directory(path, uid, optional=True)
        if info is None:
            return None
        require((info.st_dev == remote_dev) == independent and not os.listdir(path))
        if independent:
            require(archive._mount(backup, path) == mount)
        return archive._identity(info)

    def local():
        host.trusted(reports, directory=True)
        parent = registry.parent
        try:
            parent.lstat()
        except FileNotFoundError:
            host.trusted(parent.parent, directory=True)
            parent_pin = None
        else:
            host.trusted(parent, directory=True)
            info = parent.lstat()
            parent_pin = info.st_dev, info.st_ino
            require(registry.name not in os.listdir(parent))
        names = os.listdir(reports)
        require(not any(name.startswith('reader-stage-' + operation + '-') or
                        re.match(r'^(protected-configuration\.current|biometric-registry\.prepared)\.json($|\.)', name)
                        for name in names))
        info = reports.lstat()
        return (info.st_dev, info.st_ino, parent_pin, empty(reports / 'biometric-registry', 0),
                empty(parent / 'biometric-checkpoints', 0))

    def requests(root, uid, device):
        # A partial upload cannot establish which deployment issued it.
        before = archive._identity(directory(root, uid))
        pins = {}
        names = sorted(os.listdir(root))
        for name in names:
            match = re.fullmatch(r'([a-f0-9]{64})-(installation-gate|installation-staged|installation-completion)'
                                 r'\.json(\.uploading)?', name)
            if not match:
                continue
            require(not match[3])
            path = root / name
            info = archive._snapshot(path)
            require(info.st_dev == device and info.st_uid == uid and stat.S_IMODE(info.st_mode) == 0o600
                    and 0 < info.st_size <= 65536)
            pin = archive._identity(info)
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            try:
                require(archive._identity(os.fstat(fd)) == pin)
                raw = os.read(fd, 65537)
                require(len(raw) == info.st_size and archive._identity(os.fstat(fd)) == pin
                        and archive._identity(archive._snapshot(path)) == pin)
            finally:
                os.close(fd)
            request = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique)
            require(request['format'] == 'sabalan-biometric-review/v1' and request['kind'] == match[2]
                    and request['operationId'] == match[1] and type(request['command']) is str)
            if request['command'] in ('installation-stage', 'installation-initialize') or match[2] != 'installation-gate':
                require(type(request['deploymentId']) is str and request['deploymentId']
                        and request['deploymentId'] != operation)
            pins[name] = pin, hashlib.sha256(raw).digest()
        require(sorted(os.listdir(root)) == names and archive._identity(directory(root, uid)) == before)
        for name, (pin, _) in pins.items():
            require(archive._identity(archive._snapshot(root / name)) == pin)
        return pins

    def snapshot():
        guard()
        require(archive._mount(backup, archive._REMOTE) == mount)
        remote = directory(archive._REMOTE, remote_uid)
        require(remote.st_dev == remote_dev)
        scratch = Path('/run/sabalan-biometric-recovery')
        memory = directory(scratch, 0)
        result = (local(), remote.st_ino, empty(archive._REMOTE / 'biometric-registry', remote_uid, True),
                  requests(archive._REMOTE, remote_uid, remote_dev), memory.st_dev, memory.st_ino,
                  requests(scratch, 0, memory.st_dev))
        require(archive._mount(backup, archive._REMOTE) == mount and local() == result[0]
                and empty(archive._REMOTE / 'biometric-registry', remote_uid, True) == result[2])
        guard()
        return result

    def recheck(expected):
        nonlocal phase, session_pin, failed
        require(not failed)
        failed = True
        try:
            if phase != expected:
                # The owner checks the chained direct transition on both
                # sides of this call. No other session change is permitted.
                require(phase == 'MUTATION_STARTED' and expected == 'ROLLBACK_STARTED')
                current, stamp = _private(host, active, 0o600, 1024**2)
                require(encoded(current) == encoded(dict(session, phase=expected))
                        and stamp[0][0] == session_pin[0][0] and stamp[0][1] != session_pin[0][1])
                phase, session_pin = expected, stamp
            require(snapshot() == baseline)
            failed = False
        except Exception:
            raise RuntimeError('ERP_SMS_PRE_STAGE_FILES_HOLD') from None

    try:
        require(type(lock) is InheritedHost and type(session) is dict and Path.cwd() == ROOT
                and os.geteuid() == os.getegid() == 0 and session['phase'] == 'MUTATION_STARTED'
                and session['bootstrap'] is False)
        owner, held, original = os.getpid(), lock.check(), encoded(session)
        operation = session['deploymentId']
        require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + session['releaseId'])
        host = observer()
        reports = ROOT / 'reports/deploy'
        active = reports / 'active-deployment-session.json'
        registry = Path('/var/lib/sabalanerp/biometric-registry')
        _, session_pin = _private(host, active, 0o600, 1024**2)
        env_pin = host.file_digest(ENV_FILE)
        settings = ENV_FILE.read_text().splitlines()
        backup, = [line.partition('=')[2] for line in settings if line.startswith('DEPLOYMENT_BACKUP_HOST=')]
        require(re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9.-]*', backup)
                and [line for line in settings if line.startswith('DEPLOYMENT_REMOTE_MOUNT_HOST=')]
                == ['DEPLOYMENT_REMOTE_MOUNT_HOST=' + str(archive._REMOTE)])
        del settings
        mount = archive._mount(backup, archive._REMOTE)
        remote = archive._REMOTE.lstat()
        remote_uid, remote_dev = remote.st_uid, remote.st_dev
        require(remote_uid == 997)
        phase, failed = session['phase'], False
        baseline = snapshot()
        recheck(phase)
        return recheck
    except Exception:
        raise RuntimeError('ERP_SMS_PRE_STAGE_FILES_HOLD') from None
