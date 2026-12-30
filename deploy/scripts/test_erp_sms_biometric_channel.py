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

class InitializationReview(unittest.TestCase):
    def setUp(self):
        self.steps = [(format(i, '064x'), 'installation-' + name, 'installation-gate', (i, 1))
                      for i, name in enumerate(('preflight','inventory','drain-check','drain','drained','prepare','stage'), 1)]
        self.steps.append(('7'.zfill(64), 'installation-stage', 'installation-staged', (7, 1)))
        self.steps.extend((op*64, 'installation-initialize', kind, (8, 1)) for op, kind in
                          [('a','installation-gate'),('b','installation'),('b','initial'),('a','installation-completion')])
        self.steps.append(('c'*64, 'enrolled-rollback-carriers', 'enrolled-return', (9, 1)))

    def test_primary_requires_both_reviews_in_one_original_initialization(self):
        from erp_sms_biometric_channel import _review_sequence
        accept = _review_sequence()
        for step in self.steps:
            accept(*step)
        with self.assertRaises(ValueError):
            accept(*self.steps[-1])

    def test_skipped_duplicate_rebound_or_foreign_review_rejected(self):
        from erp_sms_biometric_channel import _review_sequence
        for index in range(8, 12):
            operation, command, kind, child = self.steps[index]
            invalid = [self.steps[index+1], self.steps[index-1], (operation,'installation-stage',kind,child)]
            if index != 8:
                invalid.append((operation, command, kind, (8, 2)))
            invalid.append(('a'*64 if index == 9 else '7'.zfill(64), command, kind, child))
            for bad in invalid:
                with self.subTest(index=index,kind=bad[2]):
                    accept = _review_sequence()
                    for step in self.steps[:index]:
                        accept(*step)
                    self.assertRaises(ValueError, accept, *bad)
                    self.assertRaises(ValueError, accept, *self.steps[index])

    def test_workstation_and_backup_allow_only_matching_commands(self):
        import sys
        from pathlib import Path
        from erp_biometric_backup_pipe import _review_kind
        sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
        try:
            from erp_sms_workstation_owner import _review_selector
        finally:
            sys.path.pop(0)
        pairs = {(command,kind) for _,command,kind,_ in self.steps}
        for command in {c for c,_ in pairs} | {'initialize','installation-unknown'}:
            for kind in {k for _,k in pairs} | {'evidence'}:
                selector = ('a'*64, command, kind)
                line = ('REVIEW ' + ' '.join(selector) + '\n').encode()
                if (command,kind) in pairs:
                    self.assertTrue(_review_kind(command,kind))
                    self.assertEqual(_review_selector(line), selector)
                else:
                    self.assertFalse(_review_kind(command,kind))
                    self.assertRaises(RuntimeError, _review_selector, line)
