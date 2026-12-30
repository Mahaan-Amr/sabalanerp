"""Private source comparison only. Never creates a referral or releases a hold."""
from copy import deepcopy
import hashlib
import os
from pathlib import Path
import re
import stat

from erp_native_release import RELEASE, ROOT, observer
from erp_release_operator import require
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY
from erp_sms_data_steps import _fixed_steps
from erp_sms_lease import _private
from erp_sms_owner_sources import _SOURCES
from native_advisory import InheritedHost
from native_checkpoint import _canonical


def _referral_identities(report, reference):
    """Match the two branches of referFromReport without coercing missing IDs."""
    def identifier(value):
        return type(value) is str and bool(value) and value == value.strip() and '\0' not in value

    require(report['mode'] == 'READ_ONLY' and report['backupReference'] == reference
            and report['remainingOpenReviewCases'] is None and report['applySkippedBecauseUnresolved'] is False
            and type(report['contracts']) is list)
    for field in ('scannedCandidates', 'openReviewCases', 'unresolved', 'reconciled', 'supportReferrals'):
        require(type(report[field]) is int and report[field] >= 0)
    require(report['supportReferrals'] == 0 and report['unresolved'] > 0
            and report['unresolved'] + report['reconciled'] == len(report['contracts']))
    cases, records, result = set(), set(), []
    for row in report['contracts']:
        contract, record = row['contractId'], row['financialRecordId']
        ids = row['reviewCaseIds']
        require(identifier(contract) and (record is None or identifier(record))
                and type(ids) is list and all(identifier(case) for case in ids)
                and row['reviewCaseId'] == (ids[0] if ids else None)
                and row['result'] in ('UNRESOLVED', 'RECONCILED'))
        for case in ids:
            require(case not in cases)
            cases.add(case)
        if not ids:
            require(identifier(record) and record not in records)
            records.add(record)
        if row['result'] == 'UNRESOLVED':
            require(type(row['reason']) is str and row['recoveryMethod'] == 'NO_DETERMINISTIC_RECOVERY'
                    and row['recoveryMethods'] == ['NO_DETERMINISTIC_RECOVERY'])
            # Existing cases may genuinely have no active source record.
            # The restored owner must still resolve every case in its own DB.
            result.append((contract, record, tuple(ids)))
    require(len(result) == report['unresolved'] and len(cases) == report['openReviewCases'])
    return tuple(result)


def _rollback_report(report, session, checksum):
    # ERP-only projection of completeRollbackDeploymentGateReport.
    names = {'postgres-query-and-isolated-write', 'retired-inquiry-archive', 'backend-readiness',
             'frontend-health', 'retired-inquiry-ingress', 'nginx-health', 'contracts-storage',
             'hr-storage', 'accounting-storage', 'dispatch-storage', 'support-storage',
             'performance-export-storage', 'uploads-storage', 'database-file-references',
             'checkpoint-manifest', 'database-connection-capacity'}
    gates = report['gates']
    require(report['format'] == 'sabalan-deployment-report' and report['mode'] == 'ROLLBACK'
            and report['version'] == 2 and report['applicationTopology'] == 'erp-only'
            and all(report[key] == session[key] for key in ('deploymentId', 'releaseId', 'targetCommit'))
            and type(gates) is list and len(gates) == len(names)
            and {gate['name'] for gate in gates} == names and all(gate['passed'] is True for gate in gates))
    manifest, = [gate['details'] for gate in gates if gate['name'] == 'checkpoint-manifest']
    require(manifest['releaseId'] == session['releaseId'] and manifest['remoteReadBack'] is True
            and manifest['checksum'] == checksum)


