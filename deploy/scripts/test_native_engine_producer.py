"""Exercise the protected capture callback with synthetic child processes."""
import unittest
from unittest.mock import patch

import test_native_engine_checkpoint as fixtures
import native_engine_producer as producer
from docker_engine_controller import Blocked


class Capture(unittest.TestCase):
    def setUp(self):
        gates = fixtures.Gates()
        self.addCleanup(gates.doCleanups)
        gates.setUp()
        self.gates = gates
        f = gates.d.original
        f.postgres = dict(socketGid=1234)
        self.session = dict(deploymentId=f.operation, releaseId=f.release, targetCommit=f.commit,
                            phase='MAINTENANCE_REQUESTED', leaseToken='b'*64, bootstrap=False,
                            previousApplicationTopology='erp-only', targetApplicationTopology='erp-only',
                            controlImage=f.containers['backend'][1],
                            rollbackReleaseSet=gates.sample.metadata['rollbackReleaseSet'])
        self.enterContext(patch.object(producer, '_session', side_effect=lambda: self.session.copy()))
        self.enterContext(patch.object(producer, '_compose', return_value=['docker', 'compose']))
        self.enterContext(patch.object(producer, '_receipt', return_value='c'*64))
        self.gates.adapter.lease._advisory._host = type("Host", (), {"fd": 9})()
        self.calls = []
        self.child = self.enterContext(patch.object(producer.subprocess, 'Popen'))
        self.child.side_effect = self.spawn
        gates.adapter.capture = producer.NativeEngineProducer(gates.d)

    def spawn(self, argv, **kwargs):
        self.assertNotIn('b'*64, str(argv))
        self.assertTrue(kwargs['close_fds'])
        if argv[0] == 'docker':
            self.assertIn('--pull=never', argv)
            self.assertIn('--no-deps', argv)
            self.assertEqual(kwargs['env']['DEPLOYMENT_LEASE_TOKEN'], 'b'*64)
            command = argv[argv.index('deployment')+2:]
            if command[-1] == 'transition':
                self.session['phase'] = kwargs['env']['DEPLOYMENT_PHASE']
                self.calls.append(self.session['phase'])
            else:
                self.calls.append(' '.join(command))
                if command == ['dist/scripts/deployment-checkpoint.js']:
                    self.assertEqual(kwargs['env']['DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256'], 'c'*64)
                    self.gates.capture()
        else:
            self.assertNotIn('DEPLOYMENT_LEASE_TOKEN', kwargs['env'])
            self.calls.append(argv[-3])
        return self.child.return_value

    def test_only_original_owner_advances_and_retains(self):
        self.child.return_value.wait.return_value = 0
        self.gates.forward()
        self.assertEqual(self.calls, [
            'TRAFFIC_BLOCKED', 'SERVICES_DRAINED',
            'dist/scripts/deployment-retention-local.js export-holds BEFORE_CHECKPOINT',
            'BEFORE_CHECKPOINT', 'dist/scripts/deployment-checkpoint.js',
            'LOCAL_CHECKPOINT_VERIFIED', 'REMOTE_CHECKPOINT_VERIFIED',
            'dist/scripts/deployment-retention-local.js export-holds AFTER_CHECKPOINT',
            'AFTER_CHECKPOINT', 'dist/scripts/deployment-retention-local.js apply AFTER_CHECKPOINT'])

    def test_loss_while_child_active_waits_for_exit_and_blocks_followup(self):
        def lose(*args, **kwargs):
            self.gates.m.host.history.side_effect = Blocked()
            raise producer.subprocess.TimeoutExpired('compose', 2)
        def wait(*args, **kwargs):
            if self.child.return_value.wait.call_count == 1:
                lose()
            return 0
        self.child.return_value.wait.side_effect = wait
        with self.assertRaises(Blocked):
            self.gates.gate(0)
        self.assertEqual(self.child.return_value.wait.call_count, 2)
        self.assertEqual(self.calls, ['TRAFFIC_BLOCKED'])

    def test_retention_inherits_fd9_and_no_other_child_gets_it(self):
        self.child.return_value.wait.return_value = 0
        self.gates.forward()
        for call in self.child.call_args_list:
            self.assertEqual(call.kwargs['pass_fds'], (9,) if call.args[0][0] == '/usr/bin/node' else ())

    def test_wrong_descriptor_blocks_before_first_transition(self):
        self.gates.adapter.lease._advisory._host.fd = 5
        self.child.return_value.wait.return_value = 0
        with self.assertRaises(Blocked):
            self.gates.gate(0)
        self.child.assert_not_called()

    def test_foreign_token_never_runs_checkpoint(self):
        self.session['leaseToken'] = 'e'*64
        with self.assertRaises(Blocked):
            self.gates.gate(0)
        self.child.assert_not_called()

    def test_failed_transition_never_runs_checkpoint(self):
        self.child.return_value.wait.return_value = 1
        with self.assertRaises(Blocked):
            self.gates.gate(0)
        self.assertEqual(self.calls, ['TRAFFIC_BLOCKED'])


class Reports(unittest.TestCase):
    def test_session_requires_the_original_maintenance_journal(self):
        from native_engine_session import verify_journal
        import hashlib
        import json
        rows = []
        previous = None
        for phase, event in [('PREFLIGHT','deployment-prepared'), ('LEASE_ACQUIRED','database-lease-acquired'),
                             ('MAINTENANCE_REQUESTED','phase-transition'), ('MAINTENANCE_REQUESTED','maintenance-activated')]:
            row = dict(sequence=len(rows)+1, deploymentId='deploy-one', phase=phase, event=event, previousHash=previous)
            previous = hashlib.sha256(json.dumps(row, separators=(',', ':')).encode()).hexdigest()
            rows.append(json.dumps(dict(row, hash=previous)).encode()+b'\n')
        raw = b''.join(rows)
        verify_journal(raw, 'deploy-one', 'MAINTENANCE_REQUESTED')
        for data, operation in [(raw, 'deploy-two'), (raw[:-1], 'deploy-one'),
                                (raw.replace(b'phase-transition', b'other'), 'deploy-one'),
                                (b''.join(rows[:-1]), 'deploy-one')]:
            with self.assertRaises(Blocked):
                verify_journal(data, operation, 'MAINTENANCE_REQUESTED')

    def test_only_active_owner_reports_are_excluded(self):
        import native_engine_session as sessions
        from types import SimpleNamespace
        from pathlib import Path
        f = SimpleNamespace(operation='deploy-test', release='release', commit='a'*40,
                            binding=('host', (42, '123.000000', 'postgres', '12345'),
                                     dict(database='sabalanerp', databaseOid='12700', systemIdentifier='12345',
                                          operator='admin', auth='scram', imageSha256=sessions.pg.IMAGE_SHA)))
        session = dict(deploymentId=f.operation, releaseId=f.release, targetCommit=f.commit,
                       phase='MAINTENANCE_REQUESTED', leaseToken='c'*64, bootstrap=False)
        self.enterContext(patch.object(sessions, '_session', return_value=session))
        reports = self.enterContext(patch.object(sessions, 'REPORTS'))
        reports.iterdir.return_value = [Path(name) for name in sessions.ACTIVE | {'unrelated'}]
        query = self.enterContext(patch.object(sessions.pg, 'bounded_query', return_value=dict(owned=True)))
        self.assertEqual(sessions.owned_reports(f), {'unrelated'})
        self.assertNotIn(session['leaseToken'], str(query.call_args))
        query.return_value = dict(owned=False)
        with self.assertRaises(Blocked):
            sessions.owned_reports(f)
