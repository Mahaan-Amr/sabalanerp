"""Synthetic offline Linux fixtures only."""
import hashlib
import io
import os
import unittest

from docker_engine_controller import Blocked
import test_native_engine_bulk as fixtures
from native_engine_bulk_pack import pack_bulk, verify_bulk


@unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'Linux root fixture')
class PackTest(unittest.TestCase):
    def setUp(self):
        self.f = fixtures.BulkTest()
        self.addCleanup(self.f.doCleanups)
        self.f.setUp()
        self.out = io.BytesIO()
        self.guard = self.f.options['guard']

    def test_lossless_readback_without_source(self):
        path = self.f.file
        path.chmod(0o640)
        os.setxattr(path, 'user.test', b'\xff')
        os.link(path, path.with_name('sibling'))
        path.with_name('duplicate').write_bytes(path.read_bytes())
        path.with_name('link').symlink_to('/outside')
        receipt = pack_bulk(self.out, **self.f.options)
        self.assertEqual(receipt['bulk_digest'], self.f.digest())
        data = self.out.getvalue()
        self.assertEqual(data.count(b'\nvolume'), 1)
        self.assertIn(b'fixture', data)
        self.assertIn(b'/outside', data)
        self.assertIn(b'"user.test":"ff"', data)
        self.assertNotIn(b'payload', data)
        path.unlink()
        self.assertEqual(verify_bulk(io.BytesIO(data), receipt, guard=self.guard), receipt)

    def test_exact_package_dependencies_are_read_back_twice(self):
        refs = {}
        reads = []
        for i in range(2):
            path = self.f.file.with_name(str(i) + '.sabrec')
            data = b'encrypted' + bytes([i])
            path.write_bytes(data)
            name = path.relative_to(self.f.f.root).as_posix()
            def opener(data=data):
                reads.append(data)
                return io.BytesIO(data)
            refs[name] = (hashlib.sha256(data).hexdigest(), len(data), opener)
        receipt = pack_bulk(self.out, references=refs, **self.f.options)
        archive = self.out.getvalue()
        self.assertNotIn(b'encrypted', archive)
        verify_bulk(io.BytesIO(archive), receipt, guard=self.guard, references=refs)
        self.assertEqual(len(reads), 4)
        with self.assertRaises(Blocked):
            verify_bulk(io.BytesIO(archive), receipt, guard=self.guard)
        refs[name] = (*refs[name][:2], lambda: io.BytesIO(b'wrong'))
        with self.assertRaises(Blocked):
            verify_bulk(io.BytesIO(archive), receipt, guard=self.guard, references=refs)
        with self.assertRaises(Blocked):
            pack_bulk(io.BytesIO(), references=refs, **self.f.options)

    def test_readback_binds_operation_coverage_and_all_bytes(self):
        receipt = pack_bulk(self.out, **self.f.options)
        data = self.out.getvalue()
        for archive, pin in [(data[:-1], receipt), (data+b'x', receipt),
                             (data, dict(receipt, operation='another')),
                             (data, dict(receipt, bulk_digest='a'*64)),
                             (data, dict(receipt, complete_recovery=True))]:
            with self.assertRaises(Blocked):
                verify_bulk(io.BytesIO(archive), pin, guard=self.guard)
        with self.assertRaises(Blocked):
            verify_bulk(io.BytesIO(data), receipt, guard=lambda: False)
        class Short:
            def write(self, data):
                return len(data)-1
        with self.assertRaises(Blocked):
            pack_bulk(Short(), **self.f.options)

    def test_fifo_is_never_opened_and_bad_package_scope_blocks(self):
        os.mkfifo(self.f.file.with_name('fifo'))
        with self.assertRaises(Blocked):
            pack_bulk(self.out, **self.f.options)
        with self.assertRaises(Blocked):
            pack_bulk(io.BytesIO(), **self.f.options, references={'bad': None, 'bad2': None})
