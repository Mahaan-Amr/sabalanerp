"""Borrow only the still-held deployment lock for the reviewed failed UI attempt."""
import ctypes
import os
from pathlib import Path
import re
import select
import stat
import subprocess
import sys

ROOT = Path('/opt/sabalanerp')
LOCK = ROOT / '.deploy-state/deployment.lock'
PID = 70336
PROC = Path('/proc/70336')
HERE = Path(__file__).resolve().parent


def require(value):
    if not value:
        raise RuntimeError('unproven custody')


def owner(fd=None):
    info = LOCK.lstat()
    require(LOCK.resolve(strict=True) == LOCK and stat.S_ISREG(info.st_mode) and info.st_uid == 0
            and info.st_nlink == 1 and not info.st_mode & 0o022
            and (os.major(info.st_dev), os.minor(info.st_dev), info.st_ino) == (7, 2, 156487))
    # Execution is already inside the pinned isolated Engine namespaces.
    # The original FD was opened by the outer Python owner in its own mount.
    for proc, mount, network, birth in ((PROC, 4026532848, 4026531833, '1551932'),
                                       (Path('/proc/58705'), 4026532942, 4026532866, '1464667'),
                                       (Path('/proc/self'), 4026532942, 4026532866, None)):
        require(proc.stat().st_uid == 0)
        for key, ino in (('mnt', mount), ('net', network), ('pid', 4026532850)):
            require((proc / 'ns' / key).stat().st_ino == ino)
        if birth:
            require((proc / 'stat').read_text().rsplit(')', 1)[1].split()[19] == birth)
    require((PROC / 'comm').read_text().strip() == 'python3')
    require(re.search(r'^mnt_id:\s+830$', (PROC / 'fdinfo/9').read_text(), re.M))
    require(os.path.samestat((PROC / 'fd/9').stat(), info))
    pattern = r'^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+70336\s+07:02:156487\s+0\s+EOF$'
    require(re.search(pattern, (PROC / 'fdinfo/9').read_text(), re.M))
    if fd is not None:
        require(os.path.samestat(os.fstat(fd), info))
        require(re.search(pattern, Path(f'/proc/self/fdinfo/{fd}').read_text(), re.M))


def run():
    global phase
    require(len(sys.argv) == 3 and os.getuid() == os.geteuid() == 0 and Path.cwd() == ROOT)
    require(sys.flags.isolated and sys.dont_write_bytecode and re.fullmatch('[a-f0-9]{64}', sys.argv[2]))
    require(not os.path.lexists('/proc/self/fd/9'))
    env = {'PATH': '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', 'LC_ALL': 'C'}
    for key in ('DEPLOYMENT_QA_REHEARSAL_PLAN_FILE', 'DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256', 'WSL_INTEROP'):
        if key in os.environ:
            env[key] = os.environ[key]
    phase = 'owner'
    handle = os.pidfd_open(PID)
    require(handle != 9)
    owner()
    phase = 'descriptor'
    # The kernel must authorize this exact duplication. No reopen, ptrace,
    # new flock, permission change, owner signal or fallback syscall.
    duplicate = ctypes.CDLL(None, use_errno=True).pidfd_getfd
    duplicate.argtypes = (ctypes.c_int, ctypes.c_int, ctypes.c_uint)
    duplicate.restype = ctypes.c_int
    fd = duplicate(handle, 9, 0)
    require(fd >= 3)
    owner(fd)
    if fd != 9:
        os.dup2(fd, 9, inheritable=False)
        os.close(fd)
    owner(9)
    require(not select.select([handle], [], [], 0)[0])
    phase = 'handoff'
    result = subprocess.run(['node', HERE / 'synthetic-handoff.mjs', *sys.argv[1:]], cwd=ROOT,
                            env=env, pass_fds=(9,), check=False)
    phase = 'final-custody'
    owner(9)
    require(not select.select([handle], [], [], 0)[0])
    # Closing our duplicate leaves the original owner in charge. Never LOCK_UN.
    os.close(9)
    os.close(handle)
    return result.returncode


if __name__ == '__main__':
    phase = 'input'
    try:
        sys.exit(run())
    except Exception:
        sys.exit('SYNTHETIC_PRELEASE_STOPPED:' + phase)
