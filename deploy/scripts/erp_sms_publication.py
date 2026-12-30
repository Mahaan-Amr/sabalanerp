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
        # A recovery notice follows a checked terminal rename and release of
        # activeKey. Only its original observer can verify that state.
        verify = check if action == 'notify-recovery' else active
        verify()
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
            verify()
            notice = action in ('notify-success', 'notify-recovery')
            timeout = min(remaining(), 90)
            if action == 'maintenance-off':
                require(not attempted_off)
                attempted_off = True
            with subprocess.Popen(argv, cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                    stdout=subprocess.PIPE if notice else subprocess.DEVNULL,
                    stderr=subprocess.PIPE if notice else subprocess.DEVNULL) as child:
                if action in ('finish-success', 'finish-notice-failure', 'finish-recovery'):
                    finishing = True
                try:
                    out, err = child.communicate(timeout=timeout)
                except BaseException:
                    child.kill()
                    child.wait()
                    raise
                return subprocess.CompletedProcess(argv, child.returncode, out, err)
        finally:
            env.clear()

    def reclose():
        from erp_sms_checkpoint_marker import _DIRECTORY
        from erp_sms_lease import _private
        host = observer()
        active()
        with _reclose_journal(lock=lock, off_cut=off_cut, guard=guard, deadline=deadline) as read:
            try:
                command('reclose-traffic', active)
            except subprocess.TimeoutExpired:
                # The Docker client may have lost its response after rename.
                # Only inspect once all labelled control containers have exited.
                pass
            idle()
            reclosed = read()
            marker = reclosed[3]

            def closed():
                remaining()
                guard()
                host.probe_ingress(True)
                _public_maintenance(lock, held)
                require(_private(host, _DIRECTORY / 'deployment-maintenance.json', 0o600, 8192)[1] == marker)
                remaining()

            active()
            closed()
            active()

        from erp_sms_recovery_finish import _recovery_finish
        from erp_sms_owner_sources import _source_guard
        sources = _source_guard(plan_raw=plan_raw, operator_commit=operator_commit, lock=lock, session=session)
        with _recovery_finish(lock=lock, guard=guard, advisory_pid=advisory_pid, identity=identity,
                reclosed=reclosed, frozen=frozen, checkpoint_hash=checkpoint_hash,
                deadline=deadline) as (observe, confirmed):
            try:
                command('finish-recovery', closed)
            except subprocess.TimeoutExpired:
                if not finishing:
                    raise
            idle()
            observe()

            def terminal():
                confirmed()
                sources()
                closed()
                receipt = ROOT / 'reports/deploy' / ('remote-retention-' + operation + '-AFTER_CHECKPOINT.json')
                require(_private(host, receipt, 0o400, 8 * 1024**2)[1][1].hex()
                        == retained['DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256'])
                confirmed()

            result = command('notify-recovery', terminal)
            idle()
            terminal()
            require(_notice_result(result, 'RECOVERY_REQUIRED') == 'RECOVERY_REQUIRED')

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

        try:
            require(command(action, check_finish).returncode == 0)
        except subprocess.TimeoutExpired:
            if not finishing:
                raise
            # The original journal and database readers must both confirm
            # the terminal result. Never replay finish on a lost response.
        idle()
        guard()
    except Exception:
        if off_cut is not None and not finishing:
            # Once writes were possible never roll back the database or the
            # application here. A reclosed operation still needs recovery.
            reclose()
            raise RuntimeError('ERP_SMS_RECLOSED_RECOVERY_REQUIRED') from None
        raise RuntimeError('ERP_SMS_PUBLICATION_HOLD') from None


def _notice_result(reply, expected='COMPLETED'):
    # Only the notification program's own structured response identifies a
    # definitive result. A transport failure cannot select the success branch.
    require(reply.returncode in (0, 1, 4))
    raw = reply.stdout if reply.returncode == 0 else reply.stderr
    require(0 < len(raw) <= 65536)
    row = json.loads(raw.splitlines()[-1].decode('utf-8'), object_pairs_hook=_unique)
    if reply.returncode == 0:
        require(set(row) == {'ok', 'recipients', 'result'} and row['ok'] is True
                and row['result'] == expected and type(row['recipients']) is int and row['recipients'] > 0)
        return expected
    require(set(row) == {'ok', 'code', 'message'} and row['ok'] is False
            and type(row['code']) is str and row['code'] and type(row['message']) is str
            and (row['code'] == 'P2021') == (reply.returncode == 4))
    return 'COMPLETED_WITH_NOTIFICATION_FAILURE'


