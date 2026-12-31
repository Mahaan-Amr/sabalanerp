from pathlib import Path
import hashlib
import json
import unittest
import runpy

reader = runpy.run_path(str(Path(__file__).with_name('same-release-host.py')))


class IncidentHistory(unittest.TestCase):
    def test_chain_requires_every_predecessor_in_order_for_the_same_deployment(self):
        deployment = 'deploy-test'
        prior = '0' * 64
        chain = []
        for name in ('intent', 'start-worker-once', 'bind-start-api-once', 'pair-observed'):
            raw = json.dumps(dict(statement=dict(deploymentId=deployment, action=name, prior=prior))).encode()
            chain.append(raw)
            prior = hashlib.sha256(raw).hexdigest()
        check = reader['verify_pair_chain']
        check(deployment, chain, '0' * 64, prior)
        for args in [('other', chain, '0' * 64, prior), (deployment, chain[1:], '0' * 64, prior),
                     (deployment, chain[::-1], '0' * 64, prior), (deployment, chain, '1' * 64, prior),
                     (deployment, chain, '0' * 64, '1' * 64)]:
            with self.assertRaises((AssertionError, ValueError, RuntimeError)):
                check(*args)

    def test_native_query_pin(self):
        pin = hashlib.sha256(reader['SQL'].encode()).hexdigest()
        self.assertIn(pin, Path(__file__).with_name('native_postgres.py').read_text())

