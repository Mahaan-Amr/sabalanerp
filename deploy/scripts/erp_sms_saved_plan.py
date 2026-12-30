"""Read the original Maintenance bind record for the original SMS owner."""

import base64
import hashlib
import json
import os
from pathlib import Path
import re

from erp_native_release import RELEASE, ROOT, observer
from erp_release_operator import require
from erp_sms_lease import _private, _unique
from erp_sms_owner_sources import _SOURCES, _source_guard
from native_advisory import InheritedHost


def _sms_saved_plan(*, lock, session, operator_commit, phase):
    """Use only the owner's authenticated session and independently pinned operator.

    Preserve the original bytes, including whitespace. This read does not
    replace Maintenance resume, journal, coordination or database lease checks.
    """
    def canonical(value):
        return json.dumps(value, ensure_ascii=True, sort_keys=True,
                          separators=(',', ':'), allow_nan=False).encode('ascii')

    try:
        require(type(lock) is InheritedHost and type(session) is dict
                and Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0
                and 'erp_sms_saved_plan.py' in _SOURCES)
        held = lock.check()
        host = observer()
        reports = ROOT / 'reports/deploy'
        operation = session['deploymentId']
        require(re.fullmatch(RELEASE, operation) and session['releaseId'] == operation[7:]
                and phase in ('PREFLIGHT', 'LEASE_ACQUIRED', 'MAINTENANCE_REQUESTED', 'TRAFFIC_BLOCKED',
                              'SERVICES_DRAINED', 'LOCAL_CHECKPOINT_VERIFIED', 'REMOTE_CHECKPOINT_VERIFIED',
                              'MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED', 'GATES_PASSED', 'TRAFFIC_OPENED', 'ROLLBACK_STARTED')
                and session['phase'] == phase and session['bootstrap'] is False)
        active = reports / 'active-deployment-session.json'
        saved = reports / ('maintenance-images-' + operation + '.json')

        # deployment-control writes a canonical second copy at prepare.
        # The reports record uses JSON.stringify plus LF instead.
        coordinated = Path('/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data') / saved.name

        def read():
            require(lock.check() == held)
            current, active_pin = _private(host, active, 0o600, 1024**2)
            require(canonical(current) == canonical(session) and current['deploymentId'] == operation)
            record, record_pin = _private(host, saved, 0o400, 12 * 1024**2)
            recovery, recovery_pin = _private(host, coordinated, 0o600, 12 * 1024**2)
            require(canonical(record) == canonical(recovery) and recovery_pin[1] == hashlib.sha256(canonical(record)).digest())
            require(lock.check() == held)
            return current, record, active_pin, record_pin, recovery_pin

        current, record, *pins = read()
        binding = current['maintenanceImages']
        require(set(record) == {'format', 'binding', 'planRawBase64'}
                and record['format'] == 'sabalan-maintenance-image-record/v1'
                and set(binding) == {'format', 'planSha256', 'contentSha256', 'content'}
                and binding['format'] == 'sabalan-maintenance-image-binding/v2'
                and canonical(record['binding']) == canonical(binding))
        raw = base64.b64decode(record['planRawBase64'], validate=True)
        require(0 < len(raw) <= 8 * 1024**2
                and base64.b64encode(raw).decode('ascii') == record['planRawBase64']
                and hashlib.sha256(raw).hexdigest() == binding['planSha256'])
        plan = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique)
        # Compare exactly the ERP content projection of maintenanceImageBinding.
        require(set(plan['images']) == {'backend', 'frontend'})
        content = {key: plan[key] for key in ('applicationCommit', 'applicationTree',
                   'applicationSourceHash', 'inquirySourceCommit', 'imageStore', 'uploadPolicy', 'target')}
        content['images'] = {role: {key: image[key] for key in ('image', 'archiveGraph', 'browser')}
                             for role, image in plan['images'].items()}
        encoded = canonical(content)
        require(encoded == canonical(binding['content'])
                and hashlib.sha256(encoded).hexdigest() == binding['contentSha256'])
        _source_guard(plan_raw=raw, operator_commit=operator_commit, lock=lock, session=current)
        require(read()[2:] == tuple(pins) and lock.check() == held)
        return raw
    except Exception:
        raise RuntimeError('ERP_SMS_SAVED_PLAN_UNPROVEN') from None
