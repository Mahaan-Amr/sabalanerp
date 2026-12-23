import importlib.util
from pathlib import Path
import unittest
import sys
import tempfile
from copy import deepcopy

sys.dont_write_bytecode = True

scripts = Path(__file__).resolve().parents[2] / 'deploy/scripts'
spec = importlib.util.spec_from_file_location('owner', scripts / 'backend-runtime-owner.py')
owner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(owner)

socket = '/run/sabalan-postgres'
transport = 'native-postgres-v1'
url = ('postgresql://sabalan_application_runtime:test@localhost:5432/sabalanerp?'
       'host=/run/sabalan-postgres&schema=public&connection_limit=10&pool_timeout=10')


class GuardianTransport(unittest.TestCase):
    def test_requires_explicit_socket_and_bounds(self):
        self.assertEqual(owner.database_transport(url, transport)[2], socket)
        legacy = url.replace('localhost', 'postgres').replace('host=' + socket + '&', '')
        self.assertEqual(owner.database_transport(legacy, None)[2], 'postgres')
        for uri, marker in [(legacy, transport), (url, None), (url, 'unknown'),
                            (url + '&host=/tmp', transport), (url.replace(socket, '/tmp'), transport),
                            (url.replace('limit=10', 'limit=0'), transport),
                            (url.replace('timeout=10', 'timeout=121'), transport)]:
            with self.assertRaises(RuntimeError):
                owner.database_transport(uri, marker)


    def test_native_controller_binds_roles_mounts_and_verified_unit(self):
        sys.path.insert(0, str(scripts))
        from native_postgres_transport import inspect_transport
        identity = dict(database='sabalanerp', operator='owner', socketGid=1234,
                        socketDirectory=socket, unit='sabalan-postgres.service', peerRole='owner', auth='scram')
        backend = dict(group_add=['1234'], environment=dict(DATABASE_URL=url, SABALAN_DATABASE_TRANSPORT=transport),
                       volumes=[dict(type='bind', source=socket, target=socket, read_only=True, bind={})])
        control = deepcopy(backend)
        control['environment'].update(DATABASE_URL=url.replace('sabalan_application_runtime:test', 'owner:another'),
                                      DEPLOYMENT_CHECKPOINT_RUNTIME_USER='sabalan_application_runtime',
                                      BACKEND_RUNTIME_ROLE='control')
        graph = dict(name='sabalanerp', services=dict(backend=backend, deployment=control))
        inspect_transport(graph, identity)
        with self.assertRaises(RuntimeError):
            inspect_transport(graph, dict(identity, auth='peer'))
        for props in [dict(driver_opts={'device': '/var/lib/sabalan-postgres', 'o': 'bind'}),
                      dict(driver='plugin'), dict(external=True), dict(name='other'), None]:
            candidate = deepcopy(graph)
            if props is not None:
                candidate['volumes'] = {'backend_uploads': dict({'name': 'sabalanerp_backend_uploads'}, **props)}
            candidate['services']['backend']['volumes'].append(
                dict(type='volume', source='backend_uploads', target='/app/uploads'))
            with self.subTest(props=props), self.assertRaises(RuntimeError):
                inspect_transport(candidate, identity)
        # DEPLOYMENT_REMOTE_MOUNT_HOST in the rendered Compose graph.
        aliases = []
        if sys.platform == 'linux':
            alias = Path(self.enterContext(tempfile.TemporaryDirectory())) / 'remote'
            alias.symlink_to('/etc/sabalan-postgres')
            aliases.append(str(alias))
        for source in (*aliases, '/', '/var/lib', '/var/lib/sabalan-postgres/data', '/etc',
                       '/etc/sabalan-postgres/pgpass', '/run', socket + '/.s.PGSQL.5432',
                       '/tmp/../etc/sabalan-postgres'):
            candidate = deepcopy(graph)
            candidate['services']['deployment']['volumes'].append(
                dict(type='bind', source=source, target='/app/deployment-remote'))
            with self.subTest(source=source), self.assertRaises(RuntimeError):
                inspect_transport(candidate, identity)
        for override in [dict(postgres={}), dict(backend=dict(backend, volumes=[])),
                         dict(backend=dict(backend, group_add=['0'])), dict(deployment=backend),
                         dict(backend=dict(backend, depends_on={'postgres': {}}))]:
            with self.assertRaises(RuntimeError):
                inspect_transport(dict(graph, services={**graph['services'], **override}), identity)


if __name__ == '__main__':
    unittest.main()
