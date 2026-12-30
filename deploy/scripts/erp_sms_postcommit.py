"""Second local catalog comparison only. No issuance, transfer or admission."""
import hashlib
import os
import threading
import json
import re
import time

from erp_native_checkpoint import check_sms_catalog
from erp_native_release import ROOT, STATE, observer
from erp_release_operator import BASE
from erp_sms_lease import _private
from erp_sms_checkpoint import _same_json
from erp_sms_install_compare import _compare_initial_installation
from native_advisory import InheritedHost


def _verify_sms_postcommit(*, lock, session, identity, advisory_pid, deadline,
                           installation_bytes, reference, grant_digest, drain_digest, hold_digest):
    """Call only with the direct result of the supervisor's successful execute,
    after container removal and before custody handoff under the same FD9.
    The attempt identifies the operation; it never proves child success.
    """
    def require(ok):
        if not ok:
            raise RuntimeError('ERP_SMS_POSTCOMMIT_HOLD')

    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and type(session) is dict
                and type(identity) is dict and type(advisory_pid) is int and advisory_pid > 1
                and type(deadline) in (int, float) and time.monotonic() < deadline
                and type(installation_bytes) is bytes and 0 < len(installation_bytes) <= 16384)
        owner = os.getpid(), threading.current_thread()
        held = lock.check()
        host = observer()
        database = identity.copy()
        operation = session['deploymentId']
        target = session['targetCommit']
        image = session['controlImage']
        require(re.fullmatch(r'deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', operation)
                and operation == 'deploy-' + session['releaseId'] and session['phase'] == 'MUTATION_STARTED'
                and session['bootstrap'] is False and re.fullmatch('[a-f0-9]{40}', target)
                and re.fullmatch('sha256:[a-f0-9]{64}', image)
                and all(re.fullmatch('[a-f0-9]{64}', value)
                        for value in (grant_digest, drain_digest, hold_digest, session['leaseToken'])))
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        advisory = STATE / ('edge-advisory-' + operation + '.json')
        attempt = BASE / ('sms-attempt-' + operation + '.json')
        expected = dict(deploymentId=operation, targetCommit=target, controlImage=image,
                        phase='MUTATION_STARTED', grantSha256=grant_digest,
                        drainSha256=drain_digest, holdSha256=hold_digest)
        attempt_hash = hashlib.sha256((json.dumps(expected, sort_keys=True, separators=(',', ':'))
                                      + '\n').encode('ascii')).digest()

        def binding():
            require((os.getpid(), threading.current_thread()) == owner and lock.check() == held
                    and time.monotonic() < deadline and _same_json(identity, database))
            current, active_pin = _private(host, active, 0o600, 1024**2)
            proof, advisory_pin = _private(host, advisory, 0o400, 4096)
            record, attempt_pin = _private(host, attempt, 0o400, 4096)
            require(_same_json(current, session) and current['phase'] == 'MUTATION_STARTED'
                    and type(proof['holder']) is int and proof['holder'] == advisory_pid
                    and type(proof['session']) is list and record == expected and attempt_pin[1] == attempt_hash
                    and lock.check() == held and time.monotonic() < deadline)
            return active_pin, advisory_pin, attempt_pin

        before = binding()
        # Keep the original child result separate from the installation
        # bytes. Never reconstruct the reference from the record or SQL.
        original = reference.copy()
        failed = False

        def read_catalog():
            # A second caller cannot refresh an expired observation by
            # opening a new binding after the files have been replaced.
            nonlocal failed
            try:
                require(not failed)
                failed = True
                require(binding() == before and _same_json(reference, original))
                observed = check_sms_catalog(database, operation, target, reference=reference)
                require(_same_json(observed, original) and binding() == before)
                _compare_initial_installation(installation_bytes, operation=operation, identity=database,
                                              target=target, receipt_sha256=observed['receiptSha256'],
                                              activation_micros=observed['activationMicros'])
                require(binding() == before and _same_json(reference, original))
                failed = False
                return observed
            except Exception:
                raise RuntimeError('ERP_SMS_POSTCOMMIT_HOLD') from None

        read_catalog()
        return read_catalog
    except Exception:
        raise RuntimeError('ERP_SMS_POSTCOMMIT_HOLD') from None
