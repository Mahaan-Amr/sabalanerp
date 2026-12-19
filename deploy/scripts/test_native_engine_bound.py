"""Synthetic Linux sources and in-memory ciphertext only."""
import hashlib
from io import BytesIO
import os
import unittest

from docker_engine_controller import Blocked
import test_native_engine_bulk_seal as fixtures
from native_engine_bound import measure_bulk


@unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'Linux root fixture')
class BoundTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixtures.BulkSealTest.setUpClass()

    def setUp(self):
        self.f = f = fixtures.BulkSealTest()
        self.addCleanup(f.doCleanups)
        f.setUp()
        self.options = dict(public_pem=f.public, pin=f.pin, **f.f.options)
        del self.options['bulk']

    def test_limit_covers_ciphertext_and_charges_mutable_without_compression(self):
        bound = measure_bulk(**self.options)
        self.assertGreater(bound['size'], self.f.f.file.stat().st_size)
        data, receipt = self.f.seal()
        self.assertLessEqual(len(data), bound['size'])
        self.assertEqual(self.f.verify(data, receipt), receipt)
        self.assertIs(bound['complete_recovery'], False)

    def test_bulk_header_ends_at_its_own_frame(self):
        data, receipt = self.f.seal()
        start = len(b'SABALAN-BULK-1\0') + 256
        length = int.from_bytes(data[start:start+4], 'big')
        self.assertLess(length, 256)
        self.assertEqual(self.f.verify(data, receipt), receipt)

    def test_committed_content_credit_is_bound_to_the_source(self):
        from native_engine_cold import SNAPSHOTS
        from native_engine_overlay import discover_writable
        root = self.options['root']
        file = root / SNAPSHOTS / '44/fs/layer'
        file.parent.mkdir(parents=True)
        file.write_bytes(b'a' * 3100000)
        self.options.update(inventory=discover_writable(root=root, guard=lambda: None,
                            container_ids=self.options['inventory']['ids']))
        bound = measure_bulk(**self.options)
        self.assertLess(bound['size'], self.f.f.file.stat().st_size + 100000)
        from native_engine_bound import verify_bulk_bound
        self.assertEqual(verify_bulk_bound(bound, **self.options), bound)
        file.write_bytes(b'b' * 3100000)
        with self.assertRaises(Blocked):
            verify_bulk_bound(bound, **self.options)

    def test_only_a_verified_pair_gets_credit(self):
        from native_engine_cold import VOLUMES
        refs = {}
        root = self.options['root']
        directory = root / VOLUMES / 'sabalanerp_backend_recovery/_data/packages'
        directory.mkdir(parents=True)
        for i in range(2):
            path = directory / f'p{i}.sabrec'
            data = bytes([i]) * 1000000
            path.write_bytes(data)
            name = path.relative_to(root).as_posix()
            refs[name] = hashlib.sha256(data).hexdigest(), len(data), lambda d=data: BytesIO(d)
        raw = measure_bulk(**self.options)
        reduced = measure_bulk(references=refs, **self.options)
        self.assertEqual(raw['immutable'], reduced['immutable'])
        self.assertNotEqual(raw['references'], reduced['references'])
        self.assertGreaterEqual(raw['size'] - reduced['size'], 2000000)
        with self.assertRaises(Blocked):
            measure_bulk(references={name: refs[name]}, **self.options)
        path.write_bytes(b'x' * len(data))
        with self.assertRaises(Blocked):
            measure_bulk(references=refs, **self.options)
        path.write_bytes(data)
        refs[name] = *refs[name][:2], lambda: BytesIO(b'x' * len(data))
        with self.assertRaises(Blocked):
            measure_bulk(references=refs, **self.options)

    def test_offline_proof_uses_cold_inventory_and_checks_mutable_growth(self):
        from native_engine_bound import verify_bulk_bound
        expected = measure_bulk(**self.options)
        options = dict(self.options, bulk=self.f.f.options['bulk'])
        self.assertEqual(verify_bulk_bound(expected, **options), expected)
        with self.assertRaises(Blocked):
            verify_bulk_bound(dict(expected, size=1), **options)
        with self.assertRaises(Blocked):
            verify_bulk_bound(expected, **dict(options, bulk={}))
        self.f.f.file.write_bytes(os.urandom(4000000))
        with self.assertRaises(Blocked):
            verify_bulk_bound(expected, **options)

    def test_preprobe_refuses_unbounded_sources_and_lost_ownership(self):
        with self.assertRaises(Blocked):
            measure_bulk(**dict(self.options, guard=lambda: False))
        with self.assertRaises(Blocked):
            measure_bulk(**dict(self.options, pin='0'*64))
        with self.f.f.file.open('wb') as sparse:
            sparse.truncate(128 * 1024**3)
        with self.assertRaises(Blocked):
            measure_bulk(**self.options)

    def test_completed_file_cannot_change_while_reading_later_files(self):
        from native_engine_cold import SNAPSHOTS
        from native_engine_overlay import discover_writable
        root = self.options['root']
        file = root / SNAPSHOTS / '44/fs/layer'
        file.parent.mkdir(parents=True)
        file.write_bytes(b'a' * 3100000)
        self.options.update(inventory=discover_writable(root=root, guard=lambda: None,
                            container_ids=self.options['inventory']['ids']))

        def guard():
            for fd in os.listdir('/proc/self/fd'):
                if os.path.realpath('/proc/self/fd/' + fd) == str(file):
                    self.f.f.blob.write_bytes(b'x')

        with self.assertRaises(Blocked):
            measure_bulk(**dict(self.options, guard=guard))

    def test_incompressible_blob_with_short_tail_and_metadata_fits_offline(self):
        from native_engine_cold import _identity
        from native_engine_bound import verify_bulk_bound
        old = self.f.f.blob
        data = os.urandom(2 * 1024**2 + 1)
        path = old.rename(old.with_name(hashlib.sha256(data).hexdigest()))
        path.write_bytes(data)
        os.setxattr(path, 'user.test', os.urandom(256))
        root = self.options['root']
        bulk = self.f.f.options['bulk']
        del bulk[old.relative_to(root).as_posix()]
        bulk[path.relative_to(root).as_posix()] = ['blob', _identity(path.lstat())]
        self.f.f.file.write_bytes(os.urandom(1024**2 + 1))
        expected = measure_bulk(**self.options)
        self.assertEqual(verify_bulk_bound(expected, bulk=bulk, **self.options), expected)
        sealed, receipt = self.f.seal()
        self.assertLessEqual(len(sealed), expected['size'])
        self.assertEqual(self.f.verify(sealed, receipt), receipt)

    def test_inventory_must_stay_bound_while_probing(self):
        from native_engine_cold import SNAPSHOTS
        from native_engine_overlay import discover_writable
        root = self.options['root']
        prior = self.options['inventory']
        (root / SNAPSHOTS / '44/fs').mkdir(parents=True)
        changed = discover_writable(root=root, guard=lambda: None, container_ids=prior['ids'])

        def guard():
            prior.update(changed)
        with self.assertRaises(Blocked):
            measure_bulk(**dict(self.options, guard=guard))

    def test_only_immutable_duplicate_payloads_are_discounted(self):
        from native_engine_bound import verify_bulk_bound
        from native_engine_cold import SNAPSHOTS, _identity
        from native_engine_overlay import discover_writable
        root = self.options['root']
        snapshot = root / SNAPSHOTS / '44'
        layer = snapshot / 'fs'
        layer.mkdir(parents=True)
        payload = os.urandom(2 * 1024**2 + 1)
        original = layer / 'a'
        original.write_bytes(payload)
        sibling = layer / 'b'
        sibling.write_bytes(payload)
        os.setxattr(sibling, 'user.test', os.urandom(256))
        os.link(original, layer / 'c')
        self.f.f.file.write_bytes(payload)
        inventory = discover_writable(root=root, guard=lambda: None,
                                      container_ids=self.options['inventory']['ids'])
        self.options.update(inventory=inventory)
        bulk = self.f.f.options['bulk']
        bulk[snapshot.relative_to(root).as_posix()] = ['snapshot', _identity(snapshot.stat())]
        expected = measure_bulk(**self.options)
        self.assertGreater(expected['size'], 2 * len(payload))
        self.assertLess(expected['size'], 2 * len(payload) + 100000)
        self.assertEqual(verify_bulk_bound(expected, bulk=bulk, **self.options), expected)
        # Even if the mutable copy becomes unique, all its frames must fit.
        self.f.f.file.write_bytes(os.urandom(len(payload)))
        self.assertEqual(verify_bulk_bound(expected, bulk=bulk, **self.options), expected)
        sealed, receipt = self.f.seal(inventory=inventory)
        self.assertLessEqual(len(sealed), expected['size'])
        self.assertEqual(self.f.verify(sealed, receipt), receipt)
        sibling.write_bytes(os.urandom(len(payload)))
        with self.assertRaises(Blocked):
            verify_bulk_bound(expected, **self.options)
