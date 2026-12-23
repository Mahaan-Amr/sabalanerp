import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from native_postgres_transport import verify_live_volumes, verify_fleet_graph


class LiveStorage(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.services = {name: dict(State=dict(Pid=100 + i), Mounts=[])
                         for i, name in enumerate(('backend', 'frontend', 'nginx'))}
        self.volumes = {}
        self.paths = {}
        def mount(role, key, target, rw=True):
            name = 'sabalanerp_' + key
            path = self.root / 'volumes' / name / '_data'
            path.mkdir(parents=True, exist_ok=True)
            self.volumes[name] = dict(Name=name, Driver='local', Options=None, Mountpoint=str(path))
            item = self.services[role]
            self.paths[Path(f"/proc/{item['State']['Pid']}/root{target}")] = path
            item['Mounts'].append(dict(Type='volume', Name=name, Source=str(path),
                                       Destination=target, RW=rw, Driver='local'))
        for folder in ('contracts', 'hr-hiring', 'accounting-contracts', 'dispatch-documents',
                       'support-tickets', 'performance-exports'):
            mount('backend', 'backend_storage_' + folder.replace('-', '_'), '/app/storage/' + folder)
        mount('backend', 'backend_uploads', '/app/uploads')
        mount('backend', 'backend_recovery', '/app/storage/recovery')
        mount('backend', 'recovery_coordination', '/app/recovery-coordination')
        mount('nginx', 'recovery_coordination', '/app/recovery-coordination', False)
        mount('nginx', 'certbot_www', '/var/www/certbot')
        mount('nginx', 'certbot_conf', '/etc/letsencrypt')

    def check(self, mountinfo=''):
        def docker(*args):
            if args == ('info', '--format', '{{.DockerRootDir}}'):
                return str(self.root).encode()
            self.assertEqual(args[:2], ('volume', 'inspect'))
            return json.dumps([self.volumes[k] for k in args[2:]]).encode()
        with patch.object(Path, 'samefile', lambda left, right: self.paths[left] == right), \
                patch.object(Path, 'read_text', return_value=mountinfo):
            verify_live_volumes(self.services, docker)

    def test_rendered_backend_cannot_retarget_a_conventional_name(self):
        services = {}
        for role, item in self.services.items():
            services[role] = dict(volumes=[dict(type='volume', source=m['Name'].removeprefix('sabalanerp_'),
                                                target=m['Destination'], read_only=not m['RW'])
                                          for m in item['Mounts']])
        services['deployment'] = services['backend']
        verify_fleet_graph(services)
        services['backend']['volumes'][0]['source'] = 'backend_recovery'
        with self.assertRaises(RuntimeError):
            verify_fleet_graph(services)

    def test_only_exact_fleet_storage_can_be_measured(self):
        self.check()
        with self.assertRaises(RuntimeError):
            self.check('1 2 3 / ' + self.volumes['sabalanerp_backend_uploads']['Mountpoint'] + ' rw')
        mounts = self.services['backend']['Mounts']
        volume = self.volumes['sabalanerp_backend_uploads']
        for item, changes in [(mounts[0], dict(Name='other')), (mounts[0], dict(Source='/tmp')),
                              (mounts[-1], dict(RW=False)), (mounts[-2], dict(Type='bind')),
                              (volume, dict(Options={'device': '/var/lib/sabalan-postgres'})),
                              (volume, dict(Driver='other')), (volume, dict(Mountpoint='/tmp'))]:
            with self.subTest(changes=changes), patch.dict(item, changes), self.assertRaises(RuntimeError):
                self.check()
        mounts.append(dict(Type='bind', Destination='/app/storage/contracts/nested'))
        with self.assertRaises(RuntimeError):
            self.check()
        mounts.pop()
        mounts.pop()
        with self.assertRaises(RuntimeError):
            self.check()
