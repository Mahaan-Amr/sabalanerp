"""Synthetic journal, service manager and private temporary Linux filesystem."""
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from docker_engine_controller import Blocked, Journal
from native_engine_masks import NativeEngineMasks

PREFIX = """owner-outage-and-vendor-coverage both-storage-hosts signed-package-chain
    29.2.1-runtime-and-immutable-release no-foreign-workloads native-serving-and-recovery
    pg-and-control-plane-independent reverse-compatibility observer-readiness NATIVE_FENCE_INTENT
    independent-fence inhibit-workers-and-auto-restarts drain-writers assert-native-closed
    fresh-encrypted-checkpoint local-decrypt-and-readiness
    independent-full-readback-manifest-archive-sidecars""".split()
UNITS = ('docker.service', 'docker.socket', 'containerd.service')


@unittest.skipUnless(os.name == 'posix' and os.getuid() == 0, 'Linux root fixture')
class Masks(unittest.TestCase):
    def setUp(self):
        import json
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.units = root / 'etc/systemd/system'
        self.policy = root / 'usr/sbin/policy-rc.d'
        self.units.mkdir(parents=True)
        self.policy.parent.mkdir(parents=True)
        self.journal = self.enterContext(Journal(root, 'test'))
        self.enterContext(patch('native_engine_masks.ROOT', root))
        self.host = self.enterContext(patch('native_engine_masks._Linux')).return_value
        self.host.history.side_effect = lambda j, s: [
            json.loads(row) for row in j.path.read_bytes().splitlines()]
        self.command = self.enterContext(patch('subprocess.run'))
        self.command.side_effect = self.systemctl
        self.adapter = NativeEngineMasks(self.journal, object())

    def systemctl(self, argv, **kwargs):
        self.assertEqual(argv[0], '/usr/bin/systemctl')
        if argv[1] == 'daemon-reload':
            return
        self.assertEqual(argv[1], 'show')
        unit = argv[-1]
        self.assertIn(unit, UNITS)
        if (self.units / unit).is_symlink():
            state = 'LoadState=masked\nFragmentPath=/dev/null'
        else:
            state = f'LoadState=loaded\nFragmentPath=/usr/lib/systemd/system/{unit}'
        from types import SimpleNamespace
        return SimpleNamespace(stdout=(state + '\nDropInPaths=\n').encode())

    def record(self, phases):
        for phase in phases:
            self.journal.record(phase, sha256='a'*64)

    def test_mask_receipt_requires_three_persistent_masks_and_deny_policy(self):
        self.record(PREFIX)
        digest = self.adapter.apply()
        self.assertRegex(digest, '^[a-f0-9]{64}$')
        self.assertEqual(set(self.units.iterdir()), {self.units / name for name in UNITS})
        for path in self.units.iterdir():
            self.assertEqual(os.readlink(path), '/dev/null')
        self.assertEqual(self.policy.read_bytes(), b'#!/bin/sh\nexit 101\n')
        self.assertTrue(os.access(self.policy, os.X_OK))
        self.assertEqual(sum(call.args[0][1] == 'daemon-reload'
                             for call in self.command.call_args_list), 1)

    def test_missing_writer_drain_blocks_before_any_change(self):
        self.record([phase for phase in PREFIX if phase != 'drain-writers'])
        with self.assertRaises(Blocked):
            self.adapter.apply()
        self.command.assert_not_called()

    def test_existing_override_blocks_before_policy_creation(self):
        self.record(PREFIX)
        (self.units / 'docker.socket.d').mkdir()
        with self.assertRaises(Blocked):
            self.adapter.apply()
        self.assertFalse(self.policy.exists())

    def installed(self, version='29.10.2'):
        self.journal.record('mask-units-and-package-hooks', sha256=self.adapter.apply())
        self.record(['stop-engine-and-socket'])
        if version == '29.10.2':
            self.record(['cold-state-independent-recovery', 'both-storage-hosts',
                         'reverify-six-and-roundtrip', 'FORWARD_INTENT'])
            verified = 'PACKAGES_FORWARD_VERIFIED'
        else:
            self.record(['checkpoint-still-valid-and-no-later-writes',
                         'verify-cold-state-and-original-release', 'both-storage-hosts',
                         'reverify-six-and-installed-target-reverse', 'REVERSE_INTENT'])
            verified = 'PACKAGES_REVERSE_VERIFIED'
        self.journal.record('PACKAGE_STARTED', version=version, sha256='a'*64)
        self.journal.record('PACKAGE_PID', pid=123)
        self.journal.record('PACKAGE_EXIT', status=0)
        self.journal.record(verified)

    def test_only_verified_install_and_restore_can_release_owned_masks(self):
        self.record(PREFIX)
        self.installed()
        self.adapter.remove('29.10.2')
        self.record(['TARGET_FAILED', 'drain-writers', 'assert-native-closed'])
        self.installed('29.2.1')
        with self.assertRaises(Blocked):
            self.adapter.remove('29.2.1')
        self.assertTrue(self.policy.exists())
        self.record(['restore-compatible-cold-state-and-configuration'])
        self.adapter.remove('29.2.1')
        self.assertEqual(list(self.units.iterdir()), [])
        self.assertFalse(self.policy.exists())

    def test_replaced_policy_keeps_every_mask(self):
        self.record(PREFIX)
        self.installed()
        other = self.policy.with_suffix('.other')
        other.write_bytes(self.policy.read_bytes())
        other.chmod(0o755)
        other.replace(self.policy)
        with self.assertRaises(Blocked):
            self.adapter.remove('29.10.2')
        self.assertEqual(len(list(self.units.iterdir())), 3)

    def test_new_runtime_mask_blocks_cleanup_before_any_unlink(self):
        self.record(PREFIX)
        self.installed()
        runtime = self.journal.root / 'run/systemd/system'
        runtime.mkdir(parents=True)
        (runtime / 'docker.service').symlink_to('/dev/null')
        with self.assertRaises(Blocked):
            self.adapter.remove('29.10.2')
        self.assertEqual(len(list(self.units.iterdir())), 3)

    def test_lost_guard_before_reload_leaves_policy_and_no_receipt(self):
        self.record(PREFIX)
        history = self.host.history.side_effect

        def guard(journal, supervisor):
            if len(list(self.units.iterdir())) == 3:
                raise Blocked()
            return history(journal, supervisor)
        self.host.history.side_effect = guard
        with self.assertRaises(Blocked):
            self.adapter.apply()
        self.assertTrue(self.policy.exists())
        self.assertTrue(all(call.args[0][1] == 'show' for call in self.command.call_args_list))

    def test_existing_policy_is_never_replaced(self):
        self.record(PREFIX)
        self.policy.write_bytes(b'local policy')
        with self.assertRaises(Blocked):
            self.adapter.apply()
        self.assertEqual(self.policy.read_bytes(), b'local policy')
        self.assertEqual(list(self.units.iterdir()), [])
