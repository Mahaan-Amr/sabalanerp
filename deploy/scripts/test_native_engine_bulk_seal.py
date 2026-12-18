"""Offline generated keys, memory streams and synthetic Linux data only."""
import hashlib
from io import BytesIO
import os
import unittest

from cryptography.hazmat.primitives import serialization as pem
from cryptography.hazmat.primitives.asymmetric import rsa

from docker_engine_controller import Blocked
import test_native_engine_bulk as fixtures
from native_engine_bulk_seal import seal_bulk, verify_sealed_bulk


@unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'Linux root fixture')
class BulkSealTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.private = key.private_bytes(pem.Encoding.PEM, pem.PrivateFormat.PKCS8, pem.NoEncryption())
        spki = pem.PublicFormat.SubjectPublicKeyInfo
        cls.public = key.public_key().public_bytes(pem.Encoding.PEM, spki)
        cls.pin = hashlib.sha256(key.public_key().public_bytes(pem.Encoding.DER, spki)).hexdigest()

    def setUp(self):
        self.f = fixtures.BulkTest()
        self.addCleanup(self.f.doCleanups)
        self.f.setUp()
        self.f.file.write_bytes(b'private payload' * 160000 + os.urandom(1100000))

    def seal(self, **changes):
        out = BytesIO()
        options = dict(public_pem=self.public, pin=self.pin, **self.f.options)
        receipt = seal_bulk(out, **(options | changes))
        return out.getvalue(), receipt

    def verify(self, data, receipt, **changes):
        options = dict(private_pem=self.private, pin=self.pin, guard=self.f.options['guard'])
        return verify_sealed_bulk(BytesIO(data), receipt, **(options | changes))

    def test_compressed_readback_after_source_removal(self):
        data, receipt = self.seal()
        self.assertEqual(receipt['bulk']['bulk_digest'], self.f.digest())
        self.f.file.unlink()
        self.assertLess(len(data), 1200000)
        self.assertNotIn(b'private payload', data)
        self.assertEqual(receipt['size'], len(data))
        self.assertEqual(receipt['sha256'], hashlib.sha256(data).hexdigest())
        self.assertIs(receipt['complete_recovery'], False)
        self.assertEqual(self.verify(data, receipt), receipt)

    def test_receipt_requires_explicit_incomplete_status(self):
        data, receipt = self.seal()
        with self.assertRaises(Blocked):
            self.verify(data, dict(receipt, complete_recovery=0))

    def test_only_exact_authenticated_stream_is_accepted(self):
        data, receipt = self.seal()
        replacement, _ = self.seal()
        mid = len(data) // 2
        damaged = data[:mid] + bytes([data[mid] ^ 1]) + data[mid+1:]
        for other in (replacement, damaged, data[:-20], data[:-1], data + b'x',
                      data[:-1] + bytes([data[-1] ^ 1])):
            # Even updated transport checksums cannot substitute the pinned key or tags.
            altered = dict(receipt, sha256=hashlib.sha256(other).hexdigest(), size=len(other))
            with self.assertRaises(Blocked):
                self.verify(other, altered)
        for changes in (dict(size=len(data)+1), dict(sha256='0'*64),
                        dict(bulk=dict(receipt['bulk'], operation='changed'))):
            with self.assertRaises(Blocked):
                self.verify(data, receipt | changes)

    def test_pin_and_guard_required_in_both_directions(self):
        data, receipt = self.seal()
        for options in (dict(pin='0'*64), dict(guard=lambda: False)):
            with self.assertRaises(Blocked):
                self.seal(**options)
            with self.assertRaises(Blocked):
                self.verify(data, receipt, **options)

    def test_external_dependencies_must_be_verified_again(self):
        refs = {}
        for i in range(2):
            path = self.f.file.with_name(str(i) + '.sabrec')
            data = b'encrypted' + bytes([i])
            path.write_bytes(data)
            name = path.relative_to(self.f.f.root).as_posix()
            refs[name] = (hashlib.sha256(data).hexdigest(), len(data), lambda data=data: BytesIO(data))
        archive, receipt = self.seal(references=refs)
        self.assertEqual(self.verify(archive, receipt, references=refs), receipt)
        with self.assertRaises(Blocked):
            self.verify(archive, receipt)
