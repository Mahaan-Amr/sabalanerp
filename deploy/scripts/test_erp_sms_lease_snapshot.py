import unittest
from unittest.mock import Mock

from erp_sms_lease import _check_lease_snapshot


class LeaseSnapshot(unittest.TestCase):
    def setUp(self):
        self.facts = dict(checkpoint='1'*64, paper='2'*64, started='2026-12-31T00:00:00.000000Z',
                          receipt=None, digest='1'*64, size=120)
        self.report = dict(self.facts, digest='3'*64, size=240)

    def test_same_statement_for_both_pins(self):
        read = Mock(return_value=(self.report, b''))
        _check_lease_snapshot(read, self.facts, self.report)
        read.assert_called_once_with(0, 0, True)

    def test_pre_gate_checkpoint(self):
        read = Mock(return_value=(self.facts, b''))
        _check_lease_snapshot(read, self.facts, None)
        read.assert_called_once_with(0, 0)

    def test_changed_report_or_checkpoint_rejected(self):
        for key in self.report:
            other = {**self.report, key:'0'*64}
            with self.subTest(key=key), self.assertRaises(ValueError):
                _check_lease_snapshot(Mock(return_value=(other,b'')),self.facts,self.report)
            if key in ('checkpoint','receipt','started','paper'):
                with self.subTest(key=key), self.assertRaises(ValueError):
                    _check_lease_snapshot(Mock(return_value=(other,b'')),self.facts,other)
