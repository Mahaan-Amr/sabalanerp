"""Read-only source pins for the primary Maintenance SMS owner."""

import hashlib
import json
import sys
import os
from pathlib import Path
import re
import stat


# inspect_plan and _supervised_sms_boundary, including transitive imports,
# observer() and transport's runtime owner. Only _validated_pair is used
# from custody; backup-host entry points are outside this checkout boundary.
_SOURCES = (
    'backend-runtime-owner.py',
    'dispatch-volume-transition.py',
    'docker_engine_controller.py',
    'erp_ingress_gate.py',
    'erp_native_checkpoint.py',
    'erp_native_release.py',
    'erp_release_operator.py',
    'erp_reader_observation_owner.py',
    'erp_reader_census_source.py',
    'erp_sms_acquire.py',
    'erp_sms_admin_channel.py',
    'erp_sms_biometric_channel.py',
    'erp_biometric_preparation.py',
    'erp_pc03_session.py', 'erp_pc03_admin.py',
    'erp_sms_acquired_readback.py',
    'erp_sms_admission_owner.py',
    'erp_sms_admission_scope.py',
    'erp_sms_admission_readback.py',
    'erp_sms_referral.py',
    'erp_sms_finish.py',
    'erp_sms_finish_journal.py',
    'erp_sms_open_ingress.py',
    'erp_sms_publication.py',
    'erp_sms_reclose_journal.py',
    'erp_sms_reclose_lease.py',
    'erp_sms_recovery_finish.py',
    'erp_sms_pre_stage_history.py',
    'erp_sms_pre_stage_files.py',
    'erp_sms_after_finalize.py',
    'erp_sms_restored_surroundings.py',
    'erp_sms_restored_worker.py',
    'erp_sms_restored_api.py',
    'erp_sms_restored_launch.py',
    'erp_sms_restored_health.py',
    'erp_sms_promoted_archive.py',
    'erp_sms_restore_child.py',
    'erp_sms_restore_catalog.py',
    'erp_sms_restore_commands.py',
    'erp_sms_exchange_archive.py',
    'erp_sms_exchange_holder.py',
    'erp_sms_exchange_install.py',
    'erp_sms_exchange_pair.py',
    'erp_sms_restore_enrollment.py',
    'erp_sms_restore_identity.py',
    'erp_sms_restore_journal.py',
    'erp_sms_rollback_census.py',
    'erp_sms_rollback_lease.py',
    'erp_sms_completed_readback.py',
    'erp_sms_terminal_source.py',
    'erp_sms_attempt.py',
    'erp_sms_before_mutation.py',
    'erp_sms_boundary.py',
    'erp_sms_checkpoint.py',
    'erp_sms_checkpoint_control.py',
    'erp_sms_checkpoint_marker.py',
    'erp_sms_checkpoint_owner.py',
    'erp_sms_checkpoint_phases.py',
    'erp_sms_checkpoint_retention.py',
    'erp_sms_checkpoint_sync.py',
    'erp_sms_checkpoint_watch.py',
    'erp_sms_control.py',
    'erp_sms_custody.py',
    'erp_sms_data_steps.py',
    'erp_sms_dispatch_guard.py',
    'erp_sms_drain.py',
    'erp_sms_drain_readback.py',
    'erp_sms_drained_lease.py',
    'erp_sms_frontend_stop.py',
    'erp_sms_grant_store.py',
    'erp_sms_heartbeat.py',
    'erp_sms_inputs.py',
    'erp_sms_install_compare.py',
    'erp_sms_installation.py',
    'erp_sms_lease.py',
    'erp_sms_maintenance_marker.py',
    'erp_sms_owner_sources.py',
    'erp_sms_phase_readback.py',
    'erp_sms_browser_launch.py',
    'erp_sms_api_launch.py',
    'erp_sms_api_observation.py',
    'erp_sms_grant_readback.py',
    'erp_sms_rebind.py',
    'erp_sms_release_edge.py',
    'erp_sms_release_gates.py',
    'erp_sms_gate_owner.py',
    'erp_sms_gates_journal.py',
    'erp_sms_release_performance.py',
    'erp_sms_release_readback.py',
    'erp_sms_worker_observation.py',
    'erp_sms_plan.py',
    'erp_sms_postcommit.py',
    'erp_sms_prepare.py',
    'erp_sms_prepared_readback.py',
    'erp_sms_promotion.py',
    'erp_sms_return.py',
    'erp_sms_saved_plan.py',
    'erp_sms_primary_pipe.py',
    'erp_sms_source_peer.py',
    'erp_sms_source_socket.py',
    'erp_sms_stage_channel.py',
    'erp_sms_stop_inventory.py',
    'erp_sms_supervisor.py',
    'erp_sms_transaction_readback.py',
    'erp_sms_worker_launch.py',
    'host_postgres.py',
    'legacy-backend-signal.py',
    'native_advisory.py',
    'native_checkpoint.py',
    'native_engine_masks.py',
    'native_engine_packages.py',
    'native_handoff.py',
    'native_host_install.py',
    'native_host_packages.py',
    'native_lease.py',
    'native_postgres.py',
    'native_postgres_transport.py',
    'native_provision.py',
    'native_source.py',
    'same-release-host.py',
)


