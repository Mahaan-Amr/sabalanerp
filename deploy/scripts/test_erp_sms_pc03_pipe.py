import time
import unittest
from unittest.mock import Mock, patch
from types import SimpleNamespace
import erp_sms_checkpoint_owner as owner


class Comparison(unittest.TestCase):
    def test_private_input_cleared_on_invalid_phase_before_pipe_setup(self):
        frame = bytearray(b'private fixture')
        with self.assertRaises(ValueError):
            owner._configuration_cut(lock=None, session={'phase': 'PREFLIGHT'}, plan_raw=b'',
                                     maintenance='a'*64, mode='legacy', action='pc03-preflight',
                                     release_input=frame, release_deadline=time.monotonic() + 10)
        self.assertEqual(frame, bytes(15))

    def test_pipe_only_and_clear_on_failure(self):
        for result in (0, 1, 'output', 'empty', 'timeout'):
            with self.subTest(result=result):
                frame = bytearray(b'private fixture')
                check = Mock()
                write = Mock(return_value=len(frame))
                close = Mock()

                def launch(argv, **kwargs):
                    self.assertNotIn('private fixture', str((argv, kwargs)))
                    self.assertEqual(kwargs['input'], b'bootstrap')
                    self.assertEqual(kwargs['pass_fds'], (9, 8))
                    self.assertEqual(argv[4:6], ['8', '/usr/bin/node'])
                    if result == 'timeout':
                        raise TimeoutError
                    return SimpleNamespace(returncode=1 if result == 1 else 0,
                        stdout=b'unexpected' if result == 'output' else b'' if result == 'empty' else b'a'*64, stderr=b'')

                with patch.object(owner, 'os', SimpleNamespace(pipe2=lambda flags: (8, 10),
                        write=write, close=close, O_CLOEXEC=1, O_NONBLOCK=2)), patch.object(
                        owner.subprocess, 'run', side_effect=launch):
                    args = (['/usr/bin/node'], b'bootstrap', {}, frame, time.monotonic() + 10, check)
                    if result:
                        self.assertRaisesRegex(RuntimeError, 'COMPARISON_HOLD', owner._pc03_compare, *args)
                    else:
                        self.assertEqual(owner._pc03_compare(*args), 'a'*64)
                        self.assertEqual(check.call_count, 2)
                self.assertEqual(frame, bytes(15))
                self.assertEqual([c.args[0] for c in close.call_args_list], [10, 8])
