from contextlib import redirect_stdout
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'deploy/scripts'))
import erp_edge_refresh as refresh
from docker_engine_controller import Blocked


class RefreshFleet(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base = Path(temp.name)
        (base / 'deploy/runtime-peer').mkdir(parents=True)
        (base / 'publications').mkdir()
        (base / 'publications/published-1.json').write_bytes(b'{}')
        (base / 'adopted.json').write_bytes(b'{}')
        commit = 'a' * 40
        sha = 'b' * 64
        plan = dict(format='sabalan-erp-edge-refresh-review/v1', operations=commit, treeSha256=sha,
                    arm=sha, head=sha, qualification=sha, manifest=sha, maintenancePlan=sha)
        raw = json.dumps(plan).encode()
        self.digest = hashlib.sha256(raw).hexdigest()
        (base / ('refresh-' + self.digest + '.json')).write_bytes(raw)
        self.sha = sha
        self.fleet = {name: dict(container=name, image=name)
                      for name in ('backend', 'frontend', 'nginx', 'erp-release-edge')}
        pin = dict(fleet=self.fleet, release=dict(erpEdge=dict(head=sha), heldBuyerSms=dict(count=3),
                                                operation='deploy-original', commit=commit))
        host = Mock()
        host.private_observer_tree.return_value = host.file_digest.return_value = host.pin_digest.return_value = sha
        host.observe.return_value = (pin, base, 1)
        host.edge_policy.return_value = dict(format='sabalan-erp-edge-recovery/v1', operations=commit)
        host.owner.read_state.return_value = ({},)
        host.readiness.return_value = 'ARMED'
        release = Mock(HERE=base / ('operator-' + commit) / 'deploy/scripts')
        release.observer.return_value = host
        release.transport.verify_control_graph.return_value = sha.encode() + b'\n'
        postgres = Mock()
        postgres.verify.return_value = dict(socketGid=1)
        self.node = Mock()
        overrides = patch.multiple(refresh, BASE=base, ROOT=base, EDGE=base, release=release,
                                   pg=postgres, subprocess=self.node, InheritedHost=Mock())
        overrides.start()
        self.addCleanup(overrides.stop)

    def check(self, output):
        self.node.run.return_value.stdout = output
        with redirect_stdout(None):
            refresh.preflight(self.digest, self.sha)

    def test_only_first_pair_requires_green_absent(self):
        self.check(b'true\n')
        with self.assertRaises(Blocked):
            self.check(b'false\n')
        self.fleet['frontend-green'] = {}
        self.check(b'false\n')
        with self.assertRaises(Blocked):
            self.check(b'true\n')
        for output in (b'', b'false', b'true\nfalse\n'):
            with self.assertRaises(Blocked):
                self.check(output)
        self.fleet['unexpected'] = {}
        with self.assertRaises(Blocked):
            self.check(b'false\n')


if __name__ == '__main__':
    unittest.main()
