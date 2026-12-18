import asyncio
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import AsyncMock, Mock, call, patch

from docker_engine_controller import Blocked
import test_native_advisory as advisory
from test_docker_engine_controller import Site
import native_boundary as boundary


class NativeReplacement(unittest.TestCase):
    server = advisory.AdvisoryTest.server
    row = advisory.AdvisoryTest.row

    def setUp(self):
        advisory.AdvisoryTest.setUp(self)
        self.server([self.row] * 500)
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.host.path = self.root / 'deployment.lock'
        self.enterContext(patch.object(boundary, 'STATE', self.root))
        self.site = Site()
        self.site.close = Mock()
        self.site.bind_masks = Mock()
        self.site.enrollment = {'format': 'sabalan-native-recovery/v1'}
        recovery = boundary._load_recovery()
        self.enterContext(patch.object(boundary, '_load_recovery', return_value=recovery))
        self.enterContext(patch('native_engine_packages._trusted', return_value=Mock(st_gid=0, st_mode=0o600)))
        enrolled = dict(self.site.enrollment)
        self.enterContext(patch.object(recovery.owner, 'read_state',
                                       return_value=(enrolled, recovery.owner.encode(enrolled))))
        self.live = self.enterContext(patch.object(recovery, 'ingress_evidence', return_value=enrolled))
        self.enterContext(patch.object(boundary, '_protected_site', return_value=self.site))
        self.enterContext(patch('subprocess.run', return_value=subprocess.CompletedProcess([], 0, b'1\n')))

    def replace(self):
        with self.owner as owner:
            return boundary.replace_native_engine(owner, 'deploy-test', 'b'*64, 'release', 'c'*40)

    def phases(self):
        return [json.loads(line)['phase'] for line in
                (self.root / 'engine.active').read_bytes().splitlines()]

    def test_unbound_package_adapter_cannot_substitute_site_install(self):
        self.provision('a'*64)
        self.site.install = Mock(side_effect=AssertionError('site supplied package installer'))
        self.site.reopen = lambda transfer, **kwargs: transfer(lambda: 'a'*64)
        self.assertEqual(self.replace(), 'UPGRADED')
        journal, supervisor, directory = self.factory.call_args.args
        self.assertEqual(directory, self.root)
        self.assertEqual(journal.operation, 'deploy-test')
        self.masks.assert_called_once_with(journal, supervisor)
        self.site.bind_masks.assert_called_once_with(self.masks.return_value)
        self.site.close.assert_called_once_with()
        self.masks.return_value.apply.assert_called_once_with()
        self.masks.return_value.remove.assert_called_once_with('29.10.2', self.site.start_engine)
        self.packages.install.assert_called_once_with('29.10.2')
        self.site.install.assert_not_called()

    def test_site_cannot_supply_a_different_recovery_enrollment(self):
        self.provision('a'*64)
        self.site.enrollment = {'format': 'forged'}
        with self.assertRaises(Blocked):
            self.replace()
        self.assertFalse((self.root / 'engine.active').exists())
        self.factory.assert_not_called()

    def test_failed_local_package_review_stops_before_fence(self):
        self.provision('a'*64)
        self.packages.preflight.side_effect = Blocked('installed script mismatch')
        with self.assertRaises(Blocked):
            self.replace()
        self.site.close.assert_called_once_with()
        self.assertNotIn('NATIVE_FENCE_INTENT', self.phases())
        self.masks.return_value.apply.assert_not_called()

    def test_owner_bound_to_another_operation_cannot_open_journal(self):
        with self.owner as owner, self.assertRaisesRegex(RuntimeError, "advisory ownership unproven"):
            boundary.replace_native_engine(owner, 'another', 'b'*64, 'release', 'c'*40)
        self.live.assert_not_called()
        self.assertFalse((self.root / 'engine.active').exists())

    def test_live_ingress_drift_blocks_before_journal(self):
        self.live.return_value = {'policySha256': 'b'*64}
        with self.assertRaises(Blocked):
            self.replace()
        self.assertFalse((self.root / 'engine.active').exists())

    def test_changed_review_after_shutdown_prevents_install(self):
        self.provision('a'*64)
        self.packages.preflight.side_effect = ['e'*64, 'b'*64]
        with self.assertRaises(Blocked):
            self.replace()
        self.packages.install.assert_not_called()
        self.assertNotIn('FORWARD_INTENT', self.phases())

    def test_reverse_reuses_the_original_supervised_interlocks(self):
        self.provision('a'*64)
        self.site.unchanged_release = lambda version: version == '29.2.1'
        self.site.reopen = lambda transfer, **kwargs: transfer(lambda: 'a'*64)
        self.assertEqual(self.replace(), 'ROLLED_BACK')
        self.assertEqual(self.packages.preflight.call_args_list,
                         [call('29.10.2'), call('29.10.2'), call('29.2.1')])
        self.assertEqual(self.packages.install.call_args_list, [call('29.10.2'), call('29.2.1')])
        self.assertEqual(self.masks.return_value.remove.call_args_list,
                         [call('29.10.2', self.site.start_engine), call('29.2.1', self.site.start_engine)])

    def test_failed_reverse_preflight_precedes_any_ingress_write(self):
        evidence = self.site.evidence
        self.site.evidence = lambda op, gate: None if gate == 'reverse-compatibility' else evidence(op, gate)
        with self.assertRaises(Blocked):
            self.replace()
        self.assertEqual(self.phases()[-2:], ['pg-and-control-plane-independent', 'CONTROLLED_RECOVERY'])
        self.assertEqual(self.site.engine, '29.2.1')

    def provision(self, certificate, ready='a'*64):
        self.leaf = self.enterContext(patch('native_boundary._leaf_digest', return_value='a'*64))
        self.boot = self.enterContext(patch('native_boundary.durable_fence', return_value='d'*64))
        self.site.package_directory = self.root
        self.site.start_engine = Mock()
        self.factory = self.enterContext(patch('native_engine_packages.NativeEnginePackages'))
        self.masks = self.enterContext(patch('native_engine_masks.NativeEngineMasks'))
        self.packages = self.factory.return_value
        self.packages.preflight.return_value = self.masks.return_value.apply.return_value = 'e'*64
        self.packages.install.side_effect = lambda v: setattr(self.site, 'engine', v)
        self.site.public_address = '8.8.8.8'
        self.site.observer_address = '1.1.1.1'
        rows = tuple((name, 'deploy-test', '127.0.0.1', (80, 443), 'a'*64, 'e'*32)
                     for name in ('sabalanerp.com', 'inquiry.sabalanerp.com'))
        self.enterContext(patch('native_fence.activate', return_value=lambda: rows))

        async def launch(*args, **kwargs):
            self.assertIn('-oStrictHostKeyChecking=yes', args)
            self.assertEqual(args[-2], 'observe@1.1.1.1')
            reader = asyncio.StreamReader()
            reply = [list(r[:2]) + ['8.8.8.8', [80, 443], certificate, r[-1]] for r in rows]
            if args[-1] == 'readiness':
                reply = {'readiness': [[r[0], '8.8.8.8', 301, code, ready]
                                       for r, code in zip(rows, (200, 410))]}
            else:
                self.assertEqual(args[-1], 'deploy-test')
            reader.feed_data(json.dumps(reply).encode())
            reader.feed_eof()
            return Mock(stdout=reader, wait=AsyncMock(return_value=0), returncode=0)
        self.enterContext(patch('asyncio.create_subprocess_exec', side_effect=launch))

    def test_site_cannot_attest_its_own_fence(self):
        self.provision('a'*64)
        self.site.reopen = lambda transfer, **kwargs: transfer(lambda: 'a'*64)
        evidence = self.site.evidence

        def gate(operation, name):
            self.assertNotEqual(name, 'independent-fence')
            return evidence(operation, name)

        self.site.evidence = gate
        self.assertEqual(self.replace(), 'UPGRADED')
        records = [json.loads(line) for line in
                   (self.root / 'engine-deploy-test.jsonl').read_bytes().splitlines()]
        proof, = [r for r in records if r['phase'] == 'independent-fence']
        self.assertNotEqual(proof['sha256'], 'a'*64)

    def test_boot_path_drift_during_checkpoint_latches_before_packages(self):
        self.provision('a'*64)
        evidence = self.site.evidence

        def gate(operation, name):
            if name == 'fresh-encrypted-checkpoint':
                self.boot.return_value = 'c'*64
            return evidence(operation, name)

        self.site.evidence = gate
        with self.assertRaises(Blocked):
            self.replace()
        self.assertIn('independent-fence', self.phases())
        self.assertNotIn('mask-units-and-package-hooks', self.phases())
        self.assertEqual(self.phases()[-1], 'CONTROLLED_RECOVERY')

    def test_replaced_boot_certificate_cannot_hide_behind_live_workers(self):
        self.provision('a'*64)
        self.leaf.side_effect = lambda: 'b'*64 if 'NATIVE_FENCE_INTENT' in self.phases() else 'a'*64
        with self.assertRaises(Blocked):
            self.replace()
        self.assertEqual(self.phases()[-2:], ['NATIVE_FENCE_INTENT', 'CONTROLLED_RECOVERY'])

    def test_wrong_live_certificate_prevents_closure(self):
        self.provision('a'*64, ready='f'*64)
        with self.assertRaises(Blocked):
            self.replace()
        self.site.close.assert_called_once_with()
        self.assertNotIn('NATIVE_FENCE_INTENT', self.phases())

    def test_unqualified_external_path_prevents_activation(self):
        self.provision('e'*64)
        evidence = self.site.evidence
        self.site.evidence = lambda op, gate: None if gate == 'observer-readiness' else evidence(op, gate)
        with self.assertRaises(Blocked):
            self.replace()
        self.site.close.assert_called_once_with()
        self.assertNotIn('NATIVE_FENCE_INTENT', self.phases())

    def test_external_certificate_disagreement_stops_under_persistent_fence(self):
        self.provision('f'*64)
        with self.assertRaises(Blocked):
            self.replace()
        self.assertEqual(self.phases()[-2:], ['NATIVE_FENCE_INTENT', 'CONTROLLED_RECOVERY'])
        self.assertEqual(self.site.engine, '29.2.1')

    def test_only_the_original_owner_can_transfer_and_archive(self):
        self.provision('a'*64)
        def reopen(owner, transfer, **contract):
            self.assertEqual(owner, ((1, 2), self.owner.session, 'deploy-test'))
            transfer(lambda: 'a'*64)
        self.site.reopen = reopen
        self.assertEqual(self.replace(), 'UPGRADED')
        self.assertFalse((self.root / 'engine.active').exists())
        self.assertTrue((self.root / 'engine-deploy-test.jsonl').exists())


