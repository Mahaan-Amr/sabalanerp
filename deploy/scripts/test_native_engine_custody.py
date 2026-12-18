import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from cryptography.hazmat.primitives import serialization as s
from cryptography.hazmat.primitives.asymmetric import ed25519, rsa

from docker_engine_controller import Blocked
import native_engine_custody as custody
from native_engine_admission import NativeEngineAdmission, _digest, _encode


@unittest.skipUnless(hasattr(os, 'geteuid') and os.geteuid() == 0, 'Linux root fixture')
class CustodyTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(dir='/root')))
        self.enterContext(patch.object(custody, 'ROOT', self.root))
        self.enterContext(patch.object(custody, 'RUNTIME', self.root))
        self.enterContext(patch.object(custody, 'ENV', self.root/'env'))
        self.lock = self.enterContext(patch.object(custody, '_lock', return_value=(1, 2)))
        self.admission = NativeEngineAdmission('op', 'release', 'a'*40)
        self.enterContext(patch.object(self.admission, 'settings', return_value={}))
        self.admission.pin = 'b'*64
        def put(name, data):
            path = self.root/name
            path.write_bytes(data)
            path.chmod(0o600)
            return _digest(data)
        def identity(name):
            key = ed25519.Ed25519PrivateKey.generate()
            return put(name, key.private_bytes(s.Encoding.PEM, s.PrivateFormat.OpenSSH, s.NoEncryption()))
        host = ed25519.Ed25519PrivateKey.generate().public_key()
        hosts = b'backup ' + host.public_bytes(s.Encoding.OpenSSH, s.PublicFormat.OpenSSH) + b'\n'
        public = rsa.generate_private_key(65537, 2048).public_key()
        put('engine-public.pem', public.public_bytes(s.Encoding.PEM, s.PublicFormat.SubjectPublicKeyInfo))
        identity('backup')
        identity('ops')
        put('env', (f'DEPLOYMENT_BACKUP_HOST=backup\nDEPLOYMENT_BACKUP_SSH_KEY_FILE={self.root}/backup\n'
                    f'DEPLOYMENT_BACKUP_OPERATIONS_SSH_KEY_FILE={self.root}/ops\n').encode())
        self.policy = dict(format='sabalan-engine-custody/v1', operation='op', admission=self.admission.pin,
                           host='backup', port=22, timeout=3600, transfer=identity('engine-transfer'),
                           verifier=identity('engine-verifier'), knownHosts=put('engine-known_hosts', hosts),
                           pin=_digest(public.public_bytes(s.Encoding.DER, s.PublicFormat.SubjectPublicKeyInfo)))
        self.save = lambda: put('engine-custody.json', _encode(self.policy))
        self.save()

    def test_locked_policy_supplies_separate_endpoints_before_scratch_allocation(self):
        plan = custody.NativeEngineCustody(self.admission)
        self.assertEqual(plan.transfer['user'], 'sabalan-engine-transfer')
        self.assertEqual(plan.verifier['user'], 'sabalan-engine-verifier')
        self.assertEqual(plan.pin, self.policy['pin'])
        self.assertFalse((self.root/'recovery-op').exists())
        with self.assertRaises(TypeError):
            plan.transfer['user'] = 'root'

    def test_enrollment_cannot_reuse_existing_backup_or_other_engine_identity(self):
        for name in ('backup', 'ops', 'engine-verifier'):
            data = (self.root/name).read_bytes()
            (self.root/'engine-transfer').write_bytes(data)
            self.policy['transfer'] = _digest(data)
            self.save()
            with self.subTest(name=name), self.assertRaises(Blocked):
                custody.NativeEngineCustody(self.admission)

    def test_scratch_is_private_single_use_and_pinned(self):
        plan = custody.NativeEngineCustody(self.admission)
        self.assertIs(plan.open('op'), plan)
        self.assertEqual(plan.directory, self.root/'recovery-op')
        self.assertEqual(plan.directory.stat().st_mode & 0o777, 0o700)
        plan.check()
        with self.assertRaises(Blocked):
            custody.NativeEngineCustody(self.admission).open('op')
        plan.directory.rename(self.root/'retained')
        plan.directory.mkdir(0o700)
        with self.assertRaises(Blocked):
            plan.check()

    def test_lock_loss_deadline_or_enrollment_drift_latches_failure_before_allocation(self):
        for failure in ('lock', 'deadline', 'transfer', 'verifier', 'policy', 'known_hosts'):
            with self.subTest(failure=failure):
                plan = custody.NativeEngineCustody(self.admission)
                if failure == 'lock':
                    self.lock.return_value = (1, 3)
                elif failure == 'deadline':
                    with patch.object(custody.time, 'monotonic', return_value=plan.deadline), self.assertRaises(Blocked):
                        plan.check()
                else:
                    path = self.root/('engine-custody.json' if failure == 'policy' else 'engine-'+failure)
                    path.chmod(0o644)
                    path.chmod(0o600)
                with self.assertRaises(Blocked):
                    plan.check()
                self.lock.return_value = (1, 2)
                with self.assertRaises(Blocked):
                    plan.open('op')
                self.assertFalse((self.root/'recovery-op').exists())

    def test_decryption_key_must_not_be_an_ssh_identity_on_this_host(self):
        private = rsa.generate_private_key(65537, 2048)
        public = private.public_key()
        (self.root/'engine-public.pem').write_bytes(public.public_bytes(
            s.Encoding.PEM, s.PublicFormat.SubjectPublicKeyInfo))
        self.policy['pin'] = _digest(public.public_bytes(s.Encoding.DER, s.PublicFormat.SubjectPublicKeyInfo))
        (self.root/'backup').write_bytes(private.private_bytes(
            s.Encoding.PEM, s.PrivateFormat.OpenSSH, s.NoEncryption()))
        self.save()
        with self.assertRaises(Blocked):
            custody.NativeEngineCustody(self.admission)

    def test_wrong_operation_admission_host_key_or_unbounded_policy_blocks(self):
        for field, value in [('operation', 'other'), ('admission', 'f'*64), ('host', 'other'),
                             ('pin', 'a'*64), ('knownHosts', 'b'*64), ('timeout', 86401),
                             ('timeout', True), ('port', 2222), ('user', 'root')]:
            with self.subTest(field=field), patch.dict(self.policy, {field: value}):
                self.save()
                with self.assertRaises(Blocked):
                    custody.NativeEngineCustody(self.admission)
        self.save()
        with self.assertRaises(Blocked):
            custody.NativeEngineCustody(self.admission).open('other')
        self.assertFalse((self.root/'recovery-other').exists())
