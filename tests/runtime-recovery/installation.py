import importlib.util
from pathlib import Path
import tempfile
import unittest

root = Path(__file__).resolve().parents[2] / 'deploy'
spec = importlib.util.spec_from_file_location('host', root / 'scripts/same-release-host.py')
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)


class Installation(unittest.TestCase):
    def test_stage_does_not_replace_a_foreign_unit_or_scripts(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / 'runtime.socket'
            host.stage({target: b'qualified'})
            host.stage({target: b'qualified'})
            with self.assertRaises(RuntimeError):
                host.stage({target: b'different'})
            self.assertEqual(target.read_bytes(), b'qualified')

    def test_listener_must_be_enabled_active_and_load_unmodified_units(self):
        socket = dict(LoadState='loaded', FragmentPath='/etc/systemd/system/sabalan-runtime.socket',
                      DropInPaths='', NeedDaemonReload='no', ActiveState='active', SubState='listening',
                      UnitFileState='enabled')
        service = dict(socket, FragmentPath='/etc/systemd/system/sabalan-runtime@.service',
                       UnitFileState='static', ActiveState='inactive', SubState='dead')
        host.verify_units(socket, service)
        for key, value in dict(DropInPaths='/etc/override', NeedDaemonReload='yes',
                               UnitFileState='disabled', SubState='dead', FragmentPath='/tmp/other').items():
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                host.verify_units(dict(socket, **{key: value}), service)
        with self.assertRaises(RuntimeError):
            host.verify_units(socket, dict(service, DropInPaths='changed'))

    def test_only_completed_retirement_can_explain_a_drain(self):
        receipt = dict(format='sabalan-retired-inquiry-archive/v1', deploymentId='deploy-retirement',
                       archiveSha256='a'*64, rollbackCheckpointSha256='b'*64, plaintextSqliteSha256='c'*64,
                       remoteFingerprint=dict(size=64, mtimeMs=2000))
        observation = dict(deploymentId='deploy-retirement', archiveSha256='a'*64, checksum='b'*64, completed=2500)
        host.verify_retirement(receipt, observation, 1000)
        for key in observation:
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                host.verify_retirement(receipt, dict(observation, **{key: 1}), 1000)
        with self.assertRaises(RuntimeError):
            host.require_normal({'inquiry-stopped'}, dict(mode='NORMAL', updatedAt='2026-01-01T00:00:00Z'))

    def test_readiness_distinguishes_unarmed_exact_and_stale_authority(self):
        pin = dict(activeSha256='a'*64, release=dict(commit='b'*40))
        self.assertEqual(host.readiness(pin, None, set()), 'READY_UNARMED')
        self.assertEqual(host.readiness(pin, pin, set()), 'ARMED')
        with self.assertRaises(RuntimeError):
            host.readiness(pin, dict(pin, fleet={}), set())
        with self.assertRaises(RuntimeError):
            host.readiness(pin, pin, {'runtime-recovery-closed.json'})

    def test_activation_permits_the_shipped_peer_directory_but_no_stale_endpoint(self):
        names = {path.name for path in (root / 'runtime-peer').iterdir()}
        host.verify_peer_names(names, listening=False)
        host.verify_peer_names(names | {'owner.sock'}, listening=True)
        for extra in ('owner.sock', 'other'):
            with self.assertRaises(RuntimeError):
                host.verify_peer_names(names | {extra}, listening=False)

    def test_arm_requires_exact_reviewed_observation(self):
        pin = dict(activeSha256='a'*64, fleet={'backend': 'original'})
        digest = host.pin_digest(pin)
        host.verify_review(pin, digest)
        with self.assertRaises(RuntimeError):
            host.verify_review(dict(pin, fleet={'backend': 'replacement'}), digest)

    def test_interrupted_engine_maintenance_prevents_recovery(self):
        for name in ('engine.active', 'erp-blue-green', 'system-recovery-backup-active.json'):
            with self.subTest(name=name), self.assertRaises(RuntimeError):
                host.require_host_idle({name}, set())
        host.require_host_idle({'engine-archived.jsonl'}, set())
