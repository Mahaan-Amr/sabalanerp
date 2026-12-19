"""Simulate whiteouts with ordinary empty files. Never create or open a device."""
import os
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from docker_engine_controller import Blocked
from native_engine_bound import measure_bulk, verify_bulk_bound
from native_engine_cold import SNAPSHOTS, _identity
from native_engine_overlay import discover_writable
import test_native_engine_bulk_seal as fixtures


@unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'Linux root fixture')
class WhiteoutTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixtures.BulkSealTest.setUpClass()

    def setUp(self):
        self.f = f = fixtures.BulkSealTest()
        self.addCleanup(f.doCleanups)
        f.setUp()
        options = f.f.options
        root = options['root']
        snapshot = root / SNAPSHOTS / '44'
        self.file = snapshot / 'fs/bin/gone'
        self.work = snapshot / 'work/work/#af'
        self.file.parent.mkdir(parents=True)
        self.work.parent.mkdir(parents=True)
        self.file.touch()
        os.link(self.file, self.work)
        options['bulk'][snapshot.relative_to(root).as_posix()] = ['snapshot', _identity(snapshot.stat())]
        options['inventory'] = discover_writable(root=root, guard=options['guard'],
                                                 container_ids=options['inventory']['ids'])
        self.live = dict(options, public_pem=f.public, pin=f.pin)
        self.offline = self.live.copy()
        del self.live['bulk']
        self.nodes = {self.file: {}, self.work: {}}
        original = Path.lstat
        opener = os.open

        def metadata(path):
            result = original(path)
            if path not in self.nodes:
                return result
            fields = {k: getattr(result, k) for k in dir(result) if k.startswith('st_')}
            return SimpleNamespace(**(fields | dict(st_mode=0o20000) | self.nodes[path]))

        def checked(path, *args, **kwargs):
            self.assertNotIn(path, self.nodes)
            return opener(path, *args, **kwargs)

        self.enterContext(patch.object(Path, 'lstat', metadata))
        self.enterContext(patch('os.open', checked))

    def test_metadata_only_bound_and_authenticated_readback(self):
        expected = measure_bulk(**self.live)
        verify_bulk_bound(expected, **self.offline)
        data, receipt = self.f.seal()
        self.assertLessEqual(len(data), expected['size'])
        self.assertEqual(self.f.verify(data, receipt), receipt)
        self.assertIs(receipt['complete_recovery'], False)

    def test_self_consistent_stream_cannot_authorize_arbitrary_special_nodes(self):
        import hashlib
        from io import BytesIO
        import json
        from native_engine_bulk_pack import verify_bulk
        from native_engine_overlay import _sha

        def verify(*markers):
            header = ['native-engine-bulk-v1', 'test', '0'*64]
            inline = ['file', [1, 2, 0, 0, 0o100600, 0, 1, 0, 1, 1],
                      {}, hashlib.sha256(b'').hexdigest(), 'inline']
            rows = [inline, *markers]
            data = b''.join(json.dumps(row).encode() + b'\n' for row in [header, *rows])
            records = hashlib.sha256(''.join(_sha(row[:4]) for row in rows).encode()).hexdigest()
            receipt = dict(operation='test', bulk_digest=_sha([header[2], records]),
                           sha256=hashlib.sha256(data).hexdigest(), references={}, complete_recovery=False)
            verify_bulk(BytesIO(data), receipt, guard=lambda: None)

        name = SNAPSHOTS + '/44/fs/gone'
        pin = [1, 3, 0, 0, 0o20000, 0, 1, 0, 1, 1]
        verify([name, pin, {}, None, None])
        with self.assertRaises(Blocked):
            verify([name, pin, {}, None, None], [name, [1, 4, *pin[2:]], {}, None, None])
        for path in ('other', '44/fs/../out', '44/work/work/#gg', '44/work/#a', '0/fs/a'):
            with self.subTest(path=path), self.assertRaises(Blocked):
                verify([SNAPSHOTS + '/' + path, pin, {}, None, None])
        for index, value in [(4, 0o60000), (4, 0o10000), (6, 2), (7, 1), (7, False)]:
            changed = pin.copy()
            changed[index] = value
            with self.subTest(index=index, value=value), self.assertRaises(Blocked):
                verify([name, changed, {}, None, None])
        for attrs, content in [({'user.foo': ''}, None), ({}, 'payload')]:
            with self.assertRaises(Blocked):
                verify([name, pin, attrs, content, None])

    def test_bad_metadata_or_incomplete_links_block_both_scans(self):
        for field, value in [('st_uid', 1), ('st_gid', 1), ('st_mode', 0o20600),
                             ('st_rdev', 1), ('st_size', 1), ('st_nlink', 0),
                             ('st_nlink', 3), ('st_nlink', 4), ('st_mtime_ns', 1)]:
            self.nodes[self.file] = {field: value}
            for options in (self.live, self.offline):
                with self.subTest(field=field, value=value), self.assertRaises(Blocked):
                    measure_bulk(**options)
        self.nodes[self.file] = {}
        os.setxattr(self.file, 'user.test', b'x')
        for options in (self.live, self.offline):
            with self.assertRaises(Blocked):
                measure_bulk(**options)

    def test_changed_marker_timestamps_invalidate_previous_bound(self):
        expected = measure_bulk(**self.live)
        for changes in self.nodes.values():
            changes['st_mtime_ns'] = 1
        for options in (self.live, self.offline):
            with self.assertRaises(Blocked):
                verify_bulk_bound(expected, **options)
