"""Read the original host's checkpoint bindings. Never run retention."""

import base64
import hashlib
import json
import re

from erp_native_release import ROOT, observer
from erp_sms_lease import _private, _unique
from native_advisory import InheritedHost


def _sms_checkpoint_retention(*, lock, session, stage='BEFORE_CHECKPOINT'):
    """For the drained owner, after successful host_backup_retention only.

    Return the two existing checkpoint environment entries. The checkpoint
    must still verify the mounted receipt, live holds and remote replacements.
    """
    def require(ok):
        if not ok:
            raise ValueError('ERP_SMS_CHECKPOINT_RETENTION_UNPROVEN')

    def canonical(value):
        return json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False,
                          separators=(',', ':')).encode('utf-8')

    def digest(raw):
        return hashlib.sha256(raw).hexdigest()

    def positive(number):
        return type(number) is int and 0 < number < 2**53

    try:
        require(type(lock) is InheritedHost and type(session) is dict)
        held = lock.check()
        host = observer()
        reports = ROOT / 'reports/deploy'
        operation = session['deploymentId']
        require(re.fullmatch(r'deploy-[A-Za-z0-9_-]{1,43}', operation)
                and session['releaseId'] == operation[7:] and session['bootstrap'] is False
                and session['phase'] in {
                    'BEFORE_CHECKPOINT': ('SERVICES_DRAINED', 'LOCAL_CHECKPOINT_VERIFIED', 'REMOTE_CHECKPOINT_VERIFIED'),
                    'AFTER_CHECKPOINT': ('REMOTE_CHECKPOINT_VERIFIED', 'MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED', 'GATES_PASSED', 'TRAFFIC_OPENED', 'ROLLBACK_STARTED')
                }[stage])
        suffix = operation + '-' + stage + '.json'
        name = 'remote-retention-' + suffix

        def read():
            require(lock.check() == held)
            active, active_pin = _private(host, reports / 'active-deployment-session.json', 0o600, 1024**2)
            require(active == session and active['deploymentId'] == operation)
            holds, holds_pin = _private(host, reports / ('retention-holds-' + suffix), 0o400, 1024**2)
            receipt, receipt_pin = _private(host, reports / name, 0o400, 8 * 1024**2)
            require(lock.check() == held)
            return holds, receipt, (active_pin, holds_pin, receipt_pin)

        holds, receipt, pins = read()
        require(type(holds) is list and len(holds) <= 4096 and len(set(holds)) == len(holds)
                and all(re.fullmatch('[a-zA-Z0-9_-]{1,160}', item) for item in holds))
        require(set(receipt) == {'format', 'deploymentId', 'stage', 'request', 'originalSsh',
                                 'originalHostOwner', 'responseRawBase64', 'responseSha256',
                                 'originalPipesClosed', 'stderrSha256'}
                and receipt['format'] == 'sabalan-original-host-backup-retention/v1'
                and receipt['deploymentId'] == operation and receipt['stage'] == stage
                and receipt['originalPipesClosed'] is True
                and re.fullmatch('[a-f0-9]{64}', receipt['stderrSha256'])
                and digest(canonical(receipt) + b'\n') == pins[2][1].hex())
        for child in (receipt['originalHostOwner'], receipt['originalSsh']):
            require(positive(child['pid']) and type(child['code']) is int
                    and child['code'] == 0 and child['signal'] is None)
        require(receipt['originalHostOwner']['pid'] != receipt['originalSsh']['pid'])
        request = receipt['request']
        require(re.fullmatch('[a-f0-9]{64}', request['requestId'])
                and request == dict(format='sabalan-restricted-backup-retention-request/v1',
                                    deploymentId=operation, requestId=request['requestId'],
                                    protectedCheckpointIds=holds))
        raw = base64.b64decode(receipt['responseRawBase64'], validate=True)
        require(0 < len(raw) <= 4 * 1024**2 and digest(raw) == receipt['responseSha256']
                and base64.b64encode(raw).decode('ascii') == receipt['responseRawBase64'])
        response = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique)
        require(raw == canonical(response) + b'\n'
                and response['format'] == 'sabalan-original-backup-retention-result/v1'
                and response['deploymentId'] == operation and response['requestId'] == request['requestId']
                and response['requestSha256'] == digest(canonical(request))
                and response['storageRoot'] == '/srv/sabalanerp-recovery/checkpoints'
                and positive(response['originalPid']) and type(response['plan']) is dict
                and type(response['audit']) is list and type(response['retainedPoints']) is list
                and len(response['retainedPoints']) <= 2)
        storage = response['originalStorageLock']
        require(type(storage['ownerUid']) is int and storage['ownerUid'] == 0 and storage['descriptor'] == 9
                and all(re.fullmatch('[1-9][0-9]*', storage[key]) for key in ('device', 'inode')))
        for point in response['retainedPoints']:
            require(re.fullmatch('[a-zA-Z0-9_-]{1,160}', point['id'])
                    and all(re.fullmatch('[a-f0-9]{64}', point[key]) for key in ('checksum', 'metadataSha256'))
                    and type(point['size']) is int and 0 <= point['size'] < 2**53)
        require(read()[2] == pins and lock.check() == held)
        return {'DEPLOYMENT_REMOTE_RETENTION_RECEIPT': '/app/deployment-reports/' + name,
                'DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256': pins[2][1].hex()}
    except Exception:
        raise ValueError('ERP_SMS_CHECKPOINT_RETENTION_UNPROVEN') from None
