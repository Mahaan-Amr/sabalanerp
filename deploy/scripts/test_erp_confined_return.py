import runpy
import tempfile
import unittest
from pathlib import Path

ops = runpy.run_path(str(Path(__file__).with_name('erp_first_confined.py')))


class ConfinedReturn(unittest.TestCase):
    def test_return_requires_same_committed_receipt_and_file(self):
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work)
            head, digest = 'a' * 64, 'b' * 64
            proof = ops['commit_private'](folder, head, digest)
            self.assertEqual(ops['verify_private'](folder, head, digest), proof)
            for changed in [('c' * 64, digest), (head, 'c' * 64)]:
                with self.assertRaises(RuntimeError):
                    ops['verify_private'](folder, *changed)
            with self.assertRaises(FileExistsError):
                ops['commit_private'](folder, head, digest)
            self.assertEqual(ops['verify_private'](folder, head, digest), proof)

    def test_no_response_cannot_cover_command_failure_or_output(self):
        self.assertTrue(ops['lost_response'](-9, b'', b''))
        for code, out, err in [(0, b'', b''), (1, b'', b''), (-9, b'ack', b''), (-9, b'', b'bad')]:
            self.assertFalse(ops['lost_response'](code, out, err))


if __name__ == '__main__':
    unittest.main()
