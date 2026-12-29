"""Private readback immediately after the original ERP control prepare."""
from copy import deepcopy
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re

from erp_native_release import RELEASE, ROOT, observer
from erp_sms_lease import _private


def _prepared_readback(*, lock, expected):
    """Return the private host session including its generated token. Never log it."""
    from native_advisory import InheritedHost

    def require(ok):
        if not ok:
            raise ValueError('ERP_SMS_PREPARED_READBACK_HOLD')

    def encode(value, *, sort=False):
        return json.dumps(value, ensure_ascii=False, separators=(',', ':'), sort_keys=sort,
                          allow_nan=False).encode('utf-8')

    def guard():
        require(os.getpid() == pid and lock.check() == held and encode(expected, sort=True) == frozen)

    def read(path, limit):
        guard()
        value, pin = _private(host, path, 0o600, limit)
        # Both producers write exactly one JSON.stringify document followed
        # by LF. Preserve parsed key order for byte and journal hash checks.
        require(type(value) is dict and hashlib.sha256(encode(value) + b'\n').digest() == pin[1])
        guard()
        return value, pin

    try:
        require(type(lock) is InheritedHost and type(expected) is dict
                and Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0)
        pid, held = os.getpid(), lock.check()
        prior = deepcopy(expected)
        frozen = encode(prior, sort=True)
        fields = {'deploymentId', 'releaseId', 'targetCommit', 'owner', 'phase', 'bootstrap',
                  'controlImage', 'clamavOperation', 'rollbackPerformanceEnvironment',
                  'customerChequeQualification', 'maintenanceImages', 'previousApplicationTopology',
                  'targetApplicationTopology', 'rollbackReleaseSet'}
        require(set(prior) in (fields, fields | {'preservedClamav'}))
        operation = prior['deploymentId']
        binding = prior['maintenanceImages']
        qualification = prior['customerChequeQualification']
        require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + prior['releaseId']
                and prior['phase'] == 'PREFLIGHT' and prior['bootstrap'] is False
                and prior['previousApplicationTopology'] == prior['targetApplicationTopology'] == 'erp-only'
                and prior['clamavOperation'] == 'repair' and type(prior['owner']) is str and prior['owner']
                and binding['format'] == 'sabalan-maintenance-image-binding/v2'
                and binding['content']['applicationCommit'] == prior['targetCommit']
                and binding['content']['images']['backend']['image'] == prior['controlImage']
                and set(qualification) == {'receipt', 'lifecycle', 'manifestSha256'}
                and qualification['receipt'] is True and qualification['lifecycle'] is True
                and re.fullmatch('[a-f0-9]{64}', qualification['manifestSha256']))
        details = dict(clamavOperation=prior['clamavOperation'], customerChequeQualification=qualification)
        runtime = prior['rollbackPerformanceEnvironment']
        if runtime.get('DEPLOYMENT_RELEASE_ID'):
            details.update(rollbackRuntimeReleaseId=runtime['DEPLOYMENT_RELEASE_ID'],
                           rollbackRuntimeBackendImage=prior['rollbackReleaseSet']['backend'])
            if 'PERFORMANCE_RELEASE_COMMIT' in runtime:
                details['rollbackRuntimeCommit'] = runtime['PERFORMANCE_RELEASE_COMMIT']
        details['maintenanceImages'] = binding
        if 'preservedClamav' in prior:
            details['preservedClamav'] = prior['preservedClamav']

        host = observer()
        reports = ROOT / 'reports/deploy'
        active = reports / 'active-deployment-session.json'
        journal = reports / 'active-deployment.jsonl'
        session, session_pin = read(active, 1024**2)
        token = session['leaseToken']
        require(re.fullmatch('[a-f0-9]{64}', token)
                and encode(session, sort=True) == encode(dict(prior, leaseToken=token), sort=True))
        row, journal_pin = read(journal, 8 * 1024**2)
        require(list(row) == ['sequence', 'at', 'deploymentId', 'phase', 'event', 'previousHash', 'details', 'hash']
                and type(row['sequence']) is int and row['sequence'] == 1 and row['previousHash'] is None
                and row['deploymentId'] == operation and row['phase'] == 'PREFLIGHT'
                and row['event'] == 'deployment-prepared' and encode(row['details'], sort=True) == encode(details, sort=True)
                and re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z', row['at']))
        datetime.strptime(row['at'], '%Y-%m-%dT%H:%M:%S.%fZ')
        unsigned = {key: value for key, value in row.items() if key != 'hash'}
        require(hashlib.sha256(encode(unsigned)).hexdigest() == row['hash'])
        require(read(active, 1024**2)[1] == session_pin and read(journal, 8 * 1024**2)[1] == journal_pin)
        guard()
        return session
    except Exception:
        raise RuntimeError('ERP_SMS_PREPARED_READBACK_HOLD') from None
