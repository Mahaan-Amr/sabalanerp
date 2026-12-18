"""Synthetic journal and offline host. No Engine, network or live backup access."""
import hashlib
from pathlib import Path
import tempfile
from threading import Event
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from docker_engine_controller import Blocked
from native_engine_recovery import NativeEngineRecovery

PREFIX = """BEGIN owner-outage-and-vendor-coverage both-storage-hosts signed-package-chain
    29.2.1-runtime-and-immutable-release no-foreign-workloads native-serving-and-recovery
    pg-and-control-plane-independent reverse-compatibility observer-readiness NATIVE_FENCE_INTENT
    independent-fence inhibit-workers-and-auto-restarts drain-writers assert-native-closed
    fresh-encrypted-checkpoint local-decrypt-and-readiness
    independent-full-readback-manifest-archive-sidecars mask-units-and-package-hooks""".split()


class ColdGate(unittest.TestCase):
    def setUp(self):
        self.directory = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.rows = []
        self.record(*PREFIX)
        host = self.enterContext(patch('native_engine_recovery._Linux')).return_value
        host.history.side_effect = lambda *_: [row.copy() for row in self.rows]
        self.ids = [str(n) * 64 for n in range(6)]
        self.discovery = self.enterContext(patch('native_engine_recovery.discover_writable'))
        self.discovery.return_value = dict(ids=self.ids, sha256='d' * 64)
        self.adapter = NativeEngineRecovery(
            SimpleNamespace(operation='test'), SimpleNamespace(stop=Event()),
            directory=self.directory, container_ids=self.ids, public_pem=b'public', pin='b' * 64,
            endpoint=dict(host='backup', user='site', port=22, identity='/id', known_hosts='/pins'),
            guard=lambda: None, poll=lambda: None, coverage=lambda **kw: 'e' * 64, verify_remote=lambda **kw: None)

    def test_discovery_probes_closure_at_boundaries_and_every_ten_seconds(self):
        probes = []
        now = [0]
        self.adapter.guard = lambda: probes.append(now[0])

        def scan(guard, container_ids):
            for _ in range(10000):
                guard()
            now[0] = 10
            guard()
            now[0] = 11
            return dict(ids=container_ids)

        self.discovery.side_effect = scan
        with patch('native_engine_recovery.time.monotonic', side_effect=lambda: now[0]):
            self.adapter.discover()
        self.assertEqual(len(probes), 3)
        self.assertEqual(probes, [0, 10, 11])

    def test_transient_guard_loss_cannot_be_swallowed_by_a_stream_consumer(self):
        def scan(guard, container_ids):
            self.adapter.poll = lambda: False
            with self.assertRaises(Blocked):
                guard()
            self.adapter.poll = lambda: True
            return dict(ids=container_ids)

        self.discovery.side_effect = scan
        with self.assertRaises(Blocked):
            self.adapter.discover()

    def record(self, *phases):
        self.rows.extend(dict(operation='test', phase=phase, sha256='a'*64) for phase in phases)

    def test_replaced_checkpoint_after_discovery_blocks_before_capture(self):
        self.adapter.discover()
        self.rows[-2]['sha256'] = 'f' * 64
        self.record('stop-engine-and-socket')
        with self.assertRaises(Blocked):
            self.adapter.capture()
        self.assertEqual(list(self.directory.iterdir()), [])

    def offline(self):
        self.bulk = self.enterContext(patch('native_engine_recovery.bulk_digest', return_value='a'*64))
        from native_engine_pack import _private
        from test_native_engine_bundle import BundleTest
        BundleTest.setUpClass()
        self.adapter.pin = BundleTest.pin
        self.adapter.public_pem = BundleTest.public
        self.adapter.discover()
        self.record('stop-engine-and-socket')
        for role in ('cold', 'writable'):
            path = self.directory / (role + '.tar')
            path.write_bytes(role.encode() * 200)
            path.chmod(0o600)
            receipt = dict(archive=_private(path), complete_recovery=False,
                           sha256=hashlib.sha256(path.read_bytes()).hexdigest())
            for action in ('capture', 'verify'):
                self.enterContext(patch('native_engine_recovery.' + action + '_' + role,
                                        return_value=receipt))
        self.enterContext(patch('native_engine_recovery.stage_reverse',
                                return_value=dict(bulk={'blob': [1]}, complete_recovery=False)))
        transfer = self.enterContext(patch('native_engine_recovery.transfer_sealed'))
        transfer.side_effect = lambda directory, operation, artifacts, **kw: dict(
            operation=operation, artifacts=artifacts, complete_recovery=False)

        def remote(**kwargs):
            from native_engine_recovery import verify_backup
            return verify_backup(self.directory, private_pem=BundleTest.private, **kwargs)
        return remote

    def test_transport_readback_without_decryption_is_insufficient(self):
        self.offline()
        with self.assertRaises(Blocked):
            self.adapter.capture()

    def reverse(self):
        digest = self.adapter.capture()
        self.record('cold-state-independent-recovery')
        self.rows[-1]['sha256'] = digest
        self.record(*"""both-storage-hosts reverify-six-and-roundtrip FORWARD_INTENT
            PACKAGE_STARTED PACKAGE_PID PACKAGE_EXIT PACKAGES_FORWARD_VERIFIED TARGET_FAILED
            drain-writers assert-native-closed mask-units-and-package-hooks stop-engine-and-socket
            checkpoint-still-valid-and-no-later-writes""".split())

    def test_reverse_requires_fresh_proof_of_both_archives(self):
        self.adapter.verify_remote = self.offline()
        self.reverse()
        (self.directory / 'writable.enc').write_bytes(b'truncated')
        with self.assertRaises(Blocked):
            self.adapter.verify()

    def test_independent_decryption_and_reverification_pin_private_receipt(self):
        self.adapter.verify_remote = self.offline()
        self.reverse()
        receipt = self.directory / 'receipt.json'
        self.assertEqual(hashlib.sha256(receipt.read_bytes()).hexdigest(), self.rows[len(PREFIX) + 1]['sha256'])
        self.assertRegex(self.adapter.verify(), '^[a-f0-9]{64}$')

    def test_bulk_coverage_cannot_be_omitted(self):
        self.adapter.verify_remote = self.offline()
        self.adapter.coverage = lambda **kwargs: None
        with self.assertRaises(Blocked):
            self.adapter.capture()

    def test_reverse_refuses_changed_journal_receipt(self):
        self.adapter.verify_remote = self.offline()
        self.reverse()
        self.rows[len(PREFIX) + 1]['sha256'] = 'f' * 64
        with self.assertRaises(Blocked):
            self.adapter.verify()

    def test_reverse_refuses_guard_rejection(self):
        self.adapter.verify_remote = self.offline()
        self.reverse()
        self.adapter.guard = lambda: False
        with self.assertRaises(Blocked):
            self.adapter.verify()

    def test_reverse_refuses_changed_local_bulk_even_with_valid_remote_coverage(self):
        self.adapter.verify_remote = self.offline()
        self.reverse()
        self.bulk.return_value = 'b'*64
        with self.assertRaises(Blocked):
            self.adapter.verify()

    def test_reverse_rejects_replaced_archive_evidence_even_with_matching_disk(self):
        self.adapter.verify_remote = self.offline()
        self.reverse()
        self.adapter.originals['cold']['complete_recovery'] = True
        with self.assertRaises(Blocked):
            self.adapter.verify()
