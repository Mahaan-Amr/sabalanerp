import hashlib
from pathlib import Path
import tempfile
import unittest

from cryptography.hazmat.primitives import serialization as pem
from cryptography.hazmat.primitives.asymmetric import rsa

from docker_engine_controller import Blocked
import native_engine_bundle as bundle
from native_engine_pack import pack_cold
from native_engine_seal import verify_sealed


class BundleTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.private = key.private_bytes(pem.Encoding.PEM, pem.PrivateFormat.PKCS8, pem.NoEncryption())
        spki = pem.PublicFormat.SubjectPublicKeyInfo
        cls.public = key.public_key().public_bytes(pem.Encoding.PEM, spki)
        cls.pin = hashlib.sha256(key.public_key().public_bytes(pem.Encoding.DER, spki)).hexdigest()

    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.directory = Path(scratch.name).resolve()
        self.options = dict(operation='pair-1', pin=self.pin, guard=lambda: None)
        self.inputs = dict(cold=self.pack('cold.tar'), writable=self.pack('writable.tar'),
                           inventory={'volume': 'private-volume'}, container_ids=['a' * 64])

    def pack(self, name):
        path = self.directory / name
        data = name.encode() * 100
        path.write_bytes(data)
        path.chmod(0o600)
        s = path.stat()
        original = dict(sha256=hashlib.sha256(data).hexdigest(), complete_recovery=False,
                        archive=[s.st_dev, s.st_ino, s.st_uid, s.st_gid, s.st_mode, len(data),
                                 1, getattr(s, 'st_rdev', None), s.st_mtime_ns,
                                 s.st_ctime_ns if hasattr(s, 'st_blocks') else 0])
        return pack_cold(self.directory, original, name=name, guard=self.options['guard'])

    def seal(self):
        return bundle.seal_pair(self.directory, public_pem=self.public, **self.options, **self.inputs)

    def test_receipt_pins_both_archives_and_private_metadata(self):
        receipt = self.seal()
        self.assertIs(receipt['complete_recovery'], False)
        self.assertEqual(set(receipt['artifacts']), {'cold.enc', 'writable.enc', 'metadata.enc'})
        self.assertNotIn('private-volume', str(receipt))
        for name, sealed in receipt['artifacts'].items():
            data = (self.directory / name).read_bytes()
            self.assertNotIn(b'private-volume', data)
            self.assertEqual(sealed['sha256'], hashlib.sha256(data).hexdigest())
            self.assertEqual(sealed['size'], len(data))
            evidence = (receipt['metadata'] if name == 'metadata.enc'
                        else self.inputs[Path(name).stem])
            with (self.directory / name).open('rb') as source:
                self.assertEqual(sealed, verify_sealed(source, evidence=evidence,
                                                       private_pem=self.private, **self.options))

    def test_exact_packed_identity_required_even_for_identical_bytes(self):
        path = self.directory / 'writable.tar.gz'
        path.rename(self.directory / 'saved.gz')
        path.write_bytes((self.directory / 'saved.gz').read_bytes())
        path.chmod(0o600)
        with self.assertRaises(Blocked):
            self.seal()

    def test_metadata_requires_exact_out_of_band_receipt(self):
        receipt = self.seal()
        data = (self.directory / 'metadata.enc').read_bytes()

        def read(payload=data):
            return bundle.read_metadata(payload, receipt=receipt, private_pem=self.private, **self.options)

        expected = dict(self.inputs, artifacts={name: receipt['artifacts'][name]
                                                for name in ('cold.enc', 'writable.enc')},
                        complete_recovery=False)
        self.assertEqual(read(), expected)
        with self.assertRaises(Blocked):
            read(data[:-1])
        for artifact in receipt['artifacts'].values():
            digest = artifact['sha256']
            artifact['sha256'] = '0' * 64
            with self.assertRaises(Blocked):
                read()
            artifact['sha256'] = digest

    def test_output_change_before_receipt_blocks_the_pair(self):
        def guard():
            if (self.directory / 'metadata.enc').exists():
                (self.directory / 'cold.enc').write_bytes(b'changed')

        self.options['guard'] = guard
        with self.assertRaises(Blocked):
            self.seal()

    def test_guard_changing_inventory_invalidates_receipt(self):
        def guard():
            self.inputs['inventory'].clear()

        self.options['guard'] = guard
        with self.assertRaises(Blocked):
            self.seal()

    def test_existing_output_is_preserved(self):
        path = self.directory / 'cold.enc'
        path.write_bytes(b'preserve')
        with self.assertRaises(Blocked):
            self.seal()
        self.assertEqual(path.read_bytes(), b'preserve')
