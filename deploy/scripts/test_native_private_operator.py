import json
import os
import signal
import sys
from contextlib import contextmanager
import unittest
from unittest.mock import Mock, patch

import test_native_bootstrap as fixtures
import native_private_operator as operator


class OperatorTest(unittest.TestCase):
    def setUp(self):
        fixtures.BootstrapTest.setUp(self)
        self.capacity = Mock()
        self.enterContext(patch.dict(sys.modules, native_bootstrap_capacity=self.capacity))
        self.chain = self.enterContext(patch('native_host_chain.verify', return_value='b'*64))
        images, release, commit = self.bridge._serving
        self.plan = operator.prepare(images=images, serving_release=release, serving_commit=commit,
            directory=self.root, indexes=self.root / 'indexes', image=self.root / 'runtime',
            backup_host='backup', maximum_bytes=8192)
        self.plan.bind(self.bridge)

    def test_capacity_binds_at_capture_and_chain_failure_consumes_attempt(self):
        proof = self.capacity.preflight.return_value
        proof.bind.assert_called_once_with(self.bridge)
        proof.evidence.return_value = 'a'*64
        self.chain.side_effect = TimeoutError
        with self.assertRaises(TimeoutError):
            self.plan.validate_private(self.bridge, 'd'*64)
        self.chain.assert_called_once_with(self.root, self.root / 'indexes')
        self.readback.assert_not_called()
        self.install.assert_not_called()
        with self.assertRaises(RuntimeError):
            self.plan.validate_private(self.bridge, 'd'*64)

    def rehearsal(self):
        proof, verify, overlap = fixtures.BootstrapTest.private_copy(self)
        self.capacity.preflight.return_value.evidence.side_effect = self.operator.evidence.side_effect
        process = self.enterContext(patch('native_postgres.process', return_value=(99, '70')))
        self.enterContext(patch('native_postgres.verify_units'))
        self.enterContext(patch('native_host_install._mask_identity', return_value=(1, 2)))
        self.enterContext(patch('native_host_install._masked'))
        self.commands = self.enterContext(patch('native_private_operator.subprocess'))
        self.properties = self.commands.check_output
        self.properties.return_value = (
            'UnitFileState=disabled\nMainPID=99\nActiveState=active\nSubState=running\n')
        def start(host, journal, supervisor, site, *binding):
            private = site.start_private.__self__
            private._account = 7, 8
            private._server = (99, '70')
            private._manifest = 'b'*64
            def reset(*, check_time):
                lease = supervisor.renew._lease
                args = supervisor.owner, lease._release, lease._commit
                journal.record('SOURCE_RESET_STARTED', sha256='e'*64)
                self.assertIs(site.aborted_before_cutover(*args), True)
                check_time()
                self.assertIs(site.aborted_before_cutover(*args), True)
                journal.record('SOURCE_RESET_VERIFIED', sha256='e'*64, inventory='a'*64)
            proof.abort.side_effect = reset
            proof._journal = journal
            proof._busy = False
            proof._consumed = True
            journal.record('SOURCE_CLOSE_STARTED', sha256='e'*64, inventory='a'*64)
            journal.record('SOURCE_CLOSE_VERIFIED', sha256='e'*64)
            return proof
        self.enterContext(patch('native_source_close.close', side_effect=start))
        self.enterContext(patch('native_host_install._guard', side_effect=lambda h,j,s:
            [json.loads(line) for line in j.path.read_bytes().splitlines()]))
        self.send = self.enterContext(patch('signal.pidfd_send_signal', create=True))
        return proof, verify, overlap, process

    def test_overlap_teardown_loss_never_signals_or_resets(self):
        proof, verify, overlap, _ = self.rehearsal()
        @contextmanager
        def fail():
            yield verify
            raise TimeoutError
        overlap.return_value = fail()
        with self.assertRaises(TimeoutError):
            self.plan.validate_private(self.bridge, 'd'*64)
        self.send.assert_not_called()
        proof.abort.assert_not_called()

    def stop_fixture(self):
        proof, _, _, process = self.rehearsal()
        self.enterContext(patch('os.pidfd_open', create=True, return_value=123))
        self.enterContext(patch('native_private_operator.os', wraps=os)).close = Mock()
        self.enterContext(patch('native_private_start._inactive'))
        self.enterContext(patch('native_postgres.owned'))
        self.enterContext(patch('native_postgres.DATA', self.root))
        (self.root / 'global').mkdir()
        control = int(self.bridge.pin['systemIdentifier']).to_bytes(8, 'little')
        (self.root / 'global/pg_control').write_bytes(
            control + (1300).to_bytes(4, 'little') + bytes(4) + b'\x01' + bytes(8192-17))
        self.commands.run.return_value = Mock(returncode=0, stdout=b't\n')
        self.bus = self.enterContext(patch('ctypes.CDLL')).return_value
        self.bus.sd_bus_open_system.return_value = 0
        self.bus.sd_bus_call_method.return_value = 1
        def signal(fd, sig):
            self.properties.return_value = ('UnitFileState=disabled\nMainPID=0\nActiveState=inactive\n'
                'SubState=dead\nResult=success\nExecMainPID=99\nExecMainCode=1\nExecMainStatus=0\n')
        self.send.side_effect = signal
        return proof, process

    def test_exact_private_pidfd_only_then_recheck_stopped_before_and_after_reset(self):
        proof, _ = self.stop_fixture()
        def show(*args, **kwargs):
            if self.send.called:
                self.bus.sd_bus_call_method.assert_called_once()
                self.bus.sd_bus_close_unref.assert_not_called()
            return self.properties.return_value
        self.properties.side_effect = show
        self.plan.validate_private(self.bridge, 'd'*64)
        self.bus.sd_bus_close_unref.assert_called_once()
        self.send.assert_called_once_with(123, signal.SIGINT)
        proof.abort.assert_called_once()

    def test_reference_denial_closes_bus_without_signalling_or_reset(self):
        proof, _ = self.stop_fixture()
        self.bus.sd_bus_call_method.return_value = -13
        with self.assertRaises(RuntimeError):
            self.plan.validate_private(self.bridge, 'd'*64)
        self.bus.sd_bus_close_unref.assert_called_once()
        self.send.assert_not_called()
        proof.abort.assert_not_called()

    def test_postmaster_replaced_after_open_does_not_receive_a_signal(self):
        proof, process = self.stop_fixture()
        def replace(pid):
            process.return_value = (pid, '71')
            return 123
        operator.os.pidfd_open.side_effect = replace
        with self.assertRaises(RuntimeError):
            self.plan.validate_private(self.bridge, 'd'*64)
        self.send.assert_not_called()
        proof.abort.assert_not_called()

    def test_remaining_client_blocks_signal_and_reset(self):
        proof, _ = self.stop_fixture()
        self.commands.run.return_value.stdout = b'f\n'
        with self.assertRaises(RuntimeError):
            self.plan.validate_private(self.bridge, 'd'*64)
        self.send.assert_not_called()
        proof.abort.assert_not_called()

    def test_inactive_unit_without_clean_control_file_blocks_reset(self):
        proof, _ = self.stop_fixture()
        (self.root / 'global/pg_control').write_bytes(bytes(8192))
        with self.assertRaises(RuntimeError):
            self.plan.validate_private(self.bridge, 'd'*64)
        self.send.assert_called_once()
        proof.abort.assert_not_called()

    def test_exit_status_from_another_process_blocks_reset(self):
        proof, _ = self.stop_fixture()
        stop = self.send.side_effect
        def replaced(fd, sig):
            stop(fd, sig)
            self.properties.return_value = self.properties.return_value.replace('ExecMainPID=99', 'ExecMainPID=100')
        self.send.side_effect = replaced
        with self.assertRaises(RuntimeError):
            self.plan.validate_private(self.bridge, 'd'*64)
        proof.abort.assert_not_called()

    def test_enabled_unit_blocks_shutdown(self):
        proof, _ = self.stop_fixture()
        self.properties.return_value = self.properties.return_value.replace('disabled', 'enabled')
        with self.assertRaises(RuntimeError):
            self.plan.validate_private(self.bridge, 'd'*64)
        self.send.assert_not_called()
        proof.abort.assert_not_called()

    def test_unexpected_journal_entry_after_shutdown_blocks_reset(self):
        proof, _ = self.stop_fixture()
        stop = self.send.side_effect
        def drift(fd, sig):
            stop(fd, sig)
            proof._journal.record('CONTROLLED_RECOVERY', unresolved=True)
        self.send.side_effect = drift
        with self.assertRaises(RuntimeError):
            self.plan.validate_private(self.bridge, 'd'*64)
        proof.abort.assert_not_called()