def _publish_restored(*, lock, session, identity, pin, candidate, retained, deadline,
                      closed, active, live_pair, terminal):
    """Return the original pre-stage readers under the one-use rollback observer."""
    parent, held = os.getpid(), lock.check()
    operation = session['deploymentId']
    require(session['phase'] == 'ROLLBACK_STARTED' and candidate == pin['fleet']['backend']['container'])

    def remaining():
        require(os.getpid() == parent and lock.check() == held)
        left = deadline - time.monotonic()
        require(0 < left <= 900)
        return left

    def verify():
        remaining()
        require(active() is None)
        require(_sms_checkpoint_retention(lock=lock, session=session, stage='AFTER_CHECKPOINT') == retained)
        remaining()

    def idle():
        require(not _docker('ps', '-aq', '--no-trunc', '--filter',
                            'label=io.sabalan.deployment.id=' + operation).strip())
        remaining()

    finishing = attempted_off = False

    def command(action, boundary, outcome=None):
        nonlocal finishing, attempted_off
        verify()
        graph = transport.render_graph(ENV_FILE, identity, ROOT)
        image, = json.loads(_docker('image', 'inspect', session['controlImage']))
        argv, env = _drained_command(session=session, identity=identity, graph=graph, image_inspect=image,
            action=action, after_retention=True,
            retention_sha256=retained['DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256'])
        try:
            require(all(env[key] == value for key, value in retained.items()))
            _render_checkpoint(argv, env, graph, identity)
            require(transport.verify_control_graph(operation, graph, candidate)
                    == transport.verify_original_roles(identity, graph, pin['release']['operation']))
            require(boundary() is None and active_sql() is None and boundary() is None)
            if outcome is not None:
                before(outcome)
            verify()
            idle()
            output = subprocess.PIPE if action == 'notify-rollback' else subprocess.DEVNULL
            # Recheck the promoted lease and both actors after the slow probes.
            require(active_sql() is None)
            timeout = min(remaining(), 90)
            process = subprocess.Popen(argv, cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                                       stdout=output, stderr=output)
            if action.startswith('finish-'):
                finishing = True
            elif action == 'rollback-off':
                attempted_off = True
            with process as child:
                try:
                    out, err = child.communicate(timeout=timeout)
                except BaseException as error:
                    child.kill()
                    child.wait()
                    if isinstance(error, subprocess.TimeoutExpired):
                        return None
                    raise
                return subprocess.CompletedProcess(argv, child.returncode, out, err)
        finally:
            env.clear()

    def reclose():
        from erp_sms_checkpoint_marker import _DIRECTORY
        from erp_sms_lease import _private
        from erp_sms_reclose_journal import _rollback_reclose_journal

        verify()
        idle()
        require(active_sql() is None)
        with _rollback_reclose_journal(lock=lock, off_cut=off_cut, guard=verify, deadline=deadline) as read:
            command('rollback-reclose', verify)
            idle()
            reclosed = read()
        # Advance the original descriptor only after the independent marker
        # and append observation, even if Compose lost the response.
        before('RECOVERY_REQUIRED', reclosed)
        host = observer()

        def sealed():
            remaining()
            host.probe_ingress(True)
            _public_maintenance(lock, held)
            require(_private(host, _DIRECTORY / 'deployment-maintenance.json', 0o600, 8192)[1] == reclosed[3])
            remaining()

        reply = command('finish-rollback-recovery', sealed)
        idle()
        require(reply is None or reply.returncode == 0)
        require(finish()[0] == 'RECOVERY_REQUIRED')
        sealed()

    verify()
    recovered = False
    with terminal() as (off, before, finish, active_sql):
        off_cut = None
        try:
            try:
                reply = command('rollback-off', closed)
            finally:
                if attempted_off:
                    idle()
                    off_cut = off()
            if reply is None or reply.returncode != 0:
                raise RuntimeError('ERP_SMS_ROLLBACK_DEACTIVATION_UNPROVEN')
            reply = command('notify-rollback', live_pair)
            idle()
            if reply is None:
                raise RuntimeError('ERP_SMS_ROLLBACK_NOTICE_UNPROVEN')
            outcome = _notice_result(reply, 'ROLLED_BACK')
            action = 'finish-rollback' if outcome == 'ROLLED_BACK' else 'finish-rollback-notice-failure'
            reply = command(action, live_pair, outcome)
            require(reply is None or reply.returncode == 0)
            idle()
            result = finish()
            require(result[0] == outcome)
            remaining()
        except Exception:
            if off_cut is None or finishing:
                raise
            reclose()
            recovered = True
    if recovered:
        raise RuntimeError('ERP_SMS_ROLLBACK_RECLOSED_RECOVERY_REQUIRED')
    return result
