import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('storage', Path(__file__).with_name('storage-native.py'))
storage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(storage)


class NativeRetention(unittest.TestCase):
    def test_only_exact_live_native_arm_can_protect_serving_images(self):
        fleet = {name: dict(container=letter * 64, image='sha256:' + letter * 64)
                 for name, letter in zip(('backend', 'frontend', 'nginx'), 'abc')}
        database = dict(systemIdentifier='123', databaseOid='42', dataDirectory=str(storage.pg.DATA))
        release = dict(system='123', oid='42', native=dict(postgres=database))
        pin = dict(release=release, fleet=fleet, activeSha256='d' * 64)
        encode = storage.host.owner.encode
        observed = (storage.pg.DATA, 'a' * 64, 'b' * 64)
        def evidence(current=pin, registered=pin, raw=encode(pin), names=(), live=observed):
            return storage.retention_evidence(current, registered, raw, names, live)
        self.assertEqual(evidence(), (storage.host.pin_digest(pin), *[row['image'] for row in fleet.values()]))
        for change in (dict(registered=None, raw=None), dict(raw=encode(pin) + b' '),
                       dict(registered=dict(pin, activeSha256='e' * 64)),
                       dict(names=['runtime-recovery-closed.json']),
                       dict(live=(storage.pg.DATA, 'f' * 64, 'b' * 64))):
            with self.subTest(change=change), self.assertRaises(RuntimeError):
                evidence(**change)
        for changed in (dict(system='456'), dict(oid='77'), dict(native=None)):
            other = dict(pin, release=dict(release, **changed))
            with self.subTest(changed=changed), self.assertRaises(RuntimeError):
                evidence(other, other, encode(other))

    def test_retirement_requires_complete_pinned_rollback_images(self):
        images = {name: 'sha256:' + letter * 64
                  for name, letter in zip(('backend', 'frontend', 'nginx', 'postgres'), 'abcd')}
        self.assertEqual(storage.rollback_images(images), tuple(images.values()))
        for invalid in [dict(images, postgres='postgres:latest'), dict(images, inquiry=None),
                        dict(images, frontend=None), dict(images, extra=images['postgres']), {}]:
            with self.assertRaises(RuntimeError):
                storage.rollback_images(invalid)

    def test_completed_rollback_identity_is_queried_under_the_same_database_pin(self):
        from unittest.mock import patch
        release = dict(system='123', oid='42', operation='deploy-test', commit='a' * 40)
        identity = dict(systemIdentifier='123', databaseOid='42', operator='reader', database='sabalanerp')
        images = {name: 'sha256:' + letter * 64
                  for name, letter in zip(('backend', 'frontend', 'nginx', 'postgres'), 'abcd')}
        with patch.object(storage.pg, 'verify', return_value=identity) as verify, patch('subprocess.run') as query:
            query.return_value.stdout = storage.json.dumps(images).encode()
            self.assertEqual(storage.completed_rollback(release), tuple(images.values()))
            self.assertIn(b'BEGIN READ ONLY', query.call_args.kwargs['input'])
            verify.side_effect = [identity, dict(identity, databaseOid='43')]
            with self.assertRaises(RuntimeError):
                storage.completed_rollback(release)

    def test_retention_cli_refuses_unlocked_observer(self):
        import subprocess
        import sys
        result = subprocess.run([sys.executable, '-IB', storage.__file__, '--retention'],
                                capture_output=True, close_fds=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b'')
        self.assertEqual(result.stderr.strip(), b'STORAGE_NATIVE_AUTHORITY_UNPROVEN')
