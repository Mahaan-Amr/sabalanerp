"""Private, read-only host input checks. Never derive custody pins from the files."""
from contextlib import ExitStack, contextmanager
import hashlib
import json
import os
import re
import stat
from types import MappingProxyType

from erp_release_operator import BASE, HASH
from native_advisory import InheritedHost


def _check(ok):
    if not ok:
        raise ValueError('ERP_SMS_INPUTS_UNPROVEN')


def _unique(items):
    result = {}
    for key, value in items:
        _check(key not in result)
        result[key] = value
    return result


def _invalid_constant(_):
    raise ValueError('ERP_SMS_INPUTS_UNPROVEN')


def _directory(info, private):
    _check(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
    if private:
        _check(info.st_gid == 0 and stat.S_IMODE(info.st_mode) == 0o700)
    return info.st_dev, info.st_ino


def _base(stack):
    # Walk the fixed absolute path using pinned parents. Recheck each name
    # against its open descriptor before and after the private owner's use.
    chain = []
    parent = None
    for component in BASE.parts:
        fd = os.open(component, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC,
                     dir_fd=parent)
        stack.callback(os.close, fd)
        private = component == BASE.name
        chain.append((parent, component, fd, private, _directory(os.fstat(fd), private)))
        parent = fd

    def check():
        for directory, name, opened, private, expected in chain:
            named = os.stat(name, dir_fd=directory, follow_symlinks=False)
            _check(_directory(named, private) == expected == _directory(os.fstat(opened), private))

    check()
    return parent, check


def _identity(info, limit):
    _check(stat.S_ISREG(info.st_mode) and info.st_uid == info.st_gid == 0
           and stat.S_IMODE(info.st_mode) == 0o400 and info.st_nlink == 1
           and 0 < info.st_size <= limit)
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def _reader(stack, directory, name, digest, limit, *, with_bytes=False):
    def named():
        return _identity(os.stat(name, dir_fd=directory, follow_symlinks=False), limit)

    original = named()
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=directory)
    stack.callback(os.close, fd)

    def check():
        _check(original == _identity(os.fstat(fd), limit) == named())

    def read():
        check()
        raw = os.pread(fd, original[2] + 1, 0)
        check()
        _check(len(raw) == original[2] and hashlib.sha256(raw).hexdigest() == digest)
        value = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique, parse_constant=_invalid_constant)
        _check(type(value) is dict)
        return (value, raw) if with_bytes else value

    check()
    return read, check


def _bound(operation, grant, drain, hold, drain_digest, hold_digest):
    # Check the three-way binding. The in-container authority still owns
    # lease, catalog, clock, mount and transaction validation.
    _check(grant['format'] == 'sabalan-native-sms-tracking-grant/v1'
           and drain['format'] == 'sabalan-native-sms-drain/v1'
           and hold['format'] == 'sabalan-buyer-sms-hold/v1'
           and grant['operation'] == drain['operation'] == operation == 'deploy-' + grant['release']
           and grant['delivery'] == drain_digest and grant['hold'] == drain['hold'] == hold_digest
           and hold['operation'] == 'deploy-' + hold['release'] and hold['operation'] != operation
           and re.fullmatch('[a-zA-Z0-9_-]{1,43}', hold['release'])
           and re.fullmatch('[a-f0-9]{40}', grant['target']) and grant['target'] == drain['target']
           and re.fullmatch(HASH, grant['checkpoint']) and grant['checkpoint'] == drain['checkpoint']
           and re.fullmatch(HASH, grant['worker']) and grant['worker'] == drain['worker']
           and re.fullmatch('sha256:' + HASH, grant['previous'])
           and grant['previous'] == drain['image'] == hold['backendImage']
           and grant['system'] == hold['system'] and grant['oid'] == hold['oid']
           and hold['unknownExcludedFromWorkerAndDirectSend'] is True
           and hold['preserveForReconciliation'] is True and hold['heldBuyerSms']['count'] == 3
           and re.fullmatch(HASH, hold['heldBuyerSms']['sha256'])
           and drain['status'] == 'exited' and drain['oomKilled'] is False
           and all(type(drain[key]) is int and drain[key] == 0 for key in ('pid', 'exitCode')))


@contextmanager
def verified_sms_inputs(lock, guard, *, operation, grant_digest, drain_digest, hold_digest):
    """Borrow three fixed host paths under the existing owner's live FD9.

    Supply independently authenticated digests. Keep consumption synchronous
    inside the context. No file contents or execution permission are returned.
    """
    with ExitStack() as stack:
        try:
            _check(type(lock) is InheritedHost and lock.fd == 9 and callable(guard)
                   and os.geteuid() == os.getegid() == 0
                   and re.fullmatch('deploy-[a-zA-Z0-9_-]{1,43}', operation)
                   and all(re.fullmatch(HASH, pin) for pin in (grant_digest, drain_digest, hold_digest)))
            held = lock.check()

            def owner():
                _check(lock.check() == held)
                result = guard()
                _check((result is None or result is True) and lock.check() == held)

            owner()
            directory, check_base = _base(stack)
            paths = {'grant': BASE / ('sms-grant-' + operation + '.json'),
                     'drain': BASE / ('sms-drain-' + operation + '.json'),
                     'hold': BASE / ('sms-hold-' + hold_digest + '.json')}
            readers = {key: _reader(stack, directory, paths[key].name, pin, maximum)
                       for key, pin, maximum in (('grant', grant_digest, 65536),
                                                 ('drain', drain_digest, 65536),
                                                 ('hold', hold_digest, 16384))}

            def verify():
                try:
                    check_base()
                    _bound(operation, readers['grant'][0](), readers['drain'][0](), readers['hold'][0](),
                           drain_digest, hold_digest)
                finally:
                    owner()
                for _, check in readers.values():
                    check()
                check_base()

            verify()
        except Exception:
            raise ValueError('ERP_SMS_INPUTS_UNPROVEN') from None
        try:
            yield MappingProxyType(paths)
        finally:
            try:
                # Re-read even on consumer failure. A stale owner cannot turn
                # a successful file comparison into a successful handoff.
                verify()
            except Exception:
                raise ValueError('ERP_SMS_INPUTS_UNPROVEN') from None
