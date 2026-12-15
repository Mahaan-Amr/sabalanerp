import hashlib
import importlib.util
import json
import os
import subprocess
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[2] / 'deploy/scripts'


def load(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / (name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


owner = load('backend-runtime-owner')
policy = load('local-compose-reboot')


class LocalComposeReboot(unittest.TestCase):
    old_boot = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    boot = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    instance = '1' * 48
    lock = SimpleNamespace(st_dev=12, st_ino=34)
    filesystem = 'deadbeef'
    active = dict(format='sabalan-runtime-native/v1', phase='ACTIVE', role='standalone',
                  localBootRecovery=policy.SCOPE, instanceId=instance, namespace='sabalan-rt-' + instance,
                  clusterIdentifier='123', initialDatabase=dict(name='sabalanerp', oid='456'),
                  connection=dict(host='postgres', port=5432, user='postgres'),
                  commandSha256=hashlib.sha256(owner.encode(policy.START_COMMAND)).hexdigest(),
                  guardian=dict(bootId=old_boot, pid=1, pidNamespace='pid:[100]', startTicks='1234'),
                  lock=dict(device='12', inode='34'))

    def receipt(self, claim=None, boot=None, lock=None):
        claim = self.active if claim is None else claim
        return policy.receipt(claim, owner.encode(claim), boot or self.boot, lock or self.lock,
                              self.filesystem)

    def test_records_abandonment_of_exact_previous_boot(self):
        receipt = self.receipt()
        self.assertEqual(receipt['activeSha256'], hashlib.sha256(owner.encode(self.active)).hexdigest())
        self.assertEqual(receipt['phase'], 'ABANDONED_ON_VM_REBOOT')
        self.assertFalse(receipt['nativeReaped'])
        self.assertFalse(receipt['externalEffectsCompleted'])
        self.assertFalse(receipt['productionAdmission'])

    @unittest.skipUnless(sys.platform == 'linux', 'the native owner requires Linux')
    def test_production_restart_alerts_and_preserves_claim_even_with_local_flags(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'deployment-runtime-native.json'
            raw = owner.encode(self.active)
            owner.write_exclusive(path, raw)
            env = dict(PATH=os.environ['PATH'], NODE_ENV='production', RECOVERY_COORDINATION_DIR=root,
                       LOCAL_NATIVE_BOOT_RECOVERY='1', COMPOSE_PROJECT_NAME='sabalanerp-local',
                       BACKEND_CONTROL_LOCK_FD='9', DEPLOYMENT_RELEASE_ID='private-release-label',
                       BACKEND_CONTROL_LOCK_FILE=str(Path(root) / 'deployment-runtime-control.lock'))
            result = subprocess.run(['sh', '-ec',
                'umask 077; exec 9>>"$BACKEND_CONTROL_LOCK_FILE"; flock -n 9; exec "$@"',
                'owner', sys.executable, ROOT / 'backend-runtime-owner.py', *policy.START_COMMAND],
                capture_output=True, timeout=5, env=env)
            self.assertEqual(result.returncode, 75)
            alert = json.loads(result.stderr.splitlines()[0])
            self.assertEqual(alert['event'], 'RUNTIME_INTERRUPTION_BLOCKED')
            self.assertEqual(alert['activeSha256'], hashlib.sha256(raw).hexdigest())
            self.assertFalse(alert['externalHoldsVerified'])
            self.assertNotIn(b'private-release-label', result.stderr)
            self.assertEqual(path.read_bytes(), raw)
            self.assertEqual(len(os.listdir(root)), 2)

    def test_ineligible_claims_remain_active(self):
        for change in (
            dict(localBootRecovery=None), dict(role='control'), dict(phase='QUIESCENT'),
            dict(commandSha256='0' * 64), dict(onlineScope={}), dict(captureGate={}),
            dict(namespace='unowned'), dict(initialDatabase=dict(name='alternate', oid='456')),
            dict(connection=dict(host='other', port=5432, user='postgres')),
        ):
            with self.subTest(change=change), self.assertRaises(RuntimeError):
                self.receipt(dict(self.active, **change))
        with self.assertRaises(RuntimeError):
            self.receipt(boot=self.old_boot)
        with self.assertRaises(RuntimeError):
            self.receipt(lock=SimpleNamespace(st_dev=12, st_ino=35))

    def test_device_renumbering_requires_filesystem_continuity(self):
        renumbered = SimpleNamespace(st_dev=56, st_ino=34)
        claim = dict(self.active, localLockFilesystemId=self.filesystem)
        self.assertEqual(self.receipt(claim, lock=renumbered)['observedLock'],
                         dict(device='56', inode='34', filesystemId=self.filesystem))
        with self.assertRaises(RuntimeError):
            self.receipt(dict(claim, localLockFilesystemId='other'), lock=renumbered)
        with self.assertRaises(RuntimeError):
            self.receipt(dict(claim, localLockFilesystemId='other'))

    def test_legacy_device_renumbering_requires_exact_host_observation(self):
        renumbered = SimpleNamespace(st_dev=56, st_ino=34)
        digest = hashlib.sha256(owner.encode(self.active)).hexdigest()
        proof = f'{digest}:{self.boot}:{self.filesystem}:56:34'
        with patch.dict(os.environ, {}, clear=True), self.assertRaises(RuntimeError):
            self.receipt(lock=renumbered)
        with patch.dict(os.environ, LOCAL_NATIVE_BOOT_LEGACY_LOCK_PROOF=proof):
            self.assertEqual(self.receipt(lock=renumbered)['observedLock']['device'], '56')
            stale_boot = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
            with self.assertRaises(RuntimeError):
                self.receipt(boot=stale_boot, lock=renumbered)
            with self.assertRaises(RuntimeError):
                self.receipt(lock=SimpleNamespace(st_dev=56, st_ino=35))

    def test_database_observation_has_to_match_and_be_quiet(self):
        receipt = self.receipt()
        quiet = dict(system='123', sourceOid='456', sessions=0, allTagged=0, prepared=0)
        policy.assert_same_database(receipt, quiet)
        for key, value in dict(system='999', sourceOid='999', sessions=1, allTagged=1, prepared=1).items():
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                policy.assert_same_database(receipt, dict(quiet, **{key: value}))

    def test_unmarked_owner_requires_host_observation_and_two_verified_history_links(self):
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root)
            history = directory / 'deployment-runtime-history'
            history.mkdir(mode=0o700)
            unmarked = dict(self.active)
            del unmarked['localBootRecovery']

            def close(record, digit):
                instance = digit * 48
                active = dict(record, instanceId=instance, namespace='sabalan-rt-' + instance)
                raw = owner.encode(dict(active, phase='QUIESCENT', nativeReaped=True, databaseQuiet=True,
                    nativeStatus=0, stoppedBySignal=True, activeClaimSha256=hashlib.sha256(owner.encode(active)).hexdigest()))
                sha = hashlib.sha256(raw).hexdigest()
                owner.write_exclusive(history / (sha + '.json'), raw)
                return sha

            anchor = close(dict(self.active, localLockFilesystemId=self.filesystem), '2')
            middle = close(dict(unmarked, previousSha256=anchor), '3')

            def recover(link, proof=True):
                claim = dict(unmarked, previousSha256=link)
                raw = owner.encode(claim)
                observed = f'{hashlib.sha256(raw).hexdigest()}:{self.boot}:{self.filesystem}:12:34'
                with patch.dict(os.environ, LOCAL_NATIVE_BOOT_LEGACY_LOCK_PROOF=observed if proof else ''):
                    return policy.receipt(claim, raw, self.boot, self.lock, self.filesystem, directory, owner.read_state)

            self.assertEqual(recover(middle)['localHistorySha256'], [middle, anchor])
            with self.assertRaises(RuntimeError):
                recover(middle, False)
            with self.assertRaises(RuntimeError):
                recover(close(dict(unmarked, previousSha256=middle), '4'))
            with self.assertRaises(RuntimeError):
                recover(close(dict(unmarked, previousSha256=anchor, onlineScope={}), '5'))
            (history / (anchor + '.json')).write_bytes((history / (middle + '.json')).read_bytes())
            with self.assertRaises(RuntimeError):
                recover(middle)

    def test_coordination_has_to_be_normal_and_without_holds(self):
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root)
            path = directory / 'state.json'
            normal = dict(mode='NORMAL', updatedAt='2026-12-07T06:00:00Z')
            owner.write_exclusive(path, owner.encode(normal))
            policy.assert_normal(directory, owner.read_state)
            for name in (*policy.HOLDS, 'pending-restore.json.operation', '.state-operation.tmp',
                         'deployment-maintenance.json.123.tmp'):
                hold = directory / name
                hold.symlink_to(directory / 'missing')
                with self.subTest(name=name), self.assertRaises(RuntimeError):
                    policy.assert_normal(directory, owner.read_state)
                hold.unlink()
            path.unlink()
            with self.assertRaises(RuntimeError):
                policy.assert_normal(directory, owner.read_state)
            owner.write_exclusive(path, owner.encode(dict(normal, mode='MAINTENANCE')))
            with self.assertRaises(RuntimeError):
                policy.assert_normal(directory, owner.read_state)

    def test_database_refuses_pending_recovery_and_migrations(self):
        for answer in (b'f\n', b'', b't\nt\n'):
            with patch.object(policy.subprocess, 'run', return_value=SimpleNamespace(returncode=0, stdout=answer)):
                with self.assertRaises(RuntimeError):
                    policy.assert_idle_database({})
        with patch.object(policy.subprocess, 'run', return_value=SimpleNamespace(returncode=0, stdout=b't\n')) as run:
            policy.assert_idle_database({})
            self.assertEqual(run.call_args.kwargs['env']['PGDATABASE'], 'sabalanerp')
            self.assertIn('rolled_back_at IS NULL', run.call_args.args[0][-1])
            self.assertIn("'RESTORING'", run.call_args.args[0][-1])

    def test_startup_waits_through_postgres_crash_recovery(self):
        recovering = SimpleNamespace(returncode=1)
        unreachable = SimpleNamespace(returncode=2)
        accepting = SimpleNamespace(returncode=0)
        with (patch.object(policy.subprocess, 'run', side_effect=[unreachable, recovering, accepting]) as probe,
              patch.object(policy.time, 'sleep') as sleep):
            policy.wait_for_postgres()
        self.assertEqual(probe.call_count, 3)
        self.assertEqual(sleep.call_count, 2)

    def test_startup_surfaces_an_invalid_readiness_probe(self):
        with (patch.object(policy.subprocess, 'run', return_value=SimpleNamespace(returncode=3)),
              self.assertRaises(RuntimeError)):
            policy.wait_for_postgres()

    @unittest.skipUnless(sys.platform == 'linux', 'the native owner requires Linux')
    def test_owner_preserves_marked_previous_boot_before_launching_child(self):
        boot = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root)
            path = directory / 'deployment-runtime-native.json'
            raw = owner.encode(self.active)
            sha = hashlib.sha256(raw).hexdigest()
            receipt_path = directory / f'deployment-runtime-abandoned-{sha}-{boot}.json'
            owner.write_exclusive(path, raw)
            owner.write_exclusive(directory / 'state.json',
                                  owner.encode(dict(mode='NORMAL', updatedAt='2026-12-07T06:00:00Z')))
            env = dict(RECOVERY_COORDINATION_DIR=root, DATABASE_URL=
                       'postgresql://postgres:local@postgres/sabalanerp?connection_limit=10&pool_timeout=10')
            advisory_open = True
            start_child = owner.subprocess.Popen

            def close_advisory():
                nonlocal advisory_open
                self.assertEqual((directory / 'deployment-runtime-history' / (sha + '.json')).read_bytes(), raw)
                self.assertEqual(json.loads(receipt_path.read_bytes())['phase'], 'ABANDONED_ON_VM_REBOOT')
                self.assertEqual(json.loads(path.read_bytes())['previousSha256'], sha)
                advisory_open = False

            def observe_db(_args, *, env, **_kwargs):
                if env['PGDATABASE'] == 'sabalanerp':
                    return SimpleNamespace(returncode=0, stdout=b't\n')
                observation = dict(system='123', sourceOid='456', sessions=0, allTagged=0, prepared=0, visible=True)
                return SimpleNamespace(returncode=0, stdout=owner.encode(observation))

            def launch(_args, *, env, pass_fds):
                self.assertFalse(advisory_open)
                self.assertEqual(pass_fds, (9,))
                self.assertEqual(env['BACKEND_NATIVE_AUTHORITY_FILE'], str(path))
                return start_child(['sh', '-c', 'exit 0'])

            advisory = SimpleNamespace(stdin=SimpleNamespace(close=close_advisory),
                                       poll=lambda: None if advisory_open else 0, wait=lambda timeout: 0)
            with (patch.dict(os.environ, env, clear=True), patch.object(sys, 'argv', ['owner', *policy.START_COMMAND]),
                  patch.object(owner, 'local_compose_reboot_policy', return_value=policy),
                  patch.object(policy, 'lock_filesystem_id', return_value=self.filesystem),
                  patch.object(owner, 'assert_control_lock', return_value=self.lock),
                  patch.object(owner, 'acquire_local_reboot_advisory', return_value=advisory),
                  patch.object(owner.subprocess, 'run', side_effect=observe_db),
                  patch.object(owner.subprocess, 'Popen', side_effect=launch),
                  patch.object(owner.signal, 'signal'),
                  patch.object(owner.signal, 'pause', side_effect=AssertionError('unexpected native hold'))):
                replacement = SimpleNamespace(st_dev=12, st_ino=35)
                with patch.object(owner, 'assert_control_lock', side_effect=[self.lock, replacement]):
                    with self.assertRaises(RuntimeError):
                        owner.run()
                self.assertEqual(path.read_bytes(), raw)
                self.assertFalse(receipt_path.exists())
                self.assertEqual(owner.run(), 0)
            after = json.loads(path.read_bytes())
            self.assertEqual(after['phase'], 'QUIESCENT')
            self.assertEqual(after['localBootRecovery'], policy.SCOPE)
            self.assertEqual(after['localLockFilesystemId'], self.filesystem)
            self.assertEqual(after['localAbandonmentSha256'], hashlib.sha256(receipt_path.read_bytes()).hexdigest())


if __name__ == '__main__':
    unittest.main()
