"""Exclusive storage of an independently issued SMS grant. No issuer or launcher."""
from contextlib import ExitStack
import hashlib
import json
import os
import re
import threading
import time

from erp_release_operator import HASH, require
from erp_sms_drain import _nanos
from erp_sms_inputs import (_base, _bound, _identity, _invalid_constant, _reader,
                            _unique, verified_sms_inputs)
from native_advisory import InheritedHost


def _store_issued_grant(*, lock, guard, operation, issued, grant_digest, drain_digest, hold_digest):
    """The owner must first authenticate the issuer and compare the exact bytes.

    Borrow the owner's live pre-launch guard. A partial write or failed
    readback leaves the name occupied for reconciliation, never retry.
    """
    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and callable(guard)
                and os.geteuid() == os.getegid() == 0
                and re.fullmatch('deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', operation)
                and all(re.fullmatch(HASH, value) for value in (grant_digest, drain_digest, hold_digest))
                and type(issued) is bytes and 0 < len(issued) <= 65536
                and hashlib.sha256(issued).hexdigest() == grant_digest)
        owner = os.getpid(), threading.current_thread()
        held = lock.check()
        grant = json.loads(issued.decode('ascii'), object_pairs_hook=_unique, parse_constant=_invalid_constant)
        require(type(grant) is dict and set(grant) == set(
            'format operation release tokenSha256 target image previous system oid operator pid birth '
            'checkpoint rows releaseSet before after delivery hold worker'.split())
            and all(re.fullmatch(HASH, grant[key]) for key in ('tokenSha256', 'rows', 'releaseSet', 'before', 'after'))
            and re.fullmatch('sha256:' + HASH, grant['image']) and grant['image'] != grant['previous']
            and type(grant['pid']) is int and 1 < grant['pid'] <= 2**53 - 1
            and re.fullmatch(r'[0-9]+\.[0-9]{6}', grant['birth'])
            and re.fullmatch('[a-z_][a-z0-9_]{0,62}', grant['operator'])
            and all(re.fullmatch('[1-9][0-9]*', grant[key]) for key in ('system', 'oid')))

        def ownership():
            require((os.getpid(), threading.current_thread()) == owner and lock.fd == 9
                    and os.geteuid() == os.getegid() == 0 and lock.check() == held)

        def live():
            ownership()
            result = guard()
            require(result is None or result is True)
            ownership()

        live()
        with ExitStack() as stack:
            directory, check_base = _base(stack)
            name = 'sms-grant-' + operation + '.json'
            attempt = 'sms-attempt-' + operation + '.json'

            def absent(entry):
                try:
                    os.stat(entry, dir_fd=directory, follow_symlinks=False)
                except FileNotFoundError:
                    return
                raise ValueError('ERP_SMS_PRIOR_PUBLICATION_HOLD')

            check_base()
            absent(attempt)
            absent(name)
            drain, check_drain = _reader(stack, directory, 'sms-drain-' + operation + '.json',
                                          drain_digest, 65536)
            hold, check_hold = _reader(stack, directory, 'sms-hold-' + hold_digest + '.json',
                                       hold_digest, 16384)
            observed = _nanos(drain()['observedAt'])
            start = time.monotonic_ns()
            age = time.time_ns() - observed
            require(0 <= age < 180_000_000_000)
            expires = start + 180_000_000_000 - age

            def check_inputs():
                ownership()
                check_base()
                observation, receipt = drain(), hold()
                _bound(operation, grant, observation, receipt, drain_digest, hold_digest)
                require(type(receipt['heldBuyerSms']['count']) is int
                        and 0 < _nanos(observation['finishedAt']) <= observed == _nanos(observation['observedAt']))
                check_drain()
                check_hold()
                check_base()
                absent(attempt)
                ownership()
                require(0 <= time.time_ns() - observed < 180_000_000_000 and time.monotonic_ns() < expires)

            check_inputs()
            live()
            check_inputs()
            absent(name)
            fd = os.open(name, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW | os.O_CLOEXEC,
                         0o400, dir_fd=directory)
            stack.callback(os.close, fd)
            os.fsync(directory)
            offset = 0
            while offset < len(issued):
                check_inputs()
                count = os.write(fd, issued[offset:])
                require(count > 0)
                offset += count
            os.fsync(fd)
            os.fsync(directory)
            written = _identity(os.fstat(fd), len(issued))
            require(written[0] == os.fstat(directory).st_dev)
            read, check_grant = _reader(stack, directory, name, grant_digest, 65536, with_bytes=True)

            def stored():
                check_inputs()
                require(read()[1] == issued and written == _identity(os.fstat(fd), len(issued))
                        == _identity(os.stat(name, dir_fd=directory, follow_symlinks=False), len(issued)))
                check_grant()

            stored()
            with verified_sms_inputs(lock, live, operation=operation, grant_digest=grant_digest,
                                     drain_digest=drain_digest, hold_digest=hold_digest):
                stored()
            stored()
    except Exception:
        raise RuntimeError('ERP_SMS_GRANT_STORAGE_HOLD') from None
