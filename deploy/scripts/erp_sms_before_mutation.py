"""Private pre-DDL observation for the original SMS installation owner."""
from copy import deepcopy
from pathlib import Path
import time

from erp_native_checkpoint import check_serving_catalog
from erp_release_operator import ROOT, require
from native_advisory import InheritedHost


def _verify_sms_before_mutation(*, lock, session, identity, pin, advisory_pid, deadline):
    """Consume the existing checkpoint under the live owner. Return no capability.

    The transaction owner must independently read its MUTATION_STARTED row.
    No callback, checkpoint or authorization survives this comparison.
    """
    try:
        require(type(lock) is InheritedHost and Path.cwd() == ROOT
                and type(session) is dict and session['phase'] == 'REMOTE_CHECKPOINT_VERIFIED'
                and type(identity) is dict and type(pin) is dict
                and type(advisory_pid) is int and advisory_pid > 1
                and type(deadline) in (int, float) and 0 < deadline - time.monotonic() <= 900)
        held = lock.check()
        original = deepcopy((session, identity, pin))

        # Fixed pre-mutation readers only. Missing owner support is a hard
        # failure, never a fallback to a mutation, routing or return reader.
        from erp_sms_lease import _sms_remote_lease
        from erp_sms_boundary import _read_archives
        from erp_sms_checkpoint import _check_remote_sms_checkpoint

        def unchanged():
            require(lock.check() == held and time.monotonic() < deadline
                    and session['phase'] == 'REMOTE_CHECKPOINT_VERIFIED'
                    and (session, identity, pin) == original)

        unchanged()
        recheck, checkpoint, _, paper, _, _ = _sms_remote_lease(
            lock=lock, session=session, identity=identity, advisory_pid=advisory_pid)

        def guard():
            unchanged()
            recheck()
            unchanged()

        guard()
        check_serving_catalog(identity)
        guard()
        current, metadata = _read_archives(session, checkpoint, identity, pin, guard)
        current()
        _check_remote_sms_checkpoint(session=session, checkpoint=checkpoint, metadata=metadata,
                                     identity=identity, pin=pin, paper_receipt=paper)
        current()
        check_serving_catalog(identity)
        current()
        guard()
    except Exception:
        raise RuntimeError('ERP_SMS_REMOTE_CHECKPOINT_UNPROVEN') from None