def _bind_referral_source(*, lock, session, checkpoint, failure, guard):
    """Bind the caught hold inside the original owner before rollback.

    Call the returned reader only after the owner has verified rollback and
    its gates. Failure to bind must never prevent rollback. No replay by path.
    """
    from erp_sms_admission_owner import FinancialEvidenceHold

    def live():
        guard()
        require(os.getpid() == owner and lock.check() == held
                and type(failure) is FinancialEvidenceHold and (failure.report, failure.referral) == (dry, output))

    def source(expected):
        live()
        host.trusted(reports, True)
        host.trusted(_DIRECTORY, True)
        active, session_pin = _private(host, reports / 'active-deployment-session.json', 0o600, 1024**2)
        require(_same_json(active, expected) and not os.path.lexists(reports / output))
        marker, marker_pin = _private(host, _DIRECTORY / 'deployment-maintenance.json', 0o600, 8192)
        transport, checkpoint_pin = _private(host, _DIRECTORY / 'deployment-checkpoint.json', 0o600, 64 * 1024**2)
        metadata = transport['canonicalMetadata']
        require(_same_json(metadata, verified))
        expected_transport = dict(metadata, canonicalMetadata=metadata,
                                  canonicalMetadataSha256=hashlib.sha256(_canonical(metadata)).hexdigest(),
                                  metadataPath=metadata['localPath'] + '.json')
        require(_canonical(transport) == _canonical(expected_transport))
        require(marker['deploymentId'] == operation and marker['releaseId'] == original['releaseId']
                and all(verified[key] == original[key] for key in ('deploymentId', 'releaseId', 'targetCommit'))
                and all(verified[key] is True for key in ('localVerified', 'remoteVerified', 'restoreVerified', 'manifestReadable'))
                and re.fullmatch('[a-f0-9]{64}', verified['checksum']))
        # Node writeFileSync uses the process umask for this source report.
        path = reports / dry
        mode = stat.S_IMODE(path.lstat().st_mode)
        require(mode in (0o600, 0o640, 0o644))
        report, file_pin = _private(host, path, mode, 32 * 1024**2)
        checksum = verified['checksum']
        identities = _referral_identities(report, 'deployment-checkpoint:' + operation + ':' + checksum)
        live()
        return (file_pin, checkpoint_pin, marker_pin, checksum, identities), session_pin

    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
                and os.geteuid() == os.getegid() == 0 and 'erp_sms_referral.py' in _SOURCES)
        owner, held, original = os.getpid(), lock.check(), deepcopy(session)
        verified = deepcopy(checkpoint)
        operation = original['deploymentId']
        require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + original['releaseId']
                and original['phase'] == 'MIGRATIONS_APPLIED' and original['bootstrap'] is False
                and original['targetApplicationTopology'] == original['previousApplicationTopology'] == 'erp-only')
        host = observer()
        reports = ROOT / 'reports/deploy'
        _, dry, output = _fixed_steps(original)[3]
        initial = source(original)
        require(source(original) == initial)
        pinned = initial[0]
    except Exception:
        raise RuntimeError('ERP_SMS_REFERRAL_SOURCE_HOLD') from None

    def readback():
        try:
            expected = dict(original, phase='ROLLBACK_STARTED')
            before = source(expected)
            require(before[0] == pinned)
            gate_path = _DIRECTORY / 'deployment-report.json'
            report, stamp = _private(host, gate_path, 0o600, 32 * 1024**2)
            _rollback_report(report, original, pinned[3])
            # A timestamped fallback is valid only when it is the unique
            # byte-for-byte match to the coordination copy.
            pattern = re.escape(operation) + r'\.rollback(?:\.[0-9]+)?\.json'
            candidates = [p for p in reports.iterdir() if re.fullmatch(pattern, p.name)]
            match, = [p for p in candidates if _private(host, p, 0o600, 32 * 1024**2)[1][1] == stamp[1]]
            require(source(expected) == before and _private(host, gate_path, 0o600, 32 * 1024**2)[1] == stamp
                    and _private(host, match, 0o600, 32 * 1024**2)[1][1] == stamp[1])
            live()
            return pinned[4]
        except Exception:
            raise RuntimeError('ERP_SMS_REFERRAL_SOURCE_HOLD') from None

    return readback
