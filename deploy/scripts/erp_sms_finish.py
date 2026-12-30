"""Private command comparison and phase observation only. No custody or execution."""
from copy import deepcopy
import os
import time

from erp_release_operator import require
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_control import _drained_command
from erp_sms_checkpoint_retention import _sms_checkpoint_retention
from erp_sms_owner_sources import _SOURCES
from erp_sms_phase_readback import _sms_phase_readback
from erp_sms_saved_plan import _sms_saved_plan
from native_advisory import InheritedHost


def _finish_migrations_readback(*, lock, session, identity, graph, image_inspect,
                                operator_commit, deadline, mutation_deadline_ms, census,
                                owner_args, owner_env):
    """Borrow the original owner's window and verified Compose inputs.

    Bind immediately before the owner's transition, after independent custody.
    Never infer SMS custody from AFTER_CHECKPOINT storage retention. The owner
    keeps the live lease, archive, marker and fleet guards throughout. No
    command or environment escapes this comparison.
    """
    def guard():
        require(os.getpid() == owner and lock.check() == held and _same_json(session, original)
                and _same_json(identity, database) and 0 < deadline - time.monotonic() <= 900
                and 0 < mutation_deadline_ms - time.time_ns() // 1_000_000 <= 900_000)

    def inputs(current):
        guard()
        raw = _sms_saved_plan(lock=lock, session=current, operator_commit=operator_commit,
                              phase=current['phase'])
        retained = _sms_checkpoint_retention(lock=lock, session=current, stage='AFTER_CHECKPOINT')
        guard()
        return raw, retained

    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and 'erp_sms_finish.py' in _SOURCES
                and type(deadline) in (float, int) and type(mutation_deadline_ms) is int
                and mutation_deadline_ms % 1000 == 0 and session['phase'] == 'MUTATION_STARTED')
        owner, held = os.getpid(), lock.check()
        original, database = deepcopy((session, identity))
        raw, retained = inputs(original)
        target = 'MIGRATIONS_APPLIED'
        common = dict(session=original, identity=database, graph=graph, image_inspect=image_inspect,
                      after_retention=True,
                      retention_sha256=retained['DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256'])
        # Compare with the fixed heartbeat of the real source session.
        # Only the control verb and DEPLOYMENT_PHASE may differ.
        prior = env = None
        try:
            base, prior = _drained_command(**common, action='heartbeat')
            args, env = _drained_command(**common, action='finish-migrations')
            require(type(owner_args) is list and type(owner_env) is dict
                    and owner_args == args and owner_env == env
                    and base[-4:] == ['deployment', 'node', 'dist/scripts/deployment-control.js', 'heartbeat']
                    and args == base[:-1] + ['transition'] and '--pull=never' in args and '--no-deps' in args
                    and prior['DEPLOYMENT_PHASE'] == original['phase']
                    and env == dict(prior, DEPLOYMENT_PHASE=target)
                    and all(env[key] == value for key, value in retained.items())
                    and env['DEPLOYMENT_ID'] == original['deploymentId']
                    and env['DEPLOYMENT_RELEASE_ID'] == original['releaseId']
                    and env['DEPLOYMENT_TARGET_COMMIT'] == original['targetCommit']
                    and env['DEPLOYMENT_CONTROL_IMAGE'] == original['controlImage']
                    and env['DEPLOYMENT_LEASE_TOKEN'] == original['leaseToken']
                    and original['leaseToken'] not in args)
        finally:
            if prior is not None:
                prior.clear()
            if env is not None:
                env.clear()
        require(inputs(original) == (raw, retained))
        observe = _sms_phase_readback(lock=lock, session=original, enrollment_plan=raw, census=census)
        guard()
        used = False
    except Exception:
        raise RuntimeError('ERP_SMS_FINISH_READBACK_HOLD') from None

    def readback():
        """After successful transition and heartbeat, return the actual private session."""
        nonlocal used
        try:
            require(not used)
            used = True
            guard()
            current, enrolled_worker, enrollment = observe()
            require(_same_json(current, dict(original, phase=target))
                    and inputs(current) == (raw, retained))
            guard()
            return current, enrolled_worker, enrollment
        except Exception:
            raise RuntimeError('ERP_SMS_FINISH_READBACK_HOLD') from None

    return readback
