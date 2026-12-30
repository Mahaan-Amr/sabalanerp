import json
import unittest
from unittest.mock import Mock

from erp_sms_biometric_channel import _challenge, _exchange, _preflight


class BiometricReview(unittest.TestCase):
    def setUp(self):
        self.selector = ('a'*64, 'installation-preflight', 'installation-gate')
        self.frames = [dict(format='sabalan-biometric-observe/v1', operationId='a'*64,
                            command=self.selector[1], kind=self.selector[2], nonce=x*64) for x in 'bc']

    def test_exact_nonce_and_cut(self):
        for key in self.frames[0]:
            frame = dict(self.frames[0], **{key:'other'})
            with self.assertRaises(ValueError):
                _challenge(json.dumps(frame, separators=(',', ':')).encode()+b'\n', self.selector)
        sent = []
        sample = dict(source=dict(generation=0),deployment=None,readback=None)
        _exchange(iter(self.frames).__next__, lambda: sample, sent.append)
        self.assertEqual([frame['nonce'] for frame in sent], ['b'*64,'c'*64])
        self.assertTrue(all(frame['source'] == sample['source'] for frame in sent))
        with self.assertRaises(ValueError):
            _exchange(lambda:self.frames[0],lambda:sample, Mock())

    def test_cannot_reuse_first_observation_after_change(self):
        samples = [dict(source=dict(generation=n), deployment=None, readback=None) for n in (0,1)]
        with self.assertRaises(ValueError):
            _exchange(iter(self.frames).__next__,iter(samples).__next__,Mock())

    def test_no_preflight_with_existing_enrollment_or_active_session(self):
        absent = Mock(return_value=False)
        source = _preflight('1'*64, '2'*64, absent)
        self.assertEqual(source['source']['registry'],'absent')
        self.assertIsNone(source['deployment'])
        for call in absent.call_args_list:
            with self.assertRaises(ValueError):
                _preflight('1'*64, '2'*64,lambda path:path == call.args[0])
