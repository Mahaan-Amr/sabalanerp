import json
from contextlib import nullcontext
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import native_bootstrap
import test_native_owner_bridge as fixtures


class BootstrapTest(unittest.TestCase):
    def setUp(self):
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
        proof.abort.assert_called_once_with()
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
