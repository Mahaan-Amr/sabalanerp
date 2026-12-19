"""Private native incident observations only. Never grants admission."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

STATE = '/opt/sabalanerp/.deploy-state/'
REPORTS = '/opt/sabalanerp/reports/deploy/'
COORD = '/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data/'
PATHS = (
    '/run/sabalan-policy/admitted', '/run/sabalan-postgres/.s.PGSQL.5432',
    '/run/sabalan-ingress/upstream.sock', '/opt/sabalanerp/deploy/runtime-peer/owner.sock',
    COORD + 'restart-inquiry', COORD + 'deployment-maintenance.json',
    COORD + 'pending-restore.json', COORD + 'runtime-recovery-closed.json',
    REPORTS + 'active-deployment-session.json', REPORTS + 'active-deployment.jsonl',
    STATE + 'engine.active', STATE + 'system-recovery-backup-active.json',
)
UNITS = ('docker.service', 'sabalan-postgres.service', 'nginx.service', 'sabalan-runtime.socket')


def unit_state(name):
    try:
        value = subprocess.run(['/usr/bin/systemctl', 'show', '-p', 'ActiveState', '--value', name],
                               capture_output=True, check=True, timeout=5, env={}).stdout.strip()
        if value in (b'active', b'inactive', b'failed', b'activating', b'deactivating', b'reloading'):
            return value.decode()
    except (OSError, subprocess.SubprocessError):
        pass
    return 'unknown'


def redirected(path):
    return any(not stat.S_ISDIR(parent.lstat().st_mode) for parent in reversed(path.parents))


def metadata(path):
    try:
        if redirected(path):
            return 'unsafe'
        info = path.lstat()
    except FileNotFoundError:
        return 'missing'
    except OSError:
        return 'unknown'
    return dict(mode=stat.filemode(info.st_mode), uid=info.st_uid, gid=info.st_gid,
                links=info.st_nlink, modifiedNs=info.st_mtime_ns)


def record(path, expected):
    try:
        if redirected(path):
            return 'unsafe', None
        info = path.lstat()
        if not (stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
                and not info.st_mode & 0o077 and 0 < info.st_size <= 16384):
            return 'unsafe', None
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOATIME)
        try:
            raw = os.read(fd, 16385)
            for check in (os.fstat(fd), path.lstat()):
                if not os.path.samestat(info, check) or info.st_ctime_ns != check.st_ctime_ns:
                    return 'unstable', None
        finally:
            os.close(fd)
        if len(raw) != info.st_size or hashlib.sha256(raw).hexdigest() != expected:
            return 'mismatch', None
        return 'match', json.loads(raw)
    except FileNotFoundError:
        return 'missing', None
    except (OSError, ValueError, RecursionError):
        return 'unknown', None


def inspect_host(root, active, digest, observe):
    report = dict(boot='unknown', paths={name: metadata(root / name[1:]) for name in PATHS},
                  units={name: observe(name) for name in UNITS})
    report['activeDigest'], claim = record(root / COORD[1:] / 'deployment-runtime-native.json', active)
    report['armDigest'], arm = record(root / STATE[1:] / ('runtime-' + active + '.json'), digest)
    try:
        previous = claim['guardian']['bootId']
        current = (root / 'proc/sys/kernel/random/boot_id').read_text().strip()
        if (claim['format'] == 'sabalan-runtime-native/v1' and claim['role'] == 'standalone'
                and claim['phase'] == 'ACTIVE' and arm['activeSha256'] == active
                and isinstance(arm['release']['native'], dict)
                and all(re.fullmatch('[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}', boot)
                        for boot in (current, previous))):
            report['boot'] = 'same' if current == previous else 'changed'
    except (OSError, KeyError, ValueError, TypeError, RecursionError):
        pass
    return report


if __name__ == '__main__':
    if os.geteuid() or len(sys.argv) != 3 or not all(re.fullmatch('[a-f0-9]{64}', arg) for arg in sys.argv[1:]):
        sys.exit('Require root, prior ACTIVE SHA-256 and arm SHA-256')
    print(json.dumps(inspect_host(Path('/'), *sys.argv[1:], unit_state), sort_keys=True))
