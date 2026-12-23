import base64
import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from docker_engine_controller import Blocked
import native_checkpoint as checkpoint


def encode(obj):
    return json.dumps(obj, sort_keys=True, separators=(',', ':')).encode()


def wrapped(length):
    return base64.b64encode(b'a' * length).decode()


class ReadbackTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.local = root / 'local.sabrec'
        self.remote = root / 'remote.sabrec'
        self.coordination = root / 'coordination.json'
        header = encode(dict(format='sabalan-recovery', version=2, cipher='aes-256-gcm',
                             keyWrapping='multi-recipient-v1', iv=wrapped(12), recipients=[
            dict(keyId='local-rollback', algorithm='scrypt-aes-256-gcm', salt=wrapped(16),
                 iv=wrapped(12), wrappedKey=wrapped(32), tag=wrapped(16)),
            dict(keyId='remote-recovery', algorithm='rsa-oaep-sha256', wrappedKey=wrapped(256))]))
        payload = b'SABREC01' + len(header).to_bytes(4, 'big') + header + b'x' * 4096
        self.local.write_bytes(payload)
        self.remote.write_bytes(payload)
        archive = '/app/storage/recovery/packages/deploy-test.sabrec'
        self.metadata = dict(
            id='deploy-test', deploymentId='deploy-test', releaseId='candidate', targetCommit='e'*40,
            captureMethod='PROTECTED_MAINTENANCE_COMPLETE', createdAt='2026-12-16T10:00:00.000Z',
            sourceDatabase=dict(name='sabalan', oid='12700', systemIdentifier='12345'),
            archivePath=archive, localPath=archive, remotePath='/app/deployment-remote/candidate/deploy-test.sabrec',
            size=len(payload), checksum=hashlib.sha256(payload).hexdigest(),
            remoteFingerprint=dict(size=len(payload), mtimeMs=self.remote.stat().st_mtime_ns // 1000000),
            localVerified=True, remoteVerified=True, localRestoreVerified=True, restoreVerified=True,
            independentRestoreVerified=False, manifestReadable=True, compatibility=dict(
                local=dict(compatible=True), remote=dict(compatible=True)),
            rollbackReleaseSet={k:'sha256:'+v*64 for k,v in zip(
                ['backend','postgres','frontend','nginx','clamav'], '21345')},
            manifest=dict(format='sabalan-recovery', formatVersion=2, applicationTopology='erp-only',
                          packageType='COMPLETE', sanitized=False, commit='e'*40,
                          createdAt='2026-12-16T09:59:00.000Z', components=[
                              dict(path=p, sha256='d'*64, size=1) for p in [
                                  'database/main.dump', 'database/protected-role-acls.json',
                                  'recovery-coordination/deployment-protected-catalog-source.json']]))
        self.seal()

    def seal(self, drilled=False):
        envelope = dict(self.metadata, canonicalMetadata=self.metadata,
                        canonicalMetadataSha256=hashlib.sha256(encode(self.metadata)).hexdigest())
        local = encode(dict(envelope, metadataPath=self.metadata['localPath']+'.json'))
        self.coordination.write_bytes(local)
        Path(str(self.local)+'.json').write_bytes(local)
        del envelope['archivePath'], envelope['localPath']
        if drilled:
            envelope.update(independentRestoreVerified=True, lastDrill=dict(status='HEALTHY'))
        Path(str(self.remote)+'.json').write_bytes(encode(envelope))

    def test_prior_drill_is_readable_without_granting_a_receipt(self):
        self.seal(drilled=True)
        self.assertIsNone(checkpoint.readback(self.local, self.remote, self.coordination))
        self.remote.write_bytes(self.remote.read_bytes()[:-1]+b'y')
        with self.assertRaises(Blocked):
            checkpoint.readback(self.local, self.remote, self.coordination)

    def test_only_pinned_inquiry_archive_is_readable_offline_and_never_admitted(self):
        from unittest.mock import patch
        manifest = self.metadata['manifest']
        manifest['formatVersion'] = 1
        del manifest['applicationTopology']
        manifest['components'].append(dict(path='inquiry/inquiry.db', size=42, sha256='f'*64))
        self.metadata['rollbackReleaseSet']['inquiry'] = 'sha256:'+'6'*64
        receipt = dict(format='sabalan-retired-inquiry-archive/v1', deploymentId='deploy-test',
                       rollbackCheckpointSha256=self.metadata['checksum'], plaintextSqliteSha256='f'*64)
        self.metadata['inquiryRetirementArchive'] = receipt
        verify = self.supervised()
        paths = self.local, self.remote, self.coordination
        side = Path(str(self.remote)+'.json')
        def pins():
            return (hashlib.sha256(encode(self.metadata)).hexdigest(), self.metadata['checksum'],
                    hashlib.sha256(side.read_bytes()).hexdigest())

        with self.assertRaises(Blocked):
            checkpoint.readback(*paths)
        with patch.object(checkpoint, '_DEC16_ARCHIVE', pins()):
            self.assertIsNone(checkpoint.readback(*paths))
            with self.assertRaises(Blocked):
                verify('a'*64, lambda: None)
        self.seal(drilled=True)
        with patch.object(checkpoint, '_DEC16_ARCHIVE', pins()):
            self.assertIsNone(checkpoint.readback(*paths))
            side.write_bytes(side.read_bytes() + b' ')
            with self.assertRaises(Blocked):
                checkpoint.readback(*paths)

        for field in receipt:
            with self.subTest(field=field):
                self.metadata['inquiryRetirementArchive'] = dict(receipt, **{field: 'a'*64})
                self.seal(drilled=True)
                with patch.object(checkpoint, '_DEC16_ARCHIVE', pins()), self.assertRaises(Blocked):
                    checkpoint.readback(*paths)
        self.metadata['inquiryRetirementArchive'] = receipt
        manifest['inquiryRetirementArchive'] = receipt
        self.seal(drilled=True)
        with patch.object(checkpoint, '_DEC16_ARCHIVE', pins()), self.assertRaises(Blocked):
            checkpoint.readback(*paths)

    def test_v2_rejects_metadata_only_retirement_receipt(self):
        self.metadata['inquiryRetirementArchive'] = dict(format='sabalan-retired-inquiry-archive/v1')
        self.seal()
        with self.assertRaises(Blocked):
            checkpoint.readback(self.local, self.remote, self.coordination)

    def test_incomplete_manifest_is_rejected_even_with_matching_hashes(self):
        del self.metadata['manifest']['components'][0]
        self.seal()
        with self.assertRaises(Blocked):
            checkpoint.readback(self.local, self.remote, self.coordination)

    def supervised(self):
        from unittest.mock import patch
        import test_native_source
        from docker_engine_controller import Supervisor

        fixture = test_native_source.SourceTest()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        self.metadata['sourceDatabase']['systemIdentifier'] = fixture.pin['systemIdentifier']
        self.seal()
        self.row = encode(self.metadata)
        self.mount = b'22 sabalan-backup@backup.example:/checkpoints fuse.sshfs /mnt/sabalanerp-independent-recovery\n'

        def run(command, **options):
            if command[0] == '/usr/bin/findmnt':
                return test_native_source.subprocess.CompletedProcess(command, 0, self.mount)
            if b'"checkpointJson"' in options['input']:
                sql = options['input']
                self.assertIn(b'REMOTE_CHECKPOINT_VERIFIED', sql)
                self.assertIn(b'pg_advisory_lock(741936425)', sql)
                self.assertIn(hashlib.sha256(b'd'*64).hexdigest().encode(), sql)
                return test_native_source.subprocess.CompletedProcess(command, 0, self.row+b'\n')
            return fixture.docker(command, **options)

        fixture.run.side_effect = run
        self.enterContext(patch('native_checkpoint._paths', return_value=(
            self.local, self.remote, self.coordination)))
        source = self.enterContext(Supervisor(fixture.source))
        verifier = checkpoint.Checkpoint(source, 'backup.example')
        return lambda inventory, check: verifier.remote_checkpoint(
            source.owner, 'candidate', 'e'*40, inventory, check)

    def test_receipt_is_the_postgresql_row_digest_across_inventory_change(self):
        verify = self.supervised()
        for inventory in ('a'*64, 'b'*64):
            self.assertEqual(verify(inventory, lambda: None), hashlib.sha256(self.row).hexdigest())
        self.seal(drilled=True)
        with self.assertRaises(Blocked):
            verify('a'*64, lambda: None)
