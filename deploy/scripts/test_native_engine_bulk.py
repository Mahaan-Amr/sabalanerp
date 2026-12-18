"""Synthetic Linux filesystems only. No live service or restoration."""
import hashlib
import os
import unittest

from docker_engine_controller import Blocked
from native_engine_cold import VOLUMES, capture_cold
from native_engine_bulk import bulk_digest
import test_native_engine_stage as fixtures


@unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'Linux root fixture')
class BulkTest(unittest.TestCase):
    def setUp(self):
        self.f = f = fixtures.StageTest()
        self.addCleanup(f.doCleanups)
        f.setUp()
        blob = f.root / f.blob
        self.blob = blob.rename(blob.with_name(hashlib.sha256(blob.read_bytes()).hexdigest()))
        self.file = f.root / VOLUMES / 'data/_data/sub/file'
        self.file.parent.mkdir(parents=True)
        self.file.write_bytes(b'volume')
        (f.private / 'cold.tar').rename(f.private / 'before.tar')
        f.cold = capture_cold(f.private, root=f.root, guard=f.options['guard'],
                              container_ids=f.options['container_ids'])
        self.options = dict(operation='engine-1', bulk=f.restore()['bulk'], root=f.root,
                            inventory=f.options['inventory'], guard=f.options['guard'])

    def digest(self):
        return bulk_digest(**self.options)

    def test_only_archived_upper_can_change(self):
        before = self.digest()
        self.assertRegex(before, '^[a-f0-9]{64}$')
        (self.f.root / self.f.upper).write_bytes(b'failed target')
        self.assertEqual(self.digest(), before)
        self.file.write_bytes(b'change')
        self.assertNotEqual(self.digest(), before)

    def test_bad_content_address_cannot_establish_baseline(self):
        wrong = self.blob.rename(self.blob.with_name('b'*64))
        bulk = self.options['bulk']
        from native_engine_cold import _identity
        del bulk[self.blob.relative_to(self.f.root).as_posix()]
        bulk[wrong.relative_to(self.f.root).as_posix()] = ['blob', _identity(wrong.stat())]
        with self.assertRaises(Blocked):
            self.digest()

    def test_committed_tree_includes_link_text_without_reading_target(self):
        from native_engine_overlay import discover_writable, capture_writable
        f = self.f
        committed = f.root / fixtures.OVERLAY / 'snapshots/44/fs'
        committed.mkdir(parents=True)
        target = f.private / 'outside'
        target.write_bytes(b'outside')
        link = committed / 'link'
        link.symlink_to(target)
        file = committed / 'file'
        file.write_bytes(b'original')
        (f.private / 'cold.tar').rename(f.private / 'prior.tar')
        (f.private / 'writable.tar').rename(f.private / 'prior-upper.tar')
        f.stage.rename(f.private / 'prior-stage')
        args = dict(root=f.root, guard=f.options['guard'], container_ids=f.options['container_ids'])
        f.options['inventory'] = discover_writable(**args)
        f.cold = capture_cold(f.private, **args)
        f.writable = capture_writable(f.private, inventory=f.options['inventory'], **args)
        self.options.update(inventory=f.options['inventory'], bulk=f.restore()['bulk'])
        before = self.digest()
        target.write_bytes(b'changed')
        self.assertEqual(self.digest(), before)
        file.write_bytes(b'modified')
        self.assertNotEqual(self.digest(), before)
        changed = self.digest()
        link.unlink()
        link.symlink_to('file')
        self.assertNotEqual(self.digest(), changed)

    def test_links_must_be_contained_within_one_bulk_tree(self):
        os.link(self.file, self.file.with_name('sibling'))
        self.digest()
        os.link(self.file, self.f.private / 'external')
        with self.assertRaises(Blocked):
            self.digest()

    def test_incomplete_pins_and_lost_owner_block(self):
        bulk = self.options['bulk']
        self.options.update(bulk={})
        with self.assertRaises(Blocked):
            self.digest()
        self.options.update(bulk=bulk, guard=lambda: False)
        with self.assertRaises(Blocked):
            self.digest()

    def test_operation_and_xattrs_bound(self):
        before = self.digest()
        self.options.update(operation='engine-2')
        self.assertNotEqual(self.digest(), before)
        self.options.update(operation='engine-1')
        os.setxattr(self.file, 'user.test', b'\xff')
        self.assertNotEqual(self.digest(), before)

    def test_ongoing_changes_never_produce_a_pin(self):
        def change():
            self.file.write_bytes(b'drift')

        self.options.update(guard=change)
        with self.assertRaises(Blocked):
            self.digest()
