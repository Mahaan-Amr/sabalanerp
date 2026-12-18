"""Synthetic supervised Engine transition. No live daemon or service manager."""
import unittest
from unittest.mock import Mock, patch

from docker_engine_controller import Blocked
from native_engine_masks import NativeEngineMasks
from native_engine_service import NativeEngineService


ROLES = ('backend', 'frontend', 'nginx', 'postgres', 'clamav', 'inquiry')


class Service(unittest.TestCase):
    def setUp(self):
        self.command = self.enterContext(patch('subprocess.run'))
        self.masks = NativeEngineMasks(Mock(operation='test'), Mock())
        self.containers = {role: (str(i)*64, 'sha256:' + 'a'*64) for i, role in enumerate(ROLES)}
        self.closed = Mock(return_value=None)

    def test_missing_original_identity_blocks_service_access(self):
        for engine, pins in [('', self.containers), ('engine', {}), ('engine', self.containers | {'inquiry': self.containers['backend']})]:
            with self.assertRaises(Blocked):
                NativeEngineService(self.masks, engine, pins, self.closed)
        self.command.assert_not_called()

    def protected(self):
        import json
        from test_native_engine_masks import PREFIX
        m = self.masks
        m.digest = 'b'*64
        m.expected = ['BEGIN', *PREFIX]
        m.prefix = [dict(phase=p, operation='test', sha256='c'*64) for p in m.expected]
        self.rows = m.prefix + [dict(phase='mask-units-and-package-hooks', operation='test', sha256=m.digest)]
        m.host = Mock()
        m.host.history.return_value = self.rows
        m._identity = str
        m.created = {p: str(p) for p in m.paths}
        m.pins = {p: (1, 2, str(p)) for p in m.drops.values()}
        self.enterContext(patch('native_engine_masks._units'))
        self.enterContext(patch('native_source_fence.manual_stop', return_value='e'*64))
        self.fleet = [dict(Id=cid, Image=image, Config=dict(Labels={
            'com.docker.compose.service': role, 'com.docker.compose.project': 'sabalanerp'}),
            State=dict(Status='exited', Pid=0, Running=False, Paused=False, Restarting=False,
                       StartedAt='yesterday', FinishedAt='today'), RestartCount=0,
            HostConfig=dict(RestartPolicy=dict(Name='unless-stopped', MaximumRetryCount=0)))
            for role, (cid, image) in self.containers.items()]
        self.ids = [row['Id'] for row in self.fleet]
        self.states = b'active\nactive\nactive\n'
        self.tasks = ''
        self.actions = []
        self.version = '29.2.1'

        def run(argv, **kwargs):
            binary, *args = argv
            if binary == '/usr/bin/docker':
                response = {'info': json.dumps(dict(ID='engine', ServerVersion=self.version,
                            LiveRestoreEnabled=False, Swarm=dict(LocalNodeState='inactive'))),
                            'ps': '\n'.join(self.ids), 'inspect': json.dumps(self.fleet)}[args[1]]
            elif binary == '/usr/bin/ctr':
                response = 'moby' if 'namespaces' in args else self.tasks
            else:
                self.assertEqual(binary, '/usr/bin/systemctl')
                if args[0] == 'is-active':
                    return Mock(stdout=self.states)
                self.actions.append(args)
                response = ''
            return Mock(stdout=response.encode(), returncode=0)
        self.command.side_effect = run
        return NativeEngineService(m, 'engine', self.containers, self.closed)

    def test_only_exact_drained_fleet_may_go_cold(self):
        for drift in ('foreign', 'task', 'running', 'replacement', 'policy', 'mask', 'owner', 'writer'):
            with self.subTest(drift=drift):
                service = self.protected()
                if drift == 'foreign':
                    self.ids.append('f'*64)
                elif drift == 'task':
                    self.tasks = 'unrelated'
                elif drift == 'running':
                    self.fleet[0]['State']['Running'] = True
                elif drift == 'replacement':
                    self.fleet[0]['Image'] = 'sha256:' + 'b'*64
                elif drift == 'policy':
                    self.fleet[0]['HostConfig']['RestartPolicy']['Name'] = 'always'
                elif drift == 'mask':
                    self.rows[-1]['sha256'] = 'f'*64
                elif drift == 'owner':
                    self.masks.host.history.side_effect = Blocked
                else:
                    self.closed.return_value = False
                with self.assertRaises(Blocked):
                    service.stop()
                self.assertEqual(self.actions, [])

    def test_stop_receipt_requires_verified_cold_state(self):
        service = self.protected()
        self.closed.return_value = None
        self.assertRegex(service.stop(), '^[a-f0-9]{64}$')
        self.assertEqual(self.actions, [['stop', 'docker.service', 'docker.socket', 'containerd.service']])
        self.masks.host.cold.assert_called_with('test')


    def startup(self):
        service = self.protected()
        digest = service.stop()
        self.version = '29.10.2'
        self.actions.clear()
        m = self.masks
        m.created.clear()
        m.version = '29.2.1'
        tail = ['stop-engine-and-socket', 'cold-state-independent-recovery', 'both-storage-hosts',
                'reverify-six-and-roundtrip', 'FORWARD_INTENT', 'PACKAGE_STARTED', 'PACKAGE_PID',
                'PACKAGE_EXIT', 'PACKAGES_FORWARD_VERIFIED']
        self.rows.extend(dict(phase=p, operation='test', sha256=digest) for p in tail)
        m.prefix = self.rows.copy()
        m._guard = Mock(return_value=self.rows)
        m._start_fd = 123
        return service

    def test_permitted_start_verifies_same_stopped_fleet_and_is_single_use(self):
        service = self.startup()
        self.assertRegex(service.start(), '^[a-f0-9]{64}$')
        with self.assertRaises(Blocked):
            service.start()
        self.assertEqual(self.actions, [['start', 'docker.service', 'docker.socket', 'containerd.service']])

    def test_missing_start_permit_blocks_even_with_verified_packages(self):
        service = self.startup()
        self.masks._start_fd = None
        with self.assertRaises(Blocked):
            service.start()
        self.assertEqual(self.actions, [])

    def test_transient_container_restart_invalidates_start_receipt(self):
        service = self.startup()
        self.fleet[1]['State']['StartedAt'] = 'today'
        with self.assertRaises(Blocked):
            service.start()
        self.assertEqual(len(self.actions), 1)

    def test_partial_unit_start_cannot_return_receipt(self):
        service = self.startup()
        self.states = b'active\ninactive\nactive\n'
        with self.assertRaises(Blocked):
            service.start()

    def test_missing_cold_proof_cannot_return_receipt(self):
        service = self.protected()
        self.masks.host.cold.side_effect = Blocked
        with self.assertRaises(Blocked):
            service.stop()
        self.assertEqual(len(self.actions), 1)

    def test_reverse_start_must_match_original_cold_state(self):
        service = self.startup()
        service.start()
        self.fleet[0]['State']['StartedAt'] = 'target-start'
        m = self.masks
        for phase in ('TARGET_FAILED', 'drain-writers', 'assert-native-closed'):
            self.rows.append(dict(phase=phase, operation='test', sha256='d'*64))
        m.prefix = self.rows.copy()
        m.created = {p: str(p) for p in m.paths}
        m._start_fd = None
        self.rows.append(dict(phase='mask-units-and-package-hooks', operation='test', sha256=m.digest))
        digest = service.stop()
        tail = ['stop-engine-and-socket', 'checkpoint-still-valid-and-no-later-writes',
                'verify-cold-state-and-original-release', 'both-storage-hosts',
                'reverify-six-and-installed-target-reverse', 'REVERSE_INTENT', 'PACKAGE_STARTED',
                'PACKAGE_PID', 'PACKAGE_EXIT', 'PACKAGES_REVERSE_VERIFIED',
                'restore-compatible-cold-state-and-configuration']
        self.rows.extend(dict(phase=p, operation='test', sha256=digest) for p in tail)
        m.prefix = self.rows.copy()
        m.created.clear()
        m._start_fd = 321
        m.version = None
        self.version = '29.2.1'
        self.fleet[0]['State']['StartedAt'] = 'yesterday'
        self.assertRegex(service.start(), '^[a-f0-9]{64}$')
