import unittest

import native_host_packages as packages

PLAN = """Reading package lists...
Building dependency tree...
Reading state information...
The following NEW packages will be installed:
  libpq5 nginx nginx-common postgresql-client-16 postgresql-client-common
0 upgraded, 5 newly installed, 0 to remove and 0 not upgraded.
Inst libpq5 (16.16-0ubuntu0.24.04.1 local-deb [amd64])
Inst nginx-common (1.24.0-2ubuntu7.23 local-deb [all])
Inst nginx (1.24.0-2ubuntu7.23 local-deb [amd64])
Inst postgresql-client-common (257build1.1 local-deb [all])
Inst postgresql-client-16 (16.16-0ubuntu0.24.04.1 local-deb [amd64])
Conf libpq5 (16.16-0ubuntu0.24.04.1 local-deb [amd64])
Conf nginx-common (1.24.0-2ubuntu7.23 local-deb [all])
Conf nginx (1.24.0-2ubuntu7.23 local-deb [amd64])
Conf postgresql-client-common (257build1.1 local-deb [all])
Conf postgresql-client-16 (16.16-0ubuntu0.24.04.1 local-deb [amd64])
"""


class PackageReview(unittest.TestCase):
    def test_only_exact_new_local_packages_can_be_reported(self):
        self.assertIs(packages.review_simulation(PLAN)['mutationAllowed'], False)
        for invalid in (PLAN + 'Remv other\n', PLAN + 'Inst extra\n', PLAN.replace('5 newly', '6 newly'),
                        PLAN.replace('[all]', '[amd64]'), PLAN.replace('257build1.1', '257build1.2'),
                        PLAN.replace('Inst nginx ', 'Inst nginx [1.1] '), PLAN + PLAN, PLAN.replace('  libpq5', '  extra libpq5'),
                        PLAN[:PLAN.rfind('Conf')], PLAN.replace('local-deb', 'remote')):
            with self.assertRaises(RuntimeError):
                packages.review_simulation(invalid)

    def test_existing_package_or_service_is_not_a_clean_baseline(self):
        clean = 'LoadState=not-found\nActiveState=inactive\nSubState=dead\n'
        inventory = 'libssl3t64:amd64\tinstall ok installed\n'
        packages.review_baseline(inventory, clean)
        for extra, service in (('libpq5:amd64\tinstall ok installed\n', clean),
                               ('nginx\tdeinstall ok config-files\n', clean),
                               ('', clean.replace('not-found', 'masked')),
                               ('', clean.replace('inactive', 'active'))):
            with self.assertRaises(RuntimeError):
                packages.review_baseline(inventory + extra, service)

    def test_hash_metadata_and_script_digests_are_bound_to_the_local_deb(self):
        from unittest.mock import patch
        from pathlib import Path
        import hashlib
        import io
        import tarfile

        control = io.BytesIO()
        with tarfile.open(fileobj=control, mode='w') as archive:
            script = tarfile.TarInfo('./postinst')
            script.size = 3
            archive.addfile(script, io.BytesIO(b'abc'))
        path = Path('nginx.deb')
        fields = b'Package: nginx\nVersion: 1.24.0-2ubuntu7.23\nArchitecture: amd64\n'
        with patch.object(Path, 'read_bytes', return_value=b'deb'):
            with self.assertRaises(RuntimeError):
                packages.review_archive(path, 'nginx')
            with patch.dict(packages.PINS, nginx=('1.24.0-2ubuntu7.23', 'amd64', hashlib.sha256(b'deb').hexdigest())), \
                    patch('subprocess.run') as run:
                run.return_value.stderr = b''
                run.return_value.stdout = fields.replace(b'amd64', b'i386')
                with self.assertRaises(RuntimeError):
                    packages.review_archive(path, 'nginx')
                run.side_effect = [type('Output', (), dict(stdout=value, stderr=b'')) for value in
                                   (fields, control.getvalue(), control.getvalue())]
                with patch.object(Path, 'lstat', return_value=path):
                    with self.assertRaises(RuntimeError):
                        packages.review_archive(path, 'nginx')
                run.side_effect = [type('Output', (), dict(stdout=value, stderr=b'')) for value in
                                   (fields, control.getvalue(), control.getvalue())]
                report = packages.review_archive(path, 'nginx')
                self.assertEqual(report['scripts']['postinst'],
                                 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')

    def test_isolated_apt_only_simulates_the_five_named_archives(self):
        from unittest.mock import patch
        from pathlib import Path
        import tempfile

        def apt(argv, *, env, **kwargs):
            self.assertEqual(argv[:5], ('/usr/bin/apt-get', '--simulate', '--no-download',
                                        '--no-remove', '--no-install-recommends'))
            cache, = [Path(arg.split('=', 1)[1]) for arg in argv if arg.startswith('Dir::Cache::archives=')]
            self.assertCountEqual([p.name for p in cache.iterdir()],
                                  [f'{k}_{v}_{a}.deb' for k, (v, a, _) in packages.PINS.items()])
            config = Path(env['APT_CONFIG']).read_text()
            self.assertIn('Dir::Etc::main "/dev/null";', config)
            self.assertIn('Dir::Etc::sourcelist=/dev/null', argv)
            parts, = [arg.split('=', 1)[1] for arg in argv if arg.startswith('Dir::Etc::sourceparts=')]
            self.assertIn(f'Dir::Etc::parts "{parts}";', config)
            self.assertEqual(list(Path(parts).iterdir()), [])
            self.assertCountEqual([Path(arg).name for arg in argv[argv.index('install') + 1:]],
                                  ['nginx.deb', 'nginx-common.deb', 'libpq5.deb',
                                   'postgresql-client-16.deb', 'postgresql-client-common.deb'])
            return type('Output', (), dict(stdout=PLAN.encode(), stderr=b''))

        with tempfile.TemporaryDirectory() as root, patch('subprocess.run', side_effect=apt) as run:
            import hashlib
            for name, (version, arch, _) in list(packages.PINS.items()):
                Path(root, name + '.deb').write_bytes(b'deb')
                self.enterContext(patch.dict(packages.PINS, {name: (version, arch, hashlib.sha256(b'deb').hexdigest())}))
            self.assertFalse(packages.simulate(Path(root), runtime=root)['mutationAllowed'])
            self.assertEqual(run.call_count, 1)

    def test_requires_private_directory_and_only_single_link_regular_archives(self):
        from pathlib import Path
        import stat
        import tempfile
        from types import SimpleNamespace
        from unittest.mock import patch

        with tempfile.TemporaryDirectory() as root:
            directory = Path(root)
            for name in packages.PINS:
                (directory / (name + '.deb')).touch()
            file = SimpleNamespace(st_uid=0, st_mode=stat.S_IFREG | 0o644, st_nlink=1)
            owner = SimpleNamespace(st_uid=0, st_mode=stat.S_IFDIR | 0o700)

            with patch.object(Path, 'lstat', lambda p: file if p.suffix == '.deb' else owner):
                packages.verify_directory(directory)
                for obj, attr, value in ((file, 'st_nlink', 2), (file, 'st_uid', 1000),
                                         (owner, 'st_mode', stat.S_IFDIR | 0o755),
                                         (file, 'st_mode', stat.S_IFLNK | 0o600)):
                    with patch.object(obj, attr, value), self.assertRaises(RuntimeError):
                        packages.verify_directory(directory)
                (directory / 'extra').touch()
                with self.assertRaises(RuntimeError):
                    packages.verify_directory(directory)

    def test_cli_fails_closed_without_production_flock(self):
        import subprocess
        import sys
        import json
        result = subprocess.run([sys.executable, '-B', packages.__file__, '/private'],
                                capture_output=True, close_fds=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(json.loads(result.stdout), {'mutationAllowed': False, 'verified': False})
