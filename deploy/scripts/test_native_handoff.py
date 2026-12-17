import subprocess
import unittest
from unittest.mock import Mock, patch

import test_native_advisory as advisory
from docker_engine_controller import Supervisor
from native_handoff import overlap


class HandoffTest(unittest.TestCase):
    server = advisory.AdvisoryTest.server
    row = advisory.AdvisoryTest.row

    def setUp(self):
        advisory.AdvisoryTest.setUp(self)
        self.server([self.row] * 200)
        self.run = self.enterContext(patch('subprocess.run', return_value=
            subprocess.CompletedProcess([], 0, b'1\n')))
        self.quiet = True

        def respond(*args, **kwargs):
            if b"pg_prepared_xacts" in kwargs["input"]:
                return subprocess.CompletedProcess([], 0, b't\n' if self.quiet else b'f\n')
            return self.run.return_value
        self.run.side_effect = respond
        self.original = ((1, 2), (23, '1700000000.000001', 'postgres',
                                  self.pin['systemIdentifier']), 'deploy-test')
        self.renew = Mock(return_value=self.original)
        self.source = self.enterContext(Supervisor(self.renew))
        self.site = Mock()
        self.site.source_quiet.return_value = True
        self.site.fenced.return_value = 'a'*64
        self.site.source_inventory.return_value = 'b'*64
        self.site.remote_checkpoint.return_value = 'd'*64
        self.site.capture.return_value = 'e'*64
        self.site.verify_backup.return_value = 'e'*64
        self.site.start_private.return_value = 'e'*64
        self.site.destination_inventory.return_value = 'b'*64

    def overlap(self):
        return overlap(self.host, self.source, self.site, self.pin.copy(),
                       'deploy-test', 'f'*64, 'release', 'c'*40)

    def test_both_owners_remain_live_during_private_validation(self):
        with self.overlap() as check:
            before = self.renew.call_count, self.run.call_count
            check()
            self.assertGreater(self.renew.call_count, before[0])
            self.assertGreater(self.run.call_count, before[1])
            self.client.wait.assert_not_called()
        self.source.check()
        self.client.wait.assert_called_once()
        names = [c[0] for c in self.site.mock_calls]
        self.assertLess(names.index('remote_checkpoint'), names.index('capture'))
        self.assertLess(names.index('verify_backup'), names.index('start_private'))

    def test_writer_or_writable_default_prevents_copy(self):
        self.site.source_quiet.return_value = False
        with self.assertRaises(RuntimeError), self.overlap():
            pass
        self.site.capture.assert_not_called()

    def test_destination_writer_latches_failure_even_if_caller_catches_it(self):
        with self.assertRaises(RuntimeError), self.overlap() as check:
            self.quiet = False
            with self.assertRaises(RuntimeError):
                check()
            self.quiet = True

    def test_inventory_drift_cannot_be_cleared_by_retry(self):
        with self.assertRaises(RuntimeError), self.overlap() as check:
            self.site.destination_inventory.return_value = '0'*64
            with self.assertRaises(RuntimeError):
                check()
            self.site.destination_inventory.return_value = 'b'*64

    def test_bad_manifest_blocks_start(self):
        self.site.verify_backup.return_value = '0'*64
        with self.assertRaises(RuntimeError), self.overlap():
            pass
        self.site.start_private.assert_not_called()

    def test_lost_fence_during_copy_blocks_start(self):
        def capture(*args):
            self.site.fenced.return_value = '1'*64
            return 'e'*64
        self.site.capture.side_effect = capture
        with self.assertRaises(RuntimeError), self.overlap():
            pass
        self.site.start_private.assert_not_called()

    def test_fence_loss_during_destination_probe_prevents_renewal(self):
        respond = self.run.side_effect

        def lose_fence(*args, **kwargs):
            result = respond(*args, **kwargs)
            if b'pg_prepared_xacts' in kwargs['input']:
                self.site.fenced.return_value = '1'*64
            return result

        self.run.side_effect = lose_fence
        with self.assertRaises(RuntimeError), self.overlap():
            pass
        self.assertNotIn('UPDATE public.deployment_operations', repr(self.run.call_args_list))

    def test_writable_destination_refuses_before_first_heartbeat(self):
        self.quiet = False
        with self.assertRaises(RuntimeError), self.overlap():
            pass
        self.assertNotIn('UPDATE public.deployment_operations', repr(self.run.call_args_list))

    def test_original_holder_loss_during_capture_stops_before_verification(self):
        def capture(*args):
            self.renew.return_value = ((1, 2), (24, *self.original[1][1:]), 'deploy-test')
            return 'e'*64
        self.site.capture.side_effect = capture
        self.source = Supervisor(Mock(return_value=self.original))
        self.renew = self.source.renew
        with self.assertRaises(RuntimeError), self.source, self.overlap():
            pass
        self.site.verify_backup.assert_not_called()
        self.assertTrue(self.source.stop.is_set())

    def test_scram_pin_with_implicit_peer_matches_normalized_host_pin(self):
        pin = self.pin.copy()
        del pin['peerRole']
        with overlap(self.host, self.source, self.site, pin,
                     'deploy-test', 'f'*64, 'release', 'c'*40):
            pass
        self.site.source_inventory.assert_called_with(self.original, pin)
