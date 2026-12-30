"""Read the original Paper rollback journal. No exchange or acknowledgement."""

from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import time

from erp_native_checkpoint import PAPER
from erp_native_release import ROOT, observer
from erp_sms_checkpoint import _compare, _same_json
from erp_sms_checkpoint_marker import _DIRECTORY
from erp_sms_lease import _private, _require
from native_advisory import InheritedHost
from native_checkpoint import _validate


def _restore_journal(*, lock, guard, session, identity, pin, checkpoint, metadata, facts, file_pin, deadline):
    """Sample FILES_PROMOTED under the original host owner, before name exchange.

    Use the pre-restore identity, SQL checkpoint and facts, pinned coordination
    metadata and actual rollback session. The guard must work while the source
    is fenced. Compare the entire result across independent DB observations.
    The returned catalog is a file claim only. The pin includes the raw SHA-256.
    """
    try:
        _require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
                 and os.geteuid() == os.getegid() == 0 and callable(guard)
                 and type(deadline) is float and 0 < deadline - time.monotonic() <= 900)
        parent, held, host = os.getpid(), lock.check(), observer()
        operation = session['deploymentId']
        rollback = 'rollback-' + operation
        deployment_started, paper, _, _ = facts
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        pending = _DIRECTORY / 'pending-restore.json'

        def boundary():
            _require(os.getpid() == parent and lock.check() == held and time.monotonic() < deadline)
            _require(guard() is None)
            current, stamp = _private(host, active, 0o600, 1024**2)
            _require(_same_json(current, session) and current['deploymentId'] == operation
                     and re.fullmatch('[a-f0-9]{64}', current['leaseToken']))
            host.trusted(_DIRECTORY, True)
            document, observed = _private(host, _DIRECTORY / 'deployment-checkpoint.json', 0o600, 64 * 1024**2)
            _require(observed == file_pin and _same_json(document['canonicalMetadata'], metadata))
            _compare(current, checkpoint, metadata, identity, pin, paper, phase='ROLLBACK_STARTED')
            _require(lock.check() == held and time.monotonic() < deadline)
            return stamp

        original = boundary()
        _validate(metadata)
        journal, journal_pin = _private(host, pending, 0o600, 1024**2)
        staged, safety = journal['stagedDatabase'], journal['safetyDatabase']
        _require(re.fullmatch('sabalan_restore_[a-f0-9]{12}', staged)
                 and re.fullmatch('sabalan_safety_[a-f0-9]{12}', safety))
        started = journal['startedAt']
        _require(re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z', started)
                 and datetime.strptime(deployment_started, '%Y-%m-%dT%H:%M:%S.%fZ').replace(tzinfo=timezone.utc)
                 <= datetime.strptime(started, '%Y-%m-%dT%H:%M:%S.%fZ').replace(tzinfo=timezone.utc)
                 <= datetime.now(timezone.utc))

        catalog = journal['protectedCatalogRestore']
        before = metadata['sourceDatabase']
        after = catalog['database']
        _require(re.fullmatch('[1-9][0-9]*', after['oid']) and after['oid'] != before['oid'])
        source = catalog['source']
        _require(_same_json(source, dict(format='sabalan-protected-catalog-source/v1',
                                         deploymentId=operation, database=before, migrationName=PAPER,
                                         receiptSha256=paper, physicalColumns=None)))
        # The archive producer stringifies this ASCII-only object in insertion
        # order. Sorting keys would change the original manifest component.
        manifest = metadata['manifest']
        component, = [item for item in manifest['components']
                      if item['path'] == 'recovery-coordination/deployment-protected-catalog-source.json']
        raw = json.dumps(source, separators=(',', ':'), allow_nan=False).encode('ascii')
        _require(len(raw) == component['size'] and hashlib.sha256(raw).hexdigest() == component['sha256'])
        certificate = dict(format='sabalan-protected-catalog-restore/v1', operationId=rollback,
                           checkpointSha256=metadata['checksum'], database=dict(before, oid=after['oid']),
                           source=source)
        expected = dict(operationId=rollback, phase='FILES_PROMOTED', stagedDatabase=staged,
                        safetyDatabase=safety, currentDatabase=before['name'],
                        safetyFilesRoot='/app/storage/recovery/safety/' + rollback,
                        packageType='COMPLETE', checksum=metadata['checksum'], actorId='deployment-service',
                        actorDisplay='Automated deployment service', authorizationMode='BREAK_GLASS',
                        approvalExpiresAt=None, breakGlassReason='Automatic rollback for deployment ' + operation,
                        packageStoragePath=metadata['localPath'], startedAt=started, preservePackage=True,
                        protectedCatalogRestore=certificate)
        if 'inquiryRetirementArchive' in manifest:
            expected['inquiryRetirementArchive'] = manifest['inquiryRetirementArchive']
        _require(_same_json(journal, expected) and boundary() == original)
        _require(_private(host, pending, 0o600, 1024**2)[1] == journal_pin
                 and os.getpid() == parent and lock.check() == held and time.monotonic() < deadline)
        return staged, safety, catalog, journal_pin
    except Exception:
        raise ValueError('ERP_SMS_RESTORE_JOURNAL_UNPROVEN') from None
