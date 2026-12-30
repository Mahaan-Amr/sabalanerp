"""Private terminal commands for an enrolled ERP release. No standalone launcher."""
import json
import os
import subprocess
import time

from erp_native_release import observer
from erp_release_operator import ENV_FILE, ROOT, require
from erp_sms_checkpoint_control import _drained_command
from erp_sms_checkpoint_owner import _render_checkpoint
from erp_sms_checkpoint_retention import _sms_checkpoint_retention
from erp_sms_dispatch_guard import _public_maintenance
from erp_sms_lease import _unique
from erp_sms_reclose_journal import _reclose_journal
from erp_sms_reclose_lease import _reclose_lease
from erp_sms_saved_plan import _sms_saved_plan
from native_source import _docker
import native_postgres_transport as transport


def _publish_enrolled(*, lock, cut, identity, advisory_pid, pin, candidate, operator_commit,
                      guard, deadline, plan_raw, frozen, checkpoint_hash, retained,
                      boundary, live_pair, removed, before):
    """Run only inside _finish_journal, with its original post-heartbeat cut."""
    parent, held = os.getpid(), lock.check()
    session = cut[0]
    operation = session['deploymentId']
    off_cut = None
    finishing = False
    attempted_off = False

    def remaining():
        left = deadline - time.monotonic()
        require(os.getpid() == parent and lock.check() == held and 0 < left <= 900)
        return left

    def active():
        remaining()
        guard()
        require(_sms_saved_plan(lock=lock, session=session, operator_commit=operator_commit,
                                phase='TRAFFIC_OPENED') == plan_raw)
        require(_sms_checkpoint_retention(lock=lock, session=session, stage='AFTER_CHECKPOINT') == retained)
        _reclose_lease(lock=lock, guard=guard, advisory_pid=advisory_pid, identity=identity,
                       traffic_cut=cut, frozen=frozen, checkpoint_hash=checkpoint_hash)
        remaining()

    def idle():
        # Never race another control container, including a lost Compose response.
        require(not _docker('ps', '-aq', '--no-trunc', '--filter',
                            'label=io.sabalan.deployment.id=' + operation).strip())

    active()
    graph = transport.render_graph(ENV_FILE, identity, ROOT)
    image, = json.loads(_docker('image', 'inspect', session['controlImage']))

    def command(action, check):
        nonlocal finishing, attempted_off
        active()
        argv, env = _drained_command(session=session, identity=identity, graph=graph, image_inspect=image,
            action=action, after_retention=True,
            retention_sha256=retained['DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256'])
        try:
            require(all(env[key] == value for key, value in retained.items()))
            _render_checkpoint(argv, env, graph, identity)
            require(transport.verify_control_graph(operation, graph, candidate)
                    == transport.verify_original_roles(identity, graph, pin['release']['operation']))
            check()
            idle()
            active()
            notice = action == 'notify-success'
            timeout = min(remaining(), 90)
            if action == 'maintenance-off':
                require(not attempted_off)
                attempted_off = True
            if action in ('finish-success', 'finish-notice-failure'):
                finishing = True
            return subprocess.run(argv, cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE if notice else subprocess.DEVNULL,
                stderr=subprocess.PIPE if notice else subprocess.DEVNULL,
                timeout=timeout, check=False)
        finally:
            env.clear()

    def reclose():
        from erp_sms_checkpoint_marker import _DIRECTORY
        from erp_sms_lease import _private
        host = observer()
        active()
        with _reclose_journal(lock=lock, off_cut=off_cut, guard=guard, deadline=deadline) as read:
            reply = None
            try:
                reply = command('reclose-traffic', active)
            except subprocess.TimeoutExpired:
                # The Docker client may have lost its response after rename.
                # Only inspect once all labelled control containers have exited.
                pass
            idle()
            _, _, _, marker = read()
            active()
            host.probe_ingress(True)
            _public_maintenance(lock, held)
            require(_private(host, _DIRECTORY / 'deployment-maintenance.json', 0o600, 8192)[1] == marker)
            active()
            require(reply is not None and reply.returncode == 0)

    try:
        # A journaled removal can be proven even if the command response was lost.
        # Never issue a second off command or replay an uncertain notification.
        try:
            reply = command('maintenance-off', lambda: boundary(session))
        finally:
            if attempted_off:
                idle()
                off_cut = removed()
        require(reply.returncode == 0 and live_pair(removal=off_cut) is None)
        reply = command('notify-success', live_pair)
        idle()
        outcome = _notice_result(reply)
        action = 'finish-success' if outcome == 'COMPLETED' else 'finish-notice-failure'

        def check_finish():
            live_pair()
            before(outcome)

        require(command(action, check_finish).returncode == 0)
        guard()
    except Exception:
        if off_cut is not None and not finishing:
            # Once writes were possible never roll back the database or the
            # application here. A reclosed operation still needs recovery.
            reclose()
            raise RuntimeError('ERP_SMS_RECLOSED_RECOVERY_REQUIRED') from None
        raise RuntimeError('ERP_SMS_PUBLICATION_HOLD') from None


def _notice_result(reply):
    # Only the notification program's own structured response identifies a
    # definitive result. A transport failure cannot select the success branch.
    require(reply.returncode in (0, 1, 4))
    raw = reply.stdout if reply.returncode == 0 else reply.stderr
    require(0 < len(raw) <= 65536)
    row = json.loads(raw.splitlines()[-1].decode('utf-8'), object_pairs_hook=_unique)
    if reply.returncode == 0:
        require(set(row) == {'ok', 'recipients', 'result'} and row['ok'] is True
                and row['result'] == 'COMPLETED' and type(row['recipients']) is int and row['recipients'] > 0)
        return 'COMPLETED'
    require(set(row) == {'ok', 'code', 'message'} and row['ok'] is False
            and type(row['code']) is str and row['code'] and type(row['message']) is str
            and (row['code'] == 'P2021') == (reply.returncode == 4))
    return 'COMPLETED_WITH_NOTIFICATION_FAILURE'
