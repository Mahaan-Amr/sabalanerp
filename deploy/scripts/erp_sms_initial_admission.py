"""Read-only pre-DDL comparison inside the backup guardian's existing SSH session."""
import base64
from calendar import timegm
from contextlib import ExitStack, contextmanager
from datetime import datetime
import hashlib
import json
import math
import os
import re
import secrets
import threading
import time

from erp_sms_custody import _storage_lock
from erp_sms_custody_preflight import check_initial_sms_custody
from erp_sms_initial_archive import _hold_initial_archive
from independent_drill_bootstrap import hold_locks, storage_owner
from independent_drill_restore import MIB, parse, same_json


def _check(ok):
    if not ok:
        raise ValueError('ERP_SMS_INITIAL_OBSERVATION_HOLD')


def _document(raw, limit):
    _check(type(raw) is bytes and 0 < len(raw) <= limit and raw.endswith(b'\n'))
    value = parse(raw.decode('ascii'))
    _check(type(value) is dict and raw == (json.dumps(
        value, sort_keys=True, separators=(',', ':'), ensure_ascii=True, allow_nan=False) + '\n').encode('ascii'))
    return value


def _member(encoded, limit):
    _check(type(encoded) is str and 0 < len(encoded) <= 4 * ((limit + 2) // 3))
    raw = base64.b64decode(encoded, validate=True)
    _check(base64.b64encode(raw).decode('ascii') == encoded)
    return _document(raw, limit), hashlib.sha256(raw).hexdigest()


def _utc_ns(value):
    match = re.fullmatch(r'(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)\.(\d{3,9})Z', value, re.ASCII)
    _check(match)
    instant = datetime.strptime(match[1], '%Y-%m-%dT%H:%M:%S')
    return timegm(instant.timetuple()) * 10**9 + int(match[2].ljust(9, '0'))


def _compare(raw, nonce, operation, target, checksum):
    row = _document(raw, 96 * MIB)
    _check(set(row) == {'nonce', 'identity', 'checkpoint', 'drain', 'hold'} and row['nonce'] == nonce)
    identity, checkpoint = row['identity'], row['checkpoint']
    _check(type(identity) is dict and set(identity) == {
        'database', 'databaseOid', 'systemIdentifier', 'operator', 'peerRole', 'auth'
    } and identity['database'] == 'sabalanerp' and identity['auth'] == 'scram'
        and identity['operator'] == identity['peerRole']
        and re.fullmatch('[a-z_][a-z0-9_]{0,62}', identity['operator'])
        and re.fullmatch('[1-9][0-9]{0,9}', identity['databaseOid'])
        and re.fullmatch('[1-9][0-9]{0,19}', identity['systemIdentifier']))
    _check(type(checkpoint) is dict and checkpoint['id'] == checkpoint['deploymentId'] == operation
           and operation == 'deploy-' + checkpoint['releaseId'] and checkpoint['targetCommit'] == target
           and checkpoint['checksum'] == checksum and same_json(checkpoint['sourceDatabase'], dict(
               name=identity['database'], oid=identity['databaseOid'], systemIdentifier=identity['systemIdentifier'])))
    previous = checkpoint['rollbackReleaseSet']['backend']
    drain, delivery = _member(row['drain'], 65536)
    hold, digest = _member(row['hold'], 16384)
    _check(set(drain) == set('format operation target checkpoint worker image status pid exitCode '
                             'oomKilled finishedAt observedAt hold'.split())
           and drain['format'] == 'sabalan-native-sms-drain/v1' and drain['operation'] == operation
           and drain['target'] == target and drain['checkpoint'] == checksum and drain['hold'] == digest
           and re.fullmatch('[a-f0-9]{64}', drain['worker']) and re.fullmatch('sha256:[a-f0-9]{64}', previous)
           and drain['image'] == previous == hold['backendImage'] and drain['status'] == 'exited'
           and all(type(drain[k]) is int and drain[k] == 0 for k in ('pid', 'exitCode'))
           and drain['oomKilled'] is False)
    # The predecessor review can contain additional release evidence. Its
    # exact bytes, including those fields, are bound by the drain digest.
    held = hold['heldBuyerSms']
    _check(hold['format'] == 'sabalan-buyer-sms-hold/v1'
           and re.fullmatch('[a-zA-Z0-9_-]{1,43}', hold['release'])
           and hold['operation'] == 'deploy-' + hold['release'] and hold['operation'] != operation
           and hold['system'] == identity['systemIdentifier'] and hold['oid'] == identity['databaseOid']
           and hold['unknownExcludedFromWorkerAndDirectSend'] is True and hold['preserveForReconciliation'] is True
           and type(held) is dict and set(held) == {'count', 'sha256'}
           and type(held['count']) is int and held['count'] == 3 and re.fullmatch('[a-f0-9]{64}', held['sha256']))
    observed = _utc_ns(drain['observedAt'])
    _check(0 < _utc_ns(drain['finishedAt']) <= observed)
    return identity, checkpoint, delivery, digest, observed


@contextmanager
def _hold_before_sms(*, operation, target, checkpoint_sha256, read, live, deadline):
    """Borrow a comparison only. The guardian owns both authenticated channels.

    The caller must bound its own blocking reads. The primary retains the
    live database row-set, operation start and stopped Worker checks.
    """
    with ExitStack() as stack:
        try:
            owner = os.getpid(), threading.current_thread()
            start = time.monotonic_ns()
            _check(type(deadline) in (float, int) and math.isfinite(deadline) and callable(read) and callable(live)
                   and re.fullmatch('deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', operation)
                   and re.fullmatch('[a-f0-9]{40}', target) and re.fullmatch('[a-f0-9]{64}', checkpoint_sha256))
            num, den = deadline.as_integer_ratio()
            expires = min(start + 180_000_000_000, num * 10**9 // den)
            _check(start < expires and live() is True and time.monotonic_ns() < expires)
            hold_locks(stack)
            held = storage_owner()
            observed = None
            failed = False

            def guard():
                _check((os.getpid(), threading.current_thread()) == owner and time.monotonic_ns() < expires
                       and storage_owner() == held == _storage_lock(held[1]))
                _check(live() is True and time.monotonic_ns() < expires
                       and storage_owner() == held == _storage_lock(held[1]))
                if observed is not None:
                    _check(0 <= time.time_ns() - observed < 180_000_000_000)

            def observe():
                guard()
                nonce = secrets.token_hex(32)
                result = _compare(read(nonce), nonce, operation, target, checkpoint_sha256)
                guard()
                return result

            guard()
            check_initial_sms_custody()
            identity, checkpoint, delivery, digest, observed = observe()
            # Charge elapsed observation age once. A wall clock rollback or
            # another read cannot extend either of the monotonic limits.
            now = time.monotonic_ns()
            age = time.time_ns() - observed
            _check(0 <= age < 180_000_000_000)
            expires = min(expires, now + 180_000_000_000 - age)
            guard()
            archive = stack.enter_context(_hold_initial_archive(
                operation=operation, identity=identity, checkpoint=checkpoint, guard=guard))
        except Exception:
            raise ValueError('ERP_SMS_INITIAL_OBSERVATION_HOLD') from None

        def readback():
            nonlocal failed
            _check(not failed)
            failed = True
            try:
                guard()
                archive()
                source, current, drain_pin, hold_pin, stamp = observe()
                _check(same_json(source, identity) and same_json(current, checkpoint)
                       and (drain_pin, hold_pin, stamp) == (delivery, digest, observed))
                check_initial_sms_custody()
                archive()
                guard()
                failed = False
            except Exception:
                raise ValueError('ERP_SMS_INITIAL_OBSERVATION_HOLD') from None

        try:
            readback()
            yield delivery
            readback()
        finally:
            failed = True
