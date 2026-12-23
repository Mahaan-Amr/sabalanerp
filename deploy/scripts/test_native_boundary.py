import asyncio
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import AsyncMock, Mock, patch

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
        self.enterContext(patch.object(boundary, '_protected_site', return_value=self.site))
        self.enterContext(patch('subprocess.run', return_value=subprocess.CompletedProcess([], 0, b'1\n')))

    def replace(self):
        with self.owner as owner:
            return boundary.replace_native_engine(owner, 'deploy-test', 'b'*64, 'release', 'c'*40)

    def phases(self):
        return [json.loads(line)['phase'] for line in
                (self.root / 'engine.active').read_bytes().splitlines()]

    def test_failed_reverse_preflight_precedes_any_ingress_write(self):
        evidence = self.site.evidence
        self.site.evidence = lambda op, gate: None if gate == 'reverse-compatibility' else evidence(op, gate)
        with self.assertRaises(Blocked):
            self.replace()
        self.assertEqual(self.phases()[-2:], ['pg-and-control-plane-independent', 'CONTROLLED_RECOVERY'])
        self.assertEqual(self.site.engine, '29.2.1')

    def provision(self, certificate, ready='a'*64):
        self.enterContext(patch('native_boundary._leaf_digest', return_value='a'*64))
        self.site.enrollment = {}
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

    def test_wrong_live_certificate_prevents_closure(self):
        self.provision('a'*64, ready='f'*64)
        with self.assertRaises(Blocked):
            self.replace()
        self.assertNotIn('NATIVE_FENCE_INTENT', self.phases())

    def test_unqualified_external_path_prevents_activation(self):
        self.provision('e'*64)
        evidence = self.site.evidence
        self.site.evidence = lambda op, gate: None if gate == 'observer-readiness' else evidence(op, gate)
        with self.assertRaises(Blocked):
            self.replace()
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
