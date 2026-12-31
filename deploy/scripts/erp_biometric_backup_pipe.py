"""Run only the pinned independent review under the backup host's storage lock."""
import hashlib
import os
from pathlib import Path
import re
import stat
import subprocess

from erp_sms_admin_channel import _admin_session


def _require(ok):
    if not ok:
        raise RuntimeError('ERP_INDEPENDENT_REVIEW_HOLD')


def _review_kind(command, kind):
    return ((kind == 'installation-gate' and command in {
        'installation-preflight','installation-inventory','installation-drain-check','installation-drain',
        'installation-drained','installation-prepare','installation-stage','installation-initialize'}) or
        (command == 'installation-drain-recover' and kind in {'installation-gate','reader-recovery-step'}) or
        (command == 'verify-enrollment' and kind in {'carrier','deployment'}) or
        (command == 'register-pc03' and kind in {'registration','registration-prepared'}) or
        (kind == 'installation-staged' and command == 'installation-stage') or
        (command == 'installation-initialize' and kind in {'installation','initial','installation-completion'}) or
        ((kind == 'enrolled-return' and command == 'enrolled-rollback-carriers') or
        (kind == 'early-return' and command == 'early-rollback-carriers')))


def _review_seconds(command):
    if command == 'installation-prepare':
        return 266
    if command == 'register-pc03':
        return 30
    if command in ('installation-drain-check', 'installation-drain', 'installation-drained',
                   'installation-drain-recover', 'installation-stage', 'installation-initialize',
                   'early-rollback-carriers', 'enrolled-rollback-carriers', 'verify-enrollment'):
        return 146
    return 26


def _launch_review(commit, pins, operation, command, kind):
    import fcntl
    admin = _admin_session()
    _require(re.fullmatch('[a-f0-9]{40}', commit) and re.fullmatch('[a-f0-9]{64}', operation))
    _require(_review_kind(command, kind))
    base = Path('/root/sabalan-recovery-private') / ('biometric-owner-' + commit)
    entry = 'deploy/scripts/biometric-installation-review.mjs'
    _require(Path(__file__) == base / 'deploy/scripts/erp_biometric_backup_pipe.py' and
             {entry,'deploy/scripts/biometric-installation-issuer.mjs','deploy/scripts/erp_worker_custody.py',
              'deploy/scripts/biometric-registry-issuer-validation.mjs','deploy/scripts/biometric-recovery-issuer-policy.mjs',
              'deploy/scripts/erp_legacy_archive.py','deploy/scripts/biometric-legacy-archive.mjs'} <= set(pins))
    lock = Path('/run/lock/sabalan-backup-storage.lock')
    def check():
        admin()
        info = lock.lstat()
        _require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022 and
                 info.st_nlink == 1 and lock.resolve(strict=True) == lock and os.path.samestat(info, os.fstat(9)))
        for key, digest in pins.items():
            _require(re.fullmatch(r'(?:deploy|backend)/scripts/[a-zA-Z0-9_-]+\.(?:mjs|py)', key))
            path = base / key
            _require(path.resolve(strict=True) == path)
            for directory in (path.parent, path.parent.parent, base):
                current = directory.lstat()
                _require(stat.S_ISDIR(current.st_mode) and current.st_uid == 0 and not current.st_mode & 0o022)
            original = path.lstat()
            _require(stat.S_ISREG(original.st_mode) and original.st_uid == 0 and original.st_nlink == 1 and
                     not original.st_mode & 0o022 and hashlib.sha256(path.read_bytes()).hexdigest() == digest and
                     os.path.samestat(original, path.lstat()) and path.lstat().st_ctime_ns == original.st_ctime_ns)
    os.umask(0o077)
    fd = os.open(lock, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC)
    if fd != 9:
        try:
            _require(not os.path.lexists('/proc/self/fd/9'))
            os.dup2(fd,9,inheritable=False)
        finally:
            os.close(fd)
    try:
        fcntl.flock(9,fcntl.LOCK_EX | fcntl.LOCK_NB)
        check()
        subprocess.run(['/usr/bin/node',base / entry,operation,command,kind], cwd=base,
            env={'PATH':'/usr/bin:/bin','LC_ALL':'C'}, pass_fds=(9,), stderr=subprocess.DEVNULL,
            timeout=_review_seconds(command), check=True)
        check()
    finally:
        os.close(9)
