"""Pinned SSH callback for NativeEngineRecovery and its backup-only forced command."""
from contextlib import contextmanager
import hashlib
import json
import os
import re
from pathlib import Path
import secrets
import stat
import subprocess
import sys
import tempfile

from docker_engine_controller import Blocked, require
from native_engine_recovery import verify_backup
from native_engine_seal import METADATA_LIMIT, _canonical
from native_engine_transfer import _plan

_COMMAND = 'verify-engine-v1'
_LIMIT = 2048


def _response(data, result):
    require(re.fullmatch('[a-f0-9]{64}', result))
    return _canonical(dict(digest=hashlib.sha256(data + result.encode('ascii')).hexdigest(), proof=result))


def _request(data):
    require(len(data) <= _LIMIT)
    request = json.loads(data)
    require(_canonical(request) == data)
    require(set(request) == {'operation', 'nonce', 'pin', 'challenge', 'receipt'})
    require(re.fullmatch('[a-zA-Z0-9_-]{1,128}', request['operation']))
    for name in ('pin', 'challenge', 'nonce'):
        require(re.fullmatch('[a-f0-9]{64}', request[name]))
    receipt = request['receipt']
    require(set(receipt) == {'artifacts', 'metadata', 'complete_recovery'})
    require(receipt['complete_recovery'] is False)
    metadata = receipt['metadata']
    require(set(metadata) == {'name', 'archive', 'sha256', 'complete_recovery'})
    require(metadata['name'] == 'metadata.json' and metadata['complete_recovery'] is False)
    require(re.fullmatch('[a-f0-9]{64}', metadata['sha256']))
    archive = metadata['archive']
    require(isinstance(archive, list) and len(archive) == 6 and archive[:5] == [None] * 5)
    require(type(archive[5]) is int and 0 < archive[5] <= METADATA_LIMIT)
    artifacts = receipt['artifacts']
    require(isinstance(artifacts, dict) and set(artifacts) == {'metadata.enc', 'cold.enc', 'writable.enc'})
    for item in artifacts.values():
        require(set(item) == {'size', 'sha256', 'complete_recovery'})
        require(item['complete_recovery'] is False and re.fullmatch('[a-f0-9]{64}', item['sha256']))
        require(type(item['size']) is int and 0 < item['size'] < 2**63)
    request.pop('nonce')
    return request


@contextmanager
def _directory(path):
    require(path.is_absolute() and path.resolve(strict=True) == path)
    if os.name == 'posix':
        # Pin the Linux directory while opening each fixed filename with O_NOFOLLOW.
        fd = os.open(path, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
        try:
            yield Path('/proc/self/fd') / str(fd)
            require(os.path.samestat(path.lstat(), os.fstat(fd)))
        finally:
            os.close(fd)
    else:
        yield path


def answer(data, *, root, private_pem, guard):
    """Backup site provides a trusted storage root outside caller control."""
    request = _request(data)

    def check():
        require(guard() is not False)

    check()
    with _directory(root / request['operation']) as directory:
        files = {}
        for name, item in request['receipt']['artifacts'].items():
            info = (directory / name).lstat()
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size == item['size'])
            files[name] = info
        result = verify_backup(directory, private_pem=private_pem, guard=check, **request)
        for name, info in files.items():
            current = (directory / name).lstat()
            require(os.path.samestat(info, current) and info.st_ctime_ns == current.st_ctime_ns
                    and info.st_mtime_ns == current.st_mtime_ns and info.st_size == current.st_size)
    check()
    return _response(data, result)


def forced_command(*, root, private_pem, guard):
    """Dedicated backup account entry. The site wrapper supplies key custody and deadline."""
    try:
        require(os.environ.get('SSH_ORIGINAL_COMMAND') == _COMMAND)
        data = sys.stdin.buffer.read(_LIMIT + 1)
        reply = answer(data, root=root, private_pem=private_pem, guard=guard)
        sys.stdout.buffer.write(reply)
        sys.stdout.buffer.flush()
    except Exception:
        raise SystemExit(1) from None


def verify_remote(*, operation, receipt, pin, challenge, guard, host, user, port, identity,
                  known_hosts, timeout=3600):
    """Bind the dedicated forced-command endpoint with functools.partial at the site."""
    def supervised():
        require(guard() is not False)

    try:
        # Share the transfer endpoint policy, deadline and artifact validation.
        argv, _, _, check = _plan(operation, receipt['artifacts'], host, user, port, identity,
                                  known_hosts, supervised, timeout)
        data = _canonical(dict(operation=operation, receipt=receipt, pin=pin, challenge=challenge,
                               nonce=secrets.token_hex(32)))
        _request(data)
        return _exchange(argv, port, identity, _COMMAND, data, check)
    except (AttributeError, OSError, ValueError, KeyError, TypeError, RecursionError, subprocess.SubprocessError):
        raise Blocked('Engine verification unavailable') from None


def _exchange(argv, port, identity, command_name, data, check):
    options = argv[argv.index(f'-oIdentityFile={identity}'):]
    command = ['/usr/bin/prlimit', '--fsize=512', '--', '/usr/bin/ssh', '-F', '/dev/null',
               '-T', '-oClearAllForwardings=yes', '-p', str(port), *options, command_name]
    check()
    with tempfile.TemporaryFile() as output:
        child = subprocess.Popen(command, env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'},
                                 stdin=subprocess.PIPE, stdout=output, stderr=subprocess.DEVNULL,
                                 start_new_session=True)
        try:
            payload = data
            while True:
                try:
                    child.communicate(payload, timeout=min(1, check()))
                    break
                except subprocess.TimeoutExpired:
                    payload = None
        except BaseException:
            child.kill()
            child.stdin.close()
            child.wait(timeout=5)
            raise
        require(child.returncode == 0)
        output.seek(0)
        raw = output.read(513)
    check()
    proof = json.loads(raw)['proof']
    require(raw == _response(data, proof))
    return proof
