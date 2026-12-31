"""Only a fenced API may have a cold Prisma pool during protected maintenance."""
import unittest
from unittest.mock import patch
import erp_sms_lease as lease


class ClosedPair(unittest.TestCase):
    actors = (('sabalan-rt-' + '1'*48, 'a'*64), ('sabalan-rt-' + '2'*48, 'b'*64))
    operation = 'deploy-20261231T131755Z-6c1d790ef3e7dca8-release'

    def test_open_requires_both_clients(self):
        with patch.object(lease, '_maintenance_stamp', return_value=None):
            clients, visible, verify = lease._observed_clients(None, self.operation, self.actors)
            self.assertEqual((clients, visible), lease._runtime_clients(self.actors))
            verify()

    def test_closed_requires_worker_and_fenced_api(self):
        stamp = ((1, 2, 3, 4, 5), b'A'*32)
        with patch.object(lease, '_maintenance_stamp', return_value=stamp) as marker, \
                patch.object(lease, '_confirm_closed_api') as probe:
            clients, visible, verify = lease._observed_clients(None, self.operation, self.actors)
            self.assertIn(self.actors[0][0], visible)
            self.assertIn(self.actors[1][0], clients)
            self.assertIn('xact_start IS NULL', clients)
            self.assertIn("state='idle'", clients)
            probe.assert_called_once_with(self.actors, stamp[1].hex())
            verify()
            marker.return_value = None
            with self.assertRaises(ValueError):
                verify()

    def test_wrong_operation_and_unproven_reader_fail_closed(self):
        with patch.object(lease, '_maintenance_stamp', return_value=((1,), b'A'*32)), \
                patch.object(lease, '_confirm_closed_api', side_effect=RuntimeError):
            with self.assertRaises(RuntimeError):
                lease._observed_clients(None, self.operation, self.actors)
        with patch('pathlib.Path.lstat'), patch.object(lease, '_private', return_value=({'deploymentId':'another'}, None)):
            with self.assertRaises(ValueError):
                lease._maintenance_stamp(None, self.operation)

    def test_absent_marker_cannot_become_closed_inside_query(self):
        with patch.object(lease, '_maintenance_stamp', side_effect=[None, ((1,), b'A'*32)]):
            _, _, verify = lease._observed_clients(None, self.operation, self.actors)
            with self.assertRaises(ValueError):
                verify()
