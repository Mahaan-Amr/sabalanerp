import os
import tarfile
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from docker_engine_controller import Blocked
from native_engine_cold import SNAPSHOTS
import native_engine_overlay as overlay


class OverlayTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.ids = [str(n) * 64 for n in range(6)]
        self.keys = self.ids + ['build:a', 'build.b', 'build-3']
        self.base = self.root / SNAPSHOTS
        for n in range(1, 10):
            (self.base / str(n) / 'fs').mkdir(parents=True)
        self.options = dict(root=self.root, container_ids=self.ids, guard=lambda: None)
        self.calls = []
        self.enterContext(patch('subprocess.run', side_effect=self.run_command))

    def run_command(self, command, **kwargs):
        if command[0] == '/usr/bin/systemctl':
            return subprocess.CompletedProcess(command, 0,
                b'LoadState=masked\nActiveState=inactive\nSubState=dead\n')
        self.assertEqual(command[:4], ['/usr/bin/ctr', '-n', 'moby', 'snapshots'])
        self.calls.append(command[4:])
        if command[4:] == ['ls']:
            result = 'KEY PARENT KIND\nbase Committed\n' + ''.join(
                f'{key} base Active\n' for key in self.keys)
        else:
            self.assertEqual(command[4:-1], ['mounts', '/nonexistent'])
            number = self.keys.index(command[-1]) + 1
            base = f'/{SNAPSHOTS}/{number}'
            result = (f'mount -t overlay overlay /nonexistent -o workdir={base}/work,'
                      f'upperdir={base}/fs,lowerdir=/{SNAPSHOTS}/44/fs:/{SNAPSHOTS}/45/fs,index=off\n')
        return subprocess.CompletedProcess(command, 0, result.encode(), b'')

    def test_pins_every_active_upper_twice(self):
        inventory = overlay.discover_writable(**self.options)
        self.assertEqual(len(inventory['entries']), 9)
        self.assertEqual(self.calls.count(['ls']), 2)
        for key in self.keys:
            self.assertEqual(self.calls.count(['mounts', '/nonexistent', key]), 2)


    def offline(self):
        for cid in self.ids:
            (self.root / 'var/lib/docker/containers' / cid).mkdir(parents=True)
        (self.root / 'proc/1/fd').mkdir(parents=True)
        (self.root / 'proc/1/maps').touch()
        (self.root / 'proc/1/comm').write_text('init')
        (self.root / 'proc/self').mkdir()
        (self.root / 'proc/self/mountinfo').write_text('1 2 3:4 / / rw - ext4 /dev/test rw')
        self.private = self.root / 'private'
        self.private.mkdir(mode=0o700)
        self.options['inventory'] = overlay.discover_writable(**self.options)
        self.file = self.base / '9/fs/data'
        self.file.write_bytes(b'payload')

    def test_rejects_late_snapshot_or_replaced_unmapped_directory_before_archiving(self):
        (self.base / '44/fs').mkdir(parents=True)
        self.offline()
        with patch('subprocess.Popen', side_effect=AssertionError('unexpected archive')):
            (self.base / '10/fs').mkdir(parents=True)
            with self.assertRaises(Blocked):
                overlay.capture_writable(self.private, **self.options)
            (self.private / 'writable.tar').unlink(missing_ok=True)
            (self.base / '10/fs').rmdir()
            (self.base / '10').rmdir()
            (self.base / '44').rename(self.root / 'prior')
            (self.base / '44/fs').mkdir(parents=True)
            with self.assertRaises(Blocked):
                overlay.capture_writable(self.private, **self.options)

    @unittest.skipUnless(os.name == 'posix', 'Linux GNU tar')
    def test_roundtrip_metadata_and_detect_drift(self):
        self.offline()
        os.link(self.file, self.file.with_name('link'))
        os.setxattr(self.file, 'user.test', b'abc')
        os.utime(self.file, ns=(0, 1700000000123456789))
        receipt = overlay.capture_writable(self.private, **self.options)
        self.assertFalse(receipt['complete_recovery'])
        archive = self.private / 'writable.tar'
        self.assertEqual(archive.stat().st_mode & 0o777, 0o600)
        with tarfile.open(archive) as tar:
            name = SNAPSHOTS + '/9/fs/data'
            self.assertEqual(tar.extractfile(name).read(), b'payload')
            self.assertEqual(tar.getmember(SNAPSHOTS + '/9/fs/link').linkname, name)
            info = tar.getmember(name)
            self.assertEqual(info.pax_headers['SCHILY.xattr.user.test'], 'abc')
            self.assertEqual(info.pax_headers['mtime'], '1700000000.123456789')
            self.assertEqual(info.uid, os.getuid())
        with self.assertRaises(Blocked):
            overlay.capture_writable(self.private, **self.options)
        self.file.write_bytes(b'changed')
        with self.assertRaises(Blocked):
            overlay.verify_writable(self.private, receipt, **self.options)

    def test_discovery_blocks_missing_ids_unsafe_keys_and_mount_drift(self):
        for key in ['another', '--temp', self.keys[1]]:
            self.keys[0] = key
            with self.assertRaises(Blocked):
                overlay.discover_writable(**self.options)
        self.keys[0] = self.ids[0]
        self.calls.clear()

        def drift(command, **kwargs):
            result = self.run_command(command, **kwargs)
            if self.calls.count(['ls']) == 2:
                result.stdout = result.stdout.replace(b'/44/fs', b'/46/fs')
            return result

        with patch('subprocess.run', side_effect=drift), self.assertRaises(Blocked):
            overlay.discover_writable(**self.options)

    @unittest.skipUnless(os.name == 'posix', 'Linux file types')
    def test_uncontained_links_sockets_and_changed_inventory_block(self):
        import socket
        self.offline()
        other = self.base / '8/fs/other'

        def blocked():
            with self.assertRaises(Blocked):
                overlay.capture_writable(self.private, **self.options)
            (self.private / 'writable.tar').unlink(missing_ok=True)

        os.link(self.file, other)
        blocked()
        other.unlink()
        other.symlink_to(self.file)
        blocked()
        other.unlink()
        with socket.socket(socket.AF_UNIX) as sock:
            sock.bind(str(other))
            blocked()
        other.unlink()
        self.options['inventory']['entries'].pop('build:a')
        blocked()

    @unittest.skipUnless(os.name == 'posix', 'Linux GNU tar')
    def test_archive_tamper_and_online_writer_block(self):
        self.offline()
        receipt = overlay.capture_writable(self.private, **self.options)
        with (self.private / 'writable.tar').open('r+b') as out:
            out.write(b'bad')
        with self.assertRaises(Blocked):
            overlay.verify_writable(self.private, receipt, **self.options)
        (self.private / 'writable.tar').unlink()
        (self.root / 'proc/1/comm').write_text('containerd')
        with self.assertRaises(Blocked):
            overlay.capture_writable(self.private, **self.options)
        self.assertFalse((self.private / 'writable.tar').exists())

    @unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'trusted attributes require root')
    def test_trusted_overlay_attributes_and_many_hardlinks(self):
        self.offline()
        attrs = {'trusted.overlay.origin': b'\x00origin', 'trusted.overlay.impure': b'y',
                 'trusted.overlay.uuid': bytes(range(16))}
        for key, value in attrs.items():
            os.setxattr(self.file.parent, key, value)
        for index in range(369):
            os.link(self.file, self.file.with_name(f'link-{index}'))
        overlay.capture_writable(self.private, **self.options)
        with tarfile.open(self.private / 'writable.tar') as tar:
            headers = tar.getmember(SNAPSHOTS + '/9/fs').pax_headers
            for key, value in attrs.items():
                self.assertEqual(headers['SCHILY.xattr.' + key].encode(), value)
            self.assertEqual(sum(m.islnk() for m in tar), 369)
