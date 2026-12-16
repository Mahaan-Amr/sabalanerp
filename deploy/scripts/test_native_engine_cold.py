import hashlib
import os
from pathlib import Path
import tarfile
import tempfile
import unittest

from docker_engine_controller import Blocked
from native_engine_cold import capture_cold, verify_cold


class ColdTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        from unittest.mock import patch
        from subprocess import CompletedProcess
        self.enterContext(patch('subprocess.run', return_value=CompletedProcess([], 0,
            b'LoadState=masked\nActiveState=inactive\nSubState=dead\n')))
        self.put('proc/self/mountinfo', b'1 2 3:4 / / rw - ext4 /dev/test rw')
        self.put('proc/1/comm', b'init')
        self.put('proc/1/maps', b'')
        (self.root / 'proc/1/fd').mkdir()
        self.destination = self.root / 'private'
        self.destination.mkdir(mode=0o700)
        self.archive = self.destination / 'cold.tar'
        self.cid = 'a' * 64
        self.options = dict(root=self.root, container_ids=[self.cid], guard=lambda: None)
        self.config = f'var/lib/docker/containers/{self.cid}/config.v2.json'
        self.snapshot = 'var/lib/containerd/io.containerd.snapshotter.v1.overlayfs'
        self.blob = ('var/lib/containerd/io.containerd.content.v1.content/blobs/sha256/'
                     + hashlib.sha256(b'bulk').hexdigest())
        self.metadata = [
            self.config, f'var/lib/docker/containers/{self.cid}/hostconfig.json',
            'var/lib/docker/engine-id', 'var/lib/docker/buildkit/cache.db',
            'var/lib/docker/network/files/local-kv.db', 'var/lib/docker/volumes/metadata.db',
            'var/lib/containerd/io.containerd.metadata.v1.bolt/meta.db',
            self.snapshot + '/metadata.db', 'etc/docker/daemon.json',
            'etc/containerd/config.toml', 'etc/systemd/system/docker.service.d/settings.conf']
        for name in self.metadata:
            self.put(name, b'private-token')
        for name in (self.blob, self.snapshot + '/snapshots/42/fs/file',
                     'var/lib/docker/volumes/data/_data/db'):
            self.put(name, b'bulk')

    def put(self, name, data):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    def test_receipt_verifies_private_metadata_only(self):
        receipt = capture_cold(self.destination, **self.options)
        self.assertFalse(receipt['complete_recovery'])
        self.assertNotIn('private-token', str(receipt))
        self.assertEqual(receipt, verify_cold(self.destination, receipt, **self.options))
        with tarfile.open(self.archive) as tar:
            for name in self.metadata:
                self.assertEqual(tar.extractfile(name).read(), b'private-token')
            self.assertIn(Path(self.blob).name.encode(), tar.extractfile('inventory.json').read())
        self.assertNotIn(b'bulk', self.archive.read_bytes())
        if os.name == 'posix':
            self.assertEqual(self.archive.stat().st_mode & 0o777, 0o600)

    def test_missing_metadata_or_unaccounted_stopped_container_blocks(self):
        for name in (self.metadata[1], self.metadata[5], self.metadata[7], self.blob):
            path = self.root / name
            data = path.read_bytes()
            path.unlink()
            with self.assertRaises(Blocked):
                capture_cold(self.destination, **self.options)
            path.write_bytes(data)
            self.archive.unlink(missing_ok=True)
        self.put('var/lib/docker/containers/' + 'b'*64 + '/config.v2.json', b'{}')
        with self.assertRaises(Blocked):
            capture_cold(self.destination, **self.options)

    def test_interruption_preserves_evidence_and_exclusive_creation_refuses_reuse(self):
        def guard():
            if self.archive.exists():
                raise Blocked()
        self.options['guard'] = guard
        with self.assertRaises(Blocked):
            capture_cold(self.destination, **self.options)
        original = self.archive.read_bytes()
        self.options['guard'] = lambda: None
        with self.assertRaises(Blocked):
            capture_cold(self.destination, **self.options)
        self.assertEqual(self.archive.read_bytes(), original)

    def test_running_daemon_or_open_writer_blocks_before_capture(self):
        from unittest.mock import patch
        from subprocess import CompletedProcess
        self.put('proc/self/mountinfo', b'1 2 3:4 / / rw - ext4 /dev/test rw')
        self.put('proc/7/comm', b'dockerd')
        with patch('subprocess.run', return_value=CompletedProcess([], 0,
                   b'LoadState=masked\nActiveState=inactive\nSubState=dead\n')) as run:
            with self.assertRaises(Blocked):
                capture_cold(self.destination, **self.options)
            self.put('proc/7/comm', b'other')
            self.put('proc/7/maps', b'123-456 rw-s 1 1 1 /var/lib/docker/db')
            with self.assertRaises(Blocked):
                capture_cold(self.destination, **self.options)
            self.put('proc/7/maps', b'')
            (self.root / 'proc/7/fd').mkdir()
            run.return_value.stdout = b'LoadState=masked\nActiveState=active\nSubState=running\n'
            with self.assertRaises(Blocked):
                capture_cold(self.destination, **self.options)
            self.assertFalse(self.archive.exists())

    def test_equal_bytes_new_inode_drift_and_archive_tamper(self):
        evidence = capture_cold(self.destination, **self.options)
        source = self.root / self.config
        moved = self.root / 'moved'
        source.rename(moved)
        source.write_bytes(moved.read_bytes())
        stamp = moved.stat().st_mtime_ns
        os.utime(source, ns=(stamp, stamp))
        with self.assertRaises(Blocked):
            verify_cold(self.destination, evidence, **self.options)
        other = self.root / 'another'
        other.mkdir(mode=0o700)
        evidence = capture_cold(other, **self.options)
        with (other / 'cold.tar').open('r+b') as out:
            out.write(b'X')
        with self.assertRaises(Blocked):
            verify_cold(other, evidence, **self.options)

    def test_unavailable_process_inventory_fails_closed(self):
        (self.root / 'proc/1/maps').unlink()
        with self.assertRaises(Blocked):
            capture_cold(self.destination, **self.options)

    def test_unqualified_blob_algorithm_is_not_copied_as_metadata(self):
        self.put('var/lib/containerd/io.containerd.content.v1.content/blobs/sha512/id', b'bulk')
        with self.assertRaises(Blocked):
            capture_cold(self.destination, **self.options)
        self.assertNotIn(b'bulk', self.archive.read_bytes())

    def test_closed_writer_during_readback_invalidates_receipt(self):
        evidence = capture_cold(self.destination, **self.options)
        from unittest.mock import patch
        original = os.open
        def opening(path, *args, **kwargs):
            if path == self.archive:
                self.put(self.config, b'changed')
            return original(path, *args, **kwargs)
        with patch('os.open', opening), self.assertRaises(Blocked):
            verify_cold(self.destination, evidence, **self.options)

    def test_only_verified_backing_device_is_inventory_only(self):
        import stat
        from types import SimpleNamespace
        from unittest.mock import patch
        name = 'var/lib/docker/volumes/backingFsBlockDev'
        self.put(name, b'never read')
        path = self.root / name
        device = SimpleNamespace(st_mode=stat.S_IFBLK | 0o600, st_uid=0, st_gid=0,
                                 st_nlink=1, st_rdev=path.parent.stat().st_dev, st_size=0,
                                 st_dev=path.stat().st_dev, st_ino=3, st_mtime_ns=1, st_ctime_ns=1)
        original = Path.lstat
        with patch.object(Path, 'lstat', lambda p: device if p == path else original(p)):
            capture_cold(self.destination, **self.options)
            with tarfile.open(self.archive) as tar:
                self.assertNotIn(name, tar.getnames())
                self.assertIn(name.encode(), tar.extractfile('inventory.json').read())
            self.archive.unlink()
            device.st_rdev += 1
            with self.assertRaises(Blocked):
                capture_cold(self.destination, **self.options)
