"""Private render only. Both environments contain the live lease token."""

from erp_sms_checkpoint import _compare, _require
from erp_sms_checkpoint_control import _drained_command
from native_checkpoint import _validate


def _restore_commands(*, session, identity, pin, checkpoint, metadata, facts, graph, image_inspect, after):
    """Render the ordered pair before promotion under the original rollback owner.

    Use the verified ROLLBACK_STARTED session, original native identity, armed
    pin, SQL checkpoint and facts from _finish_checkpoint, independently pinned
    coordination metadata and AFTER_CHECKPOINT readback. The owner must guard
    both uses and clear both environments. Rendering cannot attest promotion.
    """
    commands = []
    try:
        _, paper, _, _ = facts
        _compare(session, checkpoint, metadata, identity, pin, paper, phase='ROLLBACK_STARTED')
        _validate(metadata)
        _require(not {'purpose', 'firstRoleCutover', 'firstRoleRuntime', 'preservedClamav'}.intersection(session)
                 and not session['rollbackReleaseSet'].get('clamav')
                 and session['maintenanceImages']['content']['uploadPolicy'] == 'no-malware-scan')
        digest = after['DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256']
        for action, script in (('rollback-558', 'dist/scripts/deployment-rollback.js'),
                               ('finalize-558', 'dist/scripts/deployment-finalize-recovery.js')):
            argv, env = _drained_command(session=session, identity=identity, graph=graph,
                                         image_inspect=image_inspect, action=action,
                                         after_retention=True, retention_sha256=digest)
            commands.append((argv, env))
            _require(argv[-4:] == ['deployment', 'scripts/with-backend-control-ownership.sh', 'node', script]
                     and argv.count('--entrypoint') == 1 and argv[argv.index('--entrypoint') + 1] == 'sh'
                     and env['DEPLOYMENT_PHASE'] == 'ROLLBACK_STARTED'
                     and env['DEPLOYMENT_LEASE_TOKEN'] == session['leaseToken']
                     and env['SABALAN_DIRECT_TARGET'] == env['APP_COMMIT'] == session['targetCommit']
                     and env['INQUIRY_RECOVERY_MODE'] == 'erp-only'
                     and env['DEPLOYMENT_REMOTE_RETENTION_RECEIPT'] == after['DEPLOYMENT_REMOTE_RETENTION_RECEIPT']
                     and env['DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256'] == digest
                     and 'SYSTEM_RECOVERY_OPERATION_ID' not in env
                     and not any(key.startswith('DEPLOYMENT_SMS_') for key in env))
        (rollback, first), (finalize, second) = commands
        _require(rollback[:-1] == finalize[:-1] and first == second and first is not second)
        return tuple(commands)
    except Exception:
        for _, environment in commands:
            environment.clear()
        raise ValueError('ERP_SMS_RESTORE_COMMANDS_UNPROVEN') from None
