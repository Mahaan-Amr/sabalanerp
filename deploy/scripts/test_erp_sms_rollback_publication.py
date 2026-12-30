"""Exercise the fixed rollback commands without a Docker daemon or database."""
import json
import subprocess
import time
import unittest
from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock, patch

import erp_sms_publication as publication
import test_erp_sms_rollback_control as fixture


class RestoredPublication(unittest.TestCase):
    def setUp(self):
        self.events = []
        self.active = lambda: None
        self.active_sql = lambda: None
        self.live_pair = lambda: self.events.append('open')
        self.session = dict(fixture.session, phase='ROLLBACK_STARTED')
        self.retained = dict(DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256=fixture.sha,
            DEPLOYMENT_REMOTE_RETENTION_RECEIPT='/app/deployment-reports/remote-retention-'
                + self.session['deploymentId'] + '-AFTER_CHECKPOINT.json')
        self.notice = (0, b'{"ok":true,"recipients":1,"result":"ROLLED_BACK"}', b'')
        self.terminal_result = ('ROLLED_BACK', 'file', fixture.sha)
        self.lock = SimpleNamespace(check=lambda: 9)
        self.pin = dict(release=dict(operation='previous'), fleet=dict(backend=dict(container=fixture.sha)))

        def stub(module, name, **options):
            mock = patch.object(module, name, **options)
            self.addCleanup(mock.stop)
            return mock.start()

        stub(fixture.t, 'render_graph', return_value=fixture.graph)
        stub(fixture.t, 'verify_fleet_graph')
        stub(fixture.t.owner, 'database_transport', return_value=(SimpleNamespace(username='owner'), None, None))
        stub(fixture.t, 'verify_control_graph', return_value=b'roles')
        stub(fixture.t, 'verify_original_roles', return_value=b'roles')
        stub(publication, '_render_checkpoint')
        stub(publication, '_sms_checkpoint_retention', return_value=self.retained)
        stub(publication, '_docker', side_effect=lambda op, *args: json.dumps([fixture.control]) if op == 'image' else '')
        stub(subprocess, 'Popen', side_effect=self.launch)
        self.host = stub(publication, 'observer').return_value
        self.public = stub(publication, '_public_maintenance')
        import erp_sms_lease
        self.private = stub(erp_sms_lease, '_private', return_value=({}, 'marker'))

        @contextmanager
        def reclosure(**kwargs):
            self.assertEqual(kwargs['off_cut'], (self.session, 'session', 'off'))
            def read():
                self.events.append('reclosed')
                return self.session, 'session', 'reclosed', 'marker'
            yield read
        import erp_sms_reclose_journal
        stub(erp_sms_reclose_journal, '_rollback_reclose_journal', side_effect=reclosure)

    def launch(self, argv, *, env, **options):
        process = MagicMock()
        child = process.__enter__.return_value
        command = argv[-1]
        self.events.append((command, env['DEPLOYMENT_PHASE'], env.get('DEPLOYMENT_ORIGINAL_RESULT')))
        code, out, err = self.notice if command.endswith('notify.js') else (0, None, None)
        if command == getattr(self, 'timeout', None):
            child.communicate.side_effect = subprocess.TimeoutExpired(argv, 90)
        child.returncode = code
        child.communicate.return_value = out, err
        return process

    @contextmanager
    def terminal(self):
        self.events.append('watch')
        def removed():
            self.events.append('removed')
            return self.session, 'session', 'off'

        def before(outcome, reclosed=None):
            if outcome == 'RECOVERY_REQUIRED':
                self.assertEqual(reclosed, (self.session, 'session', 'reclosed', 'marker'))
                self.terminal_result = outcome, 'file', fixture.sha
            self.events.append(outcome)
        yield removed, before, self.finish, self.active_sql
        self.events.append('confirmed')
        if self.terminal_result[0] == 'COMPLETED_WITH_NOTIFICATION_FAILURE':
            raise RuntimeError('DEPLOYMENT_NOTIFICATION_PENDING')

    def finish(self):
        self.events.append('readback')
        return self.terminal_result

    def publish(self):
        return publication._publish_restored(lock=self.lock, session=self.session, identity=fixture.identity,
            pin=self.pin, candidate=fixture.sha, retained=self.retained, deadline=time.monotonic() + 180,
            closed=lambda: self.events.append('closed'), active=self.active,
            live_pair=self.live_pair, terminal=self.terminal)

    def test_return_requires_observed_removal_and_terminal_readback(self):
        self.assertEqual(self.publish(), self.terminal_result)
        self.assertEqual(self.events, ['watch', 'closed', 'closed', ('maintenance-off', 'ROLLBACK_STARTED', None),
            'removed', 'open', 'open', ('dist/scripts/deployment-notify.js', 'ROLLBACK_STARTED', ''),
            'open', 'open', 'ROLLED_BACK', ('finish', 'ROLLED_BACK', ''), 'readback', 'confirmed'])

    def test_definitive_notice_failure_preserves_rollback_for_reconciliation(self):
        self.notice = (1, b'', b'{"ok":false,"code":"NOT_SENT","message":"offline"}')
        self.terminal_result = ('COMPLETED_WITH_NOTIFICATION_FAILURE', 'file', fixture.sha)
        with self.assertRaisesRegex(RuntimeError, 'DEPLOYMENT_NOTIFICATION_PENDING'):
            self.publish()
        self.assertIn(('finish', 'COMPLETED_WITH_NOTIFICATION_FAILURE', 'ROLLED_BACK'), self.events)

    def test_lost_finish_response_requires_terminal_proof_without_replay(self):
        self.timeout = 'finish'
        self.assertEqual(self.publish(), self.terminal_result)
        self.assertEqual(self.events.count(('finish', 'ROLLED_BACK', '')), 1)
        self.assertEqual(self.events[-2:], ['readback', 'confirmed'])

    def assert_recovery(self, notified):
        with self.assertRaisesRegex(RuntimeError, 'RECLOSED_RECOVERY_REQUIRED'):
            self.publish()
        expected = ['maintenance-off']
        if notified:
            expected.append('dist/scripts/deployment-notify.js')
        self.assertEqual([row[0] for row in self.events if isinstance(row, tuple)],
                         expected + ['maintenance-on', 'finish'])
        self.assertEqual(self.events[-5:], ['reclosed', 'RECOVERY_REQUIRED',
                         ('finish', 'RECOVERY_REQUIRED', ''), 'readback', 'confirmed'])
        self.host.probe_ingress.assert_called_with(True)
        self.public.assert_called_with(self.lock, 9)

    def test_lost_off_response_with_proven_removal_recloses(self):
        self.timeout = 'maintenance-off'
        self.assert_recovery(False)

    def test_notice_timeout_recloses_without_notification_replay(self):
        self.timeout = 'dist/scripts/deployment-notify.js'
        self.assert_recovery(True)

    def test_forged_success_cannot_finish_rollback(self):
        self.notice = (0, b'{"ok":true,"recipients":1,"result":"COMPLETED"}', b'')
        self.assert_recovery(True)

    def test_failed_open_probe_and_lost_reclosure_response_require_marker_readback(self):
        self.live_pair = MagicMock(side_effect=RuntimeError('probe'))
        self.timeout = 'maintenance-on'
        self.assert_recovery(False)

    def test_lost_closed_marker_blocks_recovery_finish(self):
        self.timeout = 'dist/scripts/deployment-notify.js'
        self.private.return_value = {}, 'other'
        with self.assertRaises(ValueError):
            self.publish()
        self.assertEqual([row[0] for row in self.events if isinstance(row, tuple)],
                         ['maintenance-off', 'dist/scripts/deployment-notify.js', 'maintenance-on'])

    def test_finish_spawn_failure_can_reclose_after_outcome_selection(self):
        def dispatch(argv, **kwargs):
            if argv[-1] == 'finish' and kwargs['env']['DEPLOYMENT_PHASE'] == 'ROLLED_BACK':
                raise OSError('spawn failed')
            return self.launch(argv, **kwargs)
        with patch.object(subprocess, 'Popen', side_effect=dispatch):
            self.assert_recovery(True)

    def test_failed_finish_readback_never_recloses_or_replays(self):
        self.terminal_result = ('RECOVERY_REQUIRED', 'file', fixture.sha)
        with self.assertRaises(ValueError):
            self.publish()
        self.assertEqual([row[0] for row in self.events if isinstance(row, tuple)],
                         ['maintenance-off', 'dist/scripts/deployment-notify.js', 'finish'])

    def test_last_dispatch_check_is_sql_after_probes_and_retention(self):
        checks = []
        previous = self.launch
        def dispatch(*args, **kwargs):
            self.assertEqual(checks[-1], 'sql')
            return previous(*args, **kwargs)
        self.active_sql = lambda: checks.append('sql')
        self.active = lambda: checks.append('verify')
        self.live_pair = lambda: checks.append('probe')
        with patch.object(subprocess, 'Popen', side_effect=dispatch):
            self.publish()

    def test_expired_lease_after_removal_blocks_notification(self):
        self.active = lambda: False if 'removed' in self.events else None
        with self.assertRaises(ValueError):
            self.publish()
        self.assertEqual(self.events[-1], 'removed')

    def test_replaced_host_lock_blocks_dispatch(self):
        checks = iter((9, 10))
        self.lock.check = lambda: next(checks)
        with self.assertRaises(ValueError):
            self.publish()
        self.assertEqual(self.events, [])

    def test_sql_loss_blocks_each_dispatch(self):
        for stop in (0, 1, 2):
            with self.subTest(stop=stop):
                self.events.clear()
                def active_sql():
                    if sum(isinstance(row, tuple) for row in self.events) == stop:
                        raise RuntimeError('lease lost')
                self.active_sql = active_sql
                with self.assertRaisesRegex(RuntimeError, 'lease lost'):
                    self.publish()
                self.assertEqual(sum(isinstance(row, tuple) for row in self.events), stop)

class SupervisedReturn(unittest.TestCase):
    def test_only_confirmed_rollback_has_distinct_failure_status(self):
        from erp_release_operator import _return_before_stage
        for outcome, status in (('ROLLED_BACK', 77), ('COMPLETED', 76), ('RECOVERY_REQUIRED', 76)):
            bind = Mock()
            publish = bind.return_value.return_value
            publish.return_value = (outcome, 'pin', 'digest')
            with self.assertRaises(SystemExit) as caught:
                _return_before_stage(bind)
            self.assertEqual(caught.exception.code, status)
            bind.assert_called_once_with()
            bind.return_value.assert_called_once_with()
            publish.assert_called_once_with()

    def test_no_retry_after_failed_ownership_restore_or_finish(self):
        from erp_release_operator import _return_before_stage
        for stage in range(3):
            bind = Mock()
            calls = [bind, bind.return_value, bind.return_value.return_value]
            calls[stage].side_effect = RuntimeError('hold')
            with self.assertRaises(SystemExit) as caught:
                _return_before_stage(bind)
            self.assertEqual(caught.exception.code, 75 if stage == 0 else 76)
            self.assertEqual([x.call_count for x in calls], [int(i <= stage) for i in range(3)])
