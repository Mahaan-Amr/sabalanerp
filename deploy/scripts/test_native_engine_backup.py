"""Synthetic Linux forced-command boundary. Never contacts sshd or production."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from native_engine_seal import _canonical
import test_native_engine_bundle as pair

if os.name == 'posix':
    import fcntl
    import native_engine_backup as backup


@unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'Linux root fixture')
class BackupTest(unittest.TestCase):
    def setUp(self):
        self.site = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.policy = self.site/'etc/sabalan-engine'
        self.root = self.site/'srv/sabalan-engine/engine-recovery'
        self.vault = self.site/'srv/sabalanerp-recovery/checkpoints'
        self.lock = self.site/'run/lock/sabalan-backup-storage.lock'
        for directory in (self.policy, self.root, self.vault, self.lock.parent):
            directory.mkdir(parents=True, mode=0o700)
        self.lock.touch(mode=0o600)
        self.enterContext(patch.object(backup, 'ROOT', self.site))
        self.enterContext(patch.object(backup, 'getpwnam', side_effect=lambda user:
            type('Account', (), dict(pw_uid=1001 if user == 'sabalan-engine-transfer' else 1002))))
        os.chown(self.root, 1001, -1)
        os.chown(self.vault, 1002, -1)

    def enroll(self, fixture, operation, prior='a'*64):
        enrollment = dict(operation=operation, release='candidate', pin=fixture.pin,
                          previous='previous', previousRelease='candidate', previousMetadata=prior)
        for name, raw in [('verification.json', _canonical(enrollment)), ('engine-private.pem', fixture.private)]:
            file = self.policy/name
            file.write_bytes(raw)
            file.chmod(0o400)

    def pair(self):
        pair.BundleTest.setUpClass()
        fixture = pair.BundleTest()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        self.enroll(fixture, 'pair-1')
        receipt = fixture.seal()
        target = self.root/'pair-1'
        target.mkdir(mode=0o700)
        os.chown(target, 1001, -1)
        for name in receipt['artifacts']:
            path = (fixture.directory/name).rename(target/name)
            os.chown(path, 1001, -1)
        return _canonical(dict(operation='pair-1', pin=fixture.pin, nonce='b'*64,
                               challenge='c'*64, receipt=receipt))

    def test_only_exact_command_and_enrolled_pair(self):
        data = self.pair()
        proof = backup.verify('verify-engine-v1', data)
        self.assertEqual(set(json.loads(proof)), {'digest', 'proof'})
        for command, raw in [('verify-engine-v1 x', data), ('verify-engine-v1', data+b' '),
                             ('verify-engine-v1', data.replace(b'pair-1', b'other')),
                             ('verify-engine-v1', data.replace(b'pair-1', b'../bad'))]:
            with self.assertRaises(backup.Blocked):
                backup.verify(command, raw)

    def test_bulk_requires_actual_current_and_enrolled_prior_v2_packages(self):
        import hashlib
        import test_native_engine_coverage as fixtures
        fixtures.CoverageTest.setUpClass()
        coverage = fixtures.CoverageTest()
        self.addCleanup(coverage.doCleanups)
        coverage.setUp()
        t = coverage.t
        refs = {}
        for logical, (digest, size, path) in t.catalog.items():
            refs[logical] = digest, size, lambda path=path: path.open('rb')
        t.seal(references=refs)
        release = self.vault/'candidate'
        coverage.packages['engine-1'].remote.parent.rename(release)
        for file in [release, *release.iterdir()]:
            os.chown(file, 1002, -1)
        previous = release/'previous.sabrec.json'
        self.enroll(t.fixture, 'engine-1', hashlib.sha256(previous.read_bytes()).hexdigest())
        target = self.root/'engine-1-bulk'
        target.mkdir(mode=0o700)
        sealed = (t.local/'bulk.enc').rename(target/'bulk.enc')
        os.chown(target, 1001, -1)
        os.chown(sealed, 1001, -1)
        data = _canonical(dict(operation='engine-1', nonce='b'*64, receipt=t.options['receipt'],
                               pin=t.fixture.pin))
        command = 'verify-engine-bulk-v1'
        result = json.loads(backup.verify(command, data))
        self.assertEqual(result['proof'], hashlib.sha256(data+sealed.read_bytes()).hexdigest())
        original = sealed.read_bytes()
        t.seal()
        sealed.write_bytes((t.local/'bulk.enc').read_bytes())
        with self.assertRaises(backup.Blocked):
            backup.verify(command, _canonical(dict(operation='engine-1', nonce='b'*64,
                                                   receipt=t.options['receipt'], pin=t.fixture.pin)))
        # Restore the original ciphertext for independent catalog failures.
        sealed.write_bytes(original)
        previous.write_bytes(previous.read_bytes()+b' ')
        with self.assertRaises(backup.Blocked):
            backup.verify(command, data)
        previous.write_bytes(previous.read_bytes()[:-1])
        current = release/'engine-1.sabrec'
        current.write_bytes(current.read_bytes()[:-1]+b'!')
        with self.assertRaises(backup.Blocked):
            backup.verify(command, data)

    def test_lock_contention_and_exposed_or_substituted_key_block(self):
        data = self.pair()
        command = 'verify-engine-v1'
        with self.lock.open() as handle:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaises(backup.Blocked):
                backup.verify(command, data)
        path = self.policy/'engine-private.pem'
        path.chmod(0o440)
        with self.assertRaises(backup.Blocked):
            backup.verify(command, data)
        path.chmod(0o400)
        path.symlink_to(path.rename(self.policy/'moved'))
        with self.assertRaises(backup.Blocked):
            backup.verify(command, data)

    def test_shared_upload_directory_or_substituted_lock_root_blocks(self):
        data = self.pair()
        self.root.chmod(0o755)
        with self.assertRaises(backup.Blocked):
            backup.verify('verify-engine-v1', data)
        self.root.chmod(0o700)
        self.lock.parent.symlink_to(self.lock.parent.rename(self.site/'locks'))
        with self.assertRaises(backup.Blocked):
            backup.verify('verify-engine-v1', data)

    def test_ssh_entry_rejects_shells_options_and_trailing_text(self):
        import subprocess
        entry = Path(__file__).with_name('engine-backup-client.sh')
        for command in ['', 'verify-engine-v1 extra', 'verify-engine-bulk-v1\n', 'retain', 'sh']:
            result = subprocess.run(['/bin/sh', str(entry)], env={'SSH_ORIGINAL_COMMAND': command},
                                    input=b'', capture_output=True, check=False)
            self.assertEqual((result.returncode, result.stdout, result.stderr), (64, b'', b''))
