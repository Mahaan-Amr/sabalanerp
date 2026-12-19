"""Synthetic kernel and package-manager boundaries only."""
import json
import subprocess
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from docker_engine_controller import Blocked
from native_engine_packages import NativeEnginePackages


class Packages(unittest.TestCase):
    def setUp(self):
        self.host = self.enterContext(patch('native_engine_packages._Linux')).return_value
        self.host.inventory.return_value = inventory('29.2.1')
        self.enterContext(patch('native_engine_packages._cache_packages'))
        self.launch = self.enterContext(patch('subprocess.Popen'))
        self.launch.return_value.pid = 111
        self.launch.return_value.wait.return_value = 0
        self.run = self.enterContext(patch('subprocess.run'))
        self.run.return_value.stderr = b''
        self.enterContext(patch('tempfile.NamedTemporaryFile'))
        self.enterContext(patch('tempfile.TemporaryDirectory')).return_value.__enter__.return_value = '/run/empty'
        self.journal = SimpleNamespace(operation='test')
        self.adapter = NativeEnginePackages(self.journal, None, Path('/root/staged'))

    def test_preflight_rejects_replaced_installed_postinst(self):
        self.host.scripts.return_value = {'postinst': b'known'}
        self.host.installed.return_value = {'postinst': b'changed'}
        with self.assertRaises(Blocked):
            self.adapter.preflight('29.10.2')
        self.launch.assert_not_called()

    def test_preflight_refuses_containerd_hold_even_on_reverse(self):
        self.host.inventory.return_value = inventory('29.10.2') | {'containerd.io': ('hold ok installed', '2.1.5')}
        self.host.installed.return_value = self.host.scripts.return_value = {}
        self.host.review.return_value = {}
        with self.assertRaises(Blocked):
            self.adapter.preflight('29.2.1')

    def test_partial_or_stale_journal_never_starts_apt(self):
        self.host.history.return_value = [dict(operation='test', phase='FORWARD_INTENT')]
        with self.assertRaises(Blocked):
            self.adapter.install('29.10.2')
        self.launch.assert_not_called()

    def test_stale_gate_digest_blocks_launch(self):
        with self.assertRaises(Blocked):
            self.exercise('a'*64)
        self.launch.assert_not_called()

    def exercise(self, digest='776bce88e616f46969e351c6c30df07e4230e47787385beb7618e4324d2028f5'):
        from docker_engine_controller import _replace_engine
        history = []

        def record(phase, **data):
            history.append(dict(phase=phase, operation='test', **data))

        self.history = history
        self.journal.record = record
        record('BEGIN')
        self.host.history.return_value = history
        self.host.review.return_value = {'packageCount': 6}
        self.host.installed.return_value = self.host.scripts.return_value = {}
        self.host.inventory.side_effect = [
            inventory('29.2.1'), inventory('29.2.1'), inventory('29.10.2'),
            inventory('29.10.2'), inventory('29.10.2'), inventory('29.2.1')]

        def activate(journal, supervisor):
            self.adapter.supervisor = supervisor
            record('NATIVE_FENCE_INTENT')

        site = SimpleNamespace(ownership=lambda: (1, 2, 3), verify_fence=lambda: ('a', 'b'),
                               evidence=lambda *args: digest, install=self.adapter.install,
                               unchanged_release=lambda version: version == '29.2.1',
                               reopen=lambda **kw: kw['transfer'](lambda: 'b'*64))
        return _replace_engine(self.journal, site, activate)

    def test_package_drift_between_simulation_and_launch_blocks_install(self):
        def drift(*args, **kwargs):
            self.host.inventory.side_effect = None
            self.host.inventory.return_value = inventory('29.2.1') | {'containerd.io': ('install ok installed', '2.1.6')}
            return SimpleNamespace(stderr=b'', stdout=b'plan')
        self.run.side_effect = drift
        with self.assertRaises(Blocked):
            self.exercise()
        self.launch.assert_not_called()

    def test_lost_cold_closure_after_simulation_blocks_install(self):
        self.host.cold.side_effect = [None, Blocked('containerd resumed')]
        with self.assertRaises(Blocked):
            self.exercise()
        self.launch.assert_not_called()

    def test_nonzero_exit_cannot_authorize_blind_reverse(self):
        self.launch.return_value.wait.return_value = 100
        with self.assertRaises(Blocked):
            self.exercise()
        self.assertEqual(self.launch.call_count, 1)
        self.assertEqual(self.history[-1]['phase'], 'CONTROLLED_RECOVERY')

    def test_timeout_observes_original_exit_without_killing_or_reversing(self):
        child = self.launch.return_value
        child.returncode = None
        observations = []
        def wait(timeout=None):
            observations.append((timeout, self.history[-1]['phase']))
            if len(observations) < 3:
                raise subprocess.TimeoutExpired('apt', timeout)
            return 0
        child.wait.side_effect = wait
        with self.assertRaises(Blocked):
            self.exercise()
        self.assertEqual(self.launch.call_count, 1)
        child.kill.assert_not_called()
        self.assertEqual(len(observations), 3)
        self.assertTrue(all(0 < t <= 10 and phase == 'CONTROLLED_RECOVERY'
                            for t, phase in observations[1:]))
        self.assertNotIn('REVERSE_INTENT', [row['phase'] for row in self.history])
        self.assertIn('PACKAGE_LATE_EXIT', [row['phase'] for row in self.history])
        self.assertEqual(self.history[-1]['phase'], 'CONTROLLED_RECOVERY')

    def test_startup_journal_matches_both_native_probe_boundaries(self):
        fixture = Path(__file__).resolve().parents[2] / 'backend/src/services/__tests__/engineJournal.json'
        expected = json.loads(fixture.read_text())
        self.assertEqual(self.exercise(), 'ROLLED_BACK')
        phases = [row['phase'] for row in self.history]
        self.assertEqual(phases[:phases.index('TARGET_FAILED')], expected['forward'])
        self.assertEqual(phases[:phases.index('REOPEN_INTENT')], expected['forward'] + expected['rollback'])

    def test_exact_upgrade_and_single_verified_reverse(self):
        self.assertEqual(self.exercise(), 'ROLLED_BACK')
        self.assertEqual(self.launch.call_args.kwargs['env']['NEEDRESTART_SUSPEND'], '1')
        forward, reverse = [call.args[0] for call in self.launch.call_args_list]
        for command, version in ((forward, '29.10.2'), (reverse, '29.2.1')):
            self.assertIn('Dir::Cache::archives=/run/empty', command)
            self.assertIn('Dir::Etc::sourceparts=/run/empty', command)
            self.assertIn('Dir::Etc::sourcelist=/dev/null', command)
            self.assertIn('--no-download', command)
            self.assertIn('--no-remove', command)
            self.assertEqual(command[-3:], [str(Path('/root/staged') /
                f'{name}_{version}-1~ubuntu.24.04~noble_amd64.deb')
                for name in ('docker-ce', 'docker-ce-cli', 'docker-ce-rootless-extras')])
        self.assertNotIn('--allow-downgrades', forward)
        self.assertIn('--allow-downgrades', reverse)


def inventory(version):
    return {name: ('install ok installed', '5:' + version + '-1~ubuntu.24.04~noble')
            for name in ('docker-ce', 'docker-ce-cli', 'docker-ce-rootless-extras')} | {
                'containerd.io': ('install ok installed', '2.1.5')}


class NativeBoundary(unittest.TestCase):
    def test_unprotected_caller_has_no_install_path(self):
        packages = NativeEnginePackages(None, None, Path('/root/staged'))
        with self.assertRaises(Blocked):
            packages.install('29.10.2')