class IndependentObserver(unittest.TestCase):
    def test_only_the_operation_can_be_supplied_by_ssh(self):
        import native_observer
        with patch.object(Path, 'read_text', return_value='8.8.8.8\n'), \
                patch('host_ingress.NativeBinding.check', return_value=()) as probe:
            with self.assertRaises(ValueError):
                native_observer.observe('op-42 127.0.0.1')
            probe.assert_not_called()
            self.assertEqual(native_observer.observe('op-42'), ())
            probe.assert_called_once()

    def test_readiness_is_distinct_from_fence_and_works_without_asyncio_timeout(self):
        import native_observer
        from hashlib import sha256
        async def connect(address, port, **kwargs):
            self.assertEqual(address, '8.8.8.8')
            reader = asyncio.StreamReader(limit=kwargs['limit'])
            writer = Mock(drain=AsyncMock(), wait_closed=AsyncMock())
            writer.get_extra_info.return_value.getpeercert.return_value = b'cert'
            def send(data):
                host = data.split(b'Host: ')[1].split(b'\r')[0].decode()
                if port == 443:
                    self.assertEqual(host, kwargs['server_hostname'])
                    self.assertTrue(data.startswith((b'GET /healthz ', b'GET /?maintenance_probe=')))
                    status = '200 OK\r\nContent-Type: text/plain\r\nContent-Type: text/plain' if host == 'sabalanerp.com' else '410 Gone'
                else:
                    self.assertTrue(data.startswith(b'GET / '))
                    status = '301 Moved Permanently\r\nLocation: https://' + host + '/'
                reader.feed_data(('HTTP/1.1 ' + status + '\r\n\r\n').encode())
                reader.feed_eof()
            writer.write.side_effect = send
            return reader, writer
        with patch.object(Path, 'read_text', return_value='8.8.8.8'), \
                patch('asyncio.open_connection', connect), patch('asyncio.timeout', None, create=True):
            digest = sha256(b'cert').hexdigest()
            self.assertEqual(native_observer.observe('readiness'), {'readiness': [
                ['sabalanerp.com', '8.8.8.8', 301, 200, digest],
                ['inquiry.sabalanerp.com', '8.8.8.8', 301, 410, digest]]})
            with self.assertRaisesRegex(ValueError, 'Duplicate response header'):
                native_observer.observe('deploy-test')