def _check_sms_owner_sources(*, operations, operator_commit):
    """Call under the owner's lock with authenticated plan.operations.

    Bootstrap must pin this module before loading it. This comparison does
    not authenticate a plan, select an operator or authorize execution.
    """
    def require(ok):
        if not ok:
            raise ValueError('ERP_SMS_OWNER_SOURCE_MISMATCH')

    require(type(operator_commit) is str and re.fullmatch('[a-f0-9]{40}', operator_commit)
            and type(operations) is dict and operations.get('commit') == operator_commit
            and type(operations.get('files')) is dict)
    base = Path('/var/lib/sabalan-blue-green')
    checkout = base / ('operator-' + operator_commit)
    scripts = checkout / 'deploy/scripts'
    require(Path(__file__) == scripts / 'erp_sms_owner_sources.py')
    for directory in (base, checkout, checkout / 'deploy', scripts, checkout / 'scripts'):
        info = directory.lstat()
        require(directory.resolve(strict=True) == directory and stat.S_ISDIR(info.st_mode)
                and info.st_uid == 0 and not info.st_mode & 0o022)
        if directory == base:
            require(stat.S_IMODE(info.st_mode) == 0o700)

    # The checkpoint guard runs the reviewed configuration controller. Keep
    # its JS inputs bound to the same Maintenance checkout as the child.
    js = {Path(key).name for key in operations['files']
          if re.fullmatch(r'deploy/scripts/[^/]+\.(?:mjs|cjs|js)', key)}
    require({'biometric-enrollment-observation.mjs','biometric-primary-observation.mjs','erp-sms-maintenance-plan.mjs', 'erp-maintenance-candidate-source.mjs',
             'customer-cheque-release.mjs', 'preserved-clamav.mjs', 'backup-retention-host.mjs', 'backup-retention-ssh-owner.mjs',
             'protected-configuration.mjs', 'erp-protected-routing-owner.mjs',
             'prebuilt-release-plan.mjs', 'erp-sms-live-fleet.mjs', 'erp-edge-fallback.mjs',
             'erp-edge-retirement-channel.mjs', 'browser-routing-store.mjs', 'browser-operation-journal.mjs',
             'erp-frontend-slots.mjs', 'browser-release-routing.mjs'} <= js)
    paths = ['deploy/scripts/' + name for name in (*_SOURCES, *sorted(js))]
    for key in (*paths, 'scripts/performance-deployment-environment.mjs', 'backend/scripts/maintenance-image-binding.mjs',
                'scripts/deployment-capacity.mjs', 'deploy/scripts/deploy.sh',
                'deploy/scripts/lib/customer-allocation-go-manifest.mjs', 'backend/scripts/preserved-clamav-policy.mjs'):
        expected = operations['files'].get(key)
        require(type(expected) is str and re.fullmatch('[a-f0-9]{64}', expected))
        path = checkout / key
        before = path.lstat()
        require(stat.S_ISREG(before.st_mode) and before.st_uid == 0
                and before.st_nlink == 1 and not before.st_mode & 0o022)
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as source:
            require(os.path.samestat(before, os.fstat(source.fileno())))
            digest = hashlib.sha256()
            for chunk in iter(lambda: source.read(65536), b''):
                digest.update(chunk)
            for after in (os.fstat(source.fileno()), path.lstat()):
                require(os.path.samestat(before, after) and before.st_size == after.st_size
                        and before.st_ctime_ns == after.st_ctime_ns
                        and before.st_mtime_ns == after.st_mtime_ns)
            require(digest.hexdigest() == expected)


