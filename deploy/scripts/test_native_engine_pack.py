import gzip
import hashlib
from pathlib import Path
import tempfile
import unittest

from docker_engine_controller import Blocked
from native_engine_pack import pack_cold


class PackTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.directory = Path(scratch.name).resolve()
        self.data = b'private metadata' * 150000

    def archive(self, name):
        path = self.directory / name
        path.write_bytes(self.data)
        path.chmod(0o600)
        s = path.stat()
        return dict(sha256=hashlib.sha256(self.data).hexdigest(), complete_recovery=False,
                    archive=[s.st_dev, s.st_ino, s.st_uid, s.st_gid, s.st_mode, len(self.data),
                             1, getattr(s, 'st_rdev', None), s.st_mtime_ns,
                             s.st_ctime_ns if hasattr(s, 'st_blocks') else 0])

    def test_receipt_pins_original_and_read_back_gzip_for_both_archives(self):
        for name in ('cold.tar', 'writable.tar'):
            original = self.archive(name)
            receipt = pack_cold(self.directory, original, name=name, guard=lambda: None)
            packed = (self.directory / (name + '.gz')).read_bytes()
            self.assertEqual(self.data, gzip.decompress(packed))
            self.assertEqual(receipt['original'], original)
            self.assertEqual(receipt['archive'][5], len(packed))
            self.assertEqual(receipt['sha256'], hashlib.sha256(packed).hexdigest())
            self.assertFalse(receipt['complete_recovery'])

    def test_only_exact_verified_inputs_may_be_packed(self):
        for name, change in [('cold.tar', 'digest'), ('writable.tar', 'identity'),
                             ('other.tar', 'name'), ('cold.tar', 'size'),
                             ('cold.tar', 'complete')]:
            evidence = self.archive(name)
            if change == 'digest':
                evidence['sha256'] = '0' * 64
            if change == 'identity':
                evidence['archive'][1] += 1
            if change == 'size':
                evidence['archive'][5] -= 1
            if change == 'complete':
                evidence['complete_recovery'] = True
            with self.subTest(change=change), self.assertRaises(Blocked):
                pack_cold(self.directory, evidence, name=name, guard=lambda: None)
            (self.directory / (name + '.gz')).unlink(missing_ok=True)

    def test_existing_scratch_survives_and_revoked_guard_blocks_receipt(self):
        evidence = self.archive('cold.tar')
        output = self.directory / 'cold.tar.gz'
        output.write_bytes(b'preserve')
        with self.assertRaises(Blocked):
            pack_cold(self.directory, evidence, name='cold.tar', guard=lambda: None)
        self.assertEqual(output.read_bytes(), b'preserve')
        output.unlink()

        def guard():
            if output.exists():
                raise Blocked('lost lease')

        with self.assertRaisesRegex(Blocked, 'lost lease'):
            pack_cold(self.directory, evidence, name='cold.tar', guard=guard)

    def test_source_replacement_during_compression_invalidates_receipt(self):
        evidence = self.archive('cold.tar')
        source = self.directory / 'cold.tar'

        def guard():
            if (self.directory / 'cold.tar.gz').exists() and source.stat().st_size == len(self.data):
                with source.open('ab') as stream:
                    stream.write(b'x')

        with self.assertRaises(Blocked):
            pack_cold(self.directory, evidence, name='cold.tar', guard=guard)
