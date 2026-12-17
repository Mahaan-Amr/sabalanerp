import hashlib
import io
import json
from pathlib import Path
import tarfile
import tempfile
import subprocess
import unittest
from unittest.mock import Mock, patch

import native_postgres as pg
import test_native_source as fixture
from native_physical import PhysicalBackup
from docker_engine_controller import Blocked


class PhysicalTest(unittest.TestCase):
    def setUp(self):
        fixture.SourceTest.setUp(self)
        self.owner = self.source()
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.enterContext(patch.object(pg, 'DATA', self.root / 'data'))
        self.enterContext(patch.object(pg, 'preflight', return_value=(self.pin, 101, 102)))
        self.enterContext(patch('native_physical._private_gid', return_value=103))
        self.enterContext(patch('native_physical._sync'))
        self.enterContext(patch('os.chown', create=True))
        self.manifest = json.dumps({'PostgreSQL-Backup-Manifest-Version': 1,
                                    'Files': [{'Checksum-Algorithm': 'SHA256'}],
                                    'WAL-Ranges': [{'Timeline': 1, 'Start-LSN': '0/1',
                                                    'End-LSN': '0/2'}]}).encode()
        self.files = [('PG_VERSION', b'15\n'), ('global/pg_control', b'control'),
                      ('backup_label', b'copy'), ('pg_wal/000000010000000000000001', b'wal'),
                      ('backup_manifest', self.manifest)]
        self.popen = self.enterContext(patch('subprocess.Popen', side_effect=self.child))
        self.backup = PhysicalBackup(self.source, 1 << 20)
        self.check = Mock()
        self.checkpoint = '2'*64
        self.digest = hashlib.sha256(self.manifest).hexdigest()

    docker = fixture.SourceTest.docker

    def child(self, command, **options):
        process = Mock()
        process.wait.return_value = 0
        if 'exec' in command:
            data = io.BytesIO()
            with tarfile.open(fileobj=data, mode='w') as archive:
                for name, value in self.files:
                    info = tarfile.TarInfo(name)
                    if name == 'link':
                        info.type = tarfile.SYMTYPE
                        info.linkname = '../escape'
                    info.size = len(value)
                    archive.addfile(info, io.BytesIO(value))
            # Real PG15 tar records may contain nonzero padding.
            data.seek(515)
            data.write(b'x')
            data.seek(0)
            process.stdout = data
        return process

    def test_only_verified_copy_reaches_private_data_path(self):
        self.assertEqual(self.backup.capture(self.owner, self.checkpoint, self.check), self.digest)
        self.assertFalse(pg.DATA.exists())
        self.assertEqual(self.backup.verify_backup(self.owner, self.checkpoint, self.digest, self.check), self.digest)
        self.assertEqual(self.backup.revalidate(self.owner, self.digest, self.check), self.digest)
        self.assertEqual((pg.DATA / 'global/pg_control').read_bytes(), b'control')
        capture, verify = [call.args[0] for call in self.popen.call_args_list]
        self.assertIn('a'*64, capture)
        self.assertIn('--manifest-checksums=SHA256', capture)
        self.assertIn('--property=RootImage=' + str(pg.IMAGE), verify)
        self.assertIn('/usr/local/bin/pg_verifybackup', verify)
        self.assertNotIn('--no-parse-wal', verify)

    def test_rejects_data_drift_between_verification_and_start(self):
        self.backup.capture(self.owner, self.checkpoint, self.check)
        self.backup.verify_backup(self.owner, self.checkpoint, self.digest, self.check)
        (pg.DATA / 'global/pg_control').write_bytes(b'changed')
        with self.assertRaises(Blocked):
            self.backup.revalidate(self.owner, self.digest, self.check)

    def test_quarantines_unsafe_backup_and_rejects_reuse(self):
        for index, name in enumerate(('../escape', '/absolute', 'PG_VERSION', 'link',
                                      'postmaster.pid', 'standby.signal', 'recovery.signal')):
            operation = 'deploy-' + str(index)
            self.source._owner = (*self.owner[:2], operation)
            backup = PhysicalBackup(self.source, 1 << 20)
            self.files.append((name, b'bad'))
            with self.subTest(name=name), self.assertRaises(Blocked):
                backup.capture(self.source._owner, self.checkpoint, self.check)
            self.files.pop()
            self.assertTrue((backup.data / 'PG_VERSION').exists())
            with self.assertRaises(Blocked):
                backup.capture(self.source._owner, self.checkpoint, self.check)
            self.assertFalse(pg.DATA.exists())

    def test_refuses_file_allocation_exceeding_reviewed_bytes(self):
        with self.assertRaises(Blocked):
            PhysicalBackup(self.source, 10240).capture(self.owner, self.checkpoint, self.check)
        self.assertFalse(pg.DATA.exists())

    def test_failed_wal_verification_keeps_evidence(self):
        self.backup.capture(self.owner, self.checkpoint, self.check)
        process = Mock()
        process.wait.return_value = 1
        self.popen.side_effect = None
        self.popen.return_value = process
        with self.assertRaises(Blocked):
            self.backup.verify_backup(self.owner, self.checkpoint, self.digest, self.check)
        self.assertFalse(pg.DATA.exists())
        self.assertTrue((self.backup.data / 'backup_manifest').exists())

    def test_guard_loss_while_waiting_terminates_client(self):
        self.backup.capture(self.owner, self.checkpoint, self.check)
        process = Mock()
        process.wait.side_effect = [subprocess.TimeoutExpired('verify', 2), 1]
        self.popen.side_effect = None
        self.popen.return_value = process
        self.check.side_effect = [None, Blocked('lost')]
        with self.assertRaisesRegex(Blocked, 'lost'):
            self.backup.verify_backup(self.owner, self.checkpoint, self.digest, self.check)
        process.kill.assert_called_once()
        self.assertFalse(pg.DATA.exists())

    def test_ownership_loss_after_empty_map_removal_blocks_rename(self):
        self.files.append(('tablespace_map', b''))
        self.backup.capture(self.owner, self.checkpoint, self.check)

        def guard():
            if not (self.backup.data / 'tablespace_map').exists():
                raise Blocked('lost')

        with self.assertRaisesRegex(Blocked, 'lost'):
            self.backup.verify_backup(self.owner, self.checkpoint, self.digest, guard)
        self.assertFalse(pg.DATA.exists())

    def test_lost_custody_requires_matching_source_exit_after_cli_kill(self):
        def launch(command, **options):
            self.process = self.child(command, **options)
            self.process.wait.side_effect = [subprocess.TimeoutExpired('copy', 2), 1]
            return self.process

        def docker(command, **options):
            if 'exec' in command and '/bin/sh' in command:
                self.confirm = command
                self.killed_before_confirmation = self.process.kill.call_count
                return subprocess.CompletedProcess(command, 1, b'')
            return self.docker(command, **options)

        self.run.side_effect = docker
        self.popen.side_effect = launch
        self.check.side_effect = [None, None, Blocked('lost')]
        with self.assertRaisesRegex(Blocked, 'source exit unconfirmed'):
            self.backup.capture(self.owner, self.checkpoint, self.check)
        self.assertEqual(self.killed_before_confirmation, 1)
        self.assertEqual(self.confirm[3], self.source._containers['postgres'][0])
        self.assertRegex(self.confirm[-1], '^sabalan-copy-[a-f0-9]{32}$')
        self.assertIn('PGAPPNAME=' + self.confirm[-1], self.popen.call_args.args[0])
        self.assertFalse(pg.DATA.exists())

    def test_unconfirmed_source_exit_prevents_capture_even_after_cli_success(self):
        def docker(command, **options):
            if 'exec' in command and '/bin/sh' in command:
                return subprocess.CompletedProcess(command, 1, b'')
            return self.docker(command, **options)

        self.run.side_effect = docker
        with self.assertRaisesRegex(Blocked, 'source exit unconfirmed'):
            self.backup.capture(self.owner, self.checkpoint, self.check)
        self.assertFalse(pg.DATA.exists())
        self.assertTrue((self.backup.data / 'backup_manifest').exists())
        with self.assertRaises(Blocked):
            self.backup.verify_backup(self.owner, self.checkpoint, self.digest, self.check)

    def test_checkpoint_cannot_be_substituted(self):
        self.backup.capture(self.owner, self.checkpoint, self.check)
        with self.assertRaises(Blocked):
            self.backup.verify_backup(self.owner, '9'*64, self.digest, self.check)
        self.assertFalse(pg.DATA.exists())
        self.assertEqual(self.popen.call_count, 1)

    def test_only_empty_tablespace_map_is_removed_after_verification(self):
        self.files.append(('tablespace_map', b''))
        self.backup.capture(self.owner, self.checkpoint, self.check)
        self.assertTrue((self.backup.data / 'tablespace_map').is_file())
        self.backup.verify_backup(self.owner, self.checkpoint, self.digest, self.check)
        self.assertFalse((pg.DATA / 'tablespace_map').exists())
        self.assertEqual(self.backup.revalidate(self.owner, self.digest, self.check), self.digest)

    def test_rejects_nonempty_tablespace_map(self):
        self.files.append(('tablespace_map', b'foreign'))
        with self.assertRaises(Blocked):
            self.backup.capture(self.owner, self.checkpoint, self.check)

    def test_source_image_drift_blocks_capture(self):
        self.rows[0]['Image'] = 'sha256:' + '3'*64
        with self.assertRaises(Blocked):
            self.backup.capture(self.owner, self.checkpoint, self.check)
        self.popen.assert_not_called()
