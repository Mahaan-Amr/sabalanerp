"""In-memory native rollback byte comparison. No persistence or admission."""

from copy import deepcopy
import hashlib
import json
import re

import native_postgres as pg
from erp_native_checkpoint import PAPER
from erp_native_release import RELEASE
from erp_sms_checkpoint import _same_json
from erp_sms_lease import _require, _unique


def _restore_enrollment(*, host, session, identity, pin, metadata, journal, original_pin,
                        original_enrollment, ingress):
    """Bind the owner's original observations before restore. No filesystem IO.

    The FD9 owner supplies root-owned 0600 bytes from POSTGRES_PIN and
    SCRIPTS/native-recovery.json, host.ingress_evidence(original_enrollment),
    the armed pin, pinned checkpoint and the FILES_PROMOTED _restore_journal
    result. Invoke the returned function only around the original one-shot
    _restore_identity database_promoted callback, with that same journal
    observed at DATABASE_PROMOTED. Never pass a standalone replacement OID.
    """
    error = 'ERP_SMS_RESTORE_ENROLLMENT_UNPROVEN'

    def digest(raw):
        return hashlib.sha256(raw).hexdigest()

    def encode_pin(value):
        # The enrolled host uses the same canonical LF encoding for both files.
        return host.owner.encode(value)

    try:
        _require(type(original_pin) is bytes and type(original_enrollment) is bytes
                 and 0 < len(original_pin) <= 16384 and 0 < len(original_enrollment) <= 16384)
        config = json.loads(original_pin.decode('utf-8'), object_pairs_hook=_unique)
        _require(encode_pin(config) == original_pin)
        database, release, live = deepcopy((identity, pin['release'], ingress))
        pg.check_identity(config, database)
        _require(database['operator'] == database['peerRole'] != 'sabalan_application_runtime'
                 and type(database['pid']) is int and database['pid'] > 1
                 and set(live) == {'format', 'postgresPinSha256', 'nginxBinarySha256',
                                   'nginxUnitSha256', 'nginxConfigSha256', 'policySha256'}
                 and live['format'] == 'sabalan-native-recovery/v1'
                 and live['postgresPinSha256'] == digest(original_pin)
                 and live['policySha256'] == '8ebeea0c40ffc691094c39c1861734ba216aedd2bfe40884095a944e4f58927d'
                 and all(re.fullmatch('[a-f0-9]{64}', live[k]) for k in live if k != 'format')
                 and _same_json(host.native_pin(release, original_enrollment, live, database), release['native']))
        operation = session['deploymentId']
        staged, safety, catalog, _ = deepcopy(journal)
        before = dict(name=database['database'], oid=database['databaseOid'],
                      systemIdentifier=database['systemIdentifier'])
        checksum = metadata['checksum']
        paper = metadata['directCatalogReceiptSha256']
        _require(session['phase'] == 'ROLLBACK_STARTED' and session['bootstrap'] is False
                 and re.fullmatch(RELEASE, operation) and operation == 'deploy-' + session['releaseId']
                 and operation == metadata['deploymentId'] == metadata['id']
                 and metadata['releaseId'] == session['releaseId']
                 and metadata['targetCommit'] == session['targetCommit']
                 and metadata['sourceDatabase'] == before and re.fullmatch('[a-f0-9]{64}', checksum)
                 and re.fullmatch('[a-f0-9]{64}', paper)
                 and not {'smsInstallation', 'accountingRowsSha256', 'syntheticBinding'}.intersection(metadata))
        oid = catalog['database']['oid']
        _require(re.fullmatch('[1-9][0-9]{0,9}', oid) and oid != before['oid']
                 and _same_json(catalog, dict(format='sabalan-protected-catalog-restore/v1',
                     operationId='rollback-' + operation, checkpointSha256=checksum,
                     database=dict(before, oid=oid), source=dict(format='sabalan-protected-catalog-source/v1',
                         deploymentId=operation, database=before, migrationName=PAPER,
                         receiptSha256=paper, physicalColumns=None))))
        used = False
    except Exception:
        raise ValueError(error) from None

    def promoted(*, database_promoted, record):
        nonlocal used
        try:
            _require(not used)
            used = True
            _require(record['phase'] == 'DATABASE_PROMOTED' and record['operationId'] == catalog['operationId']
                     and record['checksum'] == checksum and record['currentDatabase'] == before['name']
                     and record['stagedDatabase'] == staged and record['safetyDatabase'] == safety
                     and _same_json(record['protectedCatalogRestore'], catalog))
            # The original reader checks both OIDs, the holder and journal
            # continuity while the old files are still in place.
            _require(database_promoted() is None)
            changed = dict(config, databaseOid=oid)
            expected = dict(database, databaseOid=oid)
            pg.check_identity(changed, expected)
            raw = encode_pin(changed)
            updated = dict(live, postgresPinSha256=digest(raw))
            enrollment = host.owner.encode(updated)

            def compare(*, pin_bytes, enrollment_bytes, observed, ingress):
                try:
                    _require(type(pin_bytes) is bytes and type(enrollment_bytes) is bytes
                             and pin_bytes == raw and enrollment_bytes == enrollment
                             and _same_json(observed, expected) and _same_json(ingress, updated))
                    pg.check_identity(changed, observed)
                    native = host.native_pin(dict(release, oid=oid), enrollment_bytes, ingress, observed)
                    prior = release['native']
                    _require(_same_json(native, dict(prior, enrollmentSha256=digest(enrollment),
                                                     postgres=dict(prior['postgres'], databaseOid=oid))))
                except Exception:
                    raise ValueError(error) from None

            return raw, enrollment, compare
        except Exception:
            raise ValueError(error) from None

    return promoted
