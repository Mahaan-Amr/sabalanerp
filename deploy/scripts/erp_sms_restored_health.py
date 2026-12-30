"""Readiness of the original restored release while Maintenance still owns ingress."""

import re
import time

from erp_release_operator import require
from erp_sms_gate_owner import _run_native_gates


def _restored_health(*, lock, session, observed, pin, pair, deadline, checkpoint_hash):
    """Consume the paired census returned after both browser starts. Never advance the journal."""
    try:
        require(observed['database'] == 'sabalanerp' and observed['databaseOid'] != pin['release']['oid']
                and observed['systemIdentifier'] == pin['release']['system']
                and session['rollbackReleaseSet']['backend'] == pin['fleet']['backend']['image'])
        require(0 < deadline - time.monotonic() <= 900)
        actors = pair()
        (worker, active), (api, digest) = actors
        require(type(actors) is tuple and worker != api and digest != active != pin['activeSha256']
                and all(re.fullmatch('sabalan-rt-[a-f0-9]{48}', name) for name in (worker, api))
                and all(re.fullmatch('[a-f0-9]{64}', value) for value in (active, digest)))

        def boundary():
            require(time.monotonic() < deadline and pair() == actors and time.monotonic() < deadline)

        verify, retained_reports = _run_native_gates(
            lock=lock, session=session, identity=observed, pin=pin, candidate=pin['fleet']['backend']['container'],
            deadline=deadline, boundary=boundary, checkpoint_hash=checkpoint_hash, mode='ROLLBACK')

        failed = False

        def recheck():
            nonlocal failed
            try:
                require(not failed)
                failed = True
                boundary()
                document = verify()
                boundary()
                failed = False
                return document
            except Exception:
                raise RuntimeError('ERP_SMS_RESTORED_HEALTH_HOLD') from None

        verify()
        boundary()
        return recheck, retained_reports
    except Exception:
        raise RuntimeError('ERP_SMS_RESTORED_HEALTH_HOLD') from None
