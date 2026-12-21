import hashlib
from pathlib import Path
import runpy
import unittest

runtime = runpy.run_path(str(Path(__file__).parents[2] / 'deploy/scripts/backend-runtime-owner.py'))
sha = lambda raw: hashlib.sha256(raw).hexdigest()


class WorkerFence(unittest.TestCase):
    def test_only_exact_host_successor_grant_restarts_api(self):
        verify = runtime['verify_api_rebind']
        grant = dict(format='sabalan-api-rebind/v1', workerSha256='f'*64,
                     image='sha256:'+'1'*64, service='backend-api-'+'a'*48, container='8'*64)
        def check(value):
            verify(value, 'f'*64, 'a'*64, 'sha256:'+'1'*64, '8'*12)
        check(grant)
        for key in grant:
            with self.assertRaises(RuntimeError):
                check({**grant, key:'9'*64})

    def test_synthetic_rehearsal_cannot_open_native_or_live_transports(self):
        verify = runtime['verify_api_rehearsal']
        env = dict(ERP_API_QA_SHA256='f'*64, SMS_IR_API_URL='http://127.0.0.1:9',
                   SMS_IR_API_KEY='qa-disabled-'+'a'*32)
        url = 'postgresql://test:password@postgres:5432/sabalanerp_qa_road_legacy?connection_limit=5&pool_timeout=10'
        verify(env, url)
        for settings in [dict(SMS_IR_API_KEY='real'), dict(SMS_IR_API_URL='http://example.test'),
                         dict(ERP_API_QA_SHA256=''), dict(SABALAN_DATABASE_TRANSPORT='native-postgres-v1')]:
            with self.assertRaises(RuntimeError):
                verify({**env, **settings}, url)
        with self.assertRaises(RuntimeError):
            verify(env, url.replace('sabalanerp_qa_road_legacy', 'sabalanerp'))

    def test_api_requires_same_running_native_worker_and_database(self):
        encode = runtime['encode']
        claim = dict(format='sabalan-runtime-native/v1', phase='ACTIVE', role='standalone',
                     commandSha256=sha(encode(['sh', 'scripts/start-backend.sh'])),
                     connection=dict(host='/run/sabalan-postgres', port=5432, user='sabalan_application_runtime'),
                     initialDatabase=dict(name='sabalanerp', oid='24'), clusterIdentifier='182',
                     namespace='sabalan-rt-' + 'a'*48, instanceId='a'*48,
                     guardian=dict(pid=1, startTicks='42', pidNamespace='pid:[25]',
                                   bootId='00000000-0000-0000-0000-000000000001'))
        observation = dict(sourceOid='24', system='182', prepared=0, sessions=5)
        raw = encode(claim)
        verify = runtime['verify_erp_api_worker']
        verify(raw, sha(raw), observation)
        for change in [dict(phase='QUIESCENT'), dict(role='erp-api'), dict(instanceId='8'*48),
                       dict(clusterIdentifier='105'), dict(initialDatabase=dict(name='sabalanerp', oid='25'))]:
            changed = encode({**claim, **change})
            with self.assertRaises(RuntimeError):
                verify(changed, sha(changed), observation)
        with self.assertRaises(RuntimeError):
            verify(raw, '0'*64, observation)
        with self.assertRaises(RuntimeError):
            verify(raw, sha(raw), {**observation, 'sessions':0})


if __name__ == '__main__':
    unittest.main()
