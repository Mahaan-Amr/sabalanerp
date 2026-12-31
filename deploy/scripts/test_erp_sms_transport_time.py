"""The original rollback clock also bounds the stopped-journal observer."""
from unittest import TestCase
from unittest.mock import patch
from subprocess import CompletedProcess
from erp_sms_drain_readback import _stopped_transport


class TransportWindow(TestCase):
    def observe(self, phase, deadline=None, *, now=100, finish=100):
        session = dict(phase=phase, deploymentId='deploy-scope', targetCommit='1'*40)
        pin = dict(fleet={'nginx':dict(container='2'*64)},release=dict(erpEdge=dict(head='3'*64)))
        result = CompletedProcess([],0,b'a'*64,b'')
        with patch('erp_sms_drain_readback.time.monotonic', side_effect=[now, now, finish]), \
                patch('erp_sms_drain_readback.subprocess.run', return_value=result) as run:
            self.assertEqual(_stopped_transport(session,pin,deadline=deadline),result.stdout)
            return run.call_args.kwargs['timeout']

    def test_drain_and_rollback_limits(self):
        self.assertEqual(self.observe('TRAFFIC_BLOCKED'),120)
        self.assertEqual(self.observe('ROLLBACK_STARTED',400),120)
        self.assertEqual(self.observe('ROLLBACK_STARTED',112),12)

    def test_expired_or_unbound_observation_fails(self):
        for end in (None,95,100,1001):
            with self.subTest(end=end), self.assertRaises((ValueError,RuntimeError)):
                self.observe('ROLLBACK_STARTED',end)
        with self.assertRaises((ValueError,RuntimeError)):
            self.observe('ROLLBACK_STARTED',105,finish=105)
