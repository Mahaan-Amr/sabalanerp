"""Transport already sealed artifacts from a trusted private staging directory."""
import functools
import hashlib
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import time

from docker_engine_controller import Blocked, require

_NAMES = ('cold.enc', 'writable.enc', 'metadata.enc')


def _capacity(directory, artifacts):
    # Local preflight complements the caller's independent capacity gate.
    require(hasattr(os, 'statvfs'))
    fs = os.statvfs(directory)
    block = fs.f_frsize
    require(block > 0)
    blocks = sum((item['size'] + block - 1) // block for item in artifacts.values())
    require(fs.f_bavail >= blocks + (blocks + 19) // 20 + 16)


def _verify(directory, artifacts, guard):
    for name in _NAMES:
        guard()
        path = Path(directory) / name
        info = path.lstat()
        receipt = artifacts[name]
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
        require(type(receipt['size']) is int and info.st_size == receipt['size'] > 0)
        digest = hashlib.sha256()
        with path.open('rb') as source:
            while chunk := source.read(1024 * 1024):
                guard()
                digest.update(chunk)
        require(digest.hexdigest() == receipt['sha256'])


def _session(argv, directory, commands, check):
    check()
    child = subprocess.Popen(argv, cwd=directory, env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'},
                             stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, start_new_session=True)
    batch = ('\n'.join(commands) + '\n').encode()
    try:
        while True:
            remaining = check()
            try:
                child.communicate(batch, timeout=min(1, remaining))
                break
            except subprocess.TimeoutExpired:
                batch = None  # communicate resumes its buffered input
    except BaseException:
        try:
            os.killpg(child.pid, 9)
        except ProcessLookupError:
            pass
        finally:
            child.stdin.close()
            child.wait(timeout=5)
        raise
    require(child.returncode == 0)


def _protected(fn):
    @functools.wraps(fn)
    def checked(*args, **kwargs):
        try:
            return fn(*args, **kwargs)
        except (KeyError, OSError, TypeError, ValueError, subprocess.SubprocessError):
            raise Blocked('Engine transfer unavailable') from None
    return checked


@_protected
def transfer_sealed(directory, *, operation, artifacts, host, user, port, identity, known_hosts,
                    guard, timeout=3600):
    """Return ciphertext identities only after a fresh session reads back all three files.

    Caller owns private staging, authenticates the metadata and supplies trusted
    endpoint pins. Failed operations leave remote data for operator review.
    """
    argv, root, artifacts, check = _plan(operation, artifacts, host, user, port, identity,
                                         known_hosts, guard, timeout)
    _capacity(directory, artifacts)
    _verify(directory, artifacts, check)
    upload = [f'mkdir {root}'] + [f'put -f {name} {root}/{name}' for name in _NAMES]
    _session(argv, directory, upload, check)
    with tempfile.TemporaryDirectory(dir=directory) as readback:
        _download(argv, readback, root, artifacts, check)
    check()
    return dict(operation=operation, artifacts=artifacts, complete_recovery=False)


@_protected
def retrieve_sealed(directory, *, operation, artifacts, host, user, port, identity, known_hosts,
                    guard, timeout=3600):
    """Retrieve pinned ciphertext into a new Linux scratch directory.

    Caller owns the private parent and discards failed scratch. No upload or
    original staging data is needed. Authenticate metadata separately.
    """
    from native_engine_seal import _scratch

    argv, root, artifacts, check = _plan(operation, artifacts, host, user, port, identity,
                                         known_hosts, guard, timeout)
    check()
    directory = Path(directory)
    _scratch(directory.parent)
    directory.mkdir(mode=0o700)
    owner = _scratch(directory)
    _download(argv, directory, root, artifacts, check)
    check()
    require(os.path.samestat(owner, _scratch(directory)))
    return dict(operation=operation, artifacts=artifacts, complete_recovery=False)


def _plan(operation, artifacts, host, user, port, identity, known_hosts, guard, timeout):
    argv, root, check = _endpoint(operation, host, user, port, identity, known_hosts, guard, timeout)
    require(set(artifacts) == set(_NAMES))
    artifacts = {name: dict(artifacts[name]) for name in _NAMES}
    for receipt in artifacts.values():
        require(set(receipt) == {'sha256', 'size', 'complete_recovery'})
        require(receipt['complete_recovery'] is False)
        require(type(receipt['size']) is int and 0 < receipt['size'] < 2**63)
        require(re.fullmatch('[a-f0-9]{64}', receipt['sha256']))
    return argv, root, artifacts, check


def _endpoint(operation, host, user, port, identity, known_hosts, guard, timeout):
    require(type(timeout) in (float, int) and 0 < timeout <= 86400)
    deadline = time.monotonic() + timeout

    def check():
        guard()
        remaining = deadline - time.monotonic()
        require(remaining > 0)
        return remaining

    require(re.fullmatch(r'[a-zA-Z0-9_-]{1,128}', operation))
    require(re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}', host))
    require(re.fullmatch(r'[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}', user))
    require(type(port) is int and 0 < port <= 65535)
    for path in (identity, known_hosts):
        require(re.fullmatch(r'/[a-zA-Z0-9_./-]+', os.fspath(path)))
    argv = ['/usr/bin/sftp', '-b', '-', '-F', '/dev/null', '-P', str(port),
            f'-oIdentityFile={identity}', '-oPreferredAuthentications=publickey',
            '-oIdentitiesOnly=yes', '-oIdentityAgent=none', '-oForwardAgent=no', '-oBatchMode=yes',
            '-oStrictHostKeyChecking=yes', '-oGlobalKnownHostsFile=/dev/null', '-oUpdateHostKeys=no',
            f'-oUserKnownHostsFile={known_hosts}', f'{user}@{host}']
    root = f'/engine-recovery/{operation}'
    return argv, root, check


def _download(argv, directory, root, artifacts, check):
    _capacity(directory, artifacts)
    for name in _NAMES:
        size = artifacts[name]['size']
        limited = ['/usr/bin/prlimit', f'--fsize={size}', '--', *argv]
        _session(limited, directory, [f'get {root}/{name} {name}'], check)
    _verify(directory, artifacts, check)
