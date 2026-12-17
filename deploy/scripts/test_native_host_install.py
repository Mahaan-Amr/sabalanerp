import unittest
from unittest.mock import patch

import native_host_install as install


class HostInstall(unittest.TestCase):
    def test_no_install_from_read_only_review_or_unsupervised_caller(self):
        with patch('subprocess.Popen') as spawn, self.assertRaises(RuntimeError):
            install.install_host_packages(None, None, None, None)
        spawn.assert_not_called()

    def exercise(self, status=0, drift=False, late=False, changed_script=False, orphan=False, busy=False):
        import hashlib
        import json
        import os
        from pathlib import Path
        import tempfile
        from types import SimpleNamespace
        from unittest.mock import Mock
        from docker_engine_controller import Journal, HostOwner, Supervisor
        from test_native_host_packages import PLAN

        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        mask, hook = root / 'nginx.service', root / 'policy-rc.d'
        evidence = dict(verified=True, mutationAllowed=False,
                        simulationSha256=hashlib.sha256(PLAN.encode()).hexdigest(),
                        packages={name: dict(scripts={}) for name in install.review.PINS})
        digest = hashlib.sha256(json.dumps(evidence, sort_keys=True).encode()).hexdigest()
        host = HostOwner(root)
        host.path = root / 'deployment.lock'
        host.fd = 9
        journal = self.enterContext(Journal(root, 'bootstrap'))
        for gate in ('both-storage-hosts', 'signed-host-package-chain', 'host-package-review'):
            journal.record(gate, sha256=digest)
        journal.record('HOST_INSTALL_INTENT')
        supervisor = self.enterContext(Supervisor(lambda: ((1, 2), (43, '123.4', 'postgres', '5678'), 'bootstrap')))
        self.bootstrap = host, journal, supervisor
        child = Mock(pid=47)
        child.wait.return_value = status
        if late:
            import subprocess
            child.wait.side_effect = [subprocess.TimeoutExpired('apt', 600), 0]
        self.enterContext(patch.object(os, 'killpg', create=True,
                                       side_effect=None if orphan else ProcessLookupError))
        for lock in ('lock-frontend', 'lock'):
            (root / lock).touch()
        self.enterContext(patch.object(install, 'DPKG', root, create=True))
        locks = Mock(LOCK_EX=2, LOCK_NB=4)
        if busy:
            locks.lockf.side_effect = [None, BlockingIOError()]
        self.enterContext(patch.dict('sys.modules', fcntl=locks))
        spawn = self.enterContext(patch('subprocess.Popen', return_value=child))
        self.enterContext(patch.multiple(install, STATE=root, MASK=mask, HOOK=hook))
        self.enterContext(patch.object(host, 'check', return_value=(1, 2)))
        self.enterContext(patch.object(install.review, '_lock', return_value=(1, 2)))
        self.enterContext(patch.object(install.review, 'review_host', return_value=evidence))
        self.enterContext(patch.object(install.review, 'verify_directory'))
        self.enterContext(patch.object(install.review, 'review_archive', return_value=dict(scripts={})))
        self.enterContext(patch.object(install, '_sync'))
        self.enterContext(patch.object(install, '_trusted', side_effect=lambda p: SimpleNamespace(
            st_size=p.stat().st_size,
            st_mode=0o600 if p in (journal.path, root / "runtime.raw") else 0o755,
            st_dev=p.stat().st_dev, st_ino=p.stat().st_ino, st_ctime_ns=p.stat().st_ctime_ns)))
        self.enterContext(patch.object(install, '_parents'))
        self.enterContext(patch.object(install, '_mask_identity', return_value=(2, 3)))
        self.enterContext(patch.object(Path, 'symlink_to', lambda p, target: p.write_text(target)))
        self.enterContext(patch.object(os, 'fchmod', create=True))
        self.enterContext(patch.object(install, 'RUNTIME', root))

        from native_engine_packages import _Linux
        scripts = {'postinst': b'changed'} if changed_script else {}
        self.enterContext(patch.object(_Linux, 'installed', return_value=scripts))

        def command(argv, **kwargs):
            output = b''
            if argv[0].endswith('dpkg-query'):
                output = b'base\tamd64\tinstall ok installed\t1\n'
                if spawn.called:
                    for name, (version, arch, _) in install.review.PINS.items():
                        output += f'{name}\t{arch}\tinstall ok installed\t{version}\n'.encode()
                    if drift:
                        output += b'extra\tamd64\tinstall ok installed\t2\n'
            elif 'show' in argv:
                output = b'ActiveState=inactive\nLoadState=masked\nSubState=dead\n'
            elif '--simulate' in argv:
                output = PLAN.encode()
            else:
                self.assertTrue('daemon-reload' in argv or '--audit' in argv)
            return SimpleNamespace(stdout=output, stderr=b'')

        for name, (version, arch, _) in list(install.review.PINS.items()):
            (root / (name + '.deb')).write_bytes(b'deb')
            self.enterContext(patch.dict(install.review.PINS, {name: (version, arch, hashlib.sha256(b'deb').hexdigest())}))
        with patch('subprocess.run', side_effect=command):
            if status or drift or late or changed_script or busy:
                with self.assertRaises(RuntimeError):
                    install.install_host_packages(host, journal, supervisor, root)
            else:
                install.install_host_packages(host, journal, supervisor, root)
        spawn.assert_called_once()
        argv = spawn.call_args.args[0]
        self.assertIn('--no-download', argv)
        self.assertIn('--no-remove', argv)
        self.assertCountEqual([Path(p).name for p in argv[argv.index('install') + 1:]],
                              [name + '.deb' for name in install.review.PINS])
        self.assertEqual(mask.read_text(), '/dev/null')
        self.assertEqual(hook.exists(), late or orphan or busy or status < 0)
        return [json.loads(row)['phase'] for row in journal.path.read_bytes().splitlines()]

    def test_exact_offline_install_leaves_persistent_mask(self):
        self.assertEqual(self.exercise()[-4:], ['HOST_PACKAGE_STARTED', 'HOST_PACKAGE_PID',
                                                'HOST_PACKAGE_EXIT', 'HOST_PACKAGES_VERIFIED'])

    def test_signalled_apt_retains_policy_even_with_clear_group_and_locks(self):
        self.assertEqual(self.exercise(status=-9)[-2:], ['HOST_PACKAGE_EXIT', 'CONTROLLED_RECOVERY'])

    def test_apt_exit_with_live_package_group_retains_policy(self):
        self.assertEqual(self.exercise(status=1, orphan=True)[-1], 'CONTROLLED_RECOVERY')

    def test_dpkg_outside_apt_group_holding_database_lock_retains_policy(self):
        self.assertEqual(self.exercise(busy=True)[-1], 'CONTROLLED_RECOVERY')

    def test_partial_install_requires_recovery(self):
        self.assertEqual(self.exercise(status=1)[-1], 'CONTROLLED_RECOVERY')

    def test_inventory_drift_requires_recovery(self):
        self.assertEqual(self.exercise(drift=True)[-1], 'CONTROLLED_RECOVERY')

    def test_late_exit_does_not_authorize_success(self):
        self.assertEqual(self.exercise(late=True)[-2:], ['HOST_PACKAGE_LATE_EXIT', 'CONTROLLED_RECOVERY'])

    def test_installed_maintainer_script_must_match_archive(self):
        self.assertEqual(self.exercise(changed_script=True)[-1], 'CONTROLLED_RECOVERY')
