import hashlib
from pathlib import Path
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import native_host_chain as chain
import native_host_packages as packages


def sha(data):
    return hashlib.sha256(data).hexdigest()


class SignedChain(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.directory = Path(tmp.name) / 'debs'
        self.indexes = Path(tmp.name) / 'indexes'
        self.directory.mkdir()
        self.indexes.mkdir()
        pins = {}
        self.records = {'security': '', 'updates': ''}
        for name, (version, arch, _) in packages.PINS.items():
            data = name.encode()
            (self.directory / (name + '.deb')).write_bytes(data)
            pins[name] = version, arch, sha(data)
            source = 'updates' if name == 'postgresql-client-common' else 'security'
            self.records[source] += (f'Package: {name}\nArchitecture: {arch}\nVersion: {version}\n'
                                     f'Size: {len(data)}\nSHA256: {sha(data)}\n\n')
        self.enterContext(patch.dict(packages.PINS, pins))
        self.enterContext(patch.dict(chain.INDEXES, {}))
        self.stage()
        self.file = SimpleNamespace(st_uid=0, st_mode=stat.S_IFREG | 0o600, st_nlink=1)
        folder = SimpleNamespace(st_uid=0, st_mode=stat.S_IFDIR | 0o700)
        self.enterContext(patch.object(Path, 'lstat', lambda p: self.file if p.suffix else folder))
        self.status = b'[GNUPG:] VALIDSIG F6ECB3762474EDA9D21B7022871920D1991BC93C 2026-01-10\n'

        def gpgv(argv, *, input, check, **kwargs):
            self.assertTrue(check)
            self.assertEqual(argv[0], '/usr/bin/gpgv')
            self.assertIn('/usr/share/keyrings/ubuntu-archive-keyring.gpg', argv)
            return SimpleNamespace(stdout=input, stderr=self.status)

        self.run_gpgv = self.enterContext(patch('subprocess.run', side_effect=gpgv))

    def stage(self, replace=None):
        for source, records in self.records.items():
            index = records.encode()
            release = (f'Suite: noble-{source}\nCodename: noble\nSHA256:\n'
                       f' {sha(index)} {len(index)} main/binary-amd64/Packages\n')
            if replace:
                release = release.replace(*replace)
            for ext, data in [('InRelease', release.encode()), ('Packages', index)]:
                name = source + '.' + ext
                (self.indexes / name).write_bytes(data)
                chain.INDEXES[name] = sha(data)

    def verify(self):
        return chain.verify(self.directory, self.indexes)

    def test_receipt_requires_both_ubuntu_signatures_and_every_pinned_byte(self):
        self.assertRegex(self.verify(), r'^[0-9a-f]{64}$')
        self.assertEqual(self.run_gpgv.call_count, 2)
        with patch.object(self, 'status', self.status.replace(b'F6EC', b'FFFF')):
            with self.assertRaises(RuntimeError):
                self.verify()
        for path in [*self.directory.iterdir(), *self.indexes.iterdir()]:
            original = path.read_bytes()
            path.write_bytes(original + b'!')
            with self.subTest(path=path), self.assertRaises(RuntimeError):
                self.verify()
            path.write_bytes(original)

    def test_signed_suite_size_and_digest_must_bind_the_uncompressed_main_index(self):
        for changed in [('noble-security', 'noble-updates'), ('main/', 'restricted/'),
                        ('Packages', 'Packages.gz'), ('SHA256:', 'SHA512:'),
                        (sha(self.records['updates'].encode()), '0' * 64),
                        (' main/', '0 main/')]:
            self.stage(changed)
            with self.subTest(changed=changed), self.assertRaises(RuntimeError):
                self.verify()

    def test_exact_package_records_in_their_assigned_suites(self):
        original = self.records['updates']
        for bad in ['', original * 2, original.replace('all', 'amd64'), original.replace('257', '999'),
                    original.replace('Size: ', 'Size: 1'), original.replace('SHA256: ', 'SHA256: 0')]:
            self.records['updates'] = bad
            self.stage()
            with self.assertRaises(RuntimeError):
                self.verify()
        self.records['security'] += original
        self.records['updates'] = ''
        self.stage()
        with self.assertRaises(RuntimeError):
            self.verify()

    def test_only_private_single_link_indexes_are_accepted(self):
        for attr, value in [('st_uid', 1000), ('st_mode', stat.S_IFREG | 0o644),
                            ('st_mode', stat.S_IFLNK | 0o600), ('st_nlink', 2)]:
            with patch.object(self.file, attr, value), self.assertRaises(RuntimeError):
                self.verify()
        (self.indexes / 'extra').touch()
        with self.assertRaises(RuntimeError):
            self.verify()
