"""Exercise the fixed rollback commands without a Docker daemon or database."""
import json
import subprocess
import time
import unittest
from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import erp_sms_publication as publication
import test_erp_sms_rollback_control as fixture


class RestoredPublication(unittest.TestCase):
    def setUp(self):
        self.events = []
        self.active = lambda: None
        self.active_sql = lambda: None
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
        yield (lambda: self.events.append('removed'), self.events.append, self.finish, self.active_sql)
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
            live_pair=lambda: self.events.append('open'), terminal=self.terminal)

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

    def test_uncertain_deactivation_only_observes_the_journal(self):
        self.timeout = 'maintenance-off'
        with self.assertRaises((RuntimeError, subprocess.TimeoutExpired)):
            self.publish()
        self.assertEqual(self.events, ['watch', 'closed', 'closed', ('maintenance-off', 'ROLLBACK_STARTED', None), 'removed'])

    def test_notice_timeout_never_selects_a_finish_or_retries(self):
        self.timeout = 'dist/scripts/deployment-notify.js'
        with self.assertRaisesRegex(RuntimeError, 'NOTICE_UNPROVEN'):
            self.publish()
        self.assertEqual([row[0] for row in self.events if isinstance(row, tuple)],
                         ['maintenance-off', 'dist/scripts/deployment-notify.js'])

    def test_forged_success_cannot_finish_rollback(self):
        self.notice = (0, b'{"ok":true,"recipients":1,"result":"COMPLETED"}', b'')
        with self.assertRaises(ValueError):
            self.publish()
        self.assertEqual(self.events[-1][0], 'dist/scripts/deployment-notify.js')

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
