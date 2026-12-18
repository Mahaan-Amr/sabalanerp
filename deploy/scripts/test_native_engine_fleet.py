import unittest

from docker_engine_controller import Blocked
from native_engine_fleet import verify_fleet
from native_source_fence import recovery

COMMIT = 'c' * 40


class FleetTest(unittest.TestCase):
    def setUp(self):
        self.rows = []
        self.pin = dict(release=dict(commit=COMMIT, release='serving'), fleet={})
        for i, name in enumerate(('backend', 'frontend', 'nginx'), 1):
            cid, image = str(i) * 64, 'sha256:' + str(i + 3) * 64
            self.pin['fleet'][name] = dict(container=cid, image=image)
            self.rows.append(dict(Id=cid, Image=image, Created='before', RestartCount=0,
                Config=dict(Labels={'com.docker.compose.project': 'sabalanerp',
                                    'com.docker.compose.service': name,
                                    'com.docker.compose.project.config_files': recovery.NATIVE_COMPOSE,
                                    'io.sabalan.performance.source-commit': COMMIT},
                            Cmd=['sh', 'scripts/with-backend-control-ownership.sh', 'sh', 'scripts/start-backend.sh'],
                            Env=['APP_COMMIT=' + COMMIT, 'DEPLOYMENT_RELEASE_ID=serving',
                                 'NODE_ENV=production', 'DEPLOYMENT_APPLICATION_TOPOLOGY=erp-only']),
                State=dict(Health=dict(Status='healthy'), Status='running', Pid=100+i,
                           Running=True, Paused=False, Restarting=False, OOMKilled=False, StartedAt='now'),
                HostConfig=dict(NetworkMode='sabalanerp_app_network', PidMode='', Privileged=False,
                                PublishAllPorts=False, PortBindings={}, RestartPolicy=dict(Name='unless-stopped', MaximumRetryCount=0)),
                Mounts=[], NetworkSettings=dict(Ports={}, Networks={'sabalanerp_app_network': dict(NetworkID='a'*64)})))

    def test_requires_armed_immutable_serving_identity(self):
        self.assertEqual(set(verify_fleet(self.pin, COMMIT, self.rows)), {'backend', 'frontend', 'nginx'})
        del self.pin['fleet']['nginx']['image']
        with self.assertRaises(Blocked):
            verify_fleet(self.pin, COMMIT, self.rows)

    def test_refuses_foreign_or_unsafe_workloads(self):
        with self.assertRaises(Blocked):
            verify_fleet(self.pin, COMMIT, self.rows + [dict(Id='f'*64)])
        self.rows[1]['HostConfig']['PidMode'] = 'host'
        with self.assertRaises(Blocked):
            verify_fleet(self.pin, COMMIT, self.rows)

    def test_requires_running_engine_identity_and_exact_containerd_ownership(self):
        from native_engine_fleet import verify_engine
        info = dict(ID='a73589a7-e991-4d15-b087-ea74c8d38be8', ServerVersion='29.2.1',
                    Driver='overlayfs', DockerRootDir='/var/lib/docker', Containers=6,
                    ContainersRunning=3, Swarm=dict(LocalNodeState='inactive'))
        ids = [str(i)*64 for i in range(1, 7)]
        versions = dict(Client=dict(Version='29.2.1'), Server=dict(Version='29.2.1'))
        self.assertEqual(verify_engine(info, versions, ids, ids[:3]), info['ID'])
        with self.assertRaises(Blocked):
            verify_engine(info, versions, ids, ids[:2] + ['foreign'])
        with self.assertRaises(Blocked):
            verify_engine(dict(info, ID=''), versions, ids, ids[:3])

    def test_retained_services_must_be_exited_and_owned(self):
        from native_engine_fleet import verify_retained
        rows = [dict(Id=str(i)*64, Image='sha256:' + str(i)*64,
                     Config=dict(Labels={'com.docker.compose.project': 'sabalanerp',
                                         'com.docker.compose.service': name}),
                     HostConfig=dict(Privileged=False, PidMode='', RestartPolicy=dict(Name='unless-stopped', MaximumRetryCount=0)),
                     State=dict(Status='exited', Pid=0, Running=False, Paused=False, Restarting=False))
                for i, name in enumerate(('postgres', 'clamav', 'inquiry'), 4)]
        self.assertEqual(set(verify_retained(rows)), {'postgres', 'clamav', 'inquiry'})
        rows[0]['State']['Running'] = True
        with self.assertRaises(Blocked):
            verify_retained(rows)
        rows[0]['State']['Running'] = False
        rows[1]['HostConfig']['Privileged'] = True
        with self.assertRaises(Blocked):
            verify_retained(rows)
