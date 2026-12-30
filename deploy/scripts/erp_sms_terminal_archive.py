"""Backup comparison only, within the guardian's authenticated terminal exchange."""
from contextlib import contextmanager, ExitStack
import hashlib
import json
import os
import re
import secrets
import threading
import time

import erp_sms_custody as custody
from erp_sms_initial_archive import _hold_initial_archive
from erp_sms_initial_source import _compare
from independent_drill_bootstrap import hold_locks, storage_owner
from independent_drill_restore import same_json


def _check(ok):
    if not ok:
        raise ValueError('ERP_SMS_TERMINAL_ARCHIVE_HOLD')


@contextmanager
def _hold_terminal_source(read, live, deadline, expected_scope):
    """The guardian must bind read to the completed primary owner, never AFTER.

    expected_scope is the original workstation tuple, independent of stdin.
    The wire document does not authenticate completion. This scope only compares
    observations and supplies the existing receipt schema to its local owner.
    """
    _check(callable(read) and callable(live) and type(expected_scope) is tuple
           and len(expected_scope) == 3 and all(type(v) is str for v in expected_scope)
           and type(deadline) in (float, int) and 0 < deadline - time.monotonic() <= 900)
    operation, target, checksum = expected_scope
    _check(re.fullmatch(r'deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', operation)
           and re.fullmatch('[a-f0-9]{40}', target) and re.fullmatch('[a-f0-9]{64}', checksum))
    numerator, denominator = deadline.as_integer_ratio()
    end_ns = numerator * 1_000_000_000 // denominator
    owner = os.getpid(), threading.current_thread()

    with ExitStack() as stack:
        hold_locks(stack)
        held = storage_owner()

        def guard():
            _check((os.getpid(), threading.current_thread()) == owner and time.monotonic_ns() < end_ns
                   and storage_owner() == held == custody._storage_lock(held[1]))
            _check(live() is True and time.monotonic_ns() < end_ns
                   and storage_owner() == held == custody._storage_lock(held[1]))

        def observe():
            guard()
            nonce = secrets.token_hex(32)
            try:
                result = _compare(read(nonce), nonce, terminal=True)
            except Exception:
                raise ValueError('ERP_SMS_TERMINAL_ARCHIVE_HOLD') from None
            guard()
            return result

        identity, checkpoint, catalog, installation = observe()
        _check((catalog['deploymentId'], catalog['targetCommit'], checkpoint['checksum']) == expected_scope
               and 'smsInstallation' not in checkpoint)
        session = secrets.token_hex(16), time.monotonic_ns(), end_ns
        directory = os.open(custody._ROOT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
        stack.callback(os.close, directory)
        custody._check_root(directory)
        name = 'checkpoint-' + operation + '.json'

        def stamp(filename):
            info = os.stat(filename, dir_fd=directory, follow_symlinks=False)
            return info.st_dev, info.st_ino, info.st_size, info.st_ctime_ns, info.st_mtime_ns

        def verify_file(filename, expected):
            before = stamp(filename)
            custody._read_back(directory, filename, expected, sync=False)
            _check(stamp(filename) == before)
            return before

        first = verify_file('installation.json', installation['installation_bytes'])
        archive = stack.enter_context(_hold_initial_archive(
            operation=operation, identity=identity, checkpoint=checkpoint, guard=guard))
        # Same first-deployment fields as _read_initial_return_receipts. That
        # reader needs both records on disk. Here the second may not exist yet.
        row = {key: identity[key] for key in ('database', 'databaseOid', 'systemIdentifier')}
        row.update(latest_deployment_id=operation, latest_target_commit=target,
                   checkpoint_sha256=checksum, installation_sha256=installation['installation_sha256'])
        raw = (json.dumps(row, sort_keys=True, separators=(',', ':')) + '\n').encode('ascii')
        pair = dict(installation, latest_bytes=raw, latest_sha256=hashlib.sha256(raw).hexdigest())
        _check(custody._validated_pair(pair, operation, identity, checkpoint_checksum=checksum) == (name, raw))
        second = None
        failed = False

        def files():
            nonlocal second
            custody._check_root(directory)
            # Installation is the only predecessor. Permit only the exact
            # checkpoint to appear during the independent owner's append.
            with os.scandir(directory) as entries:
                names = set()
                for entry in entries:
                    _check(entry.name in ('installation.json', name) and entry.name not in names)
                    names.add(entry.name)
            _check('installation.json' in names and verify_file('installation.json', pair['installation_bytes']) == first)
            if name in names:
                current = verify_file(name, raw)
                _check(second is None or second == current)
                second = current
            else:
                _check(second is None)
            custody._check_root(directory)

        class _TerminalObservation:
            __slots__ = ()

            def binding(self):
                nonlocal failed
                _check(self is scope and not failed)
                failed = True
                guard()
                files()
                guard()
                _check(session[1] <= time.monotonic_ns() < end_ns)
                failed = False
                return operation, session, held, identity.copy()

            def release_scope(self):
                self.binding()
                return expected_scope

            def readback(self):
                nonlocal failed
                self.binding()
                failed = True
                archive()
                source, current, observed, actual = observe()
                _check(same_json(source, identity) and same_json(current, checkpoint)
                       and same_json(observed, catalog) and actual == installation)
                files()
                archive()
                guard()
                failed = False
                return pair.copy()

        scope = _TerminalObservation()
        try:
            scope.readback()
            yield scope
            scope.readback()
        finally:
            failed = True
            scope = None
            del archive, pair, installation, checkpoint, identity, catalog
