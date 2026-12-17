import hashlib
from io import BytesIO
import os
from pathlib import Path
import tempfile
import unittest

from cryptography.hazmat.primitives import serialization as pem
from cryptography.hazmat.primitives.asymmetric import rsa

from docker_engine_controller import Blocked
from native_engine_seal import seal_cold, verify_sealed


class SealTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.private = key.private_bytes(pem.Encoding.PEM, pem.PrivateFormat.PKCS8, pem.NoEncryption())
        spki = pem.PublicFormat.SubjectPublicKeyInfo
        cls.public = key.public_key().public_bytes(pem.Encoding.PEM, spki)
        cls.pin = hashlib.sha256(key.public_key().public_bytes(pem.Encoding.DER, spki)).hexdigest()

    def setUp(self):
        self.data = b'private metadata' * 150000
        self.evidence = dict(sha256=hashlib.sha256(self.data).hexdigest(),
                             archive=[1, 2, 0, 0, 0o100600, len(self.data), 1, 0, 1, 2],
                             complete_recovery=False, volumes=1)
        self.options = dict(operation='engine-1', evidence=self.evidence, pin=self.pin,
                            guard=lambda: None)

    def seal(self):
        out = BytesIO()
        receipt = seal_cold(BytesIO(self.data), out, public_pem=self.public, **self.options)
        return out.getvalue(), receipt

    def verify(self, data, **changes):
        return verify_sealed(BytesIO(data), private_pem=self.private, **(self.options | changes))

    @unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'Linux root fixture')
    def test_resealed_identical_plaintext_cannot_replace_pinned_ciphertext(self):
        from native_engine_seal import recover_cold

        self.evidence['name'] = 'cold.tar'
        _, pinned = self.seal()
        replacement, _ = self.seal()
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(Blocked):
                recover_cold(BytesIO(replacement), Path(tmp), receipt=pinned,
                             private_pem=self.private, **self.options)
            self.assertEqual(list(Path(tmp).iterdir()), [])

    @unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'Linux root fixture')
    def test_authenticated_recovery_returns_fresh_private_archive_identity(self):
        from native_engine_seal import recover_cold
        from native_engine_pack import _private

        self.evidence['name'] = 'cold.tar'
        data, pinned = self.seal()
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            path = directory / 'cold.tar'
            receipt = recover_cold(BytesIO(data), directory, receipt=pinned, private_pem=self.private, **self.options)
            self.assertEqual(path.read_bytes(), self.data)
            self.assertEqual(receipt, dict(self.evidence, archive=_private(path)))
            self.assertNotEqual(receipt['archive'], self.evidence['archive'])
            with self.assertRaises(Blocked):
                recover_cold(BytesIO(data), directory, receipt=pinned, private_pem=self.private, **self.options)
            self.assertEqual(_private(path), receipt['archive'])

    def test_guest_authenticates_fresh_ciphertext_and_reports_only_sealed_identity(self):
        data, receipt = self.seal()
        self.assertNotEqual(data, self.seal()[0])
        self.assertNotIn(b'private metadata', data)
        self.assertEqual(receipt, dict(size=len(data), sha256=hashlib.sha256(data).hexdigest(),
                                      complete_recovery=False))
        self.assertEqual(receipt, self.verify(data))

    def test_metadata_is_returned_only_after_authentication(self):
        from native_engine_seal import verify_metadata

        self.evidence['name'] = 'metadata.json'
        data, receipt = self.seal()
        self.assertEqual(verify_metadata(BytesIO(data), private_pem=self.private, **self.options),
                         (receipt, self.data))
        with self.assertRaises(Blocked):
            verify_metadata(BytesIO(data[:-1] + bytes([data[-1] ^ 1])),
                            private_pem=self.private, **self.options)
        self.evidence['name'] = 'cold.tar'
        with self.assertRaises(Blocked):
            verify_metadata(BytesIO(self.seal()[0]), private_pem=self.private, **self.options)
        self.evidence['name'] = 'metadata.json'
        self.data = b'x' * (8 * 1024 * 1024 + 1)
        self.evidence['archive'][5] = len(self.data)
        self.evidence['sha256'] = hashlib.sha256(self.data).hexdigest()
        with self.assertRaises(Blocked):
            verify_metadata(BytesIO(self.seal()[0]), private_pem=self.private, **self.options)

    @unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'Linux root fixture')
    def test_corruption_at_storage_boundary_blocks_publication(self):
        import stat
        from unittest.mock import patch
        from native_engine_seal import recover_cold

        sync = os.fsync

        def faulty_sync(fd):
            if stat.S_ISREG(os.fstat(fd).st_mode):
                os.pwrite(fd, b'X', 0)
            sync(fd)

        self.evidence['name'] = 'cold.tar'
        data, pinned = self.seal()
        with tempfile.TemporaryDirectory() as tmp, patch('os.fsync', faulty_sync):
            with self.assertRaises(Blocked):
                recover_cold(BytesIO(data), Path(tmp), receipt=pinned, private_pem=self.private, **self.options)
            self.assertEqual(list(Path(tmp).iterdir()), [])

    @unittest.skipUnless(os.name == 'posix' and os.geteuid() == 0, 'Linux root fixture')
    def test_failed_recovery_never_names_plaintext(self):
        import gzip
        from native_engine_seal import recover_cold

        original = self.evidence
        self.data = gzip.compress(self.data)
        packed = dict(original, compression='gzip', original=original, name='writable.tar',
                      archive=[*original['archive'][:5], len(self.data), *original['archive'][6:]],
                      sha256=hashlib.sha256(self.data).hexdigest())
        self.options['evidence'] = packed
        data, pinned = self.seal()
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)

            def guard():
                self.assertEqual(list(directory.iterdir()), [])

            def reject(payload, **changes):
                with self.assertRaises(Blocked):
                    recover_cold(BytesIO(payload), directory, receipt=pinned, private_pem=self.private,
                                 **(self.options | dict(guard=guard) | changes))
                guard()

            reject(data[:-1] + bytes([data[-1] ^ 1]))
            reject(data + b'x')
            reject(data, operation='engine-2')
            reject(data, pin='0' * 64)
            reject(data, evidence=dict(packed, name='cold.tar'))

            def revoked():
                guard()
                packed['original']['volumes'] = True

            reject(data, guard=revoked)
            original['volumes'] = 1
            for change in (dict(name='extra.tar'), dict(original=dict(original, sha256='0'*64)),
                           dict(original=dict(original, archive=[0]*5 + [1]))):
                self.options['evidence'] = dict(packed, **change)
                payload, pinned = self.seal()
                reject(payload)

    def test_guest_rejects_substitution_damage_and_trailing_bytes(self):
        data, _ = self.seal()
        damaged = [data + b'x', data[:-1], data[:40]]
        for index in (0, 16, 40, len(data) - 17, len(data) - 1):
            damaged.append(data[:index] + bytes([data[index] ^ 1]) + data[index + 1:])
        for changed in damaged:
            with self.assertRaises(Blocked):
                self.verify(changed)
        for changes in (dict(operation='engine-2'), dict(evidence=dict(self.evidence, volumes=2)),
                        dict(pin='0' * 64)):
            with self.assertRaises(Blocked):
                self.verify(data, **changes)

    def test_only_pinned_recipient_and_exact_verified_input_can_be_sealed(self):
        for changes in (dict(pin='0' * 64), dict(operation='engine/1'),
                        dict(evidence=dict(self.evidence, complete_recovery=True))):
            with self.assertRaises(Blocked):
                seal_cold(BytesIO(self.data), BytesIO(), public_pem=self.public,
                          **(self.options | changes))
        for bad in (self.data[:-1], self.data + b'x', b'x' + self.data[1:]):
            output = BytesIO()
            with self.assertRaises(Blocked):
                seal_cold(BytesIO(bad), output, public_pem=self.public, **self.options)
            with self.assertRaises(Blocked):
                self.verify(output.getvalue())

    def test_short_io_is_bounded_and_guard_revocation_stops_both_streams(self):
        class Fragmented(BytesIO):
            def read(self, size=-1):
                if not 0 < size <= 1024 * 1024:
                    raise AssertionError('unbounded read')
                return super().read(min(size, 97))

            def write(self, data):
                return super().write(data[:79])

        out = Fragmented()
        receipt = seal_cold(Fragmented(self.data), out, public_pem=self.public, **self.options)
        self.assertEqual(receipt, verify_sealed(Fragmented(out.getvalue()), private_pem=self.private,
                                                **self.options))

        for action in (self.seal, lambda: self.verify(out.getvalue())):
            calls = 0

            def guard():
                nonlocal calls
                calls += 1
                if calls == 3:
                    raise Blocked('lost lease')

            self.options['guard'] = guard
            with self.assertRaisesRegex(Blocked, 'lost lease'):
                action()

    def test_zero_progress_write_fails_closed(self):
        class Stalled(BytesIO):
            def write(self, data):
                return 0

        with self.assertRaises(Blocked):
            seal_cold(BytesIO(self.data), Stalled(), public_pem=self.public, **self.options)

    def test_guard_cannot_change_expected_digest_during_capture(self):
        changed = b'x' + self.data[1:]
        out = BytesIO()

        def guard():
            if out.tell():
                self.evidence['sha256'] = hashlib.sha256(changed).hexdigest()

        self.options['guard'] = guard
        with self.assertRaises(Blocked):
            seal_cold(BytesIO(changed), out, public_pem=self.public, **self.options)

    def test_guest_requires_one_intact_member_matching_original_length_and_digest(self):
        import gzip

        original = self.evidence
        member = gzip.compress(self.data)
        for payload in (member, member + b'x', member + gzip.compress(b''), member[:-1],
                        member[:-8] + bytes(8), gzip.compress(self.data[:-1]),
                        gzip.compress(self.data + b'x'), gzip.compress(b'x' + self.data[1:])):
            self.data = payload
            packed = dict(original, compression='gzip', original=original, name='cold.tar',
                          archive=[*original['archive'][:5], len(payload), *original['archive'][6:]],
                          sha256=hashlib.sha256(payload).hexdigest())
            self.options['evidence'] = packed
            data, receipt = self.seal()
            if payload == member:
                self.assertEqual(self.verify(data), receipt)
                with self.assertRaises(Blocked):
                    self.verify(data, evidence=dict(packed, original=dict(original, volumes=2)))
            else:
                with self.assertRaises(Blocked):
                    self.verify(data)
