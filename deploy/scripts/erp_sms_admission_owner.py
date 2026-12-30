"""Bind the original cheque decision before mutation. No CLI or phase advance."""
from copy import deepcopy
import json
import os
import time

from erp_release_operator import ENV_FILE, ROOT, require
from erp_sms_admission_readback import _admission_readback
from erp_sms_boundary import _read_archives
from erp_sms_checkpoint import _check_migrated_checkpoint, _same_json
from erp_sms_checkpoint_control import _drained_command
from erp_sms_checkpoint_marker import _checkpoint_marker
from erp_sms_checkpoint_owner import _owned_preparation, _render_checkpoint
from erp_sms_checkpoint_retention import _sms_checkpoint_retention
from erp_sms_dispatch_guard import _public_maintenance
from erp_sms_data_steps import _data_steps, _ordinary_data_scope
from erp_sms_heartbeat import _sms_heartbeat
from erp_sms_lease import _read_sms_lease
from erp_sms_saved_plan import _sms_saved_plan
from native_source import _docker
import native_postgres_transport as transport


class FinancialEvidenceHold(RuntimeError):
    # Only the verified rollback owner may publish the durable referral.
    def __init__(self, report, referral):
        super().__init__('ERP_SMS_FINANCIAL_REFERRAL_AFTER_ROLLBACK')
        self.report, self.referral = report, referral
        self.read_after_rollback = None


def _bind_cheque_admission(*, lock, acquired, remote, identity, pin, operator_commit, advisory_pid, guard):
    """Bind once before entering mutation. Only the original migration owner
    may consume this after independent custody and the migrated transition.
    An ambiguous child outcome holds the operation and cannot be replayed.
    """
    owner, held = os.getpid(), lock.check()
    original = deepcopy(acquired)
    require(original['phase'] == 'LEASE_ACQUIRED' and _same_json(remote, dict(original, phase='REMOTE_CHECKPOINT_VERIFIED')))
    saved = dict(lock=lock, operator_commit=operator_commit)
    guard()
    raw = _sms_saved_plan(**saved, session=remote, phase='REMOTE_CHECKPOINT_VERIFIED')
    retained = _sms_checkpoint_retention(lock=lock, session=remote, stage='AFTER_CHECKPOINT')
    database, armed = deepcopy((identity, pin))
    guard()
    # The mutation owner uses this same pair for the entire mutation.
    # Neither a heartbeat nor a later migration can reset the window.
    start = time.monotonic()
    now = time.time_ns()
    deadline_ms = (now // 1_000_000_000 + 900) * 1000
    deadline = start + (deadline_ms * 1_000_000 - now) / 1_000_000_000
    used = False

    def admit(session, enrolled_worker):
        nonlocal used
        require(not used)
        used = True
        phase = 'MIGRATIONS_APPLIED'

        def live():
            guard()
            require(os.getpid() == owner and lock.check() == held and time.monotonic() < deadline
                    and time.time_ns() // 1_000_000 < deadline_ms and _same_json(acquired, original)
                    and _same_json(session, dict(original, phase=phase)) and identity == database and pin == armed)

        live()
        common = dict(lock=lock, identity=identity, session=session, advisory_pid=advisory_pid)
        require(_sms_saved_plan(**saved, session=session, phase=phase) == raw)
        beat = _sms_heartbeat(**common, pin=pin, plan_raw=raw, operator_commit=operator_commit, after_retention=True)

        def renew():
            live()
            require(beat() is True)
            live()
            return True

        renew()
        quiet, checkpoint, started, paper, _, _ = _read_sms_lease(**common, phase=phase)
        # The transition owner checked these exact never-started readers
        # against the signed fleet and retained both original terminal claims.
        marker = _checkpoint_marker(lock=lock, session=session, pin=pin, phase=phase,
                                    enrolled_worker=enrolled_worker)

        def check():
            live()
            quiet()
            live()

        archive, metadata = _read_archives(session, checkpoint, identity, pin, check,
                                           enrolled_worker=enrolled_worker)
        _check_migrated_checkpoint(session=session, checkpoint=checkpoint, metadata=metadata,
                                   identity=identity, pin=pin, paper_receipt=paper)

        def boundary():
            archive()
            require(_sms_saved_plan(**saved, session=session, phase=phase) == raw
                    and _sms_checkpoint_retention(lock=lock, session=session, stage='AFTER_CHECKPOINT') == retained)
            marker()
            _ordinary_data_scope()
            _public_maintenance(lock, held)
            enrolled_worker()
            archive()

        def command(step=None):
            graph = transport.render_graph(ENV_FILE, identity, ROOT)
            require(transport.verify_control_graph(session['deploymentId'], graph)
                    == transport.verify_original_roles(identity, graph, pin['release']['operation']))
            image, = json.loads(_docker('image', 'inspect', session['controlImage']))
            args, env = _drained_command(session=session, identity=identity, graph=graph, image_inspect=image,
                action='admit-customer-cheques' if step is None else 'migration-data', data_step=step,
                mutation_deadline_ms=deadline_ms, after_retention=True,
                retention_sha256=retained['DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256'])

            return args, env, graph

        reports = ROOT / 'reports/deploy'
        steps = _data_steps(**saved, session=session, deadline=deadline, mutation_deadline_ms=deadline_ms)
        for index, (tail, report, referral, remaining) in enumerate(steps):
            args, env, graph = command(index)
            try:
                require(tuple(args[-len(tail):]) == tail and all(env[k] == v for k, v in retained.items()))
                _render_checkpoint(args, env, graph, identity)
                boundary()
                for name in (report, referral):
                    if name:
                        require(not os.path.lexists(reports / name))
                timed = ['/usr/bin/timeout', str(remaining()), *args]
                try:
                    _owned_preparation(timed, env, renew, host=False, discard=True)
                except Exception:
                    if referral:
                        failure = FinancialEvidenceHold(report, referral)
                        try:
                            from erp_sms_referral import _bind_referral_source
                            check()
                            failure.read_after_rollback = _bind_referral_source(
                                lock=lock, session=session, checkpoint=checkpoint, failure=failure, guard=guard)
                        except Exception:
                            # Rollback takes priority. No referral by pathname on a failed pin.
                            failure.read_after_rollback = None
                        raise failure from None
                    raise
            finally:
                env.clear()
            check()
            if report:
                path = reports / report
                require(path.is_file() and not path.is_symlink() and path.stat().st_size > 0)

        args, env, graph = command()
        try:
            require(all(env[key] == value for key, value in retained.items()))
            _render_checkpoint(args, env, graph, identity)
            boundary()
            # No quiet probe while the owned SQL transaction is alive.
            output = _owned_preparation(args, env, renew, host=False)
            expected = dict(ok=True, manifestSha256=original['customerChequeQualification']['manifestSha256'])
            require(output == (json.dumps(expected, separators=(',', ':')) + '\n').encode())
        finally:
            env.clear()
        boundary()
        return _admission_readback(**common, acquired=acquired, operator_commit=operator_commit)

    return deadline, deadline_ms, admit
