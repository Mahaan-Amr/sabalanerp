"""Compare the original AFTER receipt under the backup guardian's existing locks."""
from contextlib import ExitStack
import json
import secrets
import os
import re

import erp_sms_custody as custody
from erp_sms_initial_archive import _hold_initial_archive, _pin
from independent_drill_bootstrap import hold_locks, storage_owner


def _check(ok):
    if not ok:
        raise ValueError('ERP_SMS_RESTORED_CUSTODY_HOLD')


def _observe_restored_source(expected_scope, stored, restored_oid, read, live):
    """The authenticated owner witnessed finalize. No receipt is issued here."""
    from erp_sms_initial_source import _compare
    from independent_drill_restore import same_json

    def sample():
        _check(live() is True)
        nonce = secrets.token_hex(32)
        row = _compare(read(nonce), nonce, restored_oid=restored_oid)
        identity, checkpoint, catalog, pair = row
        _check(identity['databaseOid'] != restored_oid
               and pair['installation_sha256'] == stored and live() is True)
        return identity, checkpoint, catalog, pair

    with ExitStack() as stack:
        hold_locks(stack)
        first = sample()
        _, checkpoint, _, pair = first
        digest = _compare_restored_custody(expected_scope=expected_scope, stored=stored,
            checkpoint=checkpoint, installation_bytes=pair['installation_bytes'], live=live)
        last = sample()
        _check(first[3] == last[3] and all(same_json(a, b) for a, b in zip(first[:3], last[:3])))
    _check(live() is True and digest == stored)
    return digest


def _compare_restored_custody(*, expected_scope, stored, checkpoint, installation_bytes, live):
    """Borrow the guardian's live exchange. Scope and STORED come from the
    workstation, independently of the original checkpoint and installation
    bytes supplied for comparison. Only the primary verifies restoration.
    """
    held = storage_owner()

    def guard():
        _check(storage_owner() == held == custody._storage_lock(held[1]))
        _check(live() is True and storage_owner() == held == custody._storage_lock(held[1]))

    guard()
    _check(type(expected_scope) is tuple and len(expected_scope) == 3
           and all(type(value) is str for value in expected_scope))
    operation, target, checksum = expected_scope
    _check(re.fullmatch('deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', operation)
           and re.fullmatch('[a-f0-9]{40}', target) and re.fullmatch('[a-f0-9]{64}', checksum)
           and type(checkpoint) is dict and checkpoint['checksum'] == checksum
           and checkpoint['deploymentId'] == operation and checkpoint['targetCommit'] == target)
    # The promoted database can have a different OID. Keep the original
    # installation bound to the source of the independently held 558 archive.
    source = checkpoint['sourceDatabase']
    identity = dict(database=source['name'], databaseOid=source['oid'],
                    systemIdentifier=source['systemIdentifier'])
    pair = dict(installation_bytes=installation_bytes, installation_sha256=stored)
    name, raw = custody._validated_pair(pair, operation, identity)
    _check(name == 'installation.json' and json.loads(raw)['target_commit'] == target)

    directory = os.open(custody._ROOT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        custody._check_root(directory)
        root = _pin(os.fstat(directory))
        original = _pin(os.stat(name, dir_fd=directory, follow_symlinks=False))

        def compare():
            guard()
            custody._check_root(directory)
            _check(_pin(os.fstat(directory)) == root)
            with os.scandir(directory) as entries:
                first = next(entries, None)
                _check(first is not None and first.name == name and next(entries, None) is None)
            custody._read_back(directory, name, raw, sync=False)
            _check(_pin(os.stat(name, dir_fd=directory, follow_symlinks=False)) == original)
            custody._check_root(directory)
            _check(_pin(os.fstat(directory)) == root)
            guard()

        compare()
        with _hold_initial_archive(operation=operation, identity=identity, checkpoint=checkpoint, guard=guard):
            _check((checkpoint['deploymentId'], checkpoint['targetCommit'], checkpoint['checksum']) == expected_scope)
            compare()
        compare()
    finally:
        os.close(directory)
    guard()
    return stored
