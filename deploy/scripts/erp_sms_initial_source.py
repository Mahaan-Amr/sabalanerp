"""Private live comparison on the backup host. No receipt write or admission.

The root guardian owns the authenticated primary connection. Never interpret
a challenge response alone as proof of the sender's identity.
"""
import base64
from contextlib import contextmanager, ExitStack
import json
import os
import secrets
import threading
import time

from erp_sms_custody import _storage_lock
from erp_sms_custody_preflight import check_initial_sms_custody
from erp_sms_initial_archive import _hold_initial_archive
from erp_sms_install_compare import _compare_initial_installation
from independent_drill_bootstrap import hold_locks, storage_owner
from independent_drill_restore import MIB, parse, same_json


def _check(ok):
    if not ok:
        raise ValueError('ERP_SMS_INITIAL_SOURCE_UNPROVEN')


def _compare(raw, nonce):
    _check(type(raw) is bytes and 0 < len(raw) <= 96 * MIB and raw.endswith(b'\n'))
    record = parse(raw.decode('ascii'))
    _check(type(record) is dict and set(record) == {
        'nonce', 'identity', 'checkpoint', 'catalog', 'reference', 'installation'
    } and record['nonce'] == nonce)
    canonical = json.dumps(record, sort_keys=True, separators=(',', ':'), allow_nan=False)
    _check(raw == (canonical + '\n').encode('ascii'))
    identity, checkpoint = record['identity'], record['checkpoint']
    _check(type(identity) is dict and set(identity) == {
        'database', 'databaseOid', 'systemIdentifier', 'operator', 'peerRole', 'auth'
    } and type(checkpoint) is dict)
    catalog = record['catalog']
    _check(type(catalog) is dict and set(catalog) == {
        'deploymentId', 'targetCommit', 'receiptSha256', 'activationMicros', 'productionAdmission'
    } and catalog['productionAdmission'] is False and same_json(record['reference'], catalog)
        and catalog['deploymentId'] == checkpoint['deploymentId']
        and catalog['targetCommit'] == checkpoint['targetCommit'])
    encoded = record['installation']
    _check(type(encoded) is str and 0 < len(encoded) <= 21848)
    installation = base64.b64decode(encoded, validate=True)
    _check(base64.b64encode(installation).decode('ascii') == encoded)
    pair = _compare_initial_installation(
        installation, operation=catalog['deploymentId'], identity=identity, target=catalog['targetCommit'],
        receipt_sha256=catalog['receiptSha256'], activation_micros=catalog['activationMicros'])
    return identity, checkpoint, catalog, pair


@contextmanager
def _hold_initial_source(*, read, live, deadline):
    """Own both storage locks and the actual encrypted archive through readback.

    read(nonce) must obtain fresh observations from the original owner.
    live() checks the separate authenticated channel without another DB call.
    The deadline is absolute on this host and is never renewed by a read.
    """
    with ExitStack() as stack:
        owner = os.getpid(), threading.current_thread()
        _check(type(deadline) in (float, int) and 0 < deadline - time.monotonic() <= 900)
        hold_locks(stack)
        held = storage_owner()
        failed = False

        def guard():
            _check((os.getpid(), threading.current_thread()) == owner
                   and time.monotonic() < deadline and storage_owner() == held == _storage_lock(held[1]))
            _check(live() is True and time.monotonic() < deadline and storage_owner() == held)

        def observe():
            guard()
            nonce = secrets.token_hex(32)
            try:
                result = _compare(read(nonce), nonce)
            except Exception:
                raise ValueError('ERP_SMS_INITIAL_SOURCE_UNPROVEN') from None
            guard()
            return result

        guard()
        check_initial_sms_custody()
        identity, checkpoint, catalog, pair = observe()
        archive = stack.enter_context(_hold_initial_archive(
            operation=catalog['deploymentId'], identity=identity, checkpoint=checkpoint, guard=guard))

        def readback():
            nonlocal failed
            _check(not failed)
            failed = True
            archive()
            source, current, observed, actual = observe()
            _check(same_json(source, identity) and same_json(current, checkpoint)
                   and same_json(observed, catalog) and actual == pair)
            archive()
            failed = False
            return actual.copy()

        try:
            readback()
            yield readback
            readback()
        finally:
            # Invalidate the borrowed readback after the archive's own
            # exit check, even if an earlier read raised an exception.
            failed = True
