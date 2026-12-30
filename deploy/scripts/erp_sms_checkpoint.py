"""Memory-only consistency check for the original native SMS installation."""
import math
import re


def _require(ok):
    if not ok:
        raise ValueError('ERP_SMS_CHECKPOINT_UNPROVEN')


def _matches(pattern, value):
    return type(value) is str and re.fullmatch(pattern, value, re.ASCII) is not None


def _same_json(left, right):
    # PostgreSQL JSONB and a parsed sidecar can represent 1.0 as 1. Never
    # accept Python's True == 1 coercion for verified flags or numeric fields.
    if type(left) in (int, float):
        return (type(right) in (int, float) and math.isfinite(left)
                and math.isfinite(right) and left == right)
    if type(left) is not type(right):
        return False
    if type(left) is dict:
        return left.keys() == right.keys() and all(
            type(key) is str and _same_json(value, right[key]) for key, value in left.items())
    if type(left) is list:
        return len(left) == len(right) and all(_same_json(a, b) for a, b in zip(left, right))
    return (left is None or type(left) in (str, bool)) and left == right


def check_sms_checkpoint(*, session, checkpoint, metadata, identity, pin, paper_receipt):
    return _compare(session, checkpoint, metadata, identity, pin, paper_receipt, phase='MUTATION_STARTED')


def _check_remote_sms_checkpoint(*, session, checkpoint, metadata, identity, pin, paper_receipt):
    return _compare(session, checkpoint, metadata, identity, pin, paper_receipt, phase='REMOTE_CHECKPOINT_VERIFIED')


def _check_migrated_checkpoint(*, session, checkpoint, metadata, identity, pin, paper_receipt):
    return _compare(session, checkpoint, metadata, identity, pin, paper_receipt, phase='MIGRATIONS_APPLIED')


def _compare(session, checkpoint, metadata, identity, pin, paper_receipt, *, phase):
    """Compare the live owner's checkpointJson to separately verified canonical metadata.

    The caller owns the session, pre-drain armed pin, native DB identity and
    SHA-256 of the current Paper receipt's original UTF-8 logs. No transport
    envelope, reserialized logs, old release checksum or SMS return receipt.
    This does not verify a lease, decrypt an archive or issue admission.
    """
    try:
        _require(all(type(value) is dict for value in (session, checkpoint, metadata, identity, pin)))
        _require(_same_json(checkpoint, metadata)
                 and not {'canonicalMetadata', 'canonicalMetadataSha256', 'smsInstallation',
                          'accountingRowsSha256', 'syntheticBinding'}.intersection(checkpoint))

        operation = session['deploymentId']
        target = session['targetCommit']
        _require(_matches(r'deploy-\d{8}T\d{6}Z-[a-f0-9]{16}-release', operation)
                 and operation == 'deploy-' + session['releaseId']
                 and session['phase'] == phase and session['bootstrap'] is False
                 and session['previousApplicationTopology'] == session['targetApplicationTopology'] == 'erp-only'
                 and _matches('[a-f0-9]{40}', target)
                 and checkpoint['id'] == checkpoint['deploymentId'] == operation
                 and checkpoint['releaseId'] == session['releaseId'] and checkpoint['targetCommit'] == target
                 and checkpoint['captureMethod'] == 'PROTECTED_MAINTENANCE_COMPLETE')

        release = pin['release']
        worker = pin['fleet']['backend']
        rollback = checkpoint['rollbackReleaseSet']
        _require(_same_json(rollback, session['rollbackReleaseSet'])
                 and _matches('[a-f0-9]{64}', worker['container'])
                 and _matches('sha256:[a-f0-9]{64}', worker['image'])
                 and _matches('sha256:[a-f0-9]{64}', session['controlImage'])
                 and rollback['backend'] == worker['image'] != session['controlImage'])

        # A restore can change the catalog's historical origin. This new
        # checkpoint must identify the live host on both sides of the cut.
        source = checkpoint['sourceDatabase']
        _require(identity['auth'] == 'scram' and identity['operator'] == identity['peerRole']
                 and _matches('[a-z_][a-z0-9_]{0,62}', identity['operator'])
                 and identity['operator'] != 'sabalan_application_runtime'
                 and source['name'] == identity['database'] == 'sabalanerp'
                 and _matches('[1-9][0-9]*', source['oid'])
                 and _matches('[1-9][0-9]*', source['systemIdentifier'])
                 and source['oid'] == identity['databaseOid'] == release['oid']
                 and source['systemIdentifier'] == identity['systemIdentifier'] == release['system']
                 and _matches('[a-f0-9]{64}', paper_receipt)
                 and checkpoint['directCatalogReceiptSha256'] == paper_receipt)

        size = checkpoint['size']
        fingerprint = checkpoint['remoteFingerprint']
        modified = fingerprint['mtimeMs']
        _require(_matches('[a-f0-9]{64}', checkpoint['checksum'])
                 and type(checkpoint['remotePath']) is str and checkpoint['remotePath']
                 and type(size) is int and 0 < size <= 2**53 - 1
                 and type(fingerprint['size']) is int and fingerprint['size'] == size
                 and type(modified) in (int, float) and math.isfinite(modified) and modified > 0
                 and all(checkpoint[key] is True for key in ('localVerified', 'remoteVerified',
                                                             'restoreVerified', 'localRestoreVerified',
                                                             'manifestReadable'))
                 and all(checkpoint['compatibility'][side]['compatible'] is True
                         for side in ('local', 'remote')))
    except Exception:
        raise ValueError('ERP_SMS_CHECKPOINT_UNPROVEN') from None
