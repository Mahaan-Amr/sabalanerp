import json
import signal
import time
from contextlib import contextmanager, nullcontext
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import native_bootstrap
import test_native_owner_bridge as fixtures


class BootstrapTest(unittest.TestCase):
    def setUp(self):
        if not hasattr(signal, 'setitimer'):
            self.timer = self.enterContext(patch('native_bootstrap.signal'))
            self.timer.getitimer.return_value = (0, 0)
            self.timer.pthread_sigmask.return_value = set()
            self.timer.getsignal.return_value = self.timer.SIG_DFL

        fixture = fixtures.OwnerTest()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        self.bridge = fixture.capture()
        fixture.drain()
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch('native_host_install.STATE', self.root))
        self.enterContext(patch('native_advisory.InheritedHost.path', self.root / 'deployment.lock'))
        self.enterContext(patch('native_host_install._trusted', side_effect=lambda p: SimpleNamespace(
            st_mode=0o600, st_size=p.stat().st_size, st_ino=p.stat().st_ino, st_dev=p.stat().st_dev)))
        self.enterContext(patch('native_source_fence.runtime_lock', return_value=nullcontext(9)))
        self.enterContext(patch('native_source_fence.observe', return_value='f'*64))
        self.enterContext(patch('native_source.DockerSource._inventory', return_value='a'*64))
        self.readback = self.enterContext(patch('native_checkpoint.Checkpoint.remote_checkpoint'))
        self.enterContext(patch('native_host_packages.review_host', return_value=dict(verified=True)))
        self.install = self.enterContext(patch('native_host_install.install_host_packages'))
        self.operator = Mock()
        self.operator.evidence.return_value = 'c'*64

    def attempt(self):
        native_bootstrap.validate_private(self.bridge, 'd'*64, self.operator,
            directory=self.root, image=self.root / 'runtime', backup_host='backup', maximum_bytes=8192)

    def phases(self):
        return [json.loads(line)['phase'] for line in (self.root / 'engine.active').read_bytes().splitlines()]

    def test_missing_remote_copy_blocks_packages_and_preserves_stop_marker(self):
        self.readback.side_effect = TimeoutError
        with self.assertRaises(TimeoutError):
            self.attempt()
        self.install.assert_not_called()
        self.assertEqual(self.phases()[-1], 'CONTROLLED_RECOVERY')
        self.assertNotIn('HOST_INSTALL_INTENT', self.phases())


    def private_copy(self):
        def evidence(bridge, supervisor, gate):
            self.assertIs(bridge, self.bridge)
            self.readback.return_value = supervisor.renew._checkpoint_digest.hex()
            return 'c'*64
        self.operator.evidence.side_effect = evidence
        self.enterContext(patch('native_provision.provision'))
        self.enterContext(patch('native_cert_mounts.provision'))
        self.enterContext(patch('native_ingress_install.install'))
        proof = self.enterContext(patch('native_source_close.close')).return_value
        verify = Mock()
        overlap = self.enterContext(patch('native_handoff.overlap', return_value=nullcontext(verify)))
        self.operator.validate.return_value = True
        self.operator.aborted_before_cutover.return_value = True
        return proof, verify, overlap

    def test_only_a_validated_private_copy_can_reach_explicit_abort(self):
        proof, verify, overlap = self.private_copy()
        self.attempt()
        self.assertEqual(self.readback.call_count, 2)
        self.assertIs(overlap.call_args.kwargs['closure'], proof)
        self.assertGreaterEqual(verify.call_count, 1)
        proof.abort.assert_called_once()
        self.assertTrue(callable(proof.abort.call_args.kwargs["check_time"]))
        self.assertEqual(self.phases()[-1], 'CHECKPOINT_REVERIFIED')

    def test_operator_cannot_replace_the_live_fence(self):
        def replace(bridge, supervisor, gate):
            supervisor.fence = None
            return 'c'*64
        self.operator.evidence.side_effect = replace
        with self.assertRaises(RuntimeError):
            self.attempt()
        self.assertEqual(self.operator.evidence.call_count, 1)
        self.readback.assert_not_called()
        self.install.assert_not_called()

    def test_unconfirmed_abort_never_resets(self):
        proof, _, _ = self.private_copy()
        self.operator.aborted_before_cutover.return_value = 1
        with self.assertRaises(RuntimeError):
            self.attempt()
        proof.abort.assert_not_called()
        self.assertEqual(self.phases()[-1], 'CONTROLLED_RECOVERY')

    def test_overdue_validation_cannot_authorize_reset(self):
        proof, _, _ = self.private_copy()
        with patch('native_bootstrap.monotonic', side_effect=[100, 160]):
            with self.assertRaises(RuntimeError):
                self.attempt()
        proof.abort.assert_not_called()
        self.operator.aborted_before_cutover.assert_not_called()

    def test_blocked_operator_is_interrupted_and_cannot_swallow_expiry(self):
        proof, _, _ = self.private_copy()
        interrupted = []

        def stall(*_):
            try:
                if hasattr(signal, 'setitimer'):
                    time.sleep(1)
                else:
                    self.timer.signal.call_args.args[1](None, None)
            except RuntimeError:
                interrupted.append(True)
            return True

        self.operator.validate.side_effect = stall
        with patch('native_bootstrap.VALIDATION_SECONDS', 0.1), patch('native_bootstrap.monotonic', return_value=100):
            with self.assertRaises(RuntimeError):
                self.attempt()
        self.assertTrue(interrupted)
        if hasattr(signal, 'setitimer'):
            self.assertEqual(signal.getitimer(signal.ITIMER_REAL), (0, 0))
            self.assertEqual(signal.getsignal(signal.SIGALRM), signal.SIG_DFL)
        proof.abort.assert_not_called()
        self.assertEqual(self.phases()[-1], 'CONTROLLED_RECOVERY')

    def test_late_overlap_exit_blocks_abort_confirmation(self):
        proof, verify, overlap = self.private_copy()
        with patch('native_bootstrap.monotonic', return_value=100) as clock:
            @contextmanager
            def delayed_exit():
                yield verify
                clock.return_value = 160

            overlap.return_value = delayed_exit()
            with self.assertRaises(RuntimeError):
                self.attempt()
        self.operator.aborted_before_cutover.assert_not_called()
        proof.abort.assert_not_called()
        self.assertEqual(self.phases()[-1], 'CONTROLLED_RECOVERY')

    def test_late_abort_confirmation_blocks_reset(self):
        proof, _, _ = self.private_copy()
        with patch('native_bootstrap.monotonic', return_value=100) as clock:
            def delayed_abort(*_):
                clock.return_value = 160
                return True

            self.operator.aborted_before_cutover.side_effect = delayed_abort
            with self.assertRaises(RuntimeError):
                self.attempt()
        proof.abort.assert_not_called()
        self.assertEqual(self.phases()[-1], 'CONTROLLED_RECOVERY')

    def test_competing_timer_blocks_bootstrap_without_replacing_it(self):
        with patch('native_bootstrap.signal') as busy:
            busy.getitimer.return_value = (10, 0)
            with self.assertRaises(RuntimeError):
                self.attempt()
            busy.signal.assert_not_called()
            busy.setitimer.assert_not_called()
        self.operator.evidence.assert_not_called()

    def test_journal_drift_during_storage_blocks_chain_review(self):
        def drift(bridge, supervisor, gate):
            with (self.root / 'engine.active').open('ab') as stream:
                stream.write(b'{}\n')
            return 'c'*64
        self.operator.evidence.side_effect = drift
        with self.assertRaises(RuntimeError):
            self.attempt()
        self.assertEqual(self.operator.evidence.call_count, 1)
        self.install.assert_not_called()
