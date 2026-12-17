import hashlib
import os
import tarfile
import unittest

from docker_engine_controller import Blocked
import test_native_engine_overlay as fixtures
from native_engine_cold import capture_cold, DOCKER, BLOBS, OVERLAY, CONTAINERD
from native_engine_overlay import capture_writable
from native_engine_stage import stage_reverse


@unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'Linux root fixture')
class StageTest(unittest.TestCase):
    def setUp(self):
        fixture = fixtures.OverlayTest()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        fixture.offline()
        self.private = fixture.private
        self.options = dict(fixture.options)
        self.root = self.options.pop('root')
        self.stage = self.private / 'reverse'
        self.upper = fixture.file.relative_to(self.root)
        self.blob = BLOBS + '/' + 'b'*64
        for name in [self.blob, DOCKER + '/buildkit/db', DOCKER + '/network/files/local-kv.db',
                     DOCKER + '/volumes/metadata.db', DOCKER + '/engine-id', OVERLAY + '/metadata.db',
                     CONTAINERD + '/io.containerd.metadata.v1.bolt/meta.db',
                     *[f'{DOCKER}/containers/{cid}/{file}' for cid in fixture.ids
                       for file in ('config.v2.json', 'hostconfig.json')]]:
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b'fixture')
        os.link(fixture.file, fixture.file.with_name('other'))
        os.chown(fixture.file, 1345, 1234)
        os.utime(fixture.file, ns=(0, 1700000000123456789))
        os.setxattr(fixture.file.parent, 'trusted.overlay.origin', b'\xff\x00\n')
        self.writable = capture_writable(self.private, **fixture.options)
        self.cold = capture_cold(self.private, root=self.root, container_ids=fixture.ids,
                                 guard=self.options['guard'])

    def restore(self):
        return stage_reverse(self.private, self.cold, self.writable, **self.options)

    def test_isolated_reverse(self):
        receipt = self.restore()
        self.assertFalse(receipt['complete_recovery'])
        self.assertIn(self.blob, receipt['bulk'])
        metadata = self.stage / 'metadata'
        self.assertFalse((metadata / self.blob).exists())
        self.assertFalse((metadata / 'inventory.json').exists())
        self.assertEqual((metadata / DOCKER / 'engine-id').read_bytes(), b'fixture')
        file = self.stage / 'writable' / self.upper
        self.assertEqual(file.read_bytes(), b'payload')
        self.assertTrue(file.samefile(file.with_name('other')))
        self.assertEqual(file.stat().st_uid, 1345)
        self.assertEqual(file.stat().st_mtime_ns, 1700000000123456789)
        self.assertEqual(os.getxattr(file.parent, 'trusted.overlay.origin'), b'\xff\x00\n')

    def test_reverse_from_fresh_remote_retrieval(self):
        import test_native_engine_transfer as transport
        from native_engine_bundle import seal_pair, read_metadata
        from native_engine_transfer import transfer_sealed, retrieve_sealed
        from cryptography.hazmat.primitives import serialization as pem
        from cryptography.hazmat.primitives.asymmetric import rsa
        from native_engine_pack import pack_cold
        from native_engine_seal import recover_cold

        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        private = key.private_bytes(pem.Encoding.PEM, pem.PrivateFormat.PKCS8, pem.NoEncryption())
        spki = pem.PublicFormat.SubjectPublicKeyInfo
        public = key.public_key().public_bytes(pem.Encoding.PEM, spki)
        pin = hashlib.sha256(key.public_key().public_bytes(pem.Encoding.DER, spki)).hexdigest()
        guard = self.options['guard']
        remote = transport.TransferTest()
        self.addCleanup(remote.doCleanups)
        remote.setUp()
        options = dict(operation='engine-1', pin=pin, guard=guard)
        receipt = seal_pair(self.private, public_pem=public, **options,
                            cold=pack_cold(self.private, self.cold, name='cold.tar', guard=guard),
                            writable=pack_cold(self.private, self.writable, name='writable.tar', guard=guard),
                            inventory=self.options['inventory'], container_ids=self.options['container_ids'])
        endpoint = dict(remote.options, artifacts=receipt['artifacts'])
        sent = transfer_sealed(self.private, **endpoint)
        for path in self.private.iterdir():
            path.unlink()

        scratch = self.private / 'scratch'
        self.assertEqual(retrieve_sealed(scratch, **endpoint), sent)
        self.assertEqual(scratch.stat().st_mode & 0o777, 0o700)
        with self.assertRaises(Blocked):
            retrieve_sealed(scratch, **endpoint)
        options['private_pem'] = private
        metadata = read_metadata((scratch / 'metadata.enc').read_bytes(), receipt=receipt, **options)
        recovered = []
        for role in ('cold', 'writable'):
            name = role + '.enc'
            with (scratch / name).open('rb') as source:
                recovered.append(recover_cold(source, scratch, evidence=metadata[role],
                                              receipt=metadata['artifacts'][name], **options))
        result = stage_reverse(scratch, *recovered, guard=guard, inventory=metadata['inventory'],
                               container_ids=metadata['container_ids'])
        self.assertFalse(result['complete_recovery'])
        self.assertEqual((scratch / 'reverse/writable' / self.upper).read_bytes(), b'payload')
        self.assertEqual((scratch / 'reverse/metadata' / DOCKER / 'engine-id').read_bytes(), b'fixture')

    def test_pins_before_creation(self):

        self.cold['sha256'] = '0'*64
        with self.assertRaises(Blocked):
            self.restore()
        self.assertFalse(self.stage.exists())

    def rewrite(self, filename, mutate):
        from native_engine_cold import _identity
        path = self.private / filename
        saved = self.private / 'original'
        path.rename(saved)
        with tarfile.open(saved) as source, tarfile.open(path, 'w') as dest:
            for info in source:
                data = source.extractfile(info) if info.isreg() else None
                if mutate(info):
                    dest.addfile(info, data if info.isreg() else None)
        path.chmod(0o600)
        receipt = self.cold if filename == 'cold.tar' else self.writable
        receipt.update(archive=_identity(path.stat()), sha256=hashlib.sha256(path.read_bytes()).hexdigest())

    def test_partial_bundle(self):

        self.rewrite('cold.tar', lambda i: i.name != DOCKER + '/engine-id')
        with self.assertRaises(Blocked):
            self.restore()

    def test_readback_detects_attribute_drift(self):

        target = self.stage / 'writable' / self.upper.parent

        def guard():
            if target.exists() and 'trusted.overlay.origin' in os.listxattr(target):
                os.removexattr(target, 'trusted.overlay.origin')

        self.options['guard'] = guard
        with self.assertRaises(Blocked):
            self.restore()

    def test_partial_receipt(self):

        self.writable.pop('source')
        with self.assertRaises(Blocked):
            self.restore()

    def test_unknown_pax_attribute_blocks(self):
        def mutate(info):
            info.pax_headers['LIBARCHIVE.xattr.trusted.overlay.impure'] = 'eQ=='
            return True

        self.rewrite('writable.tar', mutate)
        with self.assertRaises(Blocked):
            self.restore()

    def test_external_hardlink_blocks(self):
        def mutate(info):
            if info.islnk():
                info.linkname = str(self.root / self.upper)
                info.pax_headers.pop('linkpath', None)
            return True

        self.rewrite('writable.tar', mutate)
        with self.assertRaises(Blocked):
            self.restore()
        self.assertEqual((self.root / self.upper).stat().st_nlink, 2)

    def test_symlink_blocks(self):
        def mutate(info):
            if info.islnk():
                info.type = tarfile.SYMTYPE
            return True

        self.rewrite('writable.tar', mutate)
        with self.assertRaises(Blocked):
            self.restore()

    def test_traversal_blocks(self):
        def mutate(info):
            if info.isreg():
                info.name = '../outside'
                info.pax_headers.pop('path', None)
            return True

        self.rewrite('writable.tar', mutate)
        with self.assertRaises(Blocked):
            self.restore()
        self.assertFalse((self.stage / 'outside').exists())

    def test_existing_stage_never_reused(self):

        self.stage.mkdir(mode=0o700)
        with self.assertRaises(Blocked):
            self.restore()
        self.assertFalse(list(self.stage.iterdir()))

    def test_equal_bytes_new_inode_blocks(self):

        path = self.private / 'writable.tar'
        replacement = self.private / 'replacement'
        replacement.write_bytes(path.read_bytes())
        replacement.chmod(0o600)
        replacement.replace(path)
        with self.assertRaises(Blocked):
            self.restore()
        self.assertFalse(self.stage.exists())

    def test_stage_must_stay_private(self):
        def guard():
            if self.stage.exists():
                self.stage.chmod(0o755)

        self.options['guard'] = guard
        with self.assertRaises(Blocked):
            self.restore()
