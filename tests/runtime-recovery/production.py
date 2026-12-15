import hashlib
import importlib.util
from pathlib import Path
import unittest

root = Path(__file__).resolve().parents[2] / 'deploy/scripts'
spec = importlib.util.spec_from_file_location('owner', root / 'backend-runtime-owner.py')
owner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(owner)


class ProductionRecovery(unittest.TestCase):
    def setUp(self):
        self.active = dict(format='sabalan-runtime-native/v1', phase='ACTIVE', role='standalone',
                           instanceId='a'*48, namespace='sabalan-rt-'+'a'*48,
                           guardian=dict(pid=1, bootId='12345678-aaaa-4444-aaaa-123456789abc',
                                         pidNamespace='pid:[4567]', startTicks='123'),
                           commandSha256=hashlib.sha256(owner.encode(['sh', 'scripts/start-backend.sh'])).hexdigest(),
                           connection=dict(host='postgres', port=5432, user='sabalan_application_runtime'),
                           clusterIdentifier='123', initialDatabase=dict(name='sabalanerp', oid='77'),
                           lock=dict(device='12', inode='345'), previousSha256=None)
        self.next = dict(self.active, instanceId='b'*48, namespace='sabalan-rt-'+'b'*48,
                         guardian=dict(self.active['guardian'], pidNamespace='pid:[8900]', startTicks='456'),
                         previousSha256=hashlib.sha256(owner.encode(self.active)).hexdigest())
        self.observed = dict(system='123', sourceOid='77', allTagged=0, sessions=0, prepared=0, visible=True)

    def test_interruption_never_certifies_completion(self):
        for boot, reason in [(self.active['guardian']['bootId'], 'CONTAINER_RESTART'),
                             ('99999999-aaaa-4444-aaaa-123456789abc', 'HOST_REBOOT')]:
            successor = dict(self.next, guardian=dict(self.next['guardian'], bootId=boot))
            result = owner.production_interruption(owner.encode(self.active), successor, self.observed)
            self.assertEqual(result['cause'], reason)
            self.assertFalse(result['nativeReaped'])
            self.assertFalse(result['externalEffectsCompleted'])
            self.assertEqual(result['activeSha256'], self.next['previousSha256'])


    def test_refuse_mismatched_or_busy_replacement(self):
        for change in (dict(guardian=self.active['guardian']), dict(initialDatabase=dict(name='x', oid='77')),
                       dict(clusterIdentifier='456'), dict(role='control'), dict(onlineScope={}),
                       dict(commandSha256='0'*64), dict(lock=dict(device='12', inode='999')),
                       dict(previousSha256='1'*64), dict(instanceId='a'*48)):
            with self.subTest(change=change), self.assertRaises(RuntimeError):
                owner.production_interruption(owner.encode(self.active), dict(self.next, **change), self.observed)
        for key, value in dict(system='999', sourceOid='1', visible=False, sessions=1, allTagged=1, prepared=1).items():
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                owner.production_interruption(owner.encode(self.active), self.next, dict(self.observed, **{key: value}))


    def test_require_exact_armed_release_and_no_uncertain_work(self):
        spec = importlib.util.spec_from_file_location('host', root / 'same-release-host.py')
        host = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(host)
        release = dict(commit='1'*40, release='build1', system='123', oid='77', operation='op')
        observed = dict(release, idle=True, quiet=True, deliveriesClear=True)
        host.verify_database(release, observed, interrupted=True)
        for key in observed:
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                host.verify_database(release, dict(observed, **{key: False}), interrupted=True)


    def test_inventory_must_be_the_exact_healthy_erp_fleet(self):
        spec = importlib.util.spec_from_file_location('host', root / 'same-release-host.py')
        host = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(host)
        fleet = [dict(Id=str(i)*64, Image='sha256:'+str(i)*64, Config=dict(Labels={
            'com.docker.compose.project': 'sabalanerp', 'com.docker.compose.service': service}),
            State=dict(Status='running', Health=dict(Status='healthy')))
            for i, service in enumerate(['backend', 'frontend', 'nginx', 'postgres'], 1)]
        pin = host.identities(fleet, False)
        for malformed in (fleet[:-1], fleet + [fleet[0]]):
            with self.assertRaises(RuntimeError):
                host.identities(malformed, False)
        fleet[0]['State']['Health']['Status'] = 'starting'
        self.assertEqual(host.identities(fleet, True), pin)
        with self.assertRaises(RuntimeError):
            host.identities(fleet, False)
        fleet[1]['Id'] = 'f'*64
        self.assertNotEqual(host.identities(fleet, True), pin)


    def test_refuse_nonterminal_or_incomplete_deployment_evidence(self):
        spec = importlib.util.spec_from_file_location('host', root / 'same-release-host.py')
        host = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(host)
        for marker in ('deployment-maintenance.json', '.state-write.tmp', 'pending-restore.json',
                       'online', 'deployment-maintenance.json.tmp'):
            with self.subTest(marker=marker), self.assertRaises(RuntimeError):
                host.require_normal({'state.json', marker}, dict(mode='NORMAL', updatedAt='2026-01-01T00:00:00Z'))


    def test_owner_refuses_unauthenticated_or_unmounted_supervisor(self):
        with self.assertRaises(RuntimeError):
            owner.production_guard(Path('/tmp'), self.active)


if __name__ == '__main__':
    unittest.main()