def _source_guard(*, plan_raw, operator_commit, lock, session):
    """Use the protected session's exact saved Maintenance plan, never a path
    or a digest issued by the caller. Bootstrap authenticates this file first.
    """
    def require(ok):
        if not ok:
            raise ValueError('ERP_SMS_OWNER_SOURCE_MISMATCH')

    held = lock.check()
    selection = session['maintenanceImages']
    require(type(plan_raw) is bytes and 0 < len(plan_raw) <= 8 * 1024**2
            and selection['format'] == 'sabalan-maintenance-image-binding/v2'
            and hashlib.sha256(plan_raw).hexdigest() == selection['planSha256'])
    plan = json.loads(plan_raw)
    require(plan['format'] == 'sabalan-maintenance-image-selection/v2'
            and plan['applicationCommit'] == selection['content']['applicationCommit'] == session['targetCommit']
            and plan['images']['backend']['image'] == selection['content']['images']['backend']['image']
            == session['controlImage'] and plan['inquirySourceCommit'] is None
            and plan['target'] == dict(composeFile='docker-compose.prod.yml', qaPlanSha256=None))
    scripts = Path(__file__).parent

    def sources():
        require(lock.check() == held)
        _check_sms_owner_sources(operations=plan['operations'], operator_commit=operator_commit)
        for name in _SOURCES:
            module = sys.modules.get(name[:-3])
            if module is not None:
                require(Path(module.__file__) == scripts / name)
        require(lock.check() == held)

    require(sys.flags.isolated and sys.dont_write_bytecode and sys.path[0] == str(scripts))
    sources()
    return sources


def _check_sms_before_mutation(*, operator_commit, lock, session, identity, pin, advisory_pid, deadline):
    from erp_sms_saved_plan import _sms_saved_plan
    plan_raw = _sms_saved_plan(lock=lock, session=session, operator_commit=operator_commit, phase='REMOTE_CHECKPOINT_VERIFIED')
    sources = _source_guard(plan_raw=plan_raw, operator_commit=operator_commit, lock=lock, session=session)
    from erp_sms_before_mutation import _verify_sms_before_mutation
    sources()
    _verify_sms_before_mutation(lock=lock, session=session, identity=identity, pin=pin,
                                advisory_pid=advisory_pid, deadline=deadline)
    sources()


def _open_sms_owner(*, operator_commit, lock, session, identity, pin, advisory_pid, deadline):
    from erp_sms_saved_plan import _sms_saved_plan
    plan_raw = _sms_saved_plan(lock=lock, session=session, operator_commit=operator_commit, phase='MUTATION_STARTED')
    sources = _source_guard(plan_raw=plan_raw, operator_commit=operator_commit, lock=lock, session=session)
    from erp_sms_supervisor import _supervised_sms_boundary
    sources()
    drain, grant, execute = _supervised_sms_boundary(lock=lock, session=session, identity=identity,
                                                     pin=pin, advisory_pid=advisory_pid, deadline=deadline)

    def run(*, grant_digest, drain_digest, hold_digest):
        sources()
        record, reference, read_catalog = execute(grant_digest=grant_digest, drain_digest=drain_digest,
                                                   hold_digest=hold_digest)
        sources()

        def current_catalog():
            sources()
            observed = read_catalog()
            sources()
            return observed

        return record, reference, current_catalog

    return drain, grant, run
